// 様式PDF出力の共通基盤（DOMなしのコアモジュール）。
// 工程15 様式PDF仕様 v1.0（12044）＋追補に基づく。第1弾は様式2、
// 第2弾で様式3（単体＋一括）を追加した。
// 記録データへの書き込みは一切しない（読み取り専用）。
import { requestResult, transactionDone } from "./db.js";
import { findMissingGlyphs } from "./pdf-glyphs.js";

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
  { key: "item9", name: "バッテリー・燃料", focus: "バッテリーの充電状況、残燃料表示機能の健全性" }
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
          // 項目名（最長「バッテリー・燃料」）と結果（「該当なし」）が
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
