// 様式PDF出力の共通基盤（DOMなしのコアモジュール）。
// 工程15 様式PDF仕様 v1.0（12044）＋追補に基づく。第1弾は様式2のみ。
// 記録データへの書き込みは一切しない（読み取り専用）。
import { requestResult } from "./db.js";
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
// ---------------------------------------------------------------------------
// 様式2 docDefinition
// ---------------------------------------------------------------------------

export function buildForm2DocDefinition(data, options = {}) {
  const { inspection, aircraft } = data;
  const orientation = options.orientation === "landscape" ? "landscape" : "portrait";
  const replaced = new Set(options.replacedChars ?? []);
  const generatedAt = options.generatedAt instanceof Date ? options.generatedAt : new Date();
  const generatedAtText = formatGeneratedAt(generatedAt);
  const registrationLabel = resolveRegistrationLabel(aircraft);

  // 置換対象の文字を〓に置き換えた文字列を返す。
  const tx = value => {
    const text = String(value ?? "");
    if (replaced.size === 0) return text;
    let out = "";
    for (const char of text) {
      out += replaced.has(char) ? REPLACEMENT_CHAR : char;
    }
    return out;
  };

  const labelCell = text => ({
    text: tx(text),
    fillColor: HEADER_FILL,
    bold: true,
    fontSize: 9
  });
  const valueCell = text => ({ text: tx(text), fontSize: 9 });

  // 機体ヘッダ（4列×4行）
  const headerBody = [];
  for (let i = 0; i < AIRCRAFT_HEADER_FIELDS.length; i += 2) {
    const first = AIRCRAFT_HEADER_FIELDS[i];
    const second = AIRCRAFT_HEADER_FIELDS[i + 1];
    headerBody.push([
      labelCell(first.label),
      valueCell(aircraft[first.key]),
      labelCell(second.label),
      valueCell(aircraft[second.key])
    ]);
  }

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
    pageMargins: [34, 44, 34, 40],
    defaultStyle: {
      font: PDF_FONT_FAMILY,
      fontSize: 9.5,
      lineHeight: 1.35,
      color: "#202a38"
    },
    header: currentPage => {
      if (currentPage <= 1) return null;
      return {
        text: tx(`様式2 日常点検記録｜${registrationLabel}`),
        fontSize: 8,
        color: MUTED,
        margin: [34, 20, 34, 0]
      };
    },
    footer: (currentPage, pageCount) => ({
      columns: [
        { text: `${currentPage} / ${pageCount}`, fontSize: 8, color: MUTED },
        { text: generatedAtText, fontSize: 8, color: MUTED, alignment: "right" }
      ],
      margin: [34, 12, 34, 0]
    }),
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
      {
        table: {
          widths: [76, "*", 76, "*"],
          body: headerBody
        },
        margin: [0, 0, 0, 10]
      },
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
