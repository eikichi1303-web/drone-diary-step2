import { openStep2Database, requestResult, transactionDone } from "./db.js";
import {
  collectForm2Data,
  buildForm2DocDefinition,
  checkGlyphsForForm2,
  buildPdfFileName,
  resolveRegistrationLabel,
  generatePdfFile
} from "./pdf-core.js";

// ======================================================================
// 画面文言（工程15 様式PDF出力 第1弾の文言案。wordings-form2.md 参照。
// 本人承認前の仮置き。承認時に差し替えやすいよう、ここに集約する。
// これ以外の新しい画面文言は足さない。）
// ======================================================================
const TEXT = {
  // W-07 生成ボタン（pdf.html 側の初期表示と一致させる）
  generate: "PDFを作成する",
  // W-08 生成中の表示
  generating: "PDFを作成しています…",
  // W-09 共有ボタン（pdf.html 側の初期表示と一致させる）
  share: "共有する",
  // W-10 生成失敗の知らせ
  generateFailed: "PDFを作成できませんでした。時間をおいてもう一度お試しください。",
  // 生成成功の知らせ（2026-12-05 実機確認での本人の指示で追加。緑帯で出す）
  generated: "生成しました。共有ボタンから保存してください。",
  // W-13 欠字の提示（見出し）
  glyphHeading: "次の文字は、PDFで使うフォントに含まれていません。",
  // W-14 欠字の対象表示の型
  glyphLine: (recordLabel, fieldLabel, char) => `${recordLabel}の${fieldLabel}：「${char}」`,
  // W-15 置換出力の確認文とボタン
  glyphReplaceConfirm: "この文字を〓に置き換えて出力します。よろしいですか？",
  glyphReplaceButton: "置き換えて出力する",
  // ---- 以下は wordings-form2.md の未決事項に対する仮置き（承認時に差し替え） ----
  // Q1: 用紙の向きのラベルと選択肢
  orientationLabel: "用紙の向き",
  orientationPortrait: "縦",
  orientationLandscape: "横",
  // Q2: 対象の点検記録（または機体）が見つからない場合の知らせ
  notFound: "対象の記録が見つかりませんでした。",
  // 未決事項には無いが欠字導線に必要なリンク文言（仮置き）
  glyphEditLink: "編集画面を開く"
  // Q3: ダウンロード経路での完了の知らせは出さない（文言なし）ことにした。
};

// 出力条件の記憶（仕様 6-2）。単体用キーのみ読み書きする。
// 一括用キー derStep2.pdfCond.bulk.v1 は次弾で使うため、今回は使わない。
const PDF_COND_KEY_SINGLE = "derStep2.pdfCond.single.v1";

const elements = {
  dbStatus: document.getElementById("dbStatus"),
  fixedTarget: document.getElementById("pdfFixedTarget"),
  fixedAircraft: document.getElementById("pdfFixedAircraft"),
  fixedInspection: document.getElementById("pdfFixedInspection"),
  conditions: document.getElementById("pdfConditions"),
  aircraftSelect: document.getElementById("pdfAircraftSelect"),
  formSelect: document.getElementById("pdfFormSelect"),
  inspectionSelect: document.getElementById("pdfInspectionSelect"),
  startDate: document.getElementById("pdfStartDate"),
  endDate: document.getElementById("pdfEndDate"),
  orientationLabel: document.getElementById("pdfOrientationLabel"),
  orientationSelect: document.getElementById("pdfOrientationSelect"),
  generateButton: document.getElementById("pdfGenerateButton"),
  shareButton: document.getElementById("pdfShareButton"),
  message: document.getElementById("pdfMessage"),
  glyphPanel: document.getElementById("pdfGlyphPanel"),
  glyphHeading: document.getElementById("pdfGlyphHeading"),
  glyphList: document.getElementById("pdfGlyphList"),
  glyphConfirm: document.getElementById("pdfGlyphConfirm"),
  replaceButton: document.getElementById("pdfReplaceButton")
};

let db = null;
let fixedMode = false;
let fixedInspectionId = "";
let generating = false;
let currentFile = null;
let pendingMissing = null;
// 生成の世代トークン。条件が変わるたびに進み、生成中に条件が変わっていたら
// 完了したファイルを破棄して画面の条件と食い違うPDFを残さない。
let generationToken = 0;

function setMessage(text, type = "") {
  elements.message.textContent = text;
  elements.message.classList.remove("is-error", "is-success");
  if (text && type === "error") {
    elements.message.classList.add("is-error");
  } else if (text && type === "success") {
    elements.message.classList.add("is-success");
  }
}

function currentInspectionId() {
  if (fixedMode) return fixedInspectionId;
  return elements.inspectionSelect.value || "";
}

function currentOrientation() {
  return elements.orientationSelect.value === "landscape" ? "landscape" : "portrait";
}

function updateGenerateButton() {
  elements.generateButton.disabled = generating || !currentInspectionId();
  elements.generateButton.textContent = generating ? TEXT.generating : TEXT.generate;
}

// 条件が変わったら、保持している File は破棄し、共有ボタンを隠し、
// 生成成功などの知らせも消す（古い知らせを残さない）。
function invalidateFile() {
  generationToken++;
  currentFile = null;
  pendingMissing = null;
  elements.shareButton.hidden = true;
  elements.glyphPanel.hidden = true;
  setMessage("");
}

// 生成中は条件コントロールを無効化し、出来上がるPDFが画面の条件と
// 常に一致するようにする。
function setConditionsDisabled(disabled) {
  elements.aircraftSelect.disabled = disabled;
  elements.formSelect.disabled = disabled;
  elements.inspectionSelect.disabled = disabled;
  elements.orientationSelect.disabled = disabled;
  elements.replaceButton.disabled = disabled;
}

function readSavedConditions() {
  try {
    const raw = localStorage.getItem(PDF_COND_KEY_SINGLE);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return saved && typeof saved === "object" ? saved : null;
  } catch {
    // 記憶が読めなくても初期値で続ける。
    return null;
  }
}

// 保存済みの向きと様式を画面へ復元する（機体は選択肢を用意してから復元する）。
function applySavedConditions(saved) {
  if (!saved) return;
  if (saved.orientation === "portrait" || saved.orientation === "landscape") {
    elements.orientationSelect.value = saved.orientation;
  }
  if (saved.form === "2") {
    elements.formSelect.value = "2";
  }
}

function saveConditions() {
  try {
    const previous = readSavedConditions();
    const value = {
      // 固定モードでは機体の選択肢が無いため、保存済みの機体は保持する。
      aircraftId: fixedMode
        ? (previous?.aircraftId ?? "")
        : (elements.aircraftSelect.value || ""),
      form: "2",
      startDate: elements.startDate.value || "",
      endDate: elements.endDate.value || "",
      orientation: currentOrientation()
    };
    localStorage.setItem(PDF_COND_KEY_SINGLE, JSON.stringify(value));
  } catch {
    // 記憶できなくても出力は続ける。
  }
}

// 点検記録の並び順（機体画面の一覧と同じ：実施年月日の新しい順）。
function compareInspections(a, b) {
  const dateCmp = String(b.date ?? "").localeCompare(String(a.date ?? ""));
  if (dateCmp !== 0) return dateCmp;
  const aMs = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
  const bMs = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) return bMs - aMs;
  if (aValid !== bValid) return bValid ? 1 : -1;
  return String(b.id ?? "").localeCompare(String(a.id ?? ""));
}

async function loadAircraftOptions() {
  const tx = db.transaction(["aircraft"], "readonly");
  const aircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  aircraft.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "ja"));
  elements.aircraftSelect.replaceChildren();
  for (const record of aircraft) {
    const option = document.createElement("option");
    option.value = record.id;
    option.textContent = record.name || record.registrationMark || "";
    elements.aircraftSelect.append(option);
  }
}

// 選択モードで対象が0件のときは、ボタンを無言で無効化するのではなく
// 知らせて止める（仕様の「対象が無い場合は知らせて止める」）。
// 専用文言は未決のため、当面は見つからない場合の文言（TEXT.notFound）を使う。
function updateZeroTargetNotice() {
  if (fixedMode) return;
  const hasTarget =
    Boolean(elements.aircraftSelect.value) &&
    elements.inspectionSelect.options.length > 0;
  if (!hasTarget) {
    setMessage(TEXT.notFound, "error");
  } else if (elements.message.textContent === TEXT.notFound) {
    setMessage("");
  }
}

async function loadInspectionOptions() {
  const aircraftId = elements.aircraftSelect.value || "";
  elements.inspectionSelect.replaceChildren();
  if (!aircraftId) {
    updateGenerateButton();
    updateZeroTargetNotice();
    return;
  }
  const tx = db.transaction(["inspections"], "readonly");
  const inspections = await requestResult(
    tx.objectStore("inspections").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  await transactionDone(tx);
  inspections.sort(compareInspections);
  for (const record of inspections) {
    const option = document.createElement("option");
    option.value = record.id;
    // 機体画面の日常点検一覧と同じ表記（実施年月日｜実施者名）。
    option.textContent = `${record.date || ""}｜${record.inspectorName || ""}`;
    elements.inspectionSelect.append(option);
  }
  updateGenerateButton();
  updateZeroTargetNotice();
}

function renderGlyphPanel(missing, data) {
  elements.glyphHeading.textContent = TEXT.glyphHeading;
  elements.glyphList.replaceChildren();
  for (const entry of missing) {
    const line = document.createElement("p");
    line.textContent = TEXT.glyphLine(entry.recordLabel, entry.fieldLabel, entry.char) + "　";
    const link = document.createElement("a");
    link.textContent = TEXT.glyphEditLink;
    if (entry.linkKind === "aircraft") {
      link.href = `./index.html?editAircraft=${encodeURIComponent(data.aircraft.id)}`;
    } else {
      link.href = `./index.html?editInspection=${encodeURIComponent(data.inspection.id)}`;
    }
    line.append(link);
    elements.glyphList.append(line);
  }
  elements.glyphConfirm.textContent = TEXT.glyphReplaceConfirm;
  elements.replaceButton.textContent = TEXT.glyphReplaceButton;
  elements.glyphPanel.hidden = false;
  elements.glyphPanel.scrollIntoView?.({ block: "start" });
}

async function runGeneration(replacedChars) {
  const inspectionId = currentInspectionId();
  if (!inspectionId || generating) return;

  generating = true;
  const token = ++generationToken;
  setConditionsDisabled(true);
  updateGenerateButton();
  setMessage("");
  elements.shareButton.hidden = true;
  if (!replacedChars) {
    elements.glyphPanel.hidden = true;
  }

  try {
    const data = await collectForm2Data(db, inspectionId);
    if (!data.ok) {
      setMessage(TEXT.notFound, "error");
      return;
    }

    if (!replacedChars) {
      const missing = checkGlyphsForForm2(data);
      if (missing.length > 0) {
        pendingMissing = missing;
        renderGlyphPanel(missing, data);
        return;
      }
    }

    const docDefinition = buildForm2DocDefinition(data, {
      orientation: currentOrientation(),
      replacedChars: replacedChars ?? [],
      generatedAt: new Date()
    });
    const fileName = buildPdfFileName({
      registrationLabel: resolveRegistrationLabel(data.aircraft),
      formName: "様式2",
      target: data.inspection.date
    });
    const file = await generatePdfFile(docDefinition, fileName);
    if (token !== generationToken) {
      // 生成中に条件が変わっていたら、このファイルは画面の条件と
      // 食い違うため破棄する（共有ボタンも出さない）。
      return;
    }
    currentFile = file;
    // 出力条件の記憶（仕様 6-2）は生成成功時に全条件を保存する。
    saveConditions();
    elements.shareButton.hidden = false;
    // 生成できたことを緑帯で知らせる（共有ボタンの出現だけでは
    // 気づかれず、作成ボタンが繰り返し押されてしまうため）。
    setMessage(TEXT.generated, "success");
  } catch (error) {
    console.error(error);
    currentFile = null;
    setMessage(TEXT.generateFailed, "error");
  } finally {
    generating = false;
    setConditionsDisabled(false);
    updateGenerateButton();
  }
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  // Q3: ダウンロード経路での完了の知らせは出さない。
}

function handleShareError(error, file) {
  if (!error) return;
  if (error.name === "AbortError") return; // キャンセル時は何もしない（再タップ可）。
  if (error.name === "InvalidStateError") return; // 二重タップ等は無視する。
  // NotAllowedError を含め、それ以外の共有エラーはダウンロードへ落とす。
  console.error(error);
  downloadFile(file);
}

// 共有ボタン押下では、そのタップの同期処理の中で navigator.share を呼ぶ。
function handleShare() {
  if (!currentFile) return;
  const file = currentFile;

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    let promise;
    try {
      promise = navigator.share({ files: [file] });
    } catch (error) {
      handleShareError(error, file);
      return;
    }
    Promise.resolve(promise).catch(error => handleShareError(error, file));
  } else {
    downloadFile(file);
  }
}

async function init() {
  elements.orientationLabel.textContent = TEXT.orientationLabel;
  const orientationOptions = elements.orientationSelect.options;
  orientationOptions[0].textContent = TEXT.orientationPortrait;
  orientationOptions[1].textContent = TEXT.orientationLandscape;
  const savedConditions = readSavedConditions();
  applySavedConditions(savedConditions);

  elements.generateButton.addEventListener("click", () => runGeneration(null));
  elements.replaceButton.addEventListener("click", () => {
    if (!pendingMissing) return;
    const chars = [...new Set(pendingMissing.map(entry => entry.char))];
    elements.glyphPanel.hidden = true;
    runGeneration(chars);
  });
  elements.shareButton.addEventListener("click", handleShare);
  elements.aircraftSelect.addEventListener("change", async () => {
    invalidateFile();
    await loadInspectionOptions();
  });
  elements.inspectionSelect.addEventListener("change", () => {
    invalidateFile();
    updateGenerateButton();
  });
  elements.orientationSelect.addEventListener("change", () => {
    invalidateFile();
    saveConditions();
  });

  try {
    db = await openStep2Database();
    elements.dbStatus.textContent = `STEP2データベース準備完了｜${db.name}｜DBバージョン ${db.version}`;
  } catch (error) {
    elements.dbStatus.textContent = error.message || "データベースを開けませんでした。";
    return;
  }

  const params = new URLSearchParams(location.search);
  const queryInspectionId = params.get("inspection") || "";
  const queryForm = params.get("form") || "";

  if (queryForm === "2" && queryInspectionId) {
    // 対象の点検記録を固定表示にする（セレクト類は出さない）。
    fixedMode = true;
    fixedInspectionId = queryInspectionId;
    elements.conditions.hidden = true;
    const data = await collectForm2Data(db, queryInspectionId);
    if (data.ok) {
      elements.fixedAircraft.textContent =
        `${data.aircraft.name || ""}（${resolveRegistrationLabel(data.aircraft)}）`;
      elements.fixedInspection.textContent =
        `${data.inspection.date || ""}｜${data.inspection.inspectorName || ""}`;
      elements.fixedTarget.hidden = false;
    } else {
      setMessage(TEXT.notFound, "error");
    }
    updateGenerateButton();
    return;
  }

  await loadAircraftOptions();
  // 保存済みの機体がまだ存在すれば復元する（削除済みなら黙って初期選択のまま）。
  if (savedConditions?.aircraftId) {
    const exists = [...elements.aircraftSelect.options]
      .some(option => option.value === savedConditions.aircraftId);
    if (exists) {
      elements.aircraftSelect.value = savedConditions.aircraftId;
    }
  }
  await loadInspectionOptions();
}

init();
