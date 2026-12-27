// 様式PDF出力の共通基盤（DOMなしのコアモジュール）。
// 工程15 様式PDF仕様 v1.0（12044）＋追補に基づく。第1弾は様式2、
// 第2弾で様式3（単体＋一括）、第3弾で様式1（単体＋一括）を追加した。
// 記録データへの書き込みは backfillSavedTotals（様式1の保存値の補完・
// 整合化）のみで、収集・欠字検査・文書生成は読み取り専用。
import { requestResult, transactionDone } from "./db.js";
import { findMissingGlyphs } from "./pdf-glyphs.js";
import {
  computeSavedTotals,
  isCountableCompletedFlight,
  sortCompletedFlights,
  getFlightMinutesForRecord
} from "./flightTime.js";

export const PDF_FONT_FAMILY = "DERSubset";
const PDF_FONT_FILE = "der-subset-font.ttf";
const REPLACEMENT_CHAR = "〓"; // U+3013（同梱フォント収録済み）

// 点検9項目の定義。原本は aircraft.js の INSPECTION_ITEMS（key / name / focus）。
// aircraft.js は他ページから import される共有モジュールではないため、ここに
// 同内容の定数を持つ。aircraft.js の INSPECTION_ITEMS と一致させること。
// 一致は定数比較テスト（tests/test-form2.mjs）で機械的に確認する。
// 文言の正は仕様書 v1.0 12025 の 1-1 節。
export const INSPECTION_ITEMS = [
  { key: "item1", name: "機体全般", focus: "機器の取り付け状態（ネジ、コネクタ、ケーブル等）" },
  { key: "item2", name: "プロペラ", focus: "外観、損傷、ゆがみ" },
  { key: "item3", name: "フレーム", focus: "外観、損傷、ゆがみ" },
  { key: "item4", name: "通信系統", focus: "機体と操縦装置の通信品質の健全性" },
  { key: "item5", name: "推進系統", focus: "モーター又は発動機の健全性" },
  { key: "item6", name: "電源系統", focus: "機体及び操縦装置の電源の健全性" },
  { key: "item7", name: "自動制御系統", focus: "飛行制御装置の健全性" },
  { key: "item8", name: "操縦装置", focus: "外観、スティックの健全性、スイッチの健全性" },
  { key: "item9", name: "バッテリー、燃料", focus: "バッテリーの充電状況、残燃料表示機能の健全性" }
];

// 機体ヘッダの8項目（ラベルは 12025 で承認済みの項目名）。
const AIRCRAFT_HEADER_FIELDS = [
  { key: "registrationMark", label: "登録記号" },
  { key: "aircraftType", label: "種類" },
  { key: "model", label: "型式" },
  { key: "typeCertificationNumber", label: "型式認証書番号" },
  { key: "aircraftCertificationClass", label: "機体認証区分" },
  { key: "aircraftCertificationNumber", label: "機体認証番号" },
  { key: "manufacturer", label: "製造者" },
  { key: "serialNumber", label: "製造番号" }
];

const NAVY = "#172B49";
const MUTED = "#687486";
const HEADER_FILL = "#e8edf4";

// ---------------------------------------------------------------------------
// pdfmake エンジンの読み込み（ブラウザ）
// ---------------------------------------------------------------------------

let enginePromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`スクリプトを読み込めませんでした：${src}`));
    document.head.append(script);
  });
}

// pdfmake.min.js と pdf-fonts.js を動的に読み込み、vfs とフォントを登録する。
// 失敗したら例外を投げる（呼び出し側が生成失敗として扱う）。
export function loadPdfEngine() {
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
    // Node 側テストでは、呼び出し側が globalThis.pdfMake を用意する。
    if (typeof document === "undefined") {
      if (!globalThis.pdfMake) {
        throw new Error("pdfMake が読み込まれていません。");
      }
      return globalThis.pdfMake;
    }

    if (!globalThis.pdfMake) {
      await loadScript("./pdfmake.min.js");
    }
    if (!globalThis.DER_PDF_FONT_VFS) {
      await loadScript("./pdf-fonts.js");
    }

    const pdfMake = globalThis.pdfMake;
    if (!pdfMake || !globalThis.DER_PDF_FONT_VFS) {
      throw new Error("PDFエンジンを読み込めませんでした。");
    }

    pdfMake.addVirtualFileSystem(globalThis.DER_PDF_FONT_VFS);
    pdfMake.fonts = {
      [PDF_FONT_FAMILY]: {
        normal: PDF_FONT_FILE,
        bold: PDF_FONT_FILE,
        italics: PDF_FONT_FILE,
        bolditalics: PDF_FONT_FILE
      }
    };
    return pdfMake;
  })().catch(error => {
    // 読み込みに失敗した Promise をキャッシュに残すと再試行できないため、
    // 失敗時はキャッシュを捨ててから呼び出し側へ例外を伝える。
    enginePromise = null;
    throw error;
  });

  return enginePromise;
}

// docDefinition から PDF の File を作る。
// pdfmake 0.3.15 の getBlob は Promise 形式（コールバック形式では呼ばれない）。
// 実機スパイク（spike-pdf.html）でも Promise 形式で動作確認済み。
export async function generatePdfFile(docDefinition, fileName) {
  const pdfMake = await loadPdfEngine();
  const blob = await pdfMake.createPdf(docDefinition).getBlob();
  return new File([blob], fileName, { type: "application/pdf" });
}

// ---------------------------------------------------------------------------
// データ収集（読み取り専用）
// ---------------------------------------------------------------------------

// inspections から対象1件と、その機体マスターを取得する。
// 対象（または機体）が無ければ { ok: false, reason: "not-found" } を返す。
export async function collectForm2Data(db, inspectionId) {
  const tx = db.transaction(["inspections", "aircraft"], "readonly");
  const inspection = await requestResult(
    tx.objectStore("inspections").get(inspectionId)
  );
  if (!inspection) {
    return { ok: false, reason: "not-found" };
  }
  const aircraft = await requestResult(
    tx.objectStore("aircraft").get(inspection.aircraftId)
  );
  if (!aircraft) {
    return { ok: false, reason: "not-found" };
  }
  return { ok: true, inspection, aircraft };
}

// ---------------------------------------------------------------------------
// 様式3（点検整備記録）のデータ収集
// ---------------------------------------------------------------------------

// 期間の絞り込み：date の文字列比較で startDate <= date <= endDate
// （両端含む）。空欄側は無制限。開始日 > 終了日（逆転期間）は範囲が
// 空になるため、結果として0件になる（専用の扱いはしない）。
function filterMaintenancesByPeriod(records, period) {
  const startDate = String(period?.startDate ?? "");
  const endDate = String(period?.endDate ?? "");
  return records.filter(record => {
    const date = String(record.date ?? "");
    if (startDate && date < startDate) return false;
    if (endDate && date > endDate) return false;
    return true;
  });
}

// 様式3の並び順：実施年月日の昇順。同日内は createdAt 昇順、
// それも同点なら id 昇順で決定的にする（仕様 4-2）。
function compareMaintenancesAsc(a, b) {
  const dateCmp = String(a.date ?? "").localeCompare(String(b.date ?? ""));
  if (dateCmp !== 0) return dateCmp;
  const aMs = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
  const bMs = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) return aMs - bMs;
  if (aValid !== bValid) return aValid ? -1 : 1;
  return String(a.id ?? "").localeCompare(String(b.id ?? ""));
}

// 1機体分の様式3データを集める。機体が無ければ
// { ok: false, reason: "not-found" }。記録は0件でもよい
// （0件で止める判断は呼び出し側）。
// 総飛行時間は maintenances.totalFlightMinutes の保存値をそのまま使い、
// ここでは再計算しない（仕様 4-2）。
export async function collectForm3Data(db, aircraftId, period = {}) {
  const tx = db.transaction(["aircraft", "maintenances"], "readonly");
  const aircraft = await requestResult(
    tx.objectStore("aircraft").get(aircraftId)
  );
  if (!aircraft) {
    return { ok: false, reason: "not-found" };
  }
  const all = await requestResult(
    tx.objectStore("maintenances").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  await transactionDone(tx);
  const records = filterMaintenancesByPeriod(all, period);
  records.sort(compareMaintenancesAsc);
  return { ok: true, aircraft, records };
}

// 一括出力用：全機体について同じ収集を行い、記録のある機体だけを
// groups に入れる。groups の並びは機体画面と同じ名前順。
// skippedCount は期間内に記録が無く省かれた機体の数、
// totalRecords は全機体分の対象記録の合計。
export async function collectBulkForm3Data(db, period = {}) {
  const tx = db.transaction(["aircraft", "maintenances"], "readonly");
  const aircraftList = await requestResult(tx.objectStore("aircraft").getAll());
  const allMaintenances = await requestResult(tx.objectStore("maintenances").getAll());
  await transactionDone(tx);
  aircraftList.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "ja"));
  const byAircraft = new Map();
  for (const record of allMaintenances) {
    const list = byAircraft.get(record.aircraftId);
    if (list) list.push(record);
    else byAircraft.set(record.aircraftId, [record]);
  }
  const groups = [];
  let totalRecords = 0;
  for (const aircraft of aircraftList) {
    const records = filterMaintenancesByPeriod(byAircraft.get(aircraft.id) ?? [], period);
    records.sort(compareMaintenancesAsc);
    if (records.length === 0) continue;
    groups.push({ aircraft, records });
    totalRecords += records.length;
  }
  return { groups, skippedCount: aircraftList.length - groups.length, totalRecords };
}

// ---------------------------------------------------------------------------
// 表示用ユーティリティ
// ---------------------------------------------------------------------------

// "YYYY-MM-DD" → "YYYY年M月D日"。文字列ベースで組み立てる
// （端末タイムゾーンで日がずれる変換はしない）。
export function formatDateJP(isoDate) {
  const text = String(isoDate ?? "");
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (!match) return text;
  return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
}

// "YYYY-MM-DD" → "YYYY/M/D"（様式3の文書内の日付表記。仕様 3節の
// 「様式内でどちらかに統一」に従い、様式3は列幅の都合でこちらを使う）。
export function formatDateSlash(isoDate) {
  const text = String(isoDate ?? "");
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (!match) return text;
  return `${Number(match[1])}/${Number(match[2])}/${Number(match[3])}`;
}

// 総飛行時間の表示（アプリの表示ルールと同じ「X時間Y分」）。
// 125→「2時間5分」、60→「1時間0分」、0→「0時間0分」。
// 欠損値（undefined・null・NaN）は「0時間0分」と誤表示せず空欄にする
// （保存値が無い記録を、飛行時間ゼロと取り違えないため）。
export function formatFlightMinutes(minutes) {
  if (minutes === undefined || minutes === null) return "";
  const value = Number(minutes);
  if (Number.isNaN(value)) return "";
  return `${Math.floor(value / 60)}時間${value % 60}分`;
}

// 様式1専用の時間表示（H:MM）。公式ひな形の表記に寄せたもので、
// 時は先行ゼロなし・分は2桁ゼロ詰め（3→「0:03」、573→「9:33」、
// 6000→「100:00」）。様式1の「飛行時間」「総飛行時間」列でのみ使う
// （様式3とアプリ画面は「X時間Y分」のまま）。欠損値の扱いは
// formatFlightMinutes と同じ（空欄）。
export function formatFlightMinutesHMM(minutes) {
  if (minutes === undefined || minutes === null) return "";
  const value = Number(minutes);
  if (Number.isNaN(value)) return "";
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

// 出力日時（JST）を "YYYY/M/D HH:MM" 形式にする。
export function formatGeneratedAt(date) {
  const formatter = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map(part => [part.type, part.value])
  );
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

// ファイル名・ヘッダに使う機体の表示名：登録記号 → 名称 → 「登録記号なし」。
export function resolveRegistrationLabel(aircraft) {
  const mark = String(aircraft?.registrationMark ?? "").trim();
  if (mark) return mark;
  const name = String(aircraft?.name ?? "").trim();
  if (name) return name;
  return "登録記号なし";
}

// ファイル名：{登録記号}_{様式名}_{対象}.pdf（仕様 5節）。
// ファイル名に使えない文字は "_" に置き換える。
export function buildPdfFileName({ registrationLabel, formName, target }) {
  const sanitize = value =>
    String(value ?? "").replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, "_");
  return `${sanitize(registrationLabel)}_${sanitize(formName)}_${sanitize(target)}.pdf`;
}

// ファイル名の対象期間（仕様 5節）：両方空欄なら「全期間」。
// それ以外は "YYYY-MM_YYYY-MM" とし、指定の無い側は出力対象の
// 最古／最新の記録の月で埋める（＝実際に出力される範囲を名前にする。
// 仕様に片側指定の規則が無いための判断。指示書の確定事項4）。
export function buildPeriodTarget(period, records) {
  const startDate = String(period?.startDate ?? "");
  const endDate = String(period?.endDate ?? "");
  if (!startDate && !endDate) return "全期間";
  const monthOf = isoDate => String(isoDate ?? "").slice(0, 7);
  let startMonth = startDate ? monthOf(startDate) : "";
  let endMonth = endDate ? monthOf(endDate) : "";
  if (!startMonth || !endMonth) {
    const dates = (records ?? [])
      .map(record => String(record.date ?? ""))
      .filter(Boolean)
      .sort();
    if (!startMonth) startMonth = dates.length ? monthOf(dates[0]) : endMonth;
    if (!endMonth) endMonth = dates.length ? monthOf(dates[dates.length - 1]) : startMonth;
  }
  return `${startMonth}_${endMonth}`;
}

// ---------------------------------------------------------------------------
// 欠字検査
// ---------------------------------------------------------------------------

// 出力に載る全文字列を走査し、欠字の一覧
// [{ recordLabel, fieldLabel, char, linkKind }] を返す。
// linkKind は編集導線の向き（"inspection" = 点検記録側、"aircraft" = 機体側）。
export function checkGlyphsForForm2(data) {
  const { inspection, aircraft } = data;
  const recordLabel = `日常点検記録（${formatDateJP(inspection.date)}）`;
  // 機体マスター側の欠字は、点検記録ではなく機体そのものを指して示す
  // （例：「機体の型式：「𐮷」」）。編集導線も機体側になる。
  const aircraftLabel = "機体";
  const entries = [];
  const seen = new Set();

  const scan = (text, entryRecordLabel, fieldLabel, linkKind) => {
    for (const char of findMissingGlyphs(text)) {
      const key = `${entryRecordLabel}|${fieldLabel}|${char}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ recordLabel: entryRecordLabel, fieldLabel, char, linkKind });
    }
  };

  // 固定文字列（タイトル・見出し類）
  scan("日常点検記録（様式2）", recordLabel, "タイトル", "inspection");
  scan("様式2 日常点検記録", recordLabel, "タイトル", "inspection");
  scan("実施年月日", recordLabel, "実施年月日", "inspection");
  scan("実施場所", recordLabel, "実施場所", "inspection");
  scan("実施者", recordLabel, "実施者", "inspection");
  scan("項目", recordLabel, "項目", "inspection");
  scan("点検内容", recordLabel, "点検内容", "inspection");
  scan("結果", recordLabel, "結果", "inspection");
  scan("備考", recordLabel, "備考", "inspection");
  scan("特記事項", recordLabel, "特記事項", "inspection");

  // 機体ヘッダ（ラベルと値）
  for (const field of AIRCRAFT_HEADER_FIELDS) {
    scan(field.label, aircraftLabel, field.label, "aircraft");
    scan(aircraft[field.key], aircraftLabel, field.label, "aircraft");
  }
  // 2ページ目以降のヘッダ・ファイル名に使う表示名
  scan(resolveRegistrationLabel(aircraft), aircraftLabel, "登録記号", "aircraft");

  // 実施情報
  scan(formatDateJP(inspection.date), recordLabel, "実施年月日", "inspection");
  scan(inspection.place, recordLabel, "実施場所", "inspection");
  scan(inspection.inspectorName, recordLabel, "実施者", "inspection");

  // 点検項目。9項目で欄名（結果・備考など）が同名になるため、欄名に項目名を
  // 添えて項目ごとに別件として示す（例：「備考（プロペラ）」）。
  // 重複排除キーにも項目名つきの欄名が入るので、同じ外字でも項目が違えば潰れない。
  const results = inspection.results ?? {};
  for (const item of INSPECTION_ITEMS) {
    scan(item.name, recordLabel, `項目（${item.name}）`, "inspection");
    scan(item.focus, recordLabel, `点検内容（${item.name}）`, "inspection");
    scan(results[item.key]?.result, recordLabel, `結果（${item.name}）`, "inspection");
    scan(results[item.key]?.remark, recordLabel, `備考（${item.name}）`, "inspection");
  }

  // 特記事項
  scan(inspection.notes, recordLabel, "特記事項", "inspection");

  return entries;
}

// 様式3の欄名（仕様 4-2 の7列）。
const FORM3_COLUMN_LABELS = ["実施年月日", "総飛行時間", "内容", "実施理由", "実施場所", "実施者", "備考"];

// 総飛行時間の定義の※脚注（仕様 4-2 の定義の転記。最終照合は工程16）。
const FORM3_FOOTNOTE =
  "※ 総飛行時間は、未認証機については実施時点の総飛行時間、認証機については前回の機体認証に伴う点検整備以降の総飛行時間をいいます。";

// 表の締め行の文字列（永吉さん決定 2026-12-06：帳簿式の「〆」をやめ、
// 公的な記録になる文書として「以下余白」で締める）。
const FORM3_CLOSING_TEXT = "――― 以下余白 ―――";

// 様式3（単体は1要素の配列として渡す）全体の欠字を
// [{ recordLabel, fieldLabel, char, linkKind, recordId, aircraftId }] で返す。
// linkKind は "maintenance"（整備記録側）／"aircraft"（機体ヘッダ側）。
// 重複排除キーは recordLabel＋fieldLabel＋char＋recordId＋aircraftId。
// recordLabel は日付だけから作られるため、別機体・別記録で同じ日付・
// 同じ欄・同じ字の欠字が衝突しうる。一括で潰れてしまわないよう、
// ID もキーに含める（様式2のキーは従来どおり変更しない）。
export function checkGlyphsForForm3Groups(groups) {
  const entries = [];
  const seen = new Set();

  const scan = (text, entryRecordLabel, fieldLabel, linkKind, recordId, aircraftId) => {
    for (const char of findMissingGlyphs(text)) {
      const key = `${entryRecordLabel}|${fieldLabel}|${char}|${recordId ?? ""}|${aircraftId ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ recordLabel: entryRecordLabel, fieldLabel, char, linkKind, recordId, aircraftId });
    }
  };

  // 固定文字列（タイトル・列見出し・脚注・以下余白）は文書全体で一度だけ走査し、
  // 先頭グループの先頭記録に帰属させる（生成は対象記録が1件以上ある
  // 状態でのみ欠字検査まで進むため、その前提でよい）。
  const firstGroup = groups?.[0];
  const firstRecord = firstGroup?.records?.[0];
  if (firstRecord) {
    const firstLabel = `点検整備記録（${formatDateJP(firstRecord.date)}）`;
    const firstAircraftId = firstGroup.aircraft.id;
    scan("点検整備記録（様式3）", firstLabel, "タイトル", "maintenance", firstRecord.id, firstAircraftId);
    scan("様式3 点検整備記録", firstLabel, "タイトル", "maintenance", firstRecord.id, firstAircraftId);
    for (const label of FORM3_COLUMN_LABELS) {
      scan(label, firstLabel, label, "maintenance", firstRecord.id, firstAircraftId);
    }
    scan(FORM3_FOOTNOTE, firstLabel, "脚注", "maintenance", firstRecord.id, firstAircraftId);
    scan(FORM3_CLOSING_TEXT, firstLabel, "以下余白", "maintenance", firstRecord.id, firstAircraftId);
  }

  for (const group of groups ?? []) {
    const { aircraft, records } = group;
    const aircraftLabel = "機体";
    // 機体ヘッダ（ラベルと値）
    for (const field of AIRCRAFT_HEADER_FIELDS) {
      scan(field.label, aircraftLabel, field.label, "aircraft", "", aircraft.id);
      scan(aircraft[field.key], aircraftLabel, field.label, "aircraft", "", aircraft.id);
    }
    // 2ページ目以降のヘッダ・一括の繰り返し見出し行・ファイル名に使う表示名
    scan(resolveRegistrationLabel(aircraft), aircraftLabel, "登録記号", "aircraft", "", aircraft.id);

    for (const record of records ?? []) {
      const recordLabel = `点検整備記録（${formatDateJP(record.date)}）`;
      scan(formatDateSlash(record.date), recordLabel, "実施年月日", "maintenance", record.id, aircraft.id);
      // 総飛行時間は表示文字列（「X時間Y分」）も走査対象に含める。
      scan(formatFlightMinutes(record.totalFlightMinutes), recordLabel, "総飛行時間", "maintenance", record.id, aircraft.id);
      scan(record.content, recordLabel, "内容", "maintenance", record.id, aircraft.id);
      scan(record.reason, recordLabel, "実施理由", "maintenance", record.id, aircraft.id);
      scan(record.place, recordLabel, "実施場所", "maintenance", record.id, aircraft.id);
      scan(record.engineer, recordLabel, "実施者", "maintenance", record.id, aircraft.id);
      scan(record.remarks, recordLabel, "備考", "maintenance", record.id, aircraft.id);
    }
  }

  return entries;
}
// ---------------------------------------------------------------------------
// docDefinition の共通部品（様式2・3で共有）
// ---------------------------------------------------------------------------

// 置換対象の文字を〓に置き換えた文字列を返す変換器。
function createTextReplacer(replacedChars) {
  const replaced = new Set(replacedChars ?? []);
  return value => {
    const text = String(value ?? "");
    if (replaced.size === 0) return text;
    let out = "";
    for (const char of text) {
      out += replaced.has(char) ? REPLACEMENT_CHAR : char;
    }
    return out;
  };
}

// 機体ヘッダ表（8項目、4列×4行。初ページのみに出す）。
function buildAircraftHeaderTable(aircraft, tx) {
  const labelCell = text => ({
    text: tx(text),
    fillColor: HEADER_FILL,
    bold: true,
    fontSize: 9
  });
  const valueCell = text => ({ text: tx(text), fontSize: 9 });
  const body = [];
  for (let i = 0; i < AIRCRAFT_HEADER_FIELDS.length; i += 2) {
    const first = AIRCRAFT_HEADER_FIELDS[i];
    const second = AIRCRAFT_HEADER_FIELDS[i + 1];
    body.push([
      labelCell(first.label),
      valueCell(aircraft[first.key]),
      labelCell(second.label),
      valueCell(aircraft[second.key])
    ]);
  }
  return {
    table: {
      widths: [76, "*", 76, "*"],
      body
    },
    margin: [0, 0, 0, 10]
  };
}

// 2ページ目以降の1行ヘッダ（「様式名＋登録記号」）。
function buildRunningHeader(formTitle, registrationLabel, tx) {
  return currentPage => {
    if (currentPage <= 1) return null;
    return {
      text: tx(`${formTitle}｜${registrationLabel}`),
      fontSize: 8,
      color: MUTED,
      margin: [34, 20, 34, 0]
    };
  };
}

// フッタ（全ページ：ページ番号「n / N」と出力日時）。
// 一括（1文書方式）では文書全体の通し番号になる。
function buildFooter(generatedAtText) {
  return (currentPage, pageCount) => ({
    columns: [
      { text: `${currentPage} / ${pageCount}`, fontSize: 8, color: MUTED },
      { text: generatedAtText, fontSize: 8, color: MUTED, alignment: "right" }
    ],
    margin: [34, 12, 34, 0]
  });
}

const PDF_DEFAULT_STYLE = {
  font: PDF_FONT_FAMILY,
  fontSize: 9.5,
  lineHeight: 1.35,
  color: "#202a38"
};

const PDF_PAGE_MARGINS = [34, 44, 34, 40];

function resolveOrientation(options) {
  return options?.orientation === "landscape" ? "landscape" : "portrait";
}

function resolveGeneratedAtText(options) {
  const generatedAt = options?.generatedAt instanceof Date ? options.generatedAt : new Date();
  return formatGeneratedAt(generatedAt);
}

// ---------------------------------------------------------------------------
// 様式2 docDefinition
// ---------------------------------------------------------------------------

export function buildForm2DocDefinition(data, options = {}) {
  const { inspection, aircraft } = data;
  const orientation = resolveOrientation(options);
  const tx = createTextReplacer(options.replacedChars);
  const generatedAtText = resolveGeneratedAtText(options);
  const registrationLabel = resolveRegistrationLabel(aircraft);

  const labelCell = text => ({
    text: tx(text),
    fillColor: HEADER_FILL,
    bold: true,
    fontSize: 9
  });
  const valueCell = text => ({ text: tx(text), fontSize: 9 });

  // 点検項目の表
  const results = inspection.results ?? {};
  const itemsBody = [
    [
      { text: "項目", bold: true, fillColor: HEADER_FILL, fontSize: 9 },
      { text: "点検内容", bold: true, fillColor: HEADER_FILL, fontSize: 9 },
      { text: "結果", bold: true, fillColor: HEADER_FILL, fontSize: 9 },
      { text: "備考", bold: true, fillColor: HEADER_FILL, fontSize: 9 }
    ]
  ];
  for (const item of INSPECTION_ITEMS) {
    itemsBody.push([
      { text: tx(item.name), fontSize: 9 },
      { text: tx(item.focus), fontSize: 8.5 },
      { text: tx(results[item.key]?.result), fontSize: 9 },
      { text: tx(results[item.key]?.remark), fontSize: 9 }
    ]);
  }

  return {
    pageSize: "A4",
    pageOrientation: orientation,
    pageMargins: PDF_PAGE_MARGINS,
    defaultStyle: PDF_DEFAULT_STYLE,
    header: buildRunningHeader("様式2 日常点検記録", registrationLabel, tx),
    footer: buildFooter(generatedAtText),
    content: [
      {
        table: {
          widths: ["*", 110],
          body: [
            [
              {
                text: tx("日常点検記録（様式2）"),
                fontSize: 14,
                bold: true,
                color: NAVY,
                border: [false, false, false, false]
              },
              {
                text: [
                  { text: "NR. ", fontSize: 10, color: NAVY },
                  { text: "　　　　", fontSize: 10, decoration: "underline" }
                ],
                alignment: "right",
                border: [false, false, false, false]
              }
            ]
          ]
        },
        layout: "noBorders",
        margin: [0, 0, 0, 10]
      },
      buildAircraftHeaderTable(aircraft, tx),
      {
        table: {
          widths: [76, "*"],
          body: [
            [labelCell("実施年月日"), valueCell(formatDateJP(inspection.date))],
            [labelCell("実施場所"), valueCell(inspection.place)],
            [labelCell("実施者"), valueCell(inspection.inspectorName)]
          ]
        },
        margin: [0, 0, 0, 10]
      },
      {
        table: {
          // 項目名（最長「バッテリー、燃料」）と結果（「該当なし」）が
          // 9pt で折り返さない幅にする（縦・横とも生成PDFで確認済み）。
          widths: [82, "*", 54, 110],
          headerRows: 1,
          dontBreakRows: true,
          body: itemsBody
        },
        margin: [0, 0, 0, 10]
      },
      {
        table: {
          widths: ["*"],
          body: [
            [{ text: tx("特記事項"), bold: true, fillColor: HEADER_FILL, fontSize: 9 }],
            [{ text: tx(inspection.notes), fontSize: 9 }]
          ]
        }
      }
    ]
  };
}

// ---------------------------------------------------------------------------
// 様式3 docDefinition（単体＋一括）
// ---------------------------------------------------------------------------

// 様式3の列幅（合計は本文幅 527pt に収める。指示書の初期値）。
const FORM3_WIDTHS = [54, 56, "*", 74, 56, 56, 74];

function buildForm3TitleNode(tx, pageBreakBefore) {
  const node = {
    text: tx("点検整備記録（様式3）"),
    fontSize: 14,
    bold: true,
    color: NAVY,
    margin: [0, 0, 0, 10]
  };
  if (pageBreakBefore) node.pageBreak = "before";
  return node;
}

function buildForm3FootnoteNode(tx) {
  return { text: tx(FORM3_FOOTNOTE), fontSize: 8, color: MUTED };
}

// 整備記録の表。groupLabel がある場合（一括）は、繰り返し見出しの
// 1行目に「様式3 点検整備記録｜{登録記号}」の束ね行を置く
// （headerRows: 2。計画 7-5 (c)）。
// 最後に締め行（空行＋「以下余白」の行）を付ける（仕様 4-2 の〆行を
// 永吉さん決定 2026-12-06 で変更：帳簿式の「〆」をやめ、公的な
// 記録として「以下余白」で締める）。
// options.footnoteRow（一括のみ）：※脚注を表の最終行として入れる。
// 脚注を独立ノードで後に置くと、表がページ末尾で終わった場合に
// 脚注だけが次のページに送られ、機体の見出しの無いページになり
// うる。表の行にすれば、改ページ時は繰り返し見出しと一緒に
// 移動するため、脚注が単独ページに取り残されない。脚注行は
// 罫線を持たない（セルの border で全辺を消す）。締め行の下辺は
// 消さないので、一括でも表が下辺で閉じ、脚注は線の下に付く
// （単体と同じ見た目）。
function buildForm3RecordsTable(records, tx, groupLabel, options = {}) {
  const footnoteRow = options.footnoteRow === true;
  const body = [];
  let headerRows = 1;
  if (groupLabel) {
    body.push([
      { text: tx(groupLabel), colSpan: 7, bold: true, fillColor: HEADER_FILL, fontSize: 9 },
      {}, {}, {}, {}, {}, {}
    ]);
    headerRows = 2;
  }
  body.push(FORM3_COLUMN_LABELS.map(label => ({
    text: label, bold: true, fillColor: HEADER_FILL, fontSize: 8.5
  })));
  for (const record of records) {
    body.push([
      { text: tx(formatDateSlash(record.date)), fontSize: 9 },
      // 総飛行時間は保存値をそのまま表示する（再計算しない）。
      { text: tx(formatFlightMinutes(record.totalFlightMinutes)), fontSize: 9 },
      { text: tx(record.content), fontSize: 9 },
      { text: tx(record.reason), fontSize: 9 },
      { text: tx(record.place), fontSize: 9 },
      { text: tx(record.engineer), fontSize: 9 },
      { text: tx(record.remarks), fontSize: 9 }
    ]);
  }
  const emptyRow = FORM3_COLUMN_LABELS.map(() => ({ text: "", fontSize: 9 }));
  body.push(emptyRow);
  // 締め行：全幅1セルに「以下余白」を中央寄せで置く。罫線は通常どおり
  // 全辺あり（単体・一括とも下辺を消さない）。
  body.push([
    { text: tx(FORM3_CLOSING_TEXT), colSpan: 7, alignment: "center", fontSize: 9 },
    {}, {}, {}, {}, {}, {}
  ]);
  if (footnoteRow) {
    body.push([
      {
        text: tx(FORM3_FOOTNOTE), colSpan: 7, fontSize: 8, color: MUTED,
        border: [false, false, false, false]
      },
      {}, {}, {}, {}, {}, {}
    ]);
  }
  return {
    table: {
      widths: FORM3_WIDTHS,
      headerRows,
      dontBreakRows: true,
      body
    },
    margin: [0, 0, 0, 6]
  };
}

export function buildForm3DocDefinition(data, options = {}) {
  const { aircraft, records } = data;
  const orientation = resolveOrientation(options);
  const tx = createTextReplacer(options.replacedChars);
  const generatedAtText = resolveGeneratedAtText(options);
  const registrationLabel = resolveRegistrationLabel(aircraft);

  return {
    pageSize: "A4",
    pageOrientation: orientation,
    pageMargins: PDF_PAGE_MARGINS,
    defaultStyle: PDF_DEFAULT_STYLE,
    header: buildRunningHeader("様式3 点検整備記録", registrationLabel, tx),
    footer: buildFooter(generatedAtText),
    content: [
      buildForm3TitleNode(tx, false),
      buildAircraftHeaderTable(aircraft, tx),
      buildForm3RecordsTable(records, tx, null),
      buildForm3FootnoteNode(tx)
    ]
  };
}

// 一括（方式(c)：全機体分を1つの docDefinition にまとめる）。
// ページ余白の header は使わない（null）。機体の識別は各機体の表の
// 繰り返し見出し行（束ね行）で担う。フッタのページ番号は通しになる。
export function buildBulkForm3DocDefinition(groups, options = {}) {
  const orientation = resolveOrientation(options);
  const tx = createTextReplacer(options.replacedChars);
  const generatedAtText = resolveGeneratedAtText(options);

  const content = [];
  (groups ?? []).forEach((group, index) => {
    const registrationLabel = resolveRegistrationLabel(group.aircraft);
    content.push(buildForm3TitleNode(tx, index > 0));
    content.push(buildAircraftHeaderTable(group.aircraft, tx));
    // 脚注は独立ノードではなく表の最終行に入れる（脚注だけが
    // 見出しの無いページに送られるのを防ぐ。buildForm3RecordsTable
    // の footnoteRow の説明を参照）。
    content.push(buildForm3RecordsTable(
      group.records, tx, `様式3 点検整備記録｜${registrationLabel}`,
      { footnoteRow: true }));
  });

  return {
    pageSize: "A4",
    pageOrientation: orientation,
    pageMargins: PDF_PAGE_MARGINS,
    defaultStyle: PDF_DEFAULT_STYLE,
    header: () => null,
    footer: buildFooter(generatedAtText),
    content
  };
}

// ---------------------------------------------------------------------------
// 様式1（飛行日誌）：JST 日時ヘルパー
// ---------------------------------------------------------------------------

// 日時の変換はすべて JST 固定（端末のタイムゾーンに依存させない。
// 仕様 3節）。flightTime.js の getTokyoDateString は private のため、
// formatGeneratedAt と同じ Intl＋Asia/Tokyo の方式でここに持つ。
const jstDateTimeFormatter = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});

function getJstParts(isoValue) {
  if (!isoValue) return null;
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(
    jstDateTimeFormatter.formatToParts(date).map(part => [part.type, part.value])
  );
  return parts;
}

// ISO文字列 → JST の日付文字列 "YYYY-MM-DD"（変換できなければ ""）。
export function getJstDateString(isoValue) {
  const parts = getJstParts(isoValue);
  if (!parts) return "";
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// ISO文字列 → JST の "YYYY/M/D"。
function formatJstDateSlash(isoValue) {
  const parts = getJstParts(isoValue);
  if (!parts) return "";
  return `${Number(parts.year)}/${Number(parts.month)}/${Number(parts.day)}`;
}

// ISO文字列 → JST の "HH:MM"（24時間）。
function formatJstTime(isoValue) {
  const parts = getJstParts(isoValue);
  if (!parts) return "";
  return `${parts.hour}:${parts.minute}`;
}

// 着陸時刻の表示：着陸の JST 日付が離陸と異なる場合は「M/D HH:MM」とし、
// 日をまたいだことが分かるようにする（仕様 4-3）。同じ日なら「HH:MM」。
function formatJstLanding(takeoffAt, landingAt) {
  const landingParts = getJstParts(landingAt);
  if (!landingParts) return "";
  const time = `${landingParts.hour}:${landingParts.minute}`;
  if (getJstDateString(landingAt) === getJstDateString(takeoffAt)) return time;
  return `${Number(landingParts.month)}/${Number(landingParts.day)} ${time}`;
}

// ---------------------------------------------------------------------------
// 様式1：保存値の補完（バックフィル）
// ---------------------------------------------------------------------------

// 保存値の補完＋整合化（修正ラウンド F-3、Claude レビュー条件2の
// 方針 (a)）：数えられる完了記録について、保存値が欠けているものは
// チェーン計算値で埋め、保存値がチェーン計算値と食い違うものは
// 計算値に書き直す。4つの書き込み経路（完了・修正保存・取消し・
// 機体保存）では常に「保存値＝チェーン計算値」が保たれるため、
// 食い違いはバックアップ取込みで差し込まれた記録か旧データしか
// 生まず、どちらも計算値が正（取込み経路そのものは変更しない）。
// 戻り値は { filled, corrected, written }：filled は欠けを埋めた件数、
// corrected は食い違いを直した件数、written はその合計。書き込む
// 必要が無ければ書き込みをせず全て 0 を返す（冪等：2回目は変更0件）。
// 書き戻しでは対象記録の updatedAt・revision を変えず、editHistories
// も書かない。様式1で記録へ書き込むのはこの関数だけ（収集・生成は
// 読み取り専用）。
export async function backfillSavedTotals(db, aircraftId) {
  const noWork = { filled: 0, corrected: 0, written: 0 };
  const readTx = db.transaction(["aircraft", "flightRecords"], "readonly");
  const aircraft = await requestResult(
    readTx.objectStore("aircraft").get(aircraftId)
  );
  if (!aircraft) {
    await transactionDone(readTx);
    return noWork;
  }
  const records = await requestResult(
    readTx.objectStore("flightRecords").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  await transactionDone(readTx);
  const totals = computeSavedTotals(aircraft, records);
  const needsWrite = records.some(record =>
    totals.has(record.id) &&
    record.totalFlightMinutesAtCompletion !== totals.get(record.id)
  );
  if (!needsWrite) return noWork;

  // 書き込みトランザクション内で機体マスターと記録を読み直してから、
  // 値が変わる記録だけを書き戻す（確定事項2と同じ規則。マスターの
  // 読み直しは、マルチタブで初期値が変わった場合に古い値で計算
  // しないため）。
  const tx = db.transaction(["aircraft", "flightRecords"], "readwrite");
  const freshAircraft = await requestResult(
    tx.objectStore("aircraft").get(aircraftId)
  );
  if (!freshAircraft) {
    // 読み直しの間に機体が消えた場合は書き込まない。
    tx.abort();
    return noWork;
  }
  const store = tx.objectStore("flightRecords");
  const freshRecords = await requestResult(
    store.index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  const freshTotals = computeSavedTotals(freshAircraft, freshRecords);
  let filled = 0;
  let corrected = 0;
  for (const record of freshRecords) {
    if (!freshTotals.has(record.id)) continue;
    const value = freshTotals.get(record.id);
    const current = record.totalFlightMinutesAtCompletion;
    if (current !== value) {
      store.put({ ...record, totalFlightMinutesAtCompletion: value });
      if (Number.isFinite(current)) corrected++;
      else filled++;
    }
  }
  await transactionDone(tx);
  return { filled, corrected, written: filled + corrected };
}

// ---------------------------------------------------------------------------
// 様式1（飛行日誌）のデータ収集
// ---------------------------------------------------------------------------

// スナップショットの全10項目（aircraft.js の AIRCRAFT_SNAPSHOT_FIELDS と
// 同じ。差異検知はこの全項目を比較する。仕様 決定事項6）。
const AIRCRAFT_SNAPSHOT_FIELDS = [
  "name",
  "registrationMark",
  "aircraftType",
  "model",
  "typeCertificationNumber",
  "hasAircraftCertification",
  "aircraftCertificationClass",
  "aircraftCertificationNumber",
  "manufacturer",
  "serialNumber"
];

// createAircraftSnapshot と同じ正規化（文字列は ""、真偽値は false）で
// 署名を作る。スナップショットの形が多少違っても比較がぶれないように。
function snapshotSignature(snapshot) {
  return JSON.stringify(AIRCRAFT_SNAPSHOT_FIELDS.map(field => {
    const value = snapshot?.[field];
    if (field === "hasAircraftCertification") return Boolean(value);
    return value ?? "";
  }));
}

// 期間の絞り込み（日付文字列の比較。両端含む、空欄側は無制限、
// 逆転期間は範囲が空になり0件）。
function isDateInPeriod(dateString, period) {
  const date = String(dateString ?? "");
  if (!date) return false;
  const startDate = String(period?.startDate ?? "");
  const endDate = String(period?.endDate ?? "");
  if (startDate && date < startDate) return false;
  if (endDate && date > endDate) return false;
  return true;
}

// 不具合の対象判定（仕様 4-3 の4条件のいずれか）。
function isDefectTarget(defect, flightsById, aircraftId, period) {
  const startDate = String(period?.startDate ?? "");
  const endDate = String(period?.endDate ?? "");
  // 条件1：発生日が期間内。
  if (isDateInPeriod(defect.date, period)) return true;
  // 条件2：処置年月日が空でなく期間内。
  if (defect.actionDate && isDateInPeriod(defect.actionDate, period)) return true;
  // 条件3：未処置の持ち越し（処置年月日が空で、発生日が終了日以前。
  // 終了日が空欄なら上限なし）。
  if (!defect.actionDate && (!endDate || String(defect.date ?? "") <= endDate)) {
    return true;
  }
  // 条件4：紐づく飛行記録（この機体のもの）が存在し、その離陸日
  // （JST）が期間内。紐づく記録の状態は問わない。
  const linked = defect.flightRecordId ? flightsById.get(defect.flightRecordId) : null;
  if (linked && linked.aircraftId === aircraftId) {
    if (isDateInPeriod(getJstDateString(linked.takeoffAt), period)) return true;
  }
  return false;
}

// 1機体分の様式1データを、読み取り済みのレコードから組み立てる
// （collectForm1Data / collectBulkForm1Data の共通部）。
// 対象記録に保存値が欠けていれば { ok: false, reason: "totals-missing" }
// とするが、その場合も records / defects / headerSource /
// snapshotDiffers は組み立てて返す（修正ラウンド F-2：W-12・W-18 の
// 立ち表示の判定と、不具合のみ文書の生成判定を、保存値の欠落から
// 独立させるため）。
function buildForm1Collection(aircraft, allFlights, allDefects, period) {
  const countable = (allFlights ?? []).filter(isCountableCompletedFlight);
  const inPeriod = countable.filter(record =>
    isDateInPeriod(getJstDateString(record.takeoffAt), period)
  );
  const records = sortCompletedFlights(inPeriod);

  // 補完の後に呼ばれる前提で、それでも保存値が欠ける場合のガード
  // （黙って再計算値を出さない。計画 4-6）。
  const hasMissingTotal = records.some(record =>
    !Number.isFinite(record.totalFlightMinutesAtCompletion)
  );

  // 機体ヘッダの出典：対象記録のうち最新の記録のスナップショット。
  // スナップショットを持たない記録は出典・差異検知の対象から外し、
  // どれにも無ければ機体マスターにフォールバックする。
  const withSnapshots = records.filter(record =>
    record.aircraftSnapshot && typeof record.aircraftSnapshot === "object"
  );
  let headerSource = aircraft;
  let snapshotDiffers = false;
  if (withSnapshots.length > 0) {
    headerSource = withSnapshots[withSnapshots.length - 1].aircraftSnapshot;
    const signatures = new Set(withSnapshots.map(record => snapshotSignature(record.aircraftSnapshot)));
    snapshotDiffers = signatures.size >= 2;
  }

  // 逆転期間（開始日 > 終了日）は範囲が空：飛行記録は isDateInPeriod
  // で0件になるが、不具合の条件3（未処置の持ち越し）は開始日を見ない
  // ため、ここで明示的に0件にする（修正ラウンド F-1。Q2 の承認済みの
  // 扱い：逆転期間は対象0件として W-17 で止める）。
  const startDate = String(period?.startDate ?? "");
  const endDate = String(period?.endDate ?? "");
  const periodReversed = startDate !== "" && endDate !== "" && startDate > endDate;
  const flightsById = new Map((allFlights ?? []).map(record => [record.id, record]));
  const defects = periodReversed
    ? []
    : (allDefects ?? []).filter(defect =>
        isDefectTarget(defect, flightsById, aircraft.id, period)
      );
  defects.sort(compareMaintenancesAsc);

  if (hasMissingTotal) {
    return {
      ok: false, reason: "totals-missing",
      aircraft, records, defects, headerSource, snapshotDiffers
    };
  }
  return { ok: true, aircraft, records, defects, headerSource, snapshotDiffers };
}

// 1機体分の様式1データを集める。機体が無ければ
// { ok: false, reason: "not-found" }。
export async function collectForm1Data(db, aircraftId, period = {}) {
  const tx = db.transaction(["aircraft", "flightRecords", "defects"], "readonly");
  const aircraft = await requestResult(
    tx.objectStore("aircraft").get(aircraftId)
  );
  if (!aircraft) {
    return { ok: false, reason: "not-found" };
  }
  const allFlights = await requestResult(
    tx.objectStore("flightRecords").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  const allDefects = await requestResult(
    tx.objectStore("defects").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  await transactionDone(tx);
  return buildForm1Collection(aircraft, allFlights, allDefects, period);
}

// 一括出力用：全機体について同じ収集を行い、飛行記録が1件以上、
// または不具合が1件以上ある機体だけを groups に入れる。groups の
// 並びは機体画面と同じ名前順（様式3一括と同じ）。
// 保存値が欠けた記録が含まれる機体があれば totalsMissingAircraftId で
// その機体を伝える（呼び出し側は W-10 で止める）。
export async function collectBulkForm1Data(db, period = {}) {
  const tx = db.transaction(["aircraft", "flightRecords", "defects"], "readonly");
  const aircraftList = await requestResult(tx.objectStore("aircraft").getAll());
  const allFlights = await requestResult(tx.objectStore("flightRecords").getAll());
  const allDefects = await requestResult(tx.objectStore("defects").getAll());
  await transactionDone(tx);
  aircraftList.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "ja"));
  const flightsByAircraft = new Map();
  for (const record of allFlights) {
    const list = flightsByAircraft.get(record.aircraftId);
    if (list) list.push(record);
    else flightsByAircraft.set(record.aircraftId, [record]);
  }
  const defectsByAircraft = new Map();
  for (const record of allDefects) {
    const list = defectsByAircraft.get(record.aircraftId);
    if (list) list.push(record);
    else defectsByAircraft.set(record.aircraftId, [record]);
  }
  const groups = [];
  let totalFlights = 0;
  let totalDefects = 0;
  let totalsMissingAircraftId = "";
  for (const aircraft of aircraftList) {
    const collected = buildForm1Collection(
      aircraft,
      flightsByAircraft.get(aircraft.id) ?? [],
      defectsByAircraft.get(aircraft.id) ?? [],
      period
    );
    if (!collected.ok) {
      if (!totalsMissingAircraftId) totalsMissingAircraftId = aircraft.id;
      continue;
    }
    if (collected.records.length === 0 && collected.defects.length === 0) continue;
    groups.push({
      aircraft,
      headerSource: collected.headerSource,
      records: collected.records,
      defects: collected.defects,
      snapshotDiffers: collected.snapshotDiffers
    });
    totalFlights += collected.records.length;
    totalDefects += collected.defects.length;
  }
  return {
    groups,
    skippedCount: aircraftList.length - groups.length,
    totalFlights,
    totalDefects,
    totalsMissingAircraftId
  };
}

// ---------------------------------------------------------------------------
// 様式1 欠字検査
// ---------------------------------------------------------------------------

// 様式1の飛行記録の表の列名（仕様 4-3 の10列）。
const FORM1_COLUMN_LABELS = [
  "飛行年月日", "飛行の概要", "離陸場所", "離陸時刻", "着陸場所",
  "着陸時刻", "飛行時間", "総飛行時間", "操縦者", "安全に影響のあった事項"
];

// 飛行の概要の項目名見出し（仕様 4-3。欠字検査では「飛行の概要」の
// 欄として扱う）。
const FORM1_OVERVIEW_FIELDS = [
  { key: "purpose", label: "目的" },
  { key: "route", label: "経路" },
  { key: "waypoints", label: "経由地" },
  { key: "prohibitedAirspace", label: "飛行禁止空域" },
  { key: "flightMethod", label: "飛行の方法" },
  { key: "aircraftCondition", label: "飛行前後の機体の状態" },
  { key: "specialNotes", label: "特記事項" }
];

// 様式1の不具合の欄の列名（仕様 4-3 の5列）。
const FORM1_DEFECT_COLUMN_LABELS = ["発生年月日", "不具合事項", "処置年月日", "処置内容", "確認者"];

// 表の締め行の文字列（様式3と同じ文字列・体裁。永吉さん決定 2026-12-06）。
const FORM1_CLOSING_TEXT = "――― 以下余白 ―――";

// 起算行の案文言（工程16・変更2）。機体の初期総飛行時間がある場合に
// 飛行記録の表の先頭へ置く行の「飛行の概要」欄の文字列。実機確認で
// 本人が最終判断する前提の案であり、変更はこの1か所で済むようにする。
const FORM1_STARTING_POINT_TEXT = "総飛行時間の起算（記録開始時点）";

// 飛行の概要セルの文字列：「項目名：値」を改行区切りで並べ、空の項目は
// 見出しごと省く。保存値「該当なし」は表明としてそのまま出す（計画 論点I）。
function buildOverviewText(record) {
  const lines = [];
  for (const field of FORM1_OVERVIEW_FIELDS) {
    const value = String(record?.[field.key] ?? "");
    if (value.trim() === "") continue;
    lines.push(`${field.label}：${value}`);
  }
  return lines.join("\n");
}

// 操縦者セルの文字列：氏名。技能証明の交付がある場合（hasLicense が
// true で licenseNumber がある場合）のみ、番号を改行して併記する。
function buildPilotText(record) {
  const snapshot = record?.pilotSnapshot ?? {};
  const name = String(snapshot.name ?? "");
  if (snapshot.hasLicense && snapshot.licenseNumber) {
    return `${name}\n${snapshot.licenseNumber}`;
  }
  return name;
}

// 安全に影響のあった事項セルの文字列：「あり」の場合のみ、
// safetyDetails と aircraftCondition を出す（両方あれば改行で並べる）。
function buildSafetyText(record) {
  if (record?.safetyIssue !== "あり") return "";
  return [record.safetyDetails, record.aircraftCondition]
    .map(value => String(value ?? ""))
    .filter(value => value !== "")
    .join("\n");
}

// 様式1（単体は1要素の配列として渡す）全体の欠字を
// [{ recordLabel, fieldLabel, char, linkKind, recordId, aircraftId }] で返す。
// linkKind は "flight"（飛行記録側）／"defect"（不具合側）／
// "aircraft"（機体ヘッダ側）。重複排除キーは様式3と同じ
// recordLabel＋fieldLabel＋char＋recordId＋aircraftId。
export function checkGlyphsForForm1Groups(groups, safetyItems = []) {
  const entries = [];
  const seen = new Set();

  const scan = (text, entryRecordLabel, fieldLabel, linkKind, recordId, aircraftId) => {
    for (const char of findMissingGlyphs(text)) {
      const key = `${entryRecordLabel}|${fieldLabel}|${char}|${recordId ?? ""}|${aircraftId ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ recordLabel: entryRecordLabel, fieldLabel, char, linkKind, recordId, aircraftId });
    }
  };

  // 固定文字列（タイトル・列見出し・見出し・以下余白）は文書全体で
  // 一度だけ走査し、先頭の対象記録に帰属させる。飛行記録があれば
  // その先頭、不具合だけの場合は先頭の不具合に帰属させる。
  let fixedTarget = null;
  for (const group of groups ?? []) {
    if (group.records?.length > 0) {
      fixedTarget = {
        label: `飛行記録（${formatDateJP(getJstDateString(group.records[0].takeoffAt))}）`,
        linkKind: "flight",
        recordId: group.records[0].id,
        aircraftId: group.aircraft.id
      };
      break;
    }
    if (!fixedTarget && group.defects?.length > 0) {
      fixedTarget = {
        label: `不具合（${formatDateJP(group.defects[0].date)}）`,
        linkKind: "defect",
        recordId: group.defects[0].id,
        aircraftId: group.aircraft.id
      };
    }
  }
  if (fixedTarget) {
    const { label, linkKind, recordId, aircraftId } = fixedTarget;
    scan("飛行日誌（様式1）", label, "タイトル", linkKind, recordId, aircraftId);
    scan("様式1 飛行日誌", label, "タイトル", linkKind, recordId, aircraftId);
    for (const columnLabel of FORM1_COLUMN_LABELS) {
      scan(columnLabel, label, columnLabel, linkKind, recordId, aircraftId);
    }
    for (const field of FORM1_OVERVIEW_FIELDS) {
      scan(field.label, label, "飛行の概要", linkKind, recordId, aircraftId);
    }
    scan("不具合", label, "不具合", linkKind, recordId, aircraftId);
    for (const columnLabel of FORM1_DEFECT_COLUMN_LABELS) {
      scan(columnLabel, label, columnLabel, linkKind, recordId, aircraftId);
    }
    scan(FORM1_CLOSING_TEXT, label, "以下余白", linkKind, recordId, aircraftId);
    scan(FORM1_STARTING_POINT_TEXT, label, "飛行の概要", linkKind, recordId, aircraftId);
  }

  for (const group of groups ?? []) {
    const { aircraft, headerSource, records, defects } = group;
    const aircraftLabel = "機体";
    const header = headerSource ?? aircraft;
    // 機体ヘッダ（出典＝スナップショットまたはマスター。ラベルと値）
    for (const field of AIRCRAFT_HEADER_FIELDS) {
      scan(field.label, aircraftLabel, field.label, "aircraft", "", aircraft.id);
      scan(header[field.key], aircraftLabel, field.label, "aircraft", "", aircraft.id);
    }
    // 2ページ目以降のヘッダ・一括の繰り返し見出し行・ファイル名に使う表示名
    scan(resolveRegistrationLabel(header), aircraftLabel, "登録記号", "aircraft", "", aircraft.id);
    // 起算行の初期値（H:MM 表示文字列）。初期値がある機体だけが対象。
    const initialMinutes = Number(aircraft?.initialTotalFlightMinutes);
    if (Number.isFinite(initialMinutes) && initialMinutes > 0) {
      scan(formatFlightMinutesHMM(initialMinutes), aircraftLabel, "総飛行時間", "aircraft", "", aircraft.id);
    }

    for (const record of records ?? []) {
      const recordLabel = `飛行記録（${formatDateJP(getJstDateString(record.takeoffAt))}）`;
      scan(formatJstDateSlash(record.takeoffAt), recordLabel, "飛行年月日", "flight", record.id, aircraft.id);
      for (const field of FORM1_OVERVIEW_FIELDS) {
        scan(record[field.key], recordLabel, "飛行の概要", "flight", record.id, aircraft.id);
      }
      scan(record.takeoffLocation, recordLabel, "離陸場所", "flight", record.id, aircraft.id);
      scan(formatJstTime(record.takeoffAt), recordLabel, "離陸時刻", "flight", record.id, aircraft.id);
      scan(record.landingLocation, recordLabel, "着陸場所", "flight", record.id, aircraft.id);
      scan(formatJstLanding(record.takeoffAt, record.landingAt), recordLabel, "着陸時刻", "flight", record.id, aircraft.id);
      // 飛行時間・総飛行時間は表示文字列（H:MM）も走査対象に含める。
      scan(formatFlightMinutesHMM(getFlightMinutesForRecord(record)), recordLabel, "飛行時間", "flight", record.id, aircraft.id);
      scan(formatFlightMinutesHMM(record.totalFlightMinutesAtCompletion), recordLabel, "総飛行時間", "flight", record.id, aircraft.id);
      scan(record.pilotSnapshot?.name, recordLabel, "操縦者", "flight", record.id, aircraft.id);
      if (record.pilotSnapshot?.hasLicense) {
        scan(record.pilotSnapshot?.licenseNumber, recordLabel, "操縦者", "flight", record.id, aircraft.id);
      }
      scan(buildSafetyText(record), recordLabel, "安全に影響のあった事項", "flight", record.id, aircraft.id);
    }

    for (const defect of defects ?? []) {
      const recordLabel = `不具合（${formatDateJP(defect.date)}）`;
      scan(formatDateSlash(defect.date), recordLabel, "発生年月日", "defect", defect.id, aircraft.id);
      scan(defect.description, recordLabel, "不具合事項", "defect", defect.id, aircraft.id);
      scan(formatDateSlash(defect.actionDate), recordLabel, "処置年月日", "defect", defect.id, aircraft.id);
      scan(defect.actionDescription, recordLabel, "処置内容", "defect", defect.id, aircraft.id);
      scan(defect.confirmedBy, recordLabel, "確認者", "defect", defect.id, aircraft.id);
    }
  }

  for (const item of safetyItems ?? []) {
    const recordLabel = `日単位安全事項（${formatDateJP(item.date)}）`;
    const recordId = item.flightRecordIds?.[0] ?? "";
    scan("安全に影響した事項", recordLabel, "見出し", "flight", recordId, "");
    scan("日付", recordLabel, "日付", "flight", recordId, "");
    scan("内容", recordLabel, "内容", "flight", recordId, "");
    scan("対応", recordLabel, "対応", "flight", recordId, "");
    scan(item.content, recordLabel, "内容", "flight", recordId, "");
    scan(item.response, recordLabel, "対応", "flight", recordId, "");
  }

  return entries;
}

// ---------------------------------------------------------------------------
// 様式1 docDefinition（単体＋一括）
// ---------------------------------------------------------------------------

// 様式1の飛行記録の表の列幅。指示書の初期値（横向き前提）は、縦向き
// （本文幅 約527pt）では「飛行の概要」の "*" 列に pdfmake が確保する
// 最小幅（約100pt）と合わせると本文幅を超え、表がページ外へはみ出した。
// そのため固定列の合計を 426pt に収め、縦・横ともにはみ出しと
// 対象文字列（日付・時刻・総飛行時間）の折り返しが無いことを生成PDFで
// 確認した値に調整した（tests1/test-form1.mjs の列幅プローブ）。
const FORM1_WIDTHS = [46, "*", 60, 30, 60, 44, 46, 50, 44, 46];

// 様式1の不具合の表の列幅（指示書の初期値）。
const FORM1_DEFECT_WIDTHS = [56, "*", 56, 140, 72];

function buildForm1TitleNode(tx, pageBreakBefore) {
  const node = {
    text: tx("飛行日誌（様式1）"),
    fontSize: 14,
    bold: true,
    color: NAVY,
    margin: [0, 0, 0, 10]
  };
  if (pageBreakBefore) node.pageBreak = "before";
  return node;
}

// 飛行記録の表。groupLabel がある場合（一括）は、繰り返し見出しの
// 1行目に「様式1 飛行日誌｜{登録記号}」の束ね行を置く（headerRows: 2）。
// 末尾に締め行（空行＋「以下余白」の行）を付ける（様式3と同じ
// 文字列・体裁：全列を束ねる colSpan・中央寄せ・罫線は全辺あり）。
// initialTotalFlightMinutes が 0 より大きい場合は、見出しの直後に
// 起算行を置く（工程16・変更2）：総飛行時間の列に初期値（H:MM）、
// 飛行の概要の列に起算の文言を出し、他の列は空欄。期間指定で
// 先頭の記録が省かれても累計の起点が分かるよう常に出す。
function buildForm1FlightsTable(records, tx, groupLabel, initialTotalFlightMinutes) {
  const body = [];
  let headerRows = 1;
  if (groupLabel) {
    body.push([
      { text: tx(groupLabel), colSpan: 10, bold: true, fillColor: HEADER_FILL, fontSize: 9 },
      {}, {}, {}, {}, {}, {}, {}, {}, {}
    ]);
    headerRows = 2;
  }
  body.push(FORM1_COLUMN_LABELS.map(label => ({
    text: label, bold: true, fillColor: HEADER_FILL, fontSize: 8.5
  })));
  const initialValue = Number(initialTotalFlightMinutes);
  if (Number.isFinite(initialValue) && initialValue > 0) {
    body.push([
      { text: "", fontSize: 9 },
      { text: tx(FORM1_STARTING_POINT_TEXT), fontSize: 9 },
      { text: "", fontSize: 9 },
      { text: "", fontSize: 9 },
      { text: "", fontSize: 9 },
      { text: "", fontSize: 9 },
      { text: "", fontSize: 9 },
      { text: tx(formatFlightMinutesHMM(initialValue)), fontSize: 9 },
      { text: "", fontSize: 9 },
      { text: "", fontSize: 9 }
    ]);
  }
  for (const record of records) {
    body.push([
      { text: tx(formatJstDateSlash(record.takeoffAt)), fontSize: 9 },
      { text: tx(buildOverviewText(record)), fontSize: 9 },
      { text: tx(record.takeoffLocation), fontSize: 9 },
      { text: tx(formatJstTime(record.takeoffAt)), fontSize: 9 },
      { text: tx(record.landingLocation), fontSize: 9 },
      { text: tx(formatJstLanding(record.takeoffAt, record.landingAt)), fontSize: 9 },
      { text: tx(formatFlightMinutesHMM(getFlightMinutesForRecord(record))), fontSize: 9 },
      // 総飛行時間は保存値をそのまま表示する（再計算しない）。
      { text: tx(formatFlightMinutesHMM(record.totalFlightMinutesAtCompletion)), fontSize: 9 },
      { text: tx(buildPilotText(record)), fontSize: 9 },
      { text: tx(buildSafetyText(record)), fontSize: 9 }
    ]);
  }
  const emptyRow = FORM1_COLUMN_LABELS.map(() => ({ text: "", fontSize: 9 }));
  body.push(emptyRow);
  body.push([
    { text: tx(FORM1_CLOSING_TEXT), colSpan: 10, alignment: "center", fontSize: 9 },
    {}, {}, {}, {}, {}, {}, {}, {}, {}
  ]);
  return {
    table: {
      widths: FORM1_WIDTHS,
      headerRows,
      dontBreakRows: true,
      body
    },
    margin: [0, 0, 0, 6]
  };
}

// 不具合の表専用レイアウト：先頭行（見出し）の上辺（lineIndex 0）
// だけ罫線を引かない。それ以外は既定レイアウトのまま（layout は
// 既定に重ねて適用される）。見出し行は colSpan の罫線なしセルだが、
// headerRows の繰り返し描画では colSpan の埋めセル側に既定の罫線が
// 残り、見出しの上に短い罫線が出てしまうため（描画確認で検出）、
// レイアウト側でも上辺を抑止する。
const FORM1_DEFECT_TABLE_LAYOUT = {
  hLineWidth: i => (i === 0 ? 0 : 1)
};

// 不具合の欄（見出し＋5列の表）。不具合が0件なら見出しと列見出しだけを
// 出し中身は空にする（仕様 4-3）。締め行は付けない。
// groupLabel がある場合（一括）は、表に束ね行を付け、
// 表が複数ページにまたがっても機体の識別が繰り返されるようにする。
// 【F-7】見出し「不具合」は独立したテキストノードではなく、表の
// 繰り返し見出し行（headerRows）の先頭に置く。テキストノードの
// ままでは、見出しだけがページ末尾に残り表が次ページに送られる
// 割れ方があった（実測で再現）。行の並びは従来の見た目と同じ
// （見出し→［束ね行］→列見出し）とし、見出しの体裁も従来と同等
// （11pt・太字・#172B49・塗りなし・罫線なし）に保つ。pdfmake に
// keepWithNext 相当の指定はないため、表のヘッダーブロックごと
// 次ページへ送られる割れ方だけが残るが、見出しが単独で残ることは
// なく、ヘッダーは次ページにも繰り返される。
function buildForm1DefectsSection(defects, tx, groupLabel) {
  const body = [];
  let headerRows = 0;
  body.push([
    { text: tx("不具合"), colSpan: 5, fontSize: 11, bold: true, color: NAVY, border: [false, false, false, false] },
    {}, {}, {}, {}
  ]);
  headerRows += 1;
  if (groupLabel) {
    body.push([
      { text: tx(groupLabel), colSpan: 5, bold: true, fillColor: HEADER_FILL, fontSize: 9 },
      {}, {}, {}, {}
    ]);
    headerRows += 1;
  }
  body.push(FORM1_DEFECT_COLUMN_LABELS.map(label => ({
    text: label, bold: true, fillColor: HEADER_FILL, fontSize: 8.5
  })));
  headerRows += 1;
  for (const defect of defects ?? []) {
    body.push([
      { text: tx(formatDateSlash(defect.date)), fontSize: 9 },
      { text: tx(defect.description), fontSize: 9 },
      { text: tx(formatDateSlash(defect.actionDate)), fontSize: 9 },
      { text: tx(defect.actionDescription), fontSize: 9 },
      { text: tx(defect.confirmedBy), fontSize: 9 }
    ]);
  }
  return [
    {
      table: {
        widths: FORM1_DEFECT_WIDTHS,
        headerRows,
        dontBreakRows: true,
        body
      },
      layout: FORM1_DEFECT_TABLE_LAYOUT,
      margin: [0, 0, 0, 6]
    }
  ];
}


function buildForm1DailySafetySection(safetyItems, tx) {
  if (!Array.isArray(safetyItems) || safetyItems.length === 0) return [];
  const body = [
    [{
      text: tx("安全に影響した事項"),
      colSpan: 3,
      fontSize: 11,
      bold: true,
      color: NAVY,
      border: [false, false, false, false],
      margin: [0, 4, 0, 4]
    }, {}, {}],
    ["日付", "内容", "対応"].map(label => ({
      text: tx(label), bold: true, fillColor: HEADER_FILL, fontSize: 8.5
    }))
  ];
  for (const item of safetyItems) {
    body.push([
      { text: tx(formatDateSlash(item.date)), fontSize: 9 },
      { text: tx(item.content), fontSize: 9 },
      { text: tx(item.response), fontSize: 9 }
    ]);
  }
  return [{
    table: { widths: [58, "*", "*"], headerRows: 2, dontBreakRows: true, body },
    margin: [0, 0, 0, 8]
  }];
}

export function buildForm1DocDefinition(data, options = {}) {
  const { aircraft, records, defects, headerSource, safetyItems = [] } = data;
  const orientation = resolveOrientation(options);
  const tx = createTextReplacer(options.replacedChars);
  const generatedAtText = resolveGeneratedAtText(options);
  const header = headerSource ?? aircraft;
  const registrationLabel = resolveRegistrationLabel(header);

  const content = [
    buildForm1TitleNode(tx, false),
    buildAircraftHeaderTable(header, tx)
  ];
  // 飛行記録の表は、飛行記録が1件以上ある場合のみ出す（0件・不具合
  // のみの場合は不具合の欄だけの文書になる。仕様 決定事項7）。
  if ((records ?? []).length > 0) {
    content.push(buildForm1FlightsTable(records, tx, null, aircraft?.initialTotalFlightMinutes));
  }
  content.push(...buildForm1DefectsSection(defects, tx, null));
  content.push(...buildForm1DailySafetySection(safetyItems, tx));

  return {
    pageSize: "A4",
    pageOrientation: orientation,
    pageMargins: PDF_PAGE_MARGINS,
    defaultStyle: PDF_DEFAULT_STYLE,
    header: buildRunningHeader("様式1 飛行日誌", registrationLabel, tx),
    footer: buildFooter(generatedAtText),
    content
  };
}

// 一括（方式(c)：全機体分を1つの docDefinition にまとめる）。
// ページ余白の header は使わない（null）。機体の識別は各機体の表の
// 繰り返し見出し行（束ね行）で担う。フッタのページ番号は通しになる。
export function buildBulkForm1DocDefinition(groups, options = {}) {
  const orientation = resolveOrientation(options);
  const tx = createTextReplacer(options.replacedChars);
  const generatedAtText = resolveGeneratedAtText(options);

  const content = [];
  (groups ?? []).forEach((group, index) => {
    const header = group.headerSource ?? group.aircraft;
    const registrationLabel = resolveRegistrationLabel(header);
    const groupLabel = `様式1 飛行日誌｜${registrationLabel}`;
    content.push(buildForm1TitleNode(tx, index > 0));
    content.push(buildAircraftHeaderTable(header, tx));
    if ((group.records ?? []).length > 0) {
      content.push(buildForm1FlightsTable(group.records, tx, groupLabel, group.aircraft?.initialTotalFlightMinutes));
    }
    content.push(...buildForm1DefectsSection(group.defects, tx, groupLabel));
  });
  content.push(...buildForm1DailySafetySection(options.safetyItems ?? [], tx));

  return {
    pageSize: "A4",
    pageOrientation: orientation,
    pageMargins: PDF_PAGE_MARGINS,
    defaultStyle: PDF_DEFAULT_STYLE,
    header: () => null,
    footer: buildFooter(generatedAtText),
    content
  };
}
