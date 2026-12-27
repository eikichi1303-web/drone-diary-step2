import { openStep2Database, requestResult, transactionDone } from "./db.js";
import {
  collectForm2Data,
  buildForm2DocDefinition,
  checkGlyphsForForm2,
  collectForm3Data,
  collectBulkForm3Data,
  buildForm3DocDefinition,
  buildBulkForm3DocDefinition,
  checkGlyphsForForm3Groups,
  backfillSavedTotals,
  collectForm1Data,
  collectBulkForm1Data,
  buildForm1DocDefinition,
  buildBulkForm1DocDefinition,
  checkGlyphsForForm1Groups,
  getJstDateString,
  buildPeriodTarget,
  buildPdfFileName,
  resolveRegistrationLabel,
  generatePdfFile
} from "./pdf-core.js";
import { initLicense, getLicenseState } from "./license.js";

// ======================================================================
// 画面文言（工程15 様式PDF出力の文言。wordings-form2.md /
// wordings-form3.md（いずれも 2026-12-05 本人承認）と
// wordings-form1.md（2026-12-06 本人承認）の承認済み文言を使う。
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
  // 工程17・修正ラウンド：dbStatus の完了行（開発情報を含まない形）
  dbReady: "データベース準備完了",
  // W-13 欠字の提示（見出し）
  glyphHeading: "次の文字は、PDFで使うフォントに含まれていません。",
  // W-14 欠字の対象表示の型
  glyphLine: (recordLabel, fieldLabel, char) => `${recordLabel}の${fieldLabel}：「${char}」`,
  // W-15 置換出力の確認文とボタン
  glyphReplaceConfirm: "この文字を〓に置き換えて出力します。よろしいですか？",
  glyphReplaceButton: "置き換えて出力する",
  // 用紙の向きのラベルと選択肢（wordings-form2.md Q1、承認済み）
  orientationLabel: "用紙の向き",
  orientationPortrait: "縦",
  orientationLandscape: "横",
  // 対象の記録（または機体）が見つからない場合の知らせ
  // （wordings-form2.md Q2、承認済み）
  notFound: "対象の記録が見つかりませんでした。",
  // 欠字導線のリンク文言（承認済み）
  glyphEditLink: "編集画面を開く",
  // W-06 一括用の機体選択肢（wordings-form3.md、承認済み）
  allAircraft: "全機体",
  // W-11 一括出力が止まる知らせ（ライセンス未購入・無効のとき）
  bulkLicenseRequired: "全機体の一括出力は、ライセンスキーの有効化が必要です。",
  // ライセンス確認中の知らせ（判断事項 (a) 分ける、承認済み）
  licenseChecking: "ライセンスを確認中です。確認が終わってからお試しください。",
  // W-16 一括で対象0件の機体を省く知らせ
  bulkSkipsEmpty: "対象期間に記録がない機体は、一括出力に含まれません。",
  // W-17 対象0件で生成を止める知らせ（様式3単体／一括）
  form3Zero: "対象期間に記録がありません。",
  // W-17 対象0件で生成を止める知らせ（様式1単体／一括。様式3と同じ文字列）
  form1Zero: "対象期間に記録がありません。",
  // W-12 様式1で期間内に機体情報（スナップショット）の変更があった
  // ときの知らせ（生成は止めない、生成前の立ち表示。wordings-form1.md）
  snapshotChanged: "期間内に機体情報の変更がありました。最新の機体情報で出力します。",
  // W-18 様式1で飛行記録が無く不具合だけを出す場合の知らせ
  // （生成は止めない、生成前の立ち表示。wordings-form1.md）
  defectsOnly: "飛行記録がないため、不具合の欄のみを出力します。"
  // ダウンロード経路での完了の知らせは出さない（文言なし）。
};

// 工程17 仕上げラウンド1の追加文言（いずれも下書き定数。
// 実機確認で本人が最終判断する前提で、変更はこの定数で済ませる）。
// 2機目以降の機体の単体出力を止める知らせ（工程17・B）。
const PDF_PAID_AIRCRAFT_TEXT = "この機体の様式PDF出力は、有料ライセンスの対象です。1機目の機体は無料で出力できます。";
// PDF画面のヘルプ文（工程17・C-3、Q7）。
const PDF_HEADER_MASTER_NOTE_TEXT = "様式2・3の冒頭の機体情報は、出力時点の機体情報で印刷されます。";
// PDF画面のヘルプ文（工程17・C-4、Q3）。
const PDF_CLOSING_NOTE_TEXT = "様式3の出力では、末尾に「――― 以下余白 ―――」の行を入れて、後からの追記と区別できるようにしています。";

// 出力条件の記憶（仕様 6-2）。単体用と一括用でキーを分ける。
const PDF_COND_KEY_SINGLE = "derStep2.pdfCond.single.v1";
const PDF_COND_KEY_BULK = "derStep2.pdfCond.bulk.v1";

// 機体セレクトの一括用選択肢の値（機体IDとは衝突しない番兵値）。
const BULK_AIRCRAFT_VALUE = "__all__";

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
  licenseLinkWrap: document.getElementById("pdfLicenseLinkWrap"),
  headerMasterNote: document.getElementById("pdfHeaderMasterNote"),
  closingNote: document.getElementById("pdfClosingNote"),
  glyphPanel: document.getElementById("pdfGlyphPanel"),
  glyphHeading: document.getElementById("pdfGlyphHeading"),
  glyphList: document.getElementById("pdfGlyphList"),
  glyphConfirm: document.getElementById("pdfGlyphConfirm"),
  replaceButton: document.getElementById("pdfReplaceButton")
};

const form1SafetyIdsByFile = new WeakMap();

let db = null;
let fixedMode = false;
let fixedInspectionId = "";
let generating = false;
let currentFile = null;
let pendingMissing = null;
// 欠字エントリに ID が無い場合（様式2）の編集導線の受け先。
let pendingGlyphFallback = { recordId: "", aircraftId: "" };
// 生成の世代トークン。条件が変わるたびに進み、生成中に条件が変わっていたら
// 完了したファイルを破棄して画面の条件と食い違うPDFを残さない。
let generationToken = 0;
// 点検記録の選択肢読み込みの世代トークン（持ち越し修正2）。
let inspectionLoadToken = 0;
// 一括の W-16 件数確認の世代トークン（持ち越し修正2）。
let bulkNoticeToken = 0;
// 様式1単体の W-12・W-18 立ち表示確認の世代トークン。
let form1NoticeToken = 0;
// ライセンス確認（初期化時に一度だけ始める）。
let licensePromise = null;

function setMessage(text, type = "") {
  elements.message.textContent = text;
  elements.message.classList.remove("is-error", "is-success");
  if (text && type === "error") {
    elements.message.classList.add("is-error");
  } else if (text && type === "success") {
    elements.message.classList.add("is-success");
  }
  // ライセンスページへの導線は、2機目以降の機体の知らせのときだけ出す。
  if (elements.licenseLinkWrap) {
    elements.licenseLinkWrap.hidden = text !== PDF_PAID_AIRCRAFT_TEXT;
  }
}

function currentForm() {
  return elements.formSelect.value || "2";
}

function currentInspectionId() {
  if (fixedMode) return fixedInspectionId;
  return elements.inspectionSelect.value || "";
}

function currentOrientation() {
  // 【F-8】様式1は横向き固定（利用者決定 2026-12-06）。保存済み条件に
  // 縦が残っていても、様式1が選ばれている間は横で生成する。
  if (currentForm() === "1") return "landscape";
  return elements.orientationSelect.value === "landscape" ? "landscape" : "portrait";
}

// 【F-8】様式1が選ばれている間は向きセレクトを横に固定して無効化する。
// 様式2・3では（生成中でない限り）有効に戻す。
function syncOrientationLock() {
  if (currentForm() === "1") {
    elements.orientationSelect.value = "landscape";
    elements.orientationSelect.disabled = true;
  } else {
    elements.orientationSelect.disabled = generating;
  }
}

function currentPeriod() {
  return {
    startDate: elements.startDate.value || "",
    endDate: elements.endDate.value || ""
  };
}

// 一括（全機体）が選ばれているか。様式1・3のときだけ成立する。
function isBulkSelected() {
  return !fixedMode && (currentForm() === "3" || currentForm() === "1") &&
    elements.aircraftSelect.value === BULK_AIRCRAFT_VALUE;
}

function updateGenerateButton() {
  let ready;
  if (fixedMode) {
    ready = Boolean(fixedInspectionId);
  } else if (currentForm() === "3" || currentForm() === "1") {
    // 様式1・3単体・一括とも、機体（または全機体）が選ばれていれば押せる。
    // 記録0件の知らせは生成時に出す。
    ready = Boolean(elements.aircraftSelect.value);
  } else {
    ready = Boolean(currentInspectionId());
  }
  elements.generateButton.disabled = generating || !ready;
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
// 常に一致するようにする。期間入力は様式2では常時無効。
function setConditionsDisabled(disabled) {
  elements.aircraftSelect.disabled = disabled;
  elements.formSelect.disabled = disabled;
  elements.inspectionSelect.disabled = disabled;
  elements.startDate.disabled = disabled || currentForm() === "2";
  elements.endDate.disabled = disabled || currentForm() === "2";
  // 【F-8】様式1の間は生成が終わっても向きは無効のままにする。
  elements.orientationSelect.disabled = disabled || currentForm() === "1";
  elements.replaceButton.disabled = disabled;
}

// ---------------------------------------------------------------------------
// 出力条件の記憶（仕様 6-2）
// ---------------------------------------------------------------------------

function readSavedConditions(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return saved && typeof saved === "object" ? saved : null;
  } catch {
    // 記憶が読めなくても初期値で続ける。
    return null;
  }
}

function isValidOrientation(value) {
  return value === "portrait" || value === "landscape";
}

// 様式ごとのデフォルトの向き（様式2・3は縦。様式1は横）。
function defaultOrientation(form) {
  return form === "1" ? "landscape" : "portrait";
}

function saveConditions() {
  try {
    if (isBulkSelected()) {
      // 一括の条件は単体と別キーで覚える（aircraftId は持たない）。
      const value = {
        form: currentForm(),
        startDate: elements.startDate.value || "",
        endDate: elements.endDate.value || "",
        orientation: currentOrientation()
      };
      localStorage.setItem(PDF_COND_KEY_BULK, JSON.stringify(value));
      return;
    }
    const previous = readSavedConditions(PDF_COND_KEY_SINGLE);
    const value = {
      // 固定モードでは機体の選択肢が無いため、保存済みの機体は保持する。
      aircraftId: fixedMode
        ? (previous?.aircraftId ?? "")
        : (elements.aircraftSelect.value || ""),
      form: currentForm(),
      startDate: elements.startDate.value || "",
      endDate: elements.endDate.value || "",
      orientation: currentOrientation()
    };
    localStorage.setItem(PDF_COND_KEY_SINGLE, JSON.stringify(value));
  } catch {
    // 記憶できなくても出力は続ける。
  }
}

// ---------------------------------------------------------------------------
// ライセンス確認（一括出力と単体出力のゲート判定用）
// ---------------------------------------------------------------------------

// 初期化時に一度だけ確認を始める。確認の失敗は console.error に
// 留める（状態は「確認中」のままになり、判定側は確認中の
// 知らせで生成を止める）。
function ensureLicenseChecked() {
  if (!licensePromise) {
    licensePromise = (async () => {
      try {
        await initLicense();
      } catch (error) {
        // 確認が完了しなかった場合、状態は「確認中」のままになる。
        // 一括生成はその状態を見て確認中の知らせで止める。
        console.error(error);
      }
      return getLicenseState();
    })();
  }
  return licensePromise;
}

// 一括生成時のライセンス確認の待ち上限（ミリ秒）。initLicense() が
// 解決も失敗もしないまま戻らない場合、生成中の表示とコントロール
// 無効のまま画面が固まるため、上限で打ち切る。打ち切りの場合は
// false を返し、呼び出し側は「確認中」と同じ知らせで止める。
const LICENSE_CHECK_TIMEOUT_MS = 5000;

function waitLicenseChecked() {
  let timer = null;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(false), LICENSE_CHECK_TIMEOUT_MS);
  });
  return Promise.race([
    ensureLicenseChecked().then(() => true),
    timeout
  ]).then(settled => {
    if (timer !== null) clearTimeout(timer);
    return settled;
  });
}

// ---------------------------------------------------------------------------
// 工程17：単体出力の課金ゲート（2026-12-07 本人決定）
// 様式PDFの単体出力は「1機目」のみ無料。2機目以降の機体の
// 単体出力はライセンス必須（記録とバックアップは全機体無料のまま）。
// ---------------------------------------------------------------------------

// 機体の並び（createdAt 昇順）。createdAt が読めない機体は後ろに
// 回し、同値の場合は id の昇順で決める（判定を決定的にするため）。
function compareAircraftByCreatedAt(a, b) {
  const aMs = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
  const bMs = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) return aMs - bMs;
  if (aValid !== bValid) return aValid ? -1 : 1;
  const aId = String(a.id ?? "");
  const bId = String(b.id ?? "");
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

// 「1機目」＝現存する機体のうち createdAt が最も早いもの。
async function getFirstAircraftId() {
  const tx = db.transaction(["aircraft"], "readonly");
  const aircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  if (aircraft.length === 0) return "";
  return [...aircraft].sort(compareAircraftByCreatedAt)[0].id;
}

// 単体出力の対象機体が1機目でなければ、ライセンスを確認する。
// 進めてよい場合は true、止める場合は知らせを出して false を返す。
// ライセンス判定は既存の確認（ensureLicenseChecked／license.js の
// 状態）に乗り、並行ロジックは作らない。一括と同じく、確認中は
// 生成しない（上限時間内に終わらない場合も確認中として止める）。
async function checkSingleAircraftGate(aircraftId) {
  if (!aircraftId) return true;
  const firstAircraftId = await getFirstAircraftId();
  if (aircraftId === firstAircraftId) return true;
  const settled = await waitLicenseChecked();
  if (!settled) {
    setMessage(TEXT.licenseChecking, "error");
    return false;
  }
  const status = getLicenseState().status;
  if (status === "checking") {
    setMessage(TEXT.licenseChecking, "error");
    return false;
  }
  if (status !== "paid") {
    setMessage(PDF_PAID_AIRCRAFT_TEXT, "error");
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 選択肢の読み込み
// ---------------------------------------------------------------------------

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
// 様式2（選択モード）のときだけ働く：判定は点検記録セレクトの有無に
// 依存しており、様式3では誤作動するため、様式で切り分ける。
function updateZeroTargetNotice() {
  if (fixedMode) return;
  if (currentForm() !== "2") return;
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
  // 呼び出しごとの世代トークン。機体を素早く切り替えた場合に、
  // 古い読み取りが後から完了して選択肢が混ざるのを防ぐ（持ち越し修正2）。
  const token = ++inspectionLoadToken;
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
  if (token !== inspectionLoadToken) {
    // 自分の世代が最新でなければ結果を捨てる（追記も更新もしない）。
    return;
  }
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

// ---------------------------------------------------------------------------
// 様式切替の制御
// ---------------------------------------------------------------------------

// 機体セレクトの「全機体」選択肢は様式1・3のときだけ存在させる。
function refreshBulkOption() {
  const select = elements.aircraftSelect;
  const existing = [...select.options].find(option => option.value === BULK_AIRCRAFT_VALUE);
  const bulkAvailable = !fixedMode && (currentForm() === "3" || currentForm() === "1");
  if (bulkAvailable && !existing) {
    const option = document.createElement("option");
    option.value = BULK_AIRCRAFT_VALUE;
    option.textContent = TEXT.allAircraft;
    select.prepend(option);
  } else if (!bulkAvailable && existing) {
    const wasSelected = select.value === BULK_AIRCRAFT_VALUE;
    existing.remove();
    if (wasSelected) {
      // 全機体を選んだまま様式2へ切り替えたら、先頭の機体に戻す。
      select.selectedIndex = 0;
    }
  }
}

function applyFormMode() {
  const isForm2 = currentForm() === "2";
  // 日常点検記録のラベル＋セレクトは様式2のときだけ表示する。
  // label には styles.css で display:block が指定されており hidden 属性
  // では隠れないため、style.display で切り替える。
  const inspectionLabel = elements.inspectionSelect.closest("label");
  if (inspectionLabel) {
    inspectionLabel.style.display = isForm2 ? "" : "none";
  }
  // 期間の開始日・終了日は様式1・3のとき有効、様式2のとき無効。
  elements.startDate.disabled = isForm2;
  elements.endDate.disabled = isForm2;
  refreshBulkOption();
  // 【F-8】向きの固定も様式に追随させる。
  syncOrientationLock();
}

// 一括の W-16 知らせ（生成前の立ち表示）：全機体が選ばれている間、
// 記録のある機体が1つ以上あり、かつ期間内に記録の無い機体が1つ以上
// あるときだけ出す。全機体に記録がある／機体そのものが0件のときは
// 出さない（後者は生成時の W-17 が受け持つ）。
// 様式1では「記録」は飛行記録と不具合の両方を指す（wordings-form1.md）。
async function refreshBulkSkipNotice() {
  const token = ++bulkNoticeToken;
  if (!isBulkSelected() || !db) return;
  let hasTargets = false;
  let skippedCount = 0;
  let totalsMissing = false;
  try {
    if (currentForm() === "1") {
      const bulk = await collectBulkForm1Data(db, currentPeriod());
      hasTargets = bulk.totalFlights + bulk.totalDefects > 0;
      skippedCount = bulk.skippedCount;
      totalsMissing = Boolean(bulk.totalsMissingAircraftId);
    } else {
      const bulk = await collectBulkForm3Data(db, currentPeriod());
      hasTargets = bulk.totalRecords > 0;
      skippedCount = bulk.skippedCount;
    }
  } catch (error) {
    console.error(error);
    return;
  }
  // 確認の間に条件が変わっていたら、古い結果は捨てる（持ち越し修正2）。
  if (token !== bulkNoticeToken || !isBulkSelected()) return;
  if (totalsMissing) {
    // 様式1で保存値が欠けた機体がある間は、その機体が省かれる理由が
    // 記録なしとは限らないため W-16 は出さない（生成時に補完が走り、
    // それでも欠ければ W-10 の分岐が受け持つ）。
    if (elements.message.textContent === TEXT.bulkSkipsEmpty) {
      setMessage("");
    }
    return;
  }
  if (hasTargets && skippedCount > 0) {
    // 生成側の表示（成功・失敗など）があればそちらを優先する。
    if (!elements.message.textContent) {
      setMessage(TEXT.bulkSkipsEmpty);
    }
  } else if (elements.message.textContent === TEXT.bulkSkipsEmpty) {
    setMessage("");
  }
}

// 様式1単体の W-12・W-18 知らせ（生成前の立ち表示。W-16 と同じ仕組み）：
// 様式1単体が選ばれている間、条件が変わるたびに読み取り専用の軽い
// 確認を行い、該当するときだけ出す。どちらにも当たる場合は W-12 を
// 優先する（不具合のみの場合は飛行記録が無いことが前提のため、
// 通常は同時に当たらない）。生成側の表示があればそちらを優先する。
// 【F-2】判定は保存値の欠け（totals-missing）と独立に行う：収集が
// totals-missing で止まっても、添付された records/defects/
// snapshotDiffers で W-12・W-18 を判定する（生成可否の W-10 判定とは
// 別。W-16 の抑制条件とも混ぜない）。
async function refreshForm1Notice() {
  const token = ++form1NoticeToken;
  if (fixedMode || currentForm() !== "1" || isBulkSelected() || !db) return;
  const aircraftId = elements.aircraftSelect.value || "";
  if (!aircraftId) return;
  let data;
  try {
    data = await collectForm1Data(db, aircraftId, currentPeriod());
  } catch (error) {
    console.error(error);
    return;
  }
  // 確認の間に条件が変わっていたら、古い結果は捨てる。
  if (token !== form1NoticeToken) return;
  if (fixedMode || currentForm() !== "1" || isBulkSelected()) return;
  let notice = "";
  if (data.ok || data.reason === "totals-missing") {
    if (data.snapshotDiffers) {
      notice = TEXT.snapshotChanged;
    } else if (data.records.length === 0 && data.defects.length > 0) {
      notice = TEXT.defectsOnly;
    }
  }
  if (notice) {
    if (!elements.message.textContent) {
      setMessage(notice);
    }
  } else if (
    elements.message.textContent === TEXT.snapshotChanged ||
    elements.message.textContent === TEXT.defectsOnly
  ) {
    setMessage("");
  }
}

// ---------------------------------------------------------------------------
// 欠字パネル
// ---------------------------------------------------------------------------

function renderGlyphPanel(missing) {
  elements.glyphHeading.textContent = TEXT.glyphHeading;
  elements.glyphList.replaceChildren();
  for (const entry of missing) {
    const line = document.createElement("p");
    line.textContent = TEXT.glyphLine(entry.recordLabel, entry.fieldLabel, entry.char) + "　";
    const link = document.createElement("a");
    link.textContent = TEXT.glyphEditLink;
    const recordId = entry.recordId ?? pendingGlyphFallback.recordId;
    const aircraftId = entry.aircraftId ?? pendingGlyphFallback.aircraftId;
    if (entry.linkKind === "aircraft") {
      link.href = `./index.html?editAircraft=${encodeURIComponent(aircraftId)}`;
    } else if (entry.linkKind === "maintenance") {
      link.href = `./index.html?editMaintenance=${encodeURIComponent(recordId)}`;
    } else if (entry.linkKind === "flight") {
      link.href = `./flights.html?editFlight=${encodeURIComponent(recordId)}`;
    } else if (entry.linkKind === "defect") {
      link.href = `./index.html?editDefect=${encodeURIComponent(recordId)}`;
    } else {
      link.href = `./index.html?editInspection=${encodeURIComponent(recordId)}`;
    }
    line.append(link);
    elements.glyphList.append(line);
  }
  elements.glyphConfirm.textContent = TEXT.glyphReplaceConfirm;
  elements.replaceButton.textContent = TEXT.glyphReplaceButton;
  elements.glyphPanel.hidden = false;
  elements.glyphPanel.scrollIntoView?.({ block: "start" });
}

// ---------------------------------------------------------------------------
// 生成フロー（2段階の1段目）
// ---------------------------------------------------------------------------

async function produceForm2File(replacedChars) {
  const data = await collectForm2Data(db, currentInspectionId());
  if (!data.ok) {
    setMessage(TEXT.notFound, "error");
    return null;
  }
  // 工程17：単体出力のゲートは点検記録の機体で判定する。
  if (!(await checkSingleAircraftGate(data.aircraft.id))) {
    return null;
  }

  if (!replacedChars) {
    const missing = checkGlyphsForForm2(data);
    if (missing.length > 0) {
      pendingMissing = missing;
      pendingGlyphFallback = { recordId: data.inspection.id, aircraftId: data.aircraft.id };
      renderGlyphPanel(missing);
      return null;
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
  return generatePdfFile(docDefinition, fileName);
}

async function produceForm3File(replacedChars) {
  // 工程17：単体出力のゲート（対象機体が2機目以降ならライセンス必須）。
  const aircraftId = elements.aircraftSelect.value || "";
  if (!(await checkSingleAircraftGate(aircraftId))) {
    return null;
  }
  const period = currentPeriod();
  const data = await collectForm3Data(db, aircraftId, period);
  if (!data.ok) {
    setMessage(TEXT.notFound, "error");
    return null;
  }
  if (data.records.length === 0) {
    // 対象0件は知らせて止める（空のPDFは出さない）。逆転期間も
    // 範囲が空になるため、ここに落ちる。
    setMessage(TEXT.form3Zero, "error");
    return null;
  }

  if (!replacedChars) {
    const missing = checkGlyphsForForm3Groups([
      { aircraft: data.aircraft, records: data.records }
    ]);
    if (missing.length > 0) {
      pendingMissing = missing;
      pendingGlyphFallback = { recordId: "", aircraftId: data.aircraft.id };
      renderGlyphPanel(missing);
      return null;
    }
  }

  const docDefinition = buildForm3DocDefinition(data, {
    orientation: currentOrientation(),
    replacedChars: replacedChars ?? [],
    generatedAt: new Date()
  });
  const fileName = buildPdfFileName({
    registrationLabel: resolveRegistrationLabel(data.aircraft),
    formName: "様式3",
    target: buildPeriodTarget(period, data.records)
  });
  return generatePdfFile(docDefinition, fileName);
}

async function produceBulkForm3File(replacedChars) {
  // 一括はライセンス判定を先に行う（仕様 6-3）。確認中も生成しない。
  // 確認が上限時間内に終わらない場合も、確認中と同じ知らせで止める
  // （生成中のまま固まらないようにする）。
  const settled = await waitLicenseChecked();
  if (!settled) {
    setMessage(TEXT.licenseChecking, "error");
    return null;
  }
  const status = getLicenseState().status;
  if (status === "checking") {
    setMessage(TEXT.licenseChecking, "error");
    return null;
  }
  if (status !== "paid") {
    setMessage(TEXT.bulkLicenseRequired, "error");
    return null;
  }

  const period = currentPeriod();
  const bulk = await collectBulkForm3Data(db, period);
  if (bulk.totalRecords === 0) {
    setMessage(TEXT.form3Zero, "error");
    return null;
  }

  if (!replacedChars) {
    const missing = checkGlyphsForForm3Groups(bulk.groups);
    if (missing.length > 0) {
      pendingMissing = missing;
      pendingGlyphFallback = { recordId: "", aircraftId: "" };
      renderGlyphPanel(missing);
      return null;
    }
  }

  const docDefinition = buildBulkForm3DocDefinition(bulk.groups, {
    orientation: currentOrientation(),
    replacedChars: replacedChars ?? [],
    generatedAt: new Date()
  });
  const allRecords = bulk.groups.flatMap(group => group.records);
  const fileName = buildPdfFileName({
    registrationLabel: TEXT.allAircraft,
    formName: "様式3",
    target: `${buildPeriodTarget(period, allRecords)}_一括`
  });
  return generatePdfFile(docDefinition, fileName);
}


async function collectForm1SafetyItems(records) {
  const targetIds = new Set((records ?? []).map(record => record.id));
  if (targetIds.size === 0) return [];
  const targetDates = new Set((records ?? []).map(record => getJstDateString(record.takeoffAt)));
  const tx = db.transaction(["appSettings"], "readonly");
  const done = transactionDone(tx);
  const rows = await requestResult(tx.objectStore("appSettings").getAll());
  await done;
  return rows
    .filter(row =>
      String(row.id ?? "").startsWith("quickLogSafety:") &&
      row.hasIssue === true &&
      targetDates.has(String(row.date ?? "")) &&
      Array.isArray(row.flightRecordIds) &&
      row.flightRecordIds.some(id => targetIds.has(id))
    )
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

async function markForm1SafetyReflected(ids) {
  const targetIds = new Set(ids ?? []);
  if (targetIds.size === 0) return;
  const tx = db.transaction(["appSettings"], "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("appSettings");
  const rows = await requestResult(store.getAll());
  for (const row of rows) {
    if (targetIds.has(row.id) && row.hasIssue === true && row.form1Reflected !== true) {
      store.put({ ...row, form1Reflected: true, form1ReflectedAt: new Date().toISOString() });
    }
  }
  await done;
}

async function produceForm1File(replacedChars) {
  const aircraftId = elements.aircraftSelect.value || "";
  const period = currentPeriod();
  // 工程17：単体出力のゲートは保存値の補完より先に行う
  // （止める生成では補完の書き込みも走らせない）。
  if (!(await checkSingleAircraftGate(aircraftId))) {
    return null;
  }
  // 保存値の補完は、収集の前に独立したステップとして行う（確定事項4）。
  // 補完そのものが失敗したら W-10 で止める（wordings-form1.md Q1）。
  try {
    await backfillSavedTotals(db, aircraftId);
  } catch (error) {
    console.error(error);
    setMessage(TEXT.generateFailed, "error");
    return null;
  }
  const data = await collectForm1Data(db, aircraftId, period);
  if (!data.ok) {
    if (data.reason === "totals-missing" && data.records.length === 0 && data.defects.length > 0) {
      // 【F-2】不具合のみの文書は飛行の表を出さないため、保存値の
      // 欠けでは止めない。そのまま生成へ進む（data は ok:false だが
      // records/defects 等が添付されている）。
    } else if (data.reason === "totals-missing") {
      // 補完の後でも保存値が欠ける場合は W-10 で止める（Q1）。
      // 飛行の表を出す文書はこちらに限る（F-2）。
      setMessage(TEXT.generateFailed, "error");
      return null;
    } else {
      setMessage(TEXT.notFound, "error");
      return null;
    }
  }
  if (data.records.length === 0 && data.defects.length === 0) {
    // 飛行・不具合とも0件は知らせて止める（空のPDFは出さない）。
    // 逆転期間も範囲が空になるため、ここに落ちる（Q2）。
    setMessage(TEXT.form1Zero, "error");
    return null;
  }

  const safetyItems = await collectForm1SafetyItems(data.records);
  if (!replacedChars) {
    const missing = checkGlyphsForForm1Groups([{
      aircraft: data.aircraft,
      headerSource: data.headerSource,
      records: data.records,
      defects: data.defects
    }], safetyItems);
    if (missing.length > 0) {
      pendingMissing = missing;
      pendingGlyphFallback = { recordId: "", aircraftId: data.aircraft.id };
      renderGlyphPanel(missing);
      return null;
    }
  }

  const docDefinition = buildForm1DocDefinition({ ...data, safetyItems }, {
    orientation: currentOrientation(),
    replacedChars: replacedChars ?? [],
    generatedAt: new Date()
  });
  // ファイル名の対象期間は飛行記録（離陸日・JST）から取る。
  // 不具合のみの場合は不具合の発生日から取る。
  const targetRecords = data.records.length > 0
    ? data.records.map(record => ({ date: getJstDateString(record.takeoffAt) }))
    : data.defects;
  const fileName = buildPdfFileName({
    registrationLabel: resolveRegistrationLabel(data.headerSource),
    formName: "様式1",
    target: buildPeriodTarget(period, targetRecords)
  });
  const file = await generatePdfFile(docDefinition, fileName);
  form1SafetyIdsByFile.set(file, safetyItems.map(item => item.id));
  return file;
}

async function produceBulkForm1File(replacedChars) {
  // 一括はライセンス判定を先に行う（仕様 6-3。様式3一括とまったく
  // 同じ分岐・文言）。確認中も生成しない。
  const settled = await waitLicenseChecked();
  if (!settled) {
    setMessage(TEXT.licenseChecking, "error");
    return null;
  }
  const status = getLicenseState().status;
  if (status === "checking") {
    setMessage(TEXT.licenseChecking, "error");
    return null;
  }
  if (status !== "paid") {
    setMessage(TEXT.bulkLicenseRequired, "error");
    return null;
  }

  const period = currentPeriod();
  // 全機体について保存値の補完を行う（収集の前。確定事項4）。
  // 失敗したら W-10 で止める。
  try {
    const tx = db.transaction(["aircraft"], "readonly");
    const aircraftList = await requestResult(tx.objectStore("aircraft").getAll());
    await transactionDone(tx);
    for (const aircraft of aircraftList) {
      await backfillSavedTotals(db, aircraft.id);
    }
  } catch (error) {
    console.error(error);
    setMessage(TEXT.generateFailed, "error");
    return null;
  }
  const bulk = await collectBulkForm1Data(db, period);
  if (bulk.totalsMissingAircraftId) {
    setMessage(TEXT.generateFailed, "error");
    return null;
  }
  if (bulk.totalFlights + bulk.totalDefects === 0) {
    setMessage(TEXT.form1Zero, "error");
    return null;
  }

  const allFlights = bulk.groups.flatMap(group => group.records);
  const safetyItems = await collectForm1SafetyItems(allFlights);
  if (!replacedChars) {
    const missing = checkGlyphsForForm1Groups(bulk.groups, safetyItems);
    if (missing.length > 0) {
      pendingMissing = missing;
      pendingGlyphFallback = { recordId: "", aircraftId: "" };
      renderGlyphPanel(missing);
      return null;
    }
  }

  const docDefinition = buildBulkForm1DocDefinition(bulk.groups, {
    orientation: currentOrientation(),
    replacedChars: replacedChars ?? [],
    generatedAt: new Date(),
    safetyItems
  });
  const targetRecords = allFlights.length > 0
    ? allFlights.map(record => ({ date: getJstDateString(record.takeoffAt) }))
    : bulk.groups.flatMap(group => group.defects);
  const fileName = buildPdfFileName({
    registrationLabel: TEXT.allAircraft,
    formName: "様式1",
    target: `${buildPeriodTarget(period, targetRecords)}_一括`
  });
  const file = await generatePdfFile(docDefinition, fileName);
  form1SafetyIdsByFile.set(file, safetyItems.map(item => item.id));
  return file;
}

function produceFile(replacedChars) {
  if (fixedMode || currentForm() === "2") {
    return produceForm2File(replacedChars);
  }
  if (isBulkSelected()) {
    return currentForm() === "1"
      ? produceBulkForm1File(replacedChars)
      : produceBulkForm3File(replacedChars);
  }
  return currentForm() === "1"
    ? produceForm1File(replacedChars)
    : produceForm3File(replacedChars);
}

async function runGeneration(replacedChars) {
  if (generating) return;
  if (fixedMode || currentForm() === "2") {
    if (!currentInspectionId()) return;
  } else if (!elements.aircraftSelect.value) {
    return;
  }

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
    const file = await produceFile(replacedChars);
    if (!file) {
      // 止まる分岐（知らせ・欠字パネルは produceFile 側で出した）。
      return;
    }
    if (token !== generationToken) {
      // 生成中に条件が変わっていたら、このファイルは画面の条件と
      // 食い違うため破棄する（共有ボタンも出さない）。
      return;
    }
    const reflectedSafetyIds = form1SafetyIdsByFile.get(file) ?? [];
    if (reflectedSafetyIds.length > 0) {
      try {
        await markForm1SafetyReflected(reflectedSafetyIds);
      } catch (error) {
        console.error("様式1の日単位安全事項の反映状態を保存できませんでした。", error);
      }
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

// ---------------------------------------------------------------------------
// 共有フロー（2段階の2段目）
// ---------------------------------------------------------------------------

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  // ダウンロード経路での完了の知らせは出さない。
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

// ---------------------------------------------------------------------------
// 条件変更のハンドラ
// ---------------------------------------------------------------------------

async function handleAircraftChange() {
  invalidateFile();
  if (currentForm() === "2") {
    await loadInspectionOptions();
    return;
  }
  if (isBulkSelected()) {
    // 全機体を選んだときは、一括用キーがあれば期間と向きを復元する。
    const savedBulk = readSavedConditions(PDF_COND_KEY_BULK);
    if (savedBulk) {
      elements.startDate.value = savedBulk.startDate || "";
      elements.endDate.value = savedBulk.endDate || "";
      if (isValidOrientation(savedBulk.orientation)) {
        elements.orientationSelect.value = savedBulk.orientation;
      }
    }
    // 【F-8】一括の復元でも、様式1では横に固定し直す。
    syncOrientationLock();
    updateGenerateButton();
    await refreshBulkSkipNotice();
    return;
  }
  updateGenerateButton();
  if (currentForm() === "1") await refreshForm1Notice();
}

async function handleFormChange() {
  invalidateFile();
  const form = currentForm();
  applyFormMode();
  // 向きは、その様式で前回使った向き（単体用キーの様式が一致する場合）
  // → 様式のデフォルトに合わせる。
  const savedSingle = readSavedConditions(PDF_COND_KEY_SINGLE);
  if (savedSingle?.form === form && isValidOrientation(savedSingle.orientation)) {
    elements.orientationSelect.value = savedSingle.orientation;
  } else {
    elements.orientationSelect.value = defaultOrientation(form);
  }
  // 【F-8】復元した向きが縦でも、様式1では横に固定し直す。
  syncOrientationLock();
  if (form === "3" || form === "1") {
    updateGenerateButton();
    if (isBulkSelected()) await refreshBulkSkipNotice();
    else if (form === "1") await refreshForm1Notice();
  } else {
    await loadInspectionOptions();
  }
}

async function handlePeriodChange() {
  invalidateFile();
  if (isBulkSelected()) await refreshBulkSkipNotice();
  else if (currentForm() === "1") await refreshForm1Notice();
}

// ---------------------------------------------------------------------------
// 初期化
// ---------------------------------------------------------------------------

async function initConditions() {
  const params = new URLSearchParams(location.search);
  const queryInspectionId = params.get("inspection") || "";
  const queryForm = params.get("form") || "";
  const queryAircraftId = params.get("aircraft") || "";
  const savedSingle = readSavedConditions(PDF_COND_KEY_SINGLE);

  if (queryForm === "2" && queryInspectionId) {
    // 対象の点検記録を固定表示にする（セレクト類は出さない）。
    fixedMode = true;
    fixedInspectionId = queryInspectionId;
    elements.conditions.hidden = true;
    if (savedSingle?.form === "2" && isValidOrientation(savedSingle.orientation)) {
      elements.orientationSelect.value = savedSingle.orientation;
    }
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

  // 初期の様式：クエリ → 前回条件 → 様式2。
  let initialForm = "2";
  if (queryForm === "3") initialForm = "3";
  else if (queryForm === "1") initialForm = "1";
  else if (savedSingle?.form === "3") initialForm = "3";
  else if (savedSingle?.form === "1") initialForm = "1";
  elements.formSelect.value = initialForm;

  // 向き：その様式で前回使った向き → 様式のデフォルト。
  if (savedSingle?.form === initialForm && isValidOrientation(savedSingle.orientation)) {
    elements.orientationSelect.value = savedSingle.orientation;
  } else {
    elements.orientationSelect.value = defaultOrientation(initialForm);
  }

  await loadAircraftOptions();
  applyFormMode();

  // 機体の復元：クエリ → 前回条件 → 初期選択。
  // 対象が無ければ黙って初期選択に落とす。
  const optionValues = [...elements.aircraftSelect.options].map(option => option.value);
  if (queryAircraftId && optionValues.includes(queryAircraftId)) {
    elements.aircraftSelect.value = queryAircraftId;
  } else if (savedSingle?.aircraftId && optionValues.includes(savedSingle.aircraftId)) {
    elements.aircraftSelect.value = savedSingle.aircraftId;
  }

  // 期間の復元（様式1・3の単体条件が保存されている場合のみ）。
  if (initialForm === savedSingle?.form && (initialForm === "3" || initialForm === "1")) {
    elements.startDate.value = savedSingle.startDate || "";
    elements.endDate.value = savedSingle.endDate || "";
  }

  if (initialForm === "3" || initialForm === "1") {
    updateGenerateButton();
    if (isBulkSelected()) await refreshBulkSkipNotice();
    else if (initialForm === "1") await refreshForm1Notice();
  } else {
    await loadInspectionOptions();
  }
}

async function init() {
  elements.orientationLabel.textContent = TEXT.orientationLabel;
  // 工程17：PDF画面のヘルプ文（下書き定数から出す）。
  if (elements.headerMasterNote) {
    elements.headerMasterNote.textContent = PDF_HEADER_MASTER_NOTE_TEXT;
  }
  if (elements.closingNote) {
    elements.closingNote.textContent = PDF_CLOSING_NOTE_TEXT;
  }
  const orientationOptions = elements.orientationSelect.options;
  orientationOptions[0].textContent = TEXT.orientationPortrait;
  orientationOptions[1].textContent = TEXT.orientationLandscape;

  elements.generateButton.addEventListener("click", () => runGeneration(null));
  elements.replaceButton.addEventListener("click", () => {
    if (!pendingMissing) return;
    const chars = [...new Set(pendingMissing.map(entry => entry.char))];
    elements.glyphPanel.hidden = true;
    runGeneration(chars);
  });
  elements.shareButton.addEventListener("click", handleShare);
  elements.aircraftSelect.addEventListener("change", handleAircraftChange);
  elements.formSelect.addEventListener("change", handleFormChange);
  elements.inspectionSelect.addEventListener("change", () => {
    invalidateFile();
    updateGenerateButton();
  });
  elements.startDate.addEventListener("change", handlePeriodChange);
  elements.endDate.addEventListener("change", handlePeriodChange);
  elements.orientationSelect.addEventListener("change", () => {
    invalidateFile();
    saveConditions();
  });
  window.addEventListener("pageshow", event => {
    // bfcache から復元された場合は、保持中の File と欠字パネルが
    // 編集前の古い状態のまま残るため破棄する（持ち越し修正4）。
    // persisted でない通常の表示では何もしない。
    if (event.persisted) {
      invalidateFile();
      // ライセンス確認の保持も破棄する：ライセンス画面で有効化して
      // 戻ってきた場合に、有効化前の状態（未購入など）の判定結果が
      // 残り続けないようにする。次の一括生成時に改めて確認する。
      licensePromise = null;
    }
  });

  // ライセンス確認は初期化時に始める（結果を使うのは一括生成と、
  // 2機目以降の機体の単体生成のゲート判定）。
  ensureLicenseChecked();

  try {
    db = await openStep2Database();
    elements.dbStatus.textContent = TEXT.dbReady;
  } catch (error) {
    elements.dbStatus.textContent = error.message || "データベースを開けませんでした。";
    return;
  }

  // DB を開いた後の初期化全体を try/catch で囲む（持ち越し修正3）。
  // 例外時は console.error に残し、既存文言の知らせを出して、
  // 未処理の例外で画面が固まらないようにする。
  try {
    await initConditions();
  } catch (error) {
    console.error(error);
    setMessage(TEXT.notFound, "error");
  }
}

init();
