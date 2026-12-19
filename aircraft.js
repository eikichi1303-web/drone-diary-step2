import { openStep2Database, requestResult, transactionDone } from "./db.js";
import { getLicenseState, initLicense } from "./license.js";
import { FEATURE, isFeatureAllowed } from "./feature-access.js";
import { calculateAircraftTotalFlightMinutes, calculateAircraftTotalFlightMinutesAsOf, isCountableCompletedFlight, computeSavedTotals } from "./flightTime.js";
const $ = id => document.getElementById(id);
let db;
let editStartedUpdatedAt = "";
let defectActionInProgress = false;
let defectFormMode = ""; // "" | "create" | "edit"
let defectEditingId = "";
let defectEditingRevision = null;
let defectEditingUpdatedAt = "";
let defectFixedAircraftId = "";
let defectContextAircraftId = "";
let defectContextHasRecord = false;
let inspectionActionInProgress = false;
let inspectionFormMode = ""; // "" | "create" | "edit"
let inspectionEditingId = "";
let inspectionEditingRevision = null;
let inspectionEditingUpdatedAt = "";
let inspectionFixedAircraftId = "";
let maintenanceActionInProgress = false;
let maintenanceFormMode = ""; // "" | "create" | "edit"
let maintenanceEditingId = "";
let maintenanceEditingRevision = null;
let maintenanceEditingUpdatedAt = "";
let maintenanceFixedAircraftId = "";
let maintenanceEditingDate = "";
let maintenanceEditingAircraftId = "";
const INSPECTION_ITEMS = [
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
const INSPECTION_RESULTS = ["正常", "異常", "該当なし"];
// 工程17・C-1（Q11b）の案内文（下書き定数。実機確認で本人が
// 最終判断する前提で、変更はこの定数で済ませる）。
const INSPECTION_ITEMS_NOTE_TEXT = "点検項目は、メーカーが指定する項目がある場合は、その指定に従ってください。指定がない場合は、この9項目が標準の項目です。";
// 工程17・B-3：2機目以降の機体を登録する編集画面に出す注記
// （下書き定数。非ブロッキング）。
const AIRCRAFT_PAID_NOTICE_TEXT = "2機目以降の機体は、様式PDFの出力に有料ライセンス（買い切り1,980円）が必要です。記録とバックアップは無料で使えます。機体を買い換えた場合は、ご連絡ください。";
// 工程17・修正ラウンド：dbStatus の完了行（DB名・バージョン等の
// 開発情報を含まない形にした下書き定数）。
const DB_STATUS_READY_TEXT = "データベース準備完了";
// 現存する機体の件数（renderAircraft が更新する。登録時の注記の
// 出し分けに使う）。
let aircraftCount = 0;
// 工程16・変更5の案文言（flights.js の同名定数と同じ文言。実機確認で
// 本人が最終判断する前提で、変更は各ファイルのこの定数で済ませる）。
const DEFECT_CONFIRMER_BLANK_CONFIRM_TEXT = "処置が入力されていますが、確認者が空欄です。このまま保存しますか。";
// 変更5の確認：処置年月日または処置内容が入力されていて確認者が
// 空欄なら確認を出し、キャンセルされたら false を返す。
function checkDefectConfirmer(rawActionDate, trimmedActionDesc, trimmedConfirmedBy) {
  if ((rawActionDate || trimmedActionDesc) && !trimmedConfirmedBy) {
    if (!window.confirm(DEFECT_CONFIRMER_BLANK_CONFIRM_TEXT)) return false;
  }
  return true;
}
// 工程16・変更3：整備の総飛行時間を手動で書き換えたかどうか。
// フォームを開くときの初期表示では false に戻り、利用者が時間・
// 分の入力欄を触ると true になる。true の間は日付・機体の変更で
// 再計算値を表示し直さない（修正ラウンド）。保存時は true の場合
// だけ入力値を採用し、それ以外は従来どおり自動算出する。ただし
// 時間・分が両方空欄のときは未入力として扱う（修正ラウンド）。
let maintenanceTotalManuallyEdited = false;
function uuidV4() {
  if (crypto.randomUUID) return crypto.randomUUID();
  if (!crypto.getRandomValues) throw new Error("安全なIDを生成できません。このブラウザでは登録できません。");
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(v => v.toString(16).padStart(2, "0"));
  return `${hex.slice(0,4).join("")}-${hex.slice(4,6).join("")}-${hex.slice(6,8).join("")}-${hex.slice(8,10).join("")}-${hex.slice(10).join("")}`;
}
function clearMessage() {
  const el = $("formMessage");
  if (el) {
    el.textContent = "";
    el.style.color = "";
    el.classList.remove("is-error", "is-success");
  }
  const page = $("pageMessage");
  if (page) {
    page.textContent = "";
    page.style.color = "";
    page.classList.remove("is-error", "is-success");
  }
}
function showMessage(message, isError = true) {
  const el = $("formMessage");
  if (!el) return;
  const text = message ?? "";
  el.textContent = text;
  el.style.color = isError ? "#9b3b2f" : "#286044";
  el.classList.remove("is-error", "is-success");
  if (text !== "") {
    el.classList.add(isError ? "is-error" : "is-success");
  }
}
function showBanner(message, isError = false) {
  const text = message ?? "";
  if ($("dbStatus")) $("dbStatus").textContent = text;
  const el = $("pageMessage");
  if (el) {
    el.textContent = text;
    el.style.color = isError ? "#9b3b2f" : "#286044";
    el.classList.remove("is-error", "is-success");
    if (text !== "") {
      el.classList.add(isError ? "is-error" : "is-success");
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
}
function showDefectMessage(message, isError = true) {
  const el = $("aircraftDefectMessage");
  if (!el) return;
  const text = message ?? "";
  el.textContent = text;
  el.style.color = isError ? "#9b3b2f" : "#286044";
  el.classList.remove("is-error", "is-success");
  if (text !== "") {
    el.classList.add(isError ? "is-error" : "is-success");
  }
}
function showInspectionMessage(message, isError = true) {
  const el = $("aircraftInspectionMessage");
  if (!el) return;
  const text = message ?? "";
  el.textContent = text;
  el.style.color = isError ? "#9b3b2f" : "#286044";
  el.classList.remove("is-error", "is-success");
  if (text !== "") {
    el.classList.add(isError ? "is-error" : "is-success");
  }
}
function showMaintenanceMessage(message, isError = true) {
  const el = $("aircraftMaintenanceMessage");
  if (!el) return;
  const text = message ?? "";
  el.textContent = text;
  el.style.color = isError ? "#9b3b2f" : "#286044";
  el.classList.remove("is-error", "is-success");
  if (text !== "") {
    el.classList.add(isError ? "is-error" : "is-success");
  }
}
function getTodayJapanDateString() {
  const parts = new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
  const part = type => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function isValidJapanDateString(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month) || !Number.isSafeInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  return (
    checkDate.getUTCFullYear() === year &&
    checkDate.getUTCMonth() === month - 1 &&
    checkDate.getUTCDate() === day
  );
}
function formatJapanDateTime(value) {
  if (!value) return "未入力";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "日時不明";
  return new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(date);
}
function compareDefectRecords(a, b) {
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
function formatFlightOptionLabel(record, aircraftNameById) {
  const takeoff = formatJapanDateTime(record.takeoffAt);
  const acName = record.aircraftId ? (aircraftNameById.get(record.aircraftId) ?? "") : "";
  const purpose = record.purpose ? `｜${record.purpose}` : "";
  return acName ? `${takeoff}（${acName}${purpose}）` : `${takeoff}${purpose}`;
}
function hideDefectEditor() {
  defectFormMode = "";
  defectEditingId = "";
  defectEditingRevision = null;
  defectEditingUpdatedAt = "";
  defectFixedAircraftId = "";
  const box = $("aircraftDefectEditor");
  if (box) box.hidden = true;
  if ($("aircraftDefectId")) $("aircraftDefectId").value = "";
  if ($("aircraftDefectTitle")) $("aircraftDefectTitle").textContent = "";
  if ($("aircraftDefectAircraftSelect")) {
    $("aircraftDefectAircraftSelect").replaceChildren();
    $("aircraftDefectAircraftSelect").disabled = false;
  }
  if ($("aircraftDefectDateInput")) {
    $("aircraftDefectDateInput").value = "";
    $("aircraftDefectDateInput").disabled = false;
  }
  if ($("aircraftDefectDescInput")) {
    $("aircraftDefectDescInput").value = "";
    $("aircraftDefectDescInput").disabled = false;
  }
  if ($("aircraftDefectActionDateInput")) {
    $("aircraftDefectActionDateInput").value = "";
    $("aircraftDefectActionDateInput").disabled = false;
  }
  if ($("aircraftDefectActionDescInput")) {
    $("aircraftDefectActionDescInput").value = "";
    $("aircraftDefectActionDescInput").disabled = false;
  }
  if ($("aircraftDefectConfirmedByInput")) {
    $("aircraftDefectConfirmedByInput").value = "";
    $("aircraftDefectConfirmedByInput").disabled = false;
  }
  if ($("aircraftDefectFlightSelect")) {
    $("aircraftDefectFlightSelect").replaceChildren();
    $("aircraftDefectFlightSelect").disabled = false;
  }
  if ($("aircraftDefectReasonInput")) {
    $("aircraftDefectReasonInput").value = "";
    $("aircraftDefectReasonInput").disabled = false;
  }
  if ($("aircraftDefectReasonWrap")) {
    $("aircraftDefectReasonWrap").hidden = true;
  }
  if ($("aircraftDefectMessage")) {
    $("aircraftDefectMessage").textContent = "";
    $("aircraftDefectMessage").style.color = "";
    $("aircraftDefectMessage").classList.remove("is-error", "is-success");
  }
}
function resetDefectSection() {
  defectContextAircraftId = "";
  defectContextHasRecord = false;
  hideDefectEditor();
  const sec = $("aircraftDefectsSection");
  if (sec) sec.hidden = true;
  if ($("aircraftDefectList")) $("aircraftDefectList").replaceChildren();
  if ($("aircraftDefectEmpty")) $("aircraftDefectEmpty").hidden = true;
  if ($("aircraftDefectRegisterButton")) {
    $("aircraftDefectRegisterButton").disabled = false;
  }
}
async function populateDefectAircraftSelect(selectedAircraftId) {
  const select = $("aircraftDefectAircraftSelect");
  if (!select) return;
  const tx = db.transaction(["aircraft"], "readonly");
  const allAircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  allAircraft.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  select.replaceChildren();
  select.add(new Option("選択してください", ""));
  const activeList = allAircraft.filter(item => item.status === "使用中");
  for (const item of activeList) {
    select.add(new Option(`${item.name}（${item.registrationMark || "登録記号なし"}）`, item.id));
  }
  if (selectedAircraftId && !activeList.some(item => item.id === selectedAircraftId)) {
    const target = allAircraft.find(item => item.id === selectedAircraftId);
    if (target) {
      const suffix = target.status === "使用停止" ? "（使用停止）" : "";
      select.add(new Option(`${target.name}${suffix}`, target.id));
    }
  }
  select.value = selectedAircraftId || "";
}
async function populateDefectFlightSelect(aircraftId, selectedFlightId) {
  const select = $("aircraftDefectFlightSelect");
  if (!select) return;
  const tx = db.transaction(["flightRecords", "aircraft"], "readonly");
  const allFlights = await requestResult(tx.objectStore("flightRecords").getAll());
  const allAircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  const aircraftNameById = new Map(allAircraft.map(item => [item.id, item.name ?? ""]));
  select.replaceChildren();
  select.add(new Option("選択しない", ""));
  const matchingFlights = aircraftId
  ? allFlights.filter(item => item.aircraftId === aircraftId)
  : [];
  matchingFlights.sort((a, b) => {
      const aMs = a.takeoffAt ? Date.parse(a.takeoffAt) : Number.NaN;
      const bMs = b.takeoffAt ? Date.parse(b.takeoffAt) : Number.NaN;
      if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) return bMs - aMs;
      if (Number.isFinite(aMs) !== Number.isFinite(bMs)) return Number.isFinite(bMs) ? 1 : -1;
      const cA = a.createdAt ? Date.parse(a.createdAt) : 0;
      const cB = b.createdAt ? Date.parse(b.createdAt) : 0;
      return cB - cA;
    });
  for (const item of matchingFlights) {
    select.add(new Option(formatFlightOptionLabel(item, aircraftNameById), item.id));
  }
  if (selectedFlightId) {
    const existsInOptions = [...select.options].some(opt => opt.value === selectedFlightId);
    if (!existsInOptions) {
      const currentFlight = allFlights.find(item => item.id === selectedFlightId);
      const label = currentFlight
      ? formatFlightOptionLabel(currentFlight, aircraftNameById)
      : selectedFlightId;
      select.add(new Option(label, selectedFlightId));
    }
    select.value = selectedFlightId;
  } else {
    select.value = "";
  }
}
async function openDefectCreateForm() {
  if (!defectContextHasRecord || !defectContextAircraftId) return;
  defectFormMode = "create";
  defectEditingId = "";
  defectEditingRevision = null;
  defectEditingUpdatedAt = "";
  defectFixedAircraftId = defectContextAircraftId;
  $("aircraftDefectId").value = "";
  $("aircraftDefectTitle").textContent = "不具合の登録";
  if ($("aircraftDefectReasonWrap")) $("aircraftDefectReasonWrap").hidden = true;
  if ($("aircraftDefectReasonInput")) $("aircraftDefectReasonInput").value = "";
  if ($("aircraftDefectMessage")) {
    $("aircraftDefectMessage").textContent = "";
    $("aircraftDefectMessage").style.color = "";
    $("aircraftDefectMessage").classList.remove("is-error", "is-success");
  }
  await populateDefectAircraftSelect(defectFixedAircraftId);
  await populateDefectFlightSelect(defectFixedAircraftId, "");
  $("aircraftDefectAircraftSelect").disabled = true;
  $("aircraftDefectFlightSelect").disabled = defectActionInProgress;
  $("aircraftDefectDateInput").value = getTodayJapanDateString();
  $("aircraftDefectDateInput").disabled = defectActionInProgress;
  $("aircraftDefectDescInput").value = "";
  $("aircraftDefectDescInput").disabled = defectActionInProgress;
  if ($("aircraftDefectActionDateInput")) {
    $("aircraftDefectActionDateInput").value = "";
    $("aircraftDefectActionDateInput").disabled = defectActionInProgress;
  }
  if ($("aircraftDefectActionDescInput")) {
    $("aircraftDefectActionDescInput").value = "";
    $("aircraftDefectActionDescInput").disabled = defectActionInProgress;
  }
  if ($("aircraftDefectConfirmedByInput")) {
    $("aircraftDefectConfirmedByInput").value = "";
    $("aircraftDefectConfirmedByInput").disabled = defectActionInProgress;
  }
  $("aircraftDefectEditor").hidden = false;
  $("aircraftDefectEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function openDefectEditForm(defectRecord) {
  if (!defectContextHasRecord || !defectRecord) return;
  const tx = db.transaction(["defects"], "readonly");
  const latestDefect = await requestResult(tx.objectStore("defects").get(defectRecord.id));
  await transactionDone(tx);
  if (!latestDefect) {
    await renderAircraft();
    await renderAircraftDefectsSection(defectContextAircraftId);
    hideDefectEditor();
    showDefectMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
    return;
  }
  defectFormMode = "edit";
  defectEditingId = latestDefect.id;
  defectEditingRevision = latestDefect.revision;
  defectEditingUpdatedAt = latestDefect.updatedAt || "";
  defectFixedAircraftId = "";
  $("aircraftDefectId").value = latestDefect.id;
  $("aircraftDefectTitle").textContent = "不具合の編集";
  if ($("aircraftDefectReasonWrap")) $("aircraftDefectReasonWrap").hidden = false;
  if ($("aircraftDefectReasonInput")) {
    $("aircraftDefectReasonInput").value = "";
    $("aircraftDefectReasonInput").disabled = defectActionInProgress;
  }
  if ($("aircraftDefectMessage")) {
    $("aircraftDefectMessage").textContent = "";
    $("aircraftDefectMessage").style.color = "";
    $("aircraftDefectMessage").classList.remove("is-error", "is-success");
  }
  await populateDefectAircraftSelect(latestDefect.aircraftId || "");
  await populateDefectFlightSelect(latestDefect.aircraftId || "", latestDefect.flightRecordId || "");
  $("aircraftDefectAircraftSelect").disabled = defectActionInProgress;
  $("aircraftDefectFlightSelect").disabled = defectActionInProgress;
  $("aircraftDefectDateInput").value = latestDefect.date || "";
  $("aircraftDefectDateInput").disabled = defectActionInProgress;
  $("aircraftDefectDescInput").value = latestDefect.description ?? "";
  $("aircraftDefectDescInput").disabled = defectActionInProgress;
  if ($("aircraftDefectActionDateInput")) {
    $("aircraftDefectActionDateInput").value = latestDefect.actionDate || "";
    $("aircraftDefectActionDateInput").disabled = defectActionInProgress;
  }
  if ($("aircraftDefectActionDescInput")) {
    $("aircraftDefectActionDescInput").value = latestDefect.actionDescription ?? "";
    $("aircraftDefectActionDescInput").disabled = defectActionInProgress;
  }
  if ($("aircraftDefectConfirmedByInput")) {
    $("aircraftDefectConfirmedByInput").value = latestDefect.confirmedBy ?? "";
    $("aircraftDefectConfirmedByInput").disabled = defectActionInProgress;
  }
  $("aircraftDefectEditor").hidden = false;
  $("aircraftDefectEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function renderAircraftDefectsSection(aircraftId) {
  const sec = $("aircraftDefectsSection");
  if (!sec) return;
  defectContextAircraftId = aircraftId || "";
  defectContextHasRecord = Boolean(aircraftId);
  if (!aircraftId) {
    sec.hidden = true;
    hideDefectEditor();
    return;
  }
  sec.hidden = false;
  const tx = db.transaction(["defects", "flightRecords", "aircraft"], "readonly");
  const defects = await requestResult(
    tx.objectStore("defects").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  const allFlights = await requestResult(tx.objectStore("flightRecords").getAll());
  const allAircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  defects.sort(compareDefectRecords);
  const flightById = new Map(allFlights.map(item => [item.id, item]));
  const aircraftNameById = new Map(allAircraft.map(item => [item.id, item.name ?? ""]));
  const listEl = $("aircraftDefectList");
  const emptyEl = $("aircraftDefectEmpty");
  if (!listEl || !emptyEl) return;
  listEl.replaceChildren();
  if (defects.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  for (const defect of defects) {
    const item = document.createElement("div");
    item.className = "defect-item";
    const meta = document.createElement("div");
    meta.className = "defect-meta";
    meta.textContent = defect.date || "";
    const desc = document.createElement("div");
    desc.className = "defect-desc";
    desc.textContent = defect.description ?? "";
    item.append(meta, desc);
    if (defect.actionDate) {
      const actionMeta = document.createElement("div");
      actionMeta.className = "defect-meta";
      actionMeta.textContent = defect.actionDate;
      const actionDesc = document.createElement("div");
      actionDesc.className = "defect-desc";
      actionDesc.textContent = defect.actionDescription ?? "";
      item.append(actionMeta, actionDesc);
    }
    if (defect.flightRecordId && flightById.has(defect.flightRecordId)) {
      const linkedFlight = flightById.get(defect.flightRecordId);
      const flightMeta = document.createElement("div");
      flightMeta.className = "defect-meta";
      flightMeta.textContent = `関係する飛行記録：${formatFlightOptionLabel(linkedFlight, aircraftNameById)}`;
      item.append(flightMeta);
    }
    const actions = document.createElement("div");
    actions.className = "defect-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "subtle";
    editBtn.textContent = "編集";
    editBtn.disabled = defectActionInProgress;
    editBtn.addEventListener("click", () => openDefectEditForm(defect));
    actions.append(editBtn);
    item.append(actions);
    listEl.append(item);
  }
}
async function saveAircraftDefect() {
  if (defectActionInProgress || !defectContextHasRecord) return;
  if (defectFormMode !== "create" && defectFormMode !== "edit") return;
  defectActionInProgress = true;
  showDefectMessage("");
  if ($("aircraftDefectSaveButton")) $("aircraftDefectSaveButton").disabled = true;
  if ($("aircraftDefectRegisterButton")) $("aircraftDefectRegisterButton").disabled = true;
  try {
    if (defectFormMode === "create") {
      const aircraftId = defectFixedAircraftId;
      const rawDate = $("aircraftDefectDateInput") ? $("aircraftDefectDateInput").value.trim() : "";
      const rawDesc = $("aircraftDefectDescInput") ? $("aircraftDefectDescInput").value : "";
      const rawActionDate = $("aircraftDefectActionDateInput") ? $("aircraftDefectActionDateInput").value.trim() : "";
      const rawActionDesc = $("aircraftDefectActionDescInput") ? $("aircraftDefectActionDescInput").value : "";
      const rawConfirmedBy = $("aircraftDefectConfirmedByInput") ? $("aircraftDefectConfirmedByInput").value : "";
      const selectedFlightRecordId = $("aircraftDefectFlightSelect") ? $("aircraftDefectFlightSelect").value : "";
      if (!aircraftId) {
        showDefectMessage("対象の機体が見つかりません。", true);
        return;
      }
      if (!rawDate) {
        showDefectMessage("日付を入力してください。", true);
        return;
      }
      if (!isValidJapanDateString(rawDate)) {
        showDefectMessage("存在しない日付です。日付を確認してください。", true);
        return;
      }
      const trimmedDesc = rawDesc.trim();
      if (!trimmedDesc) {
        showDefectMessage("不具合の内容を入力してください。", true);
        return;
      }
      if (trimmedDesc.length > 3000) {
        showDefectMessage("保存に失敗しました。", true);
        return;
      }
      if (rawActionDate && !isValidJapanDateString(rawActionDate)) {
        showDefectMessage("存在しない日付です。日付を確認してください。", true);
        return;
      }
      const trimmedActionDesc = rawActionDesc.trim();
      if (trimmedActionDesc.length > 3000) {
        showDefectMessage("保存に失敗しました。", true);
        return;
      }
      const trimmedConfirmedBy = rawConfirmedBy.trim();
      // 工程16・変更5：処置あり＋確認者空欄なら確認する。
      if (!checkDefectConfirmer(rawActionDate, trimmedActionDesc, trimmedConfirmedBy)) return;
      const now = new Date().toISOString();
      const newDefect = {
        id: uuidV4(),
        aircraftId,
        flightRecordId: selectedFlightRecordId || "",
        date: rawDate,
        description: trimmedDesc,
        actionDate: rawActionDate,
        actionDescription: trimmedActionDesc,
        confirmedBy: trimmedConfirmedBy,
        revision: 1,
        createdAt: now,
        updatedAt: now
      };
      const tx = db.transaction(["aircraft", "flightRecords", "defects"], "readwrite");
      let failureReason = "";
      const done = createTransactionWaiter(tx, () => failureReason);
      const aircraftRecord = await requestResult(tx.objectStore("aircraft").get(aircraftId));
      if (!aircraftRecord) {
        failureReason = "対象の機体が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        showDefectMessage(failureReason, true);
        return;
      }
      if (newDefect.flightRecordId) {
        const flightRecord = await requestResult(tx.objectStore("flightRecords").get(newDefect.flightRecordId));
        if (!flightRecord || flightRecord.aircraftId !== aircraftId) {
          failureReason = "関係する飛行記録は、この機体の飛行記録から選んでください。";
          tx.abort();
          try { await done; } catch (_) {}
          showDefectMessage(failureReason, true);
          return;
        }
      }
      tx.objectStore("defects").add(newDefect);
      await done;
      await renderAircraft();
      await renderAircraftDefectsSection(defectContextAircraftId);
      hideDefectEditor();
      showDefectMessage("不具合を登録しました。", false);
      return;
    }
    // 編集モード
    const id = $("aircraftDefectId") ? $("aircraftDefectId").value : defectEditingId;
    const selectedAircraftId = $("aircraftDefectAircraftSelect") ? $("aircraftDefectAircraftSelect").value : "";
    const rawDate = $("aircraftDefectDateInput") ? $("aircraftDefectDateInput").value.trim() : "";
    const rawDesc = $("aircraftDefectDescInput") ? $("aircraftDefectDescInput").value : "";
    const rawActionDate = $("aircraftDefectActionDateInput") ? $("aircraftDefectActionDateInput").value.trim() : "";
    const rawActionDesc = $("aircraftDefectActionDescInput") ? $("aircraftDefectActionDescInput").value : "";
    const rawConfirmedBy = $("aircraftDefectConfirmedByInput") ? $("aircraftDefectConfirmedByInput").value : "";
    const selectedFlightRecordId = $("aircraftDefectFlightSelect") ? $("aircraftDefectFlightSelect").value : "";
    const rawReason = $("aircraftDefectReasonInput") ? $("aircraftDefectReasonInput").value : "";
    if (!selectedAircraftId) {
      showDefectMessage("機体を選択してください。", true);
      return;
    }
    if (!rawDate) {
      showDefectMessage("日付を入力してください。", true);
      return;
    }
    if (!isValidJapanDateString(rawDate)) {
      showDefectMessage("存在しない日付です。日付を確認してください。", true);
      return;
    }
    const trimmedDesc = rawDesc.trim();
    if (!trimmedDesc) {
      showDefectMessage("不具合の内容を入力してください。", true);
      return;
    }
    if (trimmedDesc.length > 3000) {
      showDefectMessage("保存に失敗しました。", true);
      return;
    }
    if (rawActionDate && !isValidJapanDateString(rawActionDate)) {
      showDefectMessage("存在しない日付です。日付を確認してください。", true);
      return;
    }
    const trimmedActionDesc = rawActionDesc.trim();
    if (trimmedActionDesc.length > 3000) {
      showDefectMessage("保存に失敗しました。", true);
      return;
    }
    const trimmedConfirmedBy = rawConfirmedBy.trim();
    // 工程16・変更5：処置あり＋確認者空欄なら確認する。
    if (!checkDefectConfirmer(rawActionDate, trimmedActionDesc, trimmedConfirmedBy)) return;
    const tx = db.transaction(["defects", "editHistories", "aircraft", "flightRecords"], "readwrite");
    let failureReason = "";
    let isDeletedConflict = false;
    const done = createTransactionWaiter(tx, () => failureReason);
    const defectStore = tx.objectStore("defects");
    const historyStore = tx.objectStore("editHistories");
    const aircraftStore = tx.objectStore("aircraft");
    const flightStore = tx.objectStore("flightRecords");
    const current = await requestResult(defectStore.get(id));
    if (!current) {
      isDeletedConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderAircraft();
      await renderAircraftDefectsSection(defectContextAircraftId);
      hideDefectEditor();
      showDefectMessage(failureReason, true);
      return;
    }
    const updatedAtChanged = defectEditingUpdatedAt !== "" && (current.updatedAt || "") !== defectEditingUpdatedAt;
    const revisionChanged = defectEditingRevision !== null && current.revision !== defectEditingRevision;
    if (updatedAtChanged || revisionChanged) {
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderAircraft();
      await renderAircraftDefectsSection(defectContextAircraftId);
      hideDefectEditor();
      showDefectMessage(failureReason, true);
      return;
    }
    const nextFlightRecordId = selectedFlightRecordId || "";
    const aircraftChanged = (current.aircraftId || "") !== selectedAircraftId;
    const flightLinkChanged = (current.flightRecordId || "") !== nextFlightRecordId;
    if (aircraftChanged || flightLinkChanged) {
      const targetAircraft = await requestResult(aircraftStore.get(selectedAircraftId));
      if (!targetAircraft) {
        failureReason = "対象の機体が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        showDefectMessage(failureReason, true);
        return;
      }
      if (nextFlightRecordId) {
        const linkedFlight = await requestResult(flightStore.get(nextFlightRecordId));
        if (!linkedFlight || linkedFlight.aircraftId !== selectedAircraftId) {
          failureReason = "関係する飛行記録は、この機体の飛行記録から選んでください。";
          tx.abort();
          try { await done; } catch (_) {}
          showDefectMessage(failureReason, true);
          return;
        }
      }
    }
    const noChanges =
    (current.aircraftId || "") === selectedAircraftId &&
    (current.date || "") === rawDate &&
    (current.description ?? "") === trimmedDesc &&
    (current.actionDate || "") === rawActionDate &&
    (current.actionDescription ?? "") === trimmedActionDesc &&
    (current.confirmedBy ?? "") === trimmedConfirmedBy &&
    (current.flightRecordId || "") === nextFlightRecordId;
    if (noChanges) {
      failureReason = "変更箇所がありません。保存・履歴追加・更新日時の変更は行いません。";
      tx.abort();
      try { await done; } catch (_) {}
      showDefectMessage(failureReason, false);
      return;
    }
    const trimmedReason = rawReason.trim();
    if (!trimmedReason) {
      failureReason = "編集理由を入力してください。";
      tx.abort();
      try { await done; } catch (_) {}
      showDefectMessage(failureReason, true);
      return;
    }
    const now = new Date().toISOString();
    const baseRevision = Number.isFinite(Number(current.revision)) ? Number(current.revision) : 1;
    const beforeData = structuredClone(current);
    const updatedDefect = {
      ...current,
      aircraftId: selectedAircraftId,
      flightRecordId: nextFlightRecordId,
      date: rawDate,
      description: trimmedDesc,
      actionDate: rawActionDate,
      actionDescription: trimmedActionDesc,
      confirmedBy: trimmedConfirmedBy,
      revision: baseRevision + 1,
      updatedAt: now
    };
    historyStore.add({
        id: uuidV4(),
        recordType: "defect",
        recordId: current.id,
        previousRevision: baseRevision,
        beforeData,
        editedAt: now,
        editReason: trimmedReason
      });
    defectStore.put(updatedDefect);
    await done;
    await renderAircraft();
    await renderAircraftDefectsSection(defectContextAircraftId);
    hideDefectEditor();
    showDefectMessage("不具合を保存しました。", false);
  } catch (error) {
    if ($("aircraftDefectMessage")?.textContent === "") {
      showDefectMessage("保存に失敗しました。", true);
    }
  } finally {
    defectActionInProgress = false;
    if ($("aircraftDefectSaveButton")) $("aircraftDefectSaveButton").disabled = false;
    if ($("aircraftDefectRegisterButton")) $("aircraftDefectRegisterButton").disabled = false;
    // 持ち越し修正1（点検と同じ型）：保存の途中で再描画された一覧の
    // 行ボタンが無効のまま残らないよう、フラグが戻った状態で描き直す。
    if (defectContextHasRecord) {
      try {
        await renderAircraftDefectsSection(defectContextAircraftId);
      } catch (_) {
        // 一覧の描き直しに失敗しても保存結果の表示は妨げない。
      }
    }
  }
}
function hideInspectionEditor() {
  inspectionFormMode = "";
  inspectionEditingId = "";
  inspectionEditingRevision = null;
  inspectionEditingUpdatedAt = "";
  inspectionFixedAircraftId = "";
  const box = $("aircraftInspectionEditor");
  if (box) box.hidden = true;
  if ($("aircraftInspectionId")) $("aircraftInspectionId").value = "";
  if ($("aircraftInspectionTitle")) $("aircraftInspectionTitle").textContent = "";
  if ($("aircraftInspectionAircraftSelect")) {
    $("aircraftInspectionAircraftSelect").replaceChildren();
    $("aircraftInspectionAircraftSelect").disabled = false;
  }
  if ($("aircraftInspectionDateInput")) {
    $("aircraftInspectionDateInput").value = "";
    $("aircraftInspectionDateInput").disabled = false;
  }
  if ($("aircraftInspectionPlaceInput")) {
    $("aircraftInspectionPlaceInput").value = "";
    $("aircraftInspectionPlaceInput").disabled = false;
  }
  if ($("aircraftInspectionPilotSelect")) {
    $("aircraftInspectionPilotSelect").replaceChildren();
    $("aircraftInspectionPilotSelect").disabled = false;
  }
  if ($("aircraftInspectionItems")) {
    $("aircraftInspectionItems").replaceChildren();
  }
  if ($("aircraftInspectionNotesInput")) {
    $("aircraftInspectionNotesInput").value = "";
    $("aircraftInspectionNotesInput").disabled = false;
  }
  if ($("aircraftInspectionReasonInput")) {
    $("aircraftInspectionReasonInput").value = "";
    $("aircraftInspectionReasonInput").disabled = false;
  }
  if ($("aircraftInspectionReasonWrap")) {
    $("aircraftInspectionReasonWrap").hidden = true;
  }
  if ($("aircraftInspectionMessage")) {
    $("aircraftInspectionMessage").textContent = "";
    $("aircraftInspectionMessage").style.color = "";
    $("aircraftInspectionMessage").classList.remove("is-error", "is-success");
  }
}
function resetInspectionSection() {
  hideInspectionEditor();
  const sec = $("aircraftInspectionsSection");
  if (sec) sec.hidden = true;
  if ($("aircraftInspectionList")) $("aircraftInspectionList").replaceChildren();
  if ($("aircraftInspectionEmpty")) $("aircraftInspectionEmpty").hidden = true;
  if ($("aircraftInspectionRegisterButton")) {
    $("aircraftInspectionRegisterButton").disabled = false;
  }
}
async function populateInspectionAircraftSelect(selectedAircraftId) {
  const select = $("aircraftInspectionAircraftSelect");
  if (!select) return;
  const tx = db.transaction(["aircraft"], "readonly");
  const allAircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  allAircraft.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  select.replaceChildren();
  select.add(new Option("選択してください", ""));
  const activeList = allAircraft.filter(item => item.status === "使用中");
  for (const item of activeList) {
    select.add(new Option(`${item.name}（${item.registrationMark || "登録記号なし"}）`, item.id));
  }
  if (selectedAircraftId && !activeList.some(item => item.id === selectedAircraftId)) {
    const target = allAircraft.find(item => item.id === selectedAircraftId);
    if (target) {
      const suffix = target.status === "使用停止" ? "（使用停止）" : "";
      select.add(new Option(`${target.name}${suffix}`, target.id));
    }
  }
  select.value = selectedAircraftId || "";
}
async function populateInspectionPilotSelect(selectedPilotId) {
  const select = $("aircraftInspectionPilotSelect");
  if (!select) return;
  const tx = db.transaction(["pilots"], "readonly");
  const allPilots = await requestResult(tx.objectStore("pilots").getAll());
  await transactionDone(tx);
  select.replaceChildren();
  select.add(new Option("選択してください", ""));
  const activeList = allPilots.filter(item => item.status === "使用中");
  for (const item of activeList) {
    select.add(new Option(item.name, item.id));
  }
  if (selectedPilotId && !activeList.some(item => item.id === selectedPilotId)) {
    const target = allPilots.find(item => item.id === selectedPilotId);
    if (target) {
      const suffix = target.status === "使用停止" ? "（使用停止）" : "";
      select.add(new Option(`${target.name}${suffix}`, target.id));
    }
  }
  select.value = selectedPilotId || "";
}
function buildInspectionItemInputs(savedResults) {
  const container = $("aircraftInspectionItems");
  if (!container) return;
  // 工程17・C-1：点検項目の考え方の案内（下書き定数から出す）。
  if ($("aircraftInspectionItemsNote")) {
    $("aircraftInspectionItemsNote").textContent = INSPECTION_ITEMS_NOTE_TEXT;
  }
  container.replaceChildren();
  for (const item of INSPECTION_ITEMS) {
    const row = document.createElement("div");
    row.className = "inspection-item-row";
    const title = document.createElement("div");
    title.className = "inspection-item-title";
    title.textContent = `${item.name}（${item.focus}）`;
    row.append(title);
    const radios = document.createElement("div");
    radios.className = "inspection-radios";
    for (const result of INSPECTION_RESULTS) {
      const label = document.createElement("label");
      label.className = "inspection-radio-label";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = `inspectionResult_${item.key}`;
      input.value = result;
      input.checked = savedResults?.[item.key]?.result === result;
      input.disabled = inspectionActionInProgress;
      label.append(input, result);
      radios.append(label);
    }
    row.append(radios);
    const remarkLabel = document.createElement("label");
    remarkLabel.className = "inspection-remark-label";
    remarkLabel.textContent = "備考";
    const remarkInput = document.createElement("input");
    remarkInput.type = "text";
    remarkInput.maxLength = 100;
    remarkInput.id = `aircraftInspectionRemark_${item.key}`;
    remarkInput.value = savedResults?.[item.key]?.remark ?? "";
    remarkInput.disabled = inspectionActionInProgress;
    remarkLabel.append(remarkInput);
    row.append(remarkLabel);
    container.append(row);
  }
}
function collectInspectionResults() {
  const results = {};
  for (const item of INSPECTION_ITEMS) {
    const checked = document.querySelector(`input[name="inspectionResult_${item.key}"]:checked`);
    const remarkInput = $(`aircraftInspectionRemark_${item.key}`);
    results[item.key] = {
      result: checked ? checked.value : "",
      remark: remarkInput ? remarkInput.value.trim() : ""
    };
  }
  return results;
}
function normalizeInspectionResults(results) {
  const normalized = {};
  for (const item of INSPECTION_ITEMS) {
    normalized[item.key] = {
      result: results?.[item.key]?.result || "",
      remark: results?.[item.key]?.remark ?? ""
    };
  }
  return normalized;
}
async function openInspectionCreateForm() {
  if (!defectContextHasRecord || !defectContextAircraftId) return;
  inspectionFormMode = "create";
  inspectionEditingId = "";
  inspectionEditingRevision = null;
  inspectionEditingUpdatedAt = "";
  inspectionFixedAircraftId = defectContextAircraftId;
  $("aircraftInspectionId").value = "";
  $("aircraftInspectionTitle").textContent = "日常点検の登録";
  if ($("aircraftInspectionReasonWrap")) $("aircraftInspectionReasonWrap").hidden = true;
  if ($("aircraftInspectionReasonInput")) $("aircraftInspectionReasonInput").value = "";
  if ($("aircraftInspectionMessage")) {
    $("aircraftInspectionMessage").textContent = "";
    $("aircraftInspectionMessage").style.color = "";
    $("aircraftInspectionMessage").classList.remove("is-error", "is-success");
  }
  await populateInspectionAircraftSelect(inspectionFixedAircraftId);
  await populateInspectionPilotSelect("");
  $("aircraftInspectionAircraftSelect").disabled = true;
  $("aircraftInspectionPilotSelect").disabled = inspectionActionInProgress;
  $("aircraftInspectionDateInput").value = getTodayJapanDateString();
  $("aircraftInspectionDateInput").disabled = inspectionActionInProgress;
  $("aircraftInspectionPlaceInput").value = "";
  $("aircraftInspectionPlaceInput").disabled = inspectionActionInProgress;
  buildInspectionItemInputs(null);
  $("aircraftInspectionNotesInput").value = "";
  $("aircraftInspectionNotesInput").disabled = inspectionActionInProgress;
  $("aircraftInspectionEditor").hidden = false;
  $("aircraftInspectionEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function openInspectionEditForm(inspectionRecord) {
  if (!defectContextHasRecord || !inspectionRecord) return;
  const tx = db.transaction(["inspections"], "readonly");
  const latestInspection = await requestResult(tx.objectStore("inspections").get(inspectionRecord.id));
  await transactionDone(tx);
  if (!latestInspection) {
    await renderAircraft();
    await renderAircraftInspectionsSection(defectContextAircraftId);
    hideInspectionEditor();
    showInspectionMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
    return;
  }
  inspectionFormMode = "edit";
  inspectionEditingId = latestInspection.id;
  inspectionEditingRevision = latestInspection.revision;
  inspectionEditingUpdatedAt = latestInspection.updatedAt || "";
  inspectionFixedAircraftId = "";
  $("aircraftInspectionId").value = latestInspection.id;
  $("aircraftInspectionTitle").textContent = "日常点検の編集";
  if ($("aircraftInspectionReasonWrap")) $("aircraftInspectionReasonWrap").hidden = false;
  if ($("aircraftInspectionReasonInput")) {
    $("aircraftInspectionReasonInput").value = "";
    $("aircraftInspectionReasonInput").disabled = inspectionActionInProgress;
  }
  if ($("aircraftInspectionMessage")) {
    $("aircraftInspectionMessage").textContent = "";
    $("aircraftInspectionMessage").style.color = "";
    $("aircraftInspectionMessage").classList.remove("is-error", "is-success");
  }
  await populateInspectionAircraftSelect(latestInspection.aircraftId || "");
  await populateInspectionPilotSelect(latestInspection.pilotId || "");
  $("aircraftInspectionAircraftSelect").disabled = inspectionActionInProgress;
  $("aircraftInspectionPilotSelect").disabled = inspectionActionInProgress;
  $("aircraftInspectionDateInput").value = latestInspection.date || "";
  $("aircraftInspectionDateInput").disabled = inspectionActionInProgress;
  $("aircraftInspectionPlaceInput").value = latestInspection.place ?? "";
  $("aircraftInspectionPlaceInput").disabled = inspectionActionInProgress;
  buildInspectionItemInputs(latestInspection.results);
  $("aircraftInspectionNotesInput").value = latestInspection.notes ?? "";
  $("aircraftInspectionNotesInput").disabled = inspectionActionInProgress;
  $("aircraftInspectionEditor").hidden = false;
  $("aircraftInspectionEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function renderAircraftInspectionsSection(aircraftId) {
  const sec = $("aircraftInspectionsSection");
  if (!sec) return;
  defectContextAircraftId = aircraftId || "";
  defectContextHasRecord = Boolean(aircraftId);
  if (!aircraftId) {
    sec.hidden = true;
    hideInspectionEditor();
    return;
  }
  sec.hidden = false;
  const tx = db.transaction(["inspections"], "readonly");
  const inspections = await requestResult(
    tx.objectStore("inspections").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  await transactionDone(tx);
  inspections.sort(compareDefectRecords);
  const listEl = $("aircraftInspectionList");
  const emptyEl = $("aircraftInspectionEmpty");
  if (!listEl || !emptyEl) return;
  listEl.replaceChildren();
  if (inspections.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  for (const inspection of inspections) {
    const item = document.createElement("div");
    item.className = "defect-item";
    const meta = document.createElement("div");
    meta.className = "defect-meta";
    meta.textContent = `${inspection.date || ""}｜${inspection.inspectorName || ""}`;
    item.append(meta);
    const abnormalNames = INSPECTION_ITEMS
      .filter(def => inspection.results?.[def.key]?.result === "異常")
      .map(def => def.name);
    if (abnormalNames.length > 0) {
      const abnormal = document.createElement("div");
      abnormal.className = "defect-meta";
      abnormal.textContent = abnormalNames.join("、");
      item.append(abnormal);
    }
    const actions = document.createElement("div");
    actions.className = "defect-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "subtle";
    editBtn.textContent = "編集";
    editBtn.disabled = inspectionActionInProgress;
    editBtn.addEventListener("click", () => openInspectionEditForm(inspection));
    actions.append(editBtn);
    const pdfBtn = document.createElement("button");
    pdfBtn.type = "button";
    pdfBtn.className = "subtle";
    pdfBtn.textContent = "PDF出力";
    pdfBtn.disabled = inspectionActionInProgress;
    pdfBtn.addEventListener("click", () => {
      location.href = `./pdf.html?form=2&inspection=${encodeURIComponent(inspection.id)}`;
    });
    actions.append(pdfBtn);
    item.append(actions);
    listEl.append(item);
  }
}
async function saveAircraftInspection() {
  if (inspectionActionInProgress || !defectContextHasRecord) return;
  if (inspectionFormMode !== "create" && inspectionFormMode !== "edit") return;
  inspectionActionInProgress = true;
  showInspectionMessage("");
  if ($("aircraftInspectionSaveButton")) $("aircraftInspectionSaveButton").disabled = true;
  if ($("aircraftInspectionRegisterButton")) $("aircraftInspectionRegisterButton").disabled = true;
  try {
    if (inspectionFormMode === "create") {
      const aircraftId = inspectionFixedAircraftId;
      const rawDate = $("aircraftInspectionDateInput") ? $("aircraftInspectionDateInput").value.trim() : "";
      const rawPlace = $("aircraftInspectionPlaceInput") ? $("aircraftInspectionPlaceInput").value : "";
      const selectedPilotId = $("aircraftInspectionPilotSelect") ? $("aircraftInspectionPilotSelect").value : "";
      const results = collectInspectionResults();
      const rawNotes = $("aircraftInspectionNotesInput") ? $("aircraftInspectionNotesInput").value : "";
      if (!aircraftId) {
        showInspectionMessage("対象の機体が見つかりません。", true);
        return;
      }
      if (!rawDate) {
        showInspectionMessage("日付を入力してください。", true);
        return;
      }
      if (!isValidJapanDateString(rawDate)) {
        showInspectionMessage("存在しない日付です。日付を確認してください。", true);
        return;
      }
      if (INSPECTION_ITEMS.some(item => !results[item.key].result)) {
        showInspectionMessage("点検項目の結果をすべて選んでください。", true);
        return;
      }
      const trimmedNotes = rawNotes.trim();
      const abnormalItems = INSPECTION_ITEMS.filter(item => results[item.key].result === "異常");
      if (abnormalItems.length > 0 && !trimmedNotes &&
          abnormalItems.some(item => !results[item.key].remark)) {
        showInspectionMessage("異常の項目がある場合は、特記事項か備考を入力してください。", true);
        return;
      }
      const trimmedPlace = rawPlace.trim();
      if (!trimmedPlace) {
        showInspectionMessage("実施場所を入力してください。", true);
        return;
      }
      if (!selectedPilotId) {
        showInspectionMessage("実施者を選んでください。", true);
        return;
      }
      if (rawNotes.length > 3000) {
        showInspectionMessage("保存に失敗しました。", true);
        return;
      }
      const now = new Date().toISOString();
      const tx = db.transaction(["aircraft", "pilots", "inspections", "flightRecords"], "readwrite");
      let failureReason = "";
      const done = createTransactionWaiter(tx, () => failureReason);
      const aircraftRecord = await requestResult(tx.objectStore("aircraft").get(aircraftId));
      if (!aircraftRecord) {
        failureReason = "対象の機体が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        showInspectionMessage(failureReason, true);
        return;
      }
      const pilotRecord = await requestResult(tx.objectStore("pilots").get(selectedPilotId));
      if (!pilotRecord) {
        failureReason = "保存に失敗しました。";
        tx.abort();
        try { await done; } catch (_) {}
        showInspectionMessage(failureReason, true);
        return;
      }
      const flightRecordsForInspection = await requestResult(
        tx.objectStore("flightRecords").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
      );
      const totalFlightMinutesAtInspection = calculateAircraftTotalFlightMinutes(aircraftRecord, flightRecordsForInspection);
      const newInspection = {
        id: uuidV4(),
        aircraftId,
        totalFlightMinutesAtInspection,
        date: rawDate,
        place: trimmedPlace,
        pilotId: selectedPilotId,
        inspectorName: pilotRecord.name ?? "",
        results,
        notes: trimmedNotes,
        revision: 1,
        createdAt: now,
        updatedAt: now
      };
      tx.objectStore("inspections").add(newInspection);
      await done;
      await renderAircraft();
      await renderAircraftInspectionsSection(defectContextAircraftId);
      hideInspectionEditor();
      showInspectionMessage("日常点検を登録しました。", false);
      return;
    }
    // 編集モード
    const id = $("aircraftInspectionId") ? $("aircraftInspectionId").value : inspectionEditingId;
    const selectedAircraftId = $("aircraftInspectionAircraftSelect") ? $("aircraftInspectionAircraftSelect").value : "";
    const rawDate = $("aircraftInspectionDateInput") ? $("aircraftInspectionDateInput").value.trim() : "";
    const rawPlace = $("aircraftInspectionPlaceInput") ? $("aircraftInspectionPlaceInput").value : "";
    const selectedPilotId = $("aircraftInspectionPilotSelect") ? $("aircraftInspectionPilotSelect").value : "";
    const results = collectInspectionResults();
    const rawNotes = $("aircraftInspectionNotesInput") ? $("aircraftInspectionNotesInput").value : "";
    const rawReason = $("aircraftInspectionReasonInput") ? $("aircraftInspectionReasonInput").value : "";
    if (!selectedAircraftId) {
      showInspectionMessage("機体を選択してください。", true);
      return;
    }
    if (!rawDate) {
      showInspectionMessage("日付を入力してください。", true);
      return;
    }
    if (!isValidJapanDateString(rawDate)) {
      showInspectionMessage("存在しない日付です。日付を確認してください。", true);
      return;
    }
    if (INSPECTION_ITEMS.some(item => !results[item.key].result)) {
      showInspectionMessage("点検項目の結果をすべて選んでください。", true);
      return;
    }
    const trimmedNotes = rawNotes.trim();
    const abnormalItems = INSPECTION_ITEMS.filter(item => results[item.key].result === "異常");
    if (abnormalItems.length > 0 && !trimmedNotes &&
        abnormalItems.some(item => !results[item.key].remark)) {
      showInspectionMessage("異常の項目がある場合は、特記事項か備考を入力してください。", true);
      return;
    }
    const trimmedPlace = rawPlace.trim();
    if (!trimmedPlace) {
      showInspectionMessage("実施場所を入力してください。", true);
      return;
    }
    if (!selectedPilotId) {
      showInspectionMessage("実施者を選んでください。", true);
      return;
    }
    if (rawNotes.length > 3000) {
      showInspectionMessage("保存に失敗しました。", true);
      return;
    }
    const tx = db.transaction(["inspections", "editHistories", "pilots"], "readwrite");
    let failureReason = "";
    let isDeletedConflict = false;
    const done = createTransactionWaiter(tx, () => failureReason);
    const inspectionStore = tx.objectStore("inspections");
    const historyStore = tx.objectStore("editHistories");
    const current = await requestResult(inspectionStore.get(id));
    if (!current) {
      isDeletedConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderAircraft();
      await renderAircraftInspectionsSection(defectContextAircraftId);
      hideInspectionEditor();
      showInspectionMessage(failureReason, true);
      return;
    }
    const updatedAtChanged = inspectionEditingUpdatedAt !== "" && (current.updatedAt || "") !== inspectionEditingUpdatedAt;
    const revisionChanged = inspectionEditingRevision !== null && current.revision !== inspectionEditingRevision;
    if (updatedAtChanged || revisionChanged) {
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderAircraft();
      await renderAircraftInspectionsSection(defectContextAircraftId);
      hideInspectionEditor();
      showInspectionMessage(failureReason, true);
      return;
    }
    const pilotRecord = await requestResult(tx.objectStore("pilots").get(selectedPilotId));
    if (!pilotRecord) {
      failureReason = "保存に失敗しました。";
      tx.abort();
      try { await done; } catch (_) {}
      showInspectionMessage(failureReason, true);
      return;
    }
    const nextInspectorName = (current.pilotId || "") === selectedPilotId
      ? (current.inspectorName ?? (pilotRecord.name ?? ""))
      : (pilotRecord.name ?? "");
    const noChanges =
    (current.aircraftId || "") === selectedAircraftId &&
    (current.date || "") === rawDate &&
    (current.place ?? "") === trimmedPlace &&
    (current.pilotId || "") === selectedPilotId &&
    JSON.stringify(normalizeInspectionResults(current.results)) === JSON.stringify(results) &&
    (current.notes ?? "") === trimmedNotes;
    if (noChanges) {
      failureReason = "変更箇所がありません。保存・履歴追加・更新日時の変更は行いません。";
      tx.abort();
      try { await done; } catch (_) {}
      showInspectionMessage(failureReason, false);
      return;
    }
    const trimmedReason = rawReason.trim();
    if (!trimmedReason) {
      failureReason = "編集理由を入力してください。";
      tx.abort();
      try { await done; } catch (_) {}
      showInspectionMessage(failureReason, true);
      return;
    }
    const now = new Date().toISOString();
    const baseRevision = Number.isFinite(Number(current.revision)) ? Number(current.revision) : 1;
    const beforeData = structuredClone(current);
    const updatedInspection = {
      ...current,
      aircraftId: selectedAircraftId,
      date: rawDate,
      place: trimmedPlace,
      pilotId: selectedPilotId,
      inspectorName: nextInspectorName,
      results,
      notes: trimmedNotes,
      revision: baseRevision + 1,
      updatedAt: now
    };
    historyStore.add({
        id: uuidV4(),
        recordType: "inspection",
        recordId: current.id,
        previousRevision: baseRevision,
        beforeData,
        editedAt: now,
        editReason: trimmedReason
      });
    inspectionStore.put(updatedInspection);
    await done;
    await renderAircraft();
    await renderAircraftInspectionsSection(defectContextAircraftId);
    hideInspectionEditor();
    showInspectionMessage("日常点検を保存しました。", false);
  } catch (error) {
    if ($("aircraftInspectionMessage")?.textContent === "") {
      showInspectionMessage("保存に失敗しました。", true);
    }
  } finally {
    inspectionActionInProgress = false;
    if ($("aircraftInspectionSaveButton")) $("aircraftInspectionSaveButton").disabled = false;
    if ($("aircraftInspectionRegisterButton")) $("aircraftInspectionRegisterButton").disabled = false;
    // 持ち越し修正1：保存の途中で再描画された一覧の行ボタン（編集・
    // PDF出力）は、描画時点のフラグで無効になったまま残るため、
    // フラグが戻った状態でもう一度描き直して有効状態に戻す。
    if (defectContextHasRecord) {
      try {
        await renderAircraftInspectionsSection(defectContextAircraftId);
      } catch (_) {
        // 一覧の描き直しに失敗しても保存結果の表示は妨げない。
      }
    }
  }
}
function hideMaintenanceEditor() {
  maintenanceFormMode = "";
  maintenanceEditingId = "";
  maintenanceEditingRevision = null;
  maintenanceEditingUpdatedAt = "";
  maintenanceFixedAircraftId = "";
  maintenanceEditingDate = "";
  maintenanceEditingAircraftId = "";
  const box = $("aircraftMaintenanceEditor");
  if (box) box.hidden = true;
  if ($("aircraftMaintenanceId")) $("aircraftMaintenanceId").value = "";
  if ($("aircraftMaintenanceTitle")) $("aircraftMaintenanceTitle").textContent = "";
  if ($("aircraftMaintenanceAircraftSelect")) {
    $("aircraftMaintenanceAircraftSelect").replaceChildren();
    $("aircraftMaintenanceAircraftSelect").disabled = false;
  }
  if ($("aircraftMaintenanceDateInput")) {
    $("aircraftMaintenanceDateInput").value = "";
    $("aircraftMaintenanceDateInput").disabled = false;
  }
  if ($("aircraftMaintenancePlaceInput")) {
    $("aircraftMaintenancePlaceInput").value = "";
    $("aircraftMaintenancePlaceInput").disabled = false;
  }
  if ($("aircraftMaintenanceEngineerInput")) {
    $("aircraftMaintenanceEngineerInput").value = "";
    $("aircraftMaintenanceEngineerInput").disabled = false;
  }
  if ($("aircraftMaintenanceContentInput")) {
    $("aircraftMaintenanceContentInput").value = "";
    $("aircraftMaintenanceContentInput").disabled = false;
  }
  if ($("aircraftMaintenanceReasonInput")) {
    $("aircraftMaintenanceReasonInput").value = "";
    $("aircraftMaintenanceReasonInput").disabled = false;
  }
  setMaintenanceTotalInputs(null);
  if ($("aircraftMaintenanceRemarksInput")) {
    $("aircraftMaintenanceRemarksInput").value = "";
    $("aircraftMaintenanceRemarksInput").disabled = false;
  }
  if ($("aircraftMaintenanceEditReasonInput")) {
    $("aircraftMaintenanceEditReasonInput").value = "";
    $("aircraftMaintenanceEditReasonInput").disabled = false;
  }
  if ($("aircraftMaintenanceEditReasonWrap")) {
    $("aircraftMaintenanceEditReasonWrap").hidden = true;
  }
  if ($("aircraftMaintenanceMessage")) {
    $("aircraftMaintenanceMessage").textContent = "";
    $("aircraftMaintenanceMessage").style.color = "";
    $("aircraftMaintenanceMessage").classList.remove("is-error", "is-success");
  }
}
function resetMaintenanceSection() {
  hideMaintenanceEditor();
  const sec = $("aircraftMaintenanceSection");
  if (sec) sec.hidden = true;
  if ($("aircraftMaintenanceList")) $("aircraftMaintenanceList").replaceChildren();
  if ($("aircraftMaintenanceEmpty")) $("aircraftMaintenanceEmpty").hidden = true;
  if ($("aircraftMaintenanceRegisterButton")) {
    $("aircraftMaintenanceRegisterButton").disabled = false;
  }
}
// 工程16・変更3：総飛行時間の入力欄（時間・分）へ値を入れる。
// 自動算出・凍結値の初期表示はすべてここを通り、手動編集フラグを
// 戻す（表示し直した値は「未入力」として扱い、保存時は自動算出
// または凍結値が使われる）。minutes が null のときは空欄にする。
function setMaintenanceTotalInputs(minutes) {
  maintenanceTotalManuallyEdited = false;
  const hoursEl = $("aircraftMaintenanceTotalHours");
  const minutesEl = $("aircraftMaintenanceTotalMinutes");
  if (!hoursEl || !minutesEl) return;
  const value = Number(minutes);
  if (minutes === null || minutes === undefined || !Number.isFinite(value)) {
    hoursEl.value = "";
    minutesEl.value = "";
    return;
  }
  hoursEl.value = String(Math.floor(value / 60));
  minutesEl.value = String(value % 60);
}
// 工程16・変更3：手動入力された総飛行時間（時間・分）を検証して
// 分に直す。エラーメッセージは機体フォームの総飛行時間と同じ
// 既存文言を使う。
function parseMaintenanceTotalInputs() {
  const hoursRaw = $("aircraftMaintenanceTotalHours") ? $("aircraftMaintenanceTotalHours").value : "";
  const minutesRaw = $("aircraftMaintenanceTotalMinutes") ? $("aircraftMaintenanceTotalMinutes").value : "";
  if (hoursRaw === "" || minutesRaw === "") {
    return { ok: false, message: "総飛行時間の時間と分を入力してください。" };
  }
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  if (!Number.isSafeInteger(hours) || hours < 0) {
    return { ok: false, message: "時間は0以上の整数で入力してください。" };
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    return { ok: false, message: "分は0〜59で入力してください。" };
  }
  return { ok: true, minutes: hours * 60 + minutes };
}
// 工程16・変更3（修正ラウンド）：総飛行時間の時間・分が両方とも
// 空欄かどうか。両方空欄のときは「未入力」として扱い、手動編集
// フラグが立っていても保存時は従来どおり自動算出（新規）／
// 凍結・再計算（編集）の扱いにする。片方だけ空欄のときは従来
// どおり parseMaintenanceTotalInputs が入力を促す。
function maintenanceTotalInputsBothBlank() {
  const hoursRaw = $("aircraftMaintenanceTotalHours") ? $("aircraftMaintenanceTotalHours").value : "";
  const minutesRaw = $("aircraftMaintenanceTotalMinutes") ? $("aircraftMaintenanceTotalMinutes").value : "";
  return hoursRaw === "" && minutesRaw === "";
}
async function updateMaintenanceTotalDisplay() {
  // 工程16・変更3（修正ラウンド）：総飛行時間を手動で書き換えた後は、
  // 日付・機体の変更で再計算値を表示し直さない。入力値も手動編集
  // フラグもそのまま保つ（黙って上書きしないため）。フォームを
  // 開く経路は setMaintenanceTotalInputs でフラグを戻してから
  // ここを呼ぶので、初期表示には影響しない。
  if (maintenanceTotalManuallyEdited) return;
  const hoursEl = $("aircraftMaintenanceTotalHours");
  if (!hoursEl) return;
  const aircraftId = maintenanceFixedAircraftId || ($("aircraftMaintenanceAircraftSelect") ? $("aircraftMaintenanceAircraftSelect").value : "");
  const dateStr = $("aircraftMaintenanceDateInput") ? $("aircraftMaintenanceDateInput").value : "";
  if (!aircraftId || !dateStr) {
    setMaintenanceTotalInputs(null);
    return;
  }
  // 編集時は、日付・機体が元と異なる場合だけ再計算値を表示し、どちらも同じなら凍結値を表示する。
  if (maintenanceFormMode === "edit" && maintenanceEditingId &&
      aircraftId === maintenanceEditingAircraftId && dateStr === maintenanceEditingDate) {
    const editTx = db.transaction(["maintenances"], "readonly");
    const editingRecord = await requestResult(editTx.objectStore("maintenances").get(maintenanceEditingId));
    await transactionDone(editTx);
    if (editingRecord) {
      setMaintenanceTotalInputs(editingRecord.totalFlightMinutes);
      return;
    }
  }
  const tx = db.transaction(["aircraft", "flightRecords"], "readonly");
  const aircraft = await requestResult(tx.objectStore("aircraft").get(aircraftId));
  if (!aircraft) {
    setMaintenanceTotalInputs(null);
    return;
  }
  const flights = await requestResult(tx.objectStore("flightRecords").index("aircraftId").getAll(aircraftId));
  await transactionDone(tx);
  // 工程16・修正ラウンド（再レビュー指摘）：非同期の再計算が終わる
  // までの間に手動編集されていたら、入力値を上書きしない。
  if (maintenanceTotalManuallyEdited) return;
  setMaintenanceTotalInputs(calculateAircraftTotalFlightMinutesAsOf(aircraft, flights, dateStr));
}
async function populateMaintenanceAircraftSelect(selectedAircraftId) {
  const select = $("aircraftMaintenanceAircraftSelect");
  if (!select) return;
  const tx = db.transaction(["aircraft"], "readonly");
  const allAircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  allAircraft.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  select.replaceChildren();
  select.add(new Option("選択してください", ""));
  const activeList = allAircraft.filter(item => item.status === "使用中");
  for (const item of activeList) {
    select.add(new Option(`${item.name}（${item.registrationMark || "登録記号なし"}）`, item.id));
  }
  if (selectedAircraftId && !activeList.some(item => item.id === selectedAircraftId)) {
    const target = allAircraft.find(item => item.id === selectedAircraftId);
    if (target) {
      const suffix = target.status === "使用停止" ? "（使用停止）" : "";
      select.add(new Option(`${target.name}${suffix}`, target.id));
    }
  }
  select.value = selectedAircraftId || "";
}
async function openMaintenanceCreateForm() {
  if (!defectContextHasRecord || !defectContextAircraftId) return;
  maintenanceFormMode = "create";
  maintenanceEditingId = "";
  maintenanceEditingRevision = null;
  maintenanceEditingUpdatedAt = "";
  maintenanceEditingDate = "";
  maintenanceEditingAircraftId = "";
  maintenanceFixedAircraftId = defectContextAircraftId;
  $("aircraftMaintenanceId").value = "";
  $("aircraftMaintenanceTitle").textContent = "点検整備の登録";
  if ($("aircraftMaintenanceEditReasonWrap")) $("aircraftMaintenanceEditReasonWrap").hidden = true;
  if ($("aircraftMaintenanceEditReasonInput")) $("aircraftMaintenanceEditReasonInput").value = "";
  if ($("aircraftMaintenanceMessage")) {
    $("aircraftMaintenanceMessage").textContent = "";
    $("aircraftMaintenanceMessage").style.color = "";
    $("aircraftMaintenanceMessage").classList.remove("is-error", "is-success");
  }
  await populateMaintenanceAircraftSelect(maintenanceFixedAircraftId);
  $("aircraftMaintenanceAircraftSelect").disabled = true;
  $("aircraftMaintenanceDateInput").value = getTodayJapanDateString();
  $("aircraftMaintenanceDateInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenancePlaceInput").value = "";
  $("aircraftMaintenancePlaceInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceEngineerInput").value = "";
  $("aircraftMaintenanceEngineerInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceContentInput").value = "";
  $("aircraftMaintenanceContentInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceReasonInput").value = "";
  $("aircraftMaintenanceReasonInput").disabled = maintenanceActionInProgress;
  setMaintenanceTotalInputs(null);
  if ($("aircraftMaintenanceTotalHours")) $("aircraftMaintenanceTotalHours").disabled = maintenanceActionInProgress;
  if ($("aircraftMaintenanceTotalMinutes")) $("aircraftMaintenanceTotalMinutes").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceRemarksInput").value = "";
  $("aircraftMaintenanceRemarksInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceEditor").hidden = false;
  $("aircraftMaintenanceEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
  await updateMaintenanceTotalDisplay();
}
async function openMaintenanceEditForm(maintenanceRecord) {
  if (!defectContextHasRecord || !maintenanceRecord) return;
  const tx = db.transaction(["maintenances"], "readonly");
  const latestMaintenance = await requestResult(tx.objectStore("maintenances").get(maintenanceRecord.id));
  await transactionDone(tx);
  if (!latestMaintenance) {
    await renderAircraft();
    await renderAircraftMaintenancesSection(defectContextAircraftId);
    hideMaintenanceEditor();
    showMaintenanceMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
    return;
  }
  maintenanceFormMode = "edit";
  maintenanceEditingId = latestMaintenance.id;
  maintenanceEditingRevision = latestMaintenance.revision;
  maintenanceEditingUpdatedAt = latestMaintenance.updatedAt || "";
  maintenanceFixedAircraftId = "";
  maintenanceEditingDate = latestMaintenance.date || "";
  maintenanceEditingAircraftId = latestMaintenance.aircraftId || "";
  $("aircraftMaintenanceId").value = latestMaintenance.id;
  $("aircraftMaintenanceTitle").textContent = "点検整備の編集";
  if ($("aircraftMaintenanceEditReasonWrap")) $("aircraftMaintenanceEditReasonWrap").hidden = false;
  if ($("aircraftMaintenanceEditReasonInput")) {
    $("aircraftMaintenanceEditReasonInput").value = "";
    $("aircraftMaintenanceEditReasonInput").disabled = maintenanceActionInProgress;
  }
  if ($("aircraftMaintenanceMessage")) {
    $("aircraftMaintenanceMessage").textContent = "";
    $("aircraftMaintenanceMessage").style.color = "";
    $("aircraftMaintenanceMessage").classList.remove("is-error", "is-success");
  }
  await populateMaintenanceAircraftSelect(latestMaintenance.aircraftId || "");
  $("aircraftMaintenanceAircraftSelect").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceDateInput").value = latestMaintenance.date || "";
  $("aircraftMaintenanceDateInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenancePlaceInput").value = latestMaintenance.place ?? "";
  $("aircraftMaintenancePlaceInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceEngineerInput").value = latestMaintenance.engineer ?? "";
  $("aircraftMaintenanceEngineerInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceContentInput").value = latestMaintenance.content ?? "";
  $("aircraftMaintenanceContentInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceReasonInput").value = latestMaintenance.reason ?? "";
  $("aircraftMaintenanceReasonInput").disabled = maintenanceActionInProgress;
  setMaintenanceTotalInputs(latestMaintenance.totalFlightMinutes);
  if ($("aircraftMaintenanceTotalHours")) $("aircraftMaintenanceTotalHours").disabled = maintenanceActionInProgress;
  if ($("aircraftMaintenanceTotalMinutes")) $("aircraftMaintenanceTotalMinutes").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceRemarksInput").value = latestMaintenance.remarks ?? "";
  $("aircraftMaintenanceRemarksInput").disabled = maintenanceActionInProgress;
  $("aircraftMaintenanceEditor").hidden = false;
  $("aircraftMaintenanceEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function renderAircraftMaintenancesSection(aircraftId) {
  const sec = $("aircraftMaintenanceSection");
  if (!sec) return;
  defectContextAircraftId = aircraftId || "";
  defectContextHasRecord = Boolean(aircraftId);
  if (!aircraftId) {
    sec.hidden = true;
    hideMaintenanceEditor();
    return;
  }
  sec.hidden = false;
  const tx = db.transaction(["maintenances"], "readonly");
  const maintenances = await requestResult(
    tx.objectStore("maintenances").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
  );
  await transactionDone(tx);
  maintenances.sort(compareDefectRecords);
  const listEl = $("aircraftMaintenanceList");
  const emptyEl = $("aircraftMaintenanceEmpty");
  if (!listEl || !emptyEl) return;
  listEl.replaceChildren();
  if (maintenances.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  for (const maintenance of maintenances) {
    const item = document.createElement("div");
    item.className = "defect-item";
    const meta = document.createElement("div");
    meta.className = "defect-meta";
    meta.textContent = `${maintenance.date || ""}｜${formatMinutes(maintenance.totalFlightMinutes)}`;
    const desc = document.createElement("div");
    desc.className = "defect-desc";
    const contentText = maintenance.content ?? "";
    desc.textContent = contentText.length > 60 ? `${contentText.slice(0, 60)}…` : contentText;
    item.append(meta, desc);
    const actions = document.createElement("div");
    actions.className = "defect-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "subtle";
    editBtn.textContent = "編集";
    editBtn.disabled = maintenanceActionInProgress;
    editBtn.addEventListener("click", () => openMaintenanceEditForm(maintenance));
    actions.append(editBtn);
    item.append(actions);
    listEl.append(item);
  }
}
async function saveAircraftMaintenance() {
  if (maintenanceActionInProgress || !defectContextHasRecord) return;
  if (maintenanceFormMode !== "create" && maintenanceFormMode !== "edit") return;
  maintenanceActionInProgress = true;
  showMaintenanceMessage("");
  if ($("aircraftMaintenanceSaveButton")) $("aircraftMaintenanceSaveButton").disabled = true;
  if ($("aircraftMaintenanceRegisterButton")) $("aircraftMaintenanceRegisterButton").disabled = true;
  try {
    if (maintenanceFormMode === "create") {
      const aircraftId = maintenanceFixedAircraftId;
      const rawDate = $("aircraftMaintenanceDateInput") ? $("aircraftMaintenanceDateInput").value.trim() : "";
      const rawPlace = $("aircraftMaintenancePlaceInput") ? $("aircraftMaintenancePlaceInput").value : "";
      const rawEngineer = $("aircraftMaintenanceEngineerInput") ? $("aircraftMaintenanceEngineerInput").value : "";
      const rawContent = $("aircraftMaintenanceContentInput") ? $("aircraftMaintenanceContentInput").value : "";
      const rawReason = $("aircraftMaintenanceReasonInput") ? $("aircraftMaintenanceReasonInput").value : "";
      const rawRemarks = $("aircraftMaintenanceRemarksInput") ? $("aircraftMaintenanceRemarksInput").value : "";
      if (!aircraftId) {
        showMaintenanceMessage("対象の機体が見つかりません。", true);
        return;
      }
      if (!rawDate) {
        showMaintenanceMessage("日付を入力してください。", true);
        return;
      }
      if (!isValidJapanDateString(rawDate)) {
        showMaintenanceMessage("存在しない日付です。日付を確認してください。", true);
        return;
      }
      const trimmedContent = rawContent.trim();
      if (!trimmedContent) {
        showMaintenanceMessage("内容を入力してください。", true);
        return;
      }
      if (trimmedContent.length > 3000) {
        showMaintenanceMessage("保存に失敗しました。", true);
        return;
      }
      const trimmedReason = rawReason.trim();
      if (!trimmedReason) {
        showMaintenanceMessage("実施理由を入力してください。", true);
        return;
      }
      const trimmedPlace = rawPlace.trim();
      if (!trimmedPlace) {
        showMaintenanceMessage("実施場所を入力してください。", true);
        return;
      }
      const trimmedEngineer = rawEngineer.trim();
      if (!trimmedEngineer) {
        showMaintenanceMessage("実施者を入力してください。", true);
        return;
      }
      const trimmedRemarks = rawRemarks.trim();
      // 工程16・変更3：総飛行時間を手動で書き換えた場合は入力値を
      // 採用する（未入力なら従来どおり自動算出）。時間・分が両方
      // 空欄のときは未入力として扱う（修正ラウンド）。
      let manualTotalMinutes = null;
      if (maintenanceTotalManuallyEdited && !maintenanceTotalInputsBothBlank()) {
        const parsedTotal = parseMaintenanceTotalInputs();
        if (!parsedTotal.ok) {
          showMaintenanceMessage(parsedTotal.message, true);
          return;
        }
        manualTotalMinutes = parsedTotal.minutes;
      }
      const now = new Date().toISOString();
      const tx = db.transaction(["aircraft", "flightRecords", "maintenances"], "readwrite");
      let failureReason = "";
      const done = createTransactionWaiter(tx, () => failureReason);
      const aircraftRecord = await requestResult(tx.objectStore("aircraft").get(aircraftId));
      if (!aircraftRecord) {
        failureReason = "対象の機体が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        showMaintenanceMessage(failureReason, true);
        return;
      }
      const flightRecords = await requestResult(
        tx.objectStore("flightRecords").index("aircraftId").getAll(IDBKeyRange.only(aircraftId))
      );
      const totalFlightMinutes = manualTotalMinutes !== null
        ? manualTotalMinutes
        : calculateAircraftTotalFlightMinutesAsOf(aircraftRecord, flightRecords, rawDate);
      const newMaintenance = {
        id: uuidV4(),
        aircraftId,
        date: rawDate,
        totalFlightMinutes,
        content: trimmedContent,
        reason: trimmedReason,
        place: trimmedPlace,
        engineer: trimmedEngineer,
        remarks: trimmedRemarks,
        revision: 1,
        createdAt: now,
        updatedAt: now
      };
      tx.objectStore("maintenances").add(newMaintenance);
      await done;
      await renderAircraft();
      await renderAircraftMaintenancesSection(defectContextAircraftId);
      hideMaintenanceEditor();
      showMaintenanceMessage("点検整備を登録しました。", false);
      return;
    }
    // 編集モード
    const id = $("aircraftMaintenanceId") ? $("aircraftMaintenanceId").value : maintenanceEditingId;
    const selectedAircraftId = $("aircraftMaintenanceAircraftSelect") ? $("aircraftMaintenanceAircraftSelect").value : "";
    const rawDate = $("aircraftMaintenanceDateInput") ? $("aircraftMaintenanceDateInput").value.trim() : "";
    const rawPlace = $("aircraftMaintenancePlaceInput") ? $("aircraftMaintenancePlaceInput").value : "";
    const rawEngineer = $("aircraftMaintenanceEngineerInput") ? $("aircraftMaintenanceEngineerInput").value : "";
    const rawContent = $("aircraftMaintenanceContentInput") ? $("aircraftMaintenanceContentInput").value : "";
    const rawReason = $("aircraftMaintenanceReasonInput") ? $("aircraftMaintenanceReasonInput").value : "";
    const rawRemarks = $("aircraftMaintenanceRemarksInput") ? $("aircraftMaintenanceRemarksInput").value : "";
    const rawEditReason = $("aircraftMaintenanceEditReasonInput") ? $("aircraftMaintenanceEditReasonInput").value : "";
    if (!selectedAircraftId) {
      showMaintenanceMessage("機体を選択してください。", true);
      return;
    }
    if (!rawDate) {
      showMaintenanceMessage("日付を入力してください。", true);
      return;
    }
    if (!isValidJapanDateString(rawDate)) {
      showMaintenanceMessage("存在しない日付です。日付を確認してください。", true);
      return;
    }
    const trimmedContent = rawContent.trim();
    if (!trimmedContent) {
      showMaintenanceMessage("内容を入力してください。", true);
      return;
    }
    if (trimmedContent.length > 3000) {
      showMaintenanceMessage("保存に失敗しました。", true);
      return;
    }
    const trimmedReason = rawReason.trim();
    if (!trimmedReason) {
      showMaintenanceMessage("実施理由を入力してください。", true);
      return;
    }
    const trimmedPlace = rawPlace.trim();
    if (!trimmedPlace) {
      showMaintenanceMessage("実施場所を入力してください。", true);
      return;
    }
    const trimmedEngineer = rawEngineer.trim();
    if (!trimmedEngineer) {
      showMaintenanceMessage("実施者を入力してください。", true);
      return;
    }
    const trimmedRemarks = rawRemarks.trim();
    // 工程16・変更3：総飛行時間を手動で書き換えた場合は入力値を
    // 採用する（未入力なら従来どおり、日付・機体が変わった場合
    // だけ再計算し、それ以外は凍結値を保つ）。時間・分が両方
    // 空欄のときは未入力として扱う（修正ラウンド）。
    let manualTotalMinutes = null;
    if (maintenanceTotalManuallyEdited && !maintenanceTotalInputsBothBlank()) {
      const parsedTotal = parseMaintenanceTotalInputs();
      if (!parsedTotal.ok) {
        showMaintenanceMessage(parsedTotal.message, true);
        return;
      }
      manualTotalMinutes = parsedTotal.minutes;
    }
    const tx = db.transaction(["maintenances", "editHistories", "aircraft", "flightRecords"], "readwrite");
    let failureReason = "";
    let isDeletedConflict = false;
    const done = createTransactionWaiter(tx, () => failureReason);
    const maintenanceStore = tx.objectStore("maintenances");
    const historyStore = tx.objectStore("editHistories");
    const current = await requestResult(maintenanceStore.get(id));
    if (!current) {
      isDeletedConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderAircraft();
      await renderAircraftMaintenancesSection(defectContextAircraftId);
      hideMaintenanceEditor();
      showMaintenanceMessage(failureReason, true);
      return;
    }
    const updatedAtChanged = maintenanceEditingUpdatedAt !== "" && (current.updatedAt || "") !== maintenanceEditingUpdatedAt;
    const revisionChanged = maintenanceEditingRevision !== null && current.revision !== maintenanceEditingRevision;
    if (updatedAtChanged || revisionChanged) {
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderAircraft();
      await renderAircraftMaintenancesSection(defectContextAircraftId);
      hideMaintenanceEditor();
      showMaintenanceMessage(failureReason, true);
      return;
    }
    // 工程16・変更3：保存する総飛行時間を先に決める。手動入力が
    // あればその値、日付・機体が変わっていれば再計算、それ以外は
    // 凍結値のまま。変更なし判定にも総飛行時間を含める（総飛行
    // 時間だけの書き換えも変更として扱うため）。
    let totalFlightMinutes = current.totalFlightMinutes;
    if (manualTotalMinutes !== null) {
      totalFlightMinutes = manualTotalMinutes;
    } else if (rawDate !== (current.date || "") || selectedAircraftId !== (current.aircraftId || "")) {
      const aircraftRecord = await requestResult(tx.objectStore("aircraft").get(selectedAircraftId));
      if (!aircraftRecord) {
        failureReason = "対象の機体が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        showMaintenanceMessage(failureReason, true);
        return;
      }
      const flightRecords = await requestResult(
        tx.objectStore("flightRecords").index("aircraftId").getAll(IDBKeyRange.only(selectedAircraftId))
      );
      totalFlightMinutes = calculateAircraftTotalFlightMinutesAsOf(aircraftRecord, flightRecords, rawDate);
    }
    const noChanges =
    (current.aircraftId || "") === selectedAircraftId &&
    (current.date || "") === rawDate &&
    (current.content ?? "") === trimmedContent &&
    (current.reason ?? "") === trimmedReason &&
    (current.place ?? "") === trimmedPlace &&
    (current.engineer ?? "") === trimmedEngineer &&
    (current.remarks ?? "") === trimmedRemarks &&
    (current.totalFlightMinutes) === totalFlightMinutes;
    if (noChanges) {
      failureReason = "変更箇所がありません。保存・履歴追加・更新日時の変更は行いません。";
      tx.abort();
      try { await done; } catch (_) {}
      showMaintenanceMessage(failureReason, false);
      return;
    }
    const trimmedEditReason = rawEditReason.trim();
    if (!trimmedEditReason) {
      failureReason = "編集理由を入力してください。";
      tx.abort();
      try { await done; } catch (_) {}
      showMaintenanceMessage(failureReason, true);
      return;
    }
    const now = new Date().toISOString();
    const baseRevision = Number.isFinite(Number(current.revision)) ? Number(current.revision) : 1;
    const beforeData = structuredClone(current);
    const updatedMaintenance = {
      ...current,
      aircraftId: selectedAircraftId,
      date: rawDate,
      totalFlightMinutes,
      content: trimmedContent,
      reason: trimmedReason,
      place: trimmedPlace,
      engineer: trimmedEngineer,
      remarks: trimmedRemarks,
      revision: baseRevision + 1,
      updatedAt: now
    };
    historyStore.add({
        id: uuidV4(),
        recordType: "maintenance",
        recordId: current.id,
        previousRevision: baseRevision,
        beforeData,
        editedAt: now,
        editReason: trimmedEditReason
      });
    maintenanceStore.put(updatedMaintenance);
    await done;
    await renderAircraft();
    await renderAircraftMaintenancesSection(defectContextAircraftId);
    hideMaintenanceEditor();
    showMaintenanceMessage("点検整備を保存しました。", false);
  } catch (error) {
    if ($("aircraftMaintenanceMessage")?.textContent === "") {
      showMaintenanceMessage("保存に失敗しました。", true);
    }
  } finally {
    maintenanceActionInProgress = false;
    if ($("aircraftMaintenanceSaveButton")) $("aircraftMaintenanceSaveButton").disabled = false;
    if ($("aircraftMaintenanceRegisterButton")) $("aircraftMaintenanceRegisterButton").disabled = false;
    // 持ち越し修正1（点検と同じ型）：保存の途中で再描画された一覧の
    // 行ボタンが無効のまま残らないよう、フラグが戻った状態で描き直す。
    if (defectContextHasRecord) {
      try {
        await renderAircraftMaintenancesSection(defectContextAircraftId);
      } catch (_) {
        // 一覧の描き直しに失敗しても保存結果の表示は妨げない。
      }
    }
  }
}
function showEditor(editing = false) {
  $("editorPanel").hidden = false;
  $("editorTitle").textContent = editing ? "機体を編集" : "機体を登録";
  // 工程17・B-3：新規登録で、すでに機体が1つ以上あるときだけ
  // 有料ライセンス対象の注記を出す（編集時は出さない）。
  if ($("aircraftPaidNotice")) {
    $("aircraftPaidNotice").textContent = AIRCRAFT_PAID_NOTICE_TEXT;
    $("aircraftPaidNotice").hidden = editing || aircraftCount === 0;
  }
  $("editReasonWrap").hidden = !editing;
  // 様式PDF出力ボタン（W-03）は編集時のみ出す
  // （編集理由の出し分けと同じタイミング）。
  if ($("aircraftPdfExportButton")) $("aircraftPdfExportButton").hidden = !editing;
  clearMessage();
  $("editorPanel").scrollIntoView({ behavior: "smooth", block: "start" });
}
function closeEditor() {
  $("aircraftForm").reset();
  $("aircraftId").value = "";
  if ($("aircraftPdfExportButton")) $("aircraftPdfExportButton").hidden = true;
  editStartedUpdatedAt = "";
  $("totalHours").value = "0";
  $("totalMinutes").value = "0";
  $("aircraftCertificationFields").hidden = true;
  $("aircraftCertificationClass").required = false;
  $("aircraftCertificationNumber").required = false;
  resetDefectSection();
  resetInspectionSection();
  resetMaintenanceSection();
  $("editorPanel").hidden = true;
  clearMessage();
}
function updateCertificationFields() {
  const isCertified = $("hasAircraftCertification").value === "true";
  $("aircraftCertificationFields").hidden = !isCertified;
  $("aircraftCertificationClass").required = isCertified;
  $("aircraftCertificationNumber").required = isCertified;
  if (!isCertified) {
    $("aircraftCertificationClass").value = "";
    $("aircraftCertificationNumber").value = "";
  }
}
function minutesFromForm() {
  const hoursRaw = $("totalHours").value;
  const minutesRaw = $("totalMinutes").value;
  if (hoursRaw === "" || minutesRaw === "") throw new Error("総飛行時間の時間と分を入力してください。");
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  if (!Number.isSafeInteger(hours) || hours < 0) throw new Error("時間は0以上の整数で入力してください。");
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) throw new Error("分は0〜59で入力してください。");
  const total = hours * 60 + minutes;
  if (!Number.isSafeInteger(total)) throw new Error("総飛行時間が大きすぎます。");
  return total;
}
function collectFormData() {
  const certificationValue = $("hasAircraftCertification").value;
  if (certificationValue !== "true" && certificationValue !== "false") {
    throw new Error("機体認証の有無を選択してください。");
  }
  const certified = certificationValue === "true";
  const data = {
    name: $("name").value.trim(),
    registrationMark: $("registrationMark").value.trim(),
    aircraftType: $("aircraftType").value.trim(),
    model: $("model").value.trim(),
    typeCertificationNumber: $("typeCertificationNumber").value.trim(),
    hasAircraftCertification: certified,
    aircraftCertificationClass: certified ? $("aircraftCertificationClass").value.trim() : "",
    aircraftCertificationNumber: certified ? $("aircraftCertificationNumber").value.trim() : "",
    manufacturer: $("manufacturer").value.trim(),
    serialNumber: $("serialNumber").value.trim(),
    remoteIdType: $("remoteIdType").value.trim(),
    initialTotalFlightMinutes: minutesFromForm(),
    inspectionIntervalHours: $("inspectionIntervalHours").value.trim() === "" ? 0 : Number($("inspectionIntervalHours").value),
    notes: $("notes").value.trim(),
    status: $("status").value
  };
  for (const field of ["name", "registrationMark", "manufacturer", "serialNumber"]) {
    if (!data[field]) throw new Error("必須項目を入力してください。");
  }
  if (certified && (!data.aircraftCertificationClass || !data.aircraftCertificationNumber)) {
    throw new Error("機体認証が「あり」の場合、区分と番号を入力してください。");
  }
  if (!Number.isSafeInteger(data.inspectionIntervalHours) || data.inspectionIntervalHours < 0) {
    throw new Error("点検間隔は0以上の整数で入力してください。");
  }
  if (!["使用中", "使用停止"].includes(data.status)) throw new Error("使用状態が正しくありません。");
  return data;
}
function comparableAircraft(record) {
  const fields = [
    "name", "registrationMark", "aircraftType", "model", "typeCertificationNumber",
    "hasAircraftCertification", "aircraftCertificationClass", "aircraftCertificationNumber",
    "manufacturer", "serialNumber", "remoteIdType", "initialTotalFlightMinutes", "inspectionIntervalHours", "notes", "status"
  ];
  return Object.fromEntries(fields.map(field => [field, record[field] ?? (field === "hasAircraftCertification" ? false : "")]));
}
function sameData(a, b) {
  return JSON.stringify(comparableAircraft(a)) === JSON.stringify(comparableAircraft(b));
}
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
function createAircraftSnapshot(record) {
  return Object.fromEntries(
    AIRCRAFT_SNAPSHOT_FIELDS.map(field => [
        field,
        record[field] ?? (field === "hasAircraftCertification" ? false : "")
      ])
  );
}
function sameAircraftSnapshot(a, b) {
  if (!a || typeof a !== "object") return false;
  return AIRCRAFT_SNAPSHOT_FIELDS.every(field => {
      const fallback = field === "hasAircraftCertification" ? false : "";
      return (a[field] ?? fallback) === (b[field] ?? fallback);
    });
}
async function countFlightsForAircraft(tx, aircraftId) {
  return requestResult(
    tx.objectStore("flightRecords").index("aircraftId").count(IDBKeyRange.only(aircraftId))
  );
}
function createTransactionWaiter(tx, getFailureReason = () => "") {
  const waiter = new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error(getFailureReason() || tx.error?.message || "データベース処理を取り消しました。"));
      tx.onerror = () => reject(new Error(getFailureReason() || tx.error?.message || "データベース処理に失敗しました。"));
    });
  waiter.catch(() => {});
  return waiter;
}
async function saveAircraft(event) {
  event.preventDefault();
  try {
    const formData = collectFormData();
    const id = $("aircraftId").value;
    const now = new Date().toISOString();
    if (!id) {
      // 1機目は無料。2機目以降は有料ライセンスを確認する。
      // 件数確認と追加を同一 readwrite transaction で行い、同時登録による
      // 無料枠の超過を防ぐ。既存の複数機データには一切触れない。
      await initLicense();
      const licenseState = getLicenseState();
      const paid = isFeatureAllowed(FEATURE.MULTIPLE_AIRCRAFT, licenseState);
      const record = {
        id: uuidV4(),
        ...formData,
        revision: 1,
        createdAt: now,
        updatedAt: now
      };
      const tx = db.transaction(["aircraft"], "readwrite");
      const store = tx.objectStore("aircraft");
      if (!paid) {
        const currentCount = await requestResult(store.count());
        if (currentCount >= 1) {
          tx.abort();
          try { await transactionDone(tx); } catch (_) {}
          throw new Error("2機目以降の機体登録には有料ライセンスが必要です。既存の機体・飛行記録は削除されず、そのまま閲覧できます。");
        }
      }
      store.add(record);
      await transactionDone(tx);
      var saveResultMessage = "機体を登録しました。";
    } else {
      const readTx = db.transaction(["aircraft"], "readonly");
      const current = await requestResult(readTx.objectStore("aircraft").get(id));
      await transactionDone(readTx);
      if (!current) {
        await renderAircraft();
        closeEditor();
        showBanner("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
        return;
      }
      if (editStartedUpdatedAt && (current.updatedAt || "") !== editStartedUpdatedAt) {
        await renderAircraft();
        closeEditor();
        showBanner("記録が他の画面で更新されています。一覧を最新の状態にしました。", true);
        return;
      }
      const proposed = { ...current, ...formData };
      if (sameData(current, proposed)) {
        showMessage("変更箇所がありません。保存・履歴追加・更新日時の変更は行いません。", false);
        return;
      }
      const initialTotalChanged = current.initialTotalFlightMinutes !== formData.initialTotalFlightMinutes;
      let confirmedWithFlights = false;
      if (initialTotalChanged) {
        const countTx = db.transaction(["flightRecords"], "readonly");
        const flightCount = await countFlightsForAircraft(countTx, id);
        await transactionDone(countTx);
        if (flightCount > 0) {
          confirmedWithFlights = window.confirm("この機体には飛行記録があります。登録時点の総飛行時間を変更すると、表示される総飛行時間も変わります。変更しますか？");
          if (!confirmedWithFlights) return;
        }
      }
      const history = {
        id: uuidV4(),
        recordType: "aircraft",
        recordId: id,
        previousRevision: current.revision,
        beforeData: structuredClone(current),
        editedAt: now,
        editReason: $("editReason").value.trim()
      };
      const updated = {
        ...current,
        ...formData,
        revision: current.revision + 1,
        updatedAt: now
      };
      const tx = db.transaction(["aircraft", "editHistories", "flightRecords"], "readwrite");
      let saveFailureReason = "";
      const done = createTransactionWaiter(tx, () => saveFailureReason);
      const recheck = await requestResult(tx.objectStore("aircraft").get(id));
      if (!recheck) {
        saveFailureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderAircraft();
        closeEditor();
        showBanner(saveFailureReason, true);
        return;
      }
      if ((recheck.updatedAt || "") !== (current.updatedAt || "") || recheck.revision !== current.revision) {
        saveFailureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderAircraft();
        closeEditor();
        showBanner(saveFailureReason, true);
        return;
      }
      if (initialTotalChanged) {
        const flightCount = await countFlightsForAircraft(tx, id);
        if (flightCount > 0 && !confirmedWithFlights) {
          saveFailureReason = "保存時に飛行記録が確認されました。初期総飛行時間の変更について、もう一度確認してください。";
          tx.abort();
          try { await done; } catch (_) {}
          throw new Error(saveFailureReason);
        }
      }
      tx.objectStore("editHistories").add(history);
      tx.objectStore("aircraft").put(updated);
      // 初期総飛行時間が変わった場合のみ、様式1の総飛行時間「保存値」の
      // チェーン書き戻しを行う（同じトランザクション内。更新後の初期値を
      // 土台にする。スナップショット再取得とは対象項目が異なるため独立に
      // 行う）。書き戻しでは対象記録の updatedAt・revision を変えず、
      // editHistories も書かない（flights.js の writeBackSavedTotals と同じ規則）。
      if (initialTotalChanged) {
        // 【F-6】書き戻しの例外時はトランザクションを abort してから
        // 例外を伝える（機体保存だけが単独でコミットされないように。
        // flights.js の writeBackSavedTotalsOrAbort と同じ規則）。
        try {
          const flightStoreForChain = tx.objectStore("flightRecords");
          const chainRecords = await requestResult(
            flightStoreForChain.index("aircraftId").getAll(IDBKeyRange.only(id))
          );
          const totals = computeSavedTotals(updated, chainRecords);
          for (const chainRecord of chainRecords) {
            if (!totals.has(chainRecord.id)) continue;
            const value = totals.get(chainRecord.id);
            if (chainRecord.totalFlightMinutesAtCompletion !== value) {
              flightStoreForChain.put({ ...chainRecord, totalFlightMinutesAtCompletion: value });
            }
          }
        } catch (error) {
          try { tx.abort(); } catch (_) {}
          throw error;
        }
      }
      // 同じ機体を参照する完了記録のスナップショットを、同一トランザクション内で再取得する。
      const flightStore = tx.objectStore("flightRecords");
      const historyStore = tx.objectStore("editHistories");
      const newSnapshot = createAircraftSnapshot(updated);
      const cursorRequest = flightStore.index("aircraftId").openCursor(
        IDBKeyRange.only(id)
      );
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        const flightRecord = cursor.value;
        if (
          isCountableCompletedFlight(flightRecord) &&
          !sameAircraftSnapshot(flightRecord.aircraftSnapshot, newSnapshot)
        ) {
          historyStore.add({
              id: uuidV4(),
              recordType: "flightRecord",
              recordId: flightRecord.id,
              previousRevision: flightRecord.revision,
              beforeData: structuredClone(flightRecord.aircraftSnapshot),
              editedAt: now,
              editReason: "機体変更によるスナップショット再取得"
            });
          cursor.update({
              ...flightRecord,
              aircraftSnapshot: newSnapshot,
              revision: flightRecord.revision + 1,
              updatedAt: now
            });
        }
        cursor.continue();
      };
      await done;
      var saveResultMessage = "機体情報を更新し、編集履歴を保存しました。";
    }
    await renderAircraft();
    closeEditor();
    showBanner(saveResultMessage, false);
  } catch (error) {
    showMessage(error.message || "保存に失敗しました。", true);
  }
}
async function renderAircraft() {
  const aircraftTx = db.transaction(["aircraft"], "readonly");
  const records = await requestResult(aircraftTx.objectStore("aircraft").getAll());
  await transactionDone(aircraftTx);
  aircraftCount = records.length;
  records.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  const list = $("aircraftList");
  list.replaceChildren();
  $("emptyMessage").hidden = records.length !== 0;
  for (const record of records) {
    const flightsTx = db.transaction(["flightRecords"], "readonly");
    const flightRecords = await requestResult(flightsTx.objectStore("flightRecords").getAll());
    await transactionDone(flightsTx);
    const totalMinutes = calculateAircraftTotalFlightMinutes(
      record,
      flightRecords.filter(item => item.aircraftId === record.id)
    );
    const defectsTx = db.transaction(["defects"], "readonly");
    const defectCount = await requestResult(
      defectsTx.objectStore("defects").index("aircraftId").count(IDBKeyRange.only(record.id))
    );
    await transactionDone(defectsTx);
    const card = document.createElement("article");
    card.className = "aircraft-card";
    const info = document.createElement("div");
    const title = document.createElement("h3");
    title.textContent = record.name;
    const badge = document.createElement("span");
    badge.className = "badge" + (record.status === "使用停止" ? " stopped" : "");
    badge.textContent = record.status;
    title.append(" ", badge);
    info.append(title);
    const metaItems = [
      `登録記号：${record.registrationMark}`,
      `製造番号：${record.serialNumber}`,
      `総飛行時間：${formatMinutes(totalMinutes)}`,
      `不具合：${defectCount}件`
    ];
    const intervalHours = Number(record.inspectionIntervalHours) || 0;
    if (intervalHours > 0) {
      const latestInspectionTx = db.transaction(["inspections"], "readonly");
      const latestInspections = await requestResult(
        latestInspectionTx.objectStore("inspections").index("aircraftId").getAll(IDBKeyRange.only(record.id))
      );
      await transactionDone(latestInspectionTx);
      latestInspections.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) ||
        String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      const latestInspection = latestInspections[0];
      const baselineMinutes = latestInspection?.totalFlightMinutesAtInspection;
      const estimate = document.createElement("div");
      estimate.className = "card-meta inspection-estimate";
      if (!Number.isSafeInteger(baselineMinutes)) {
        estimate.textContent = "点検目安：基準となる点検記録がありません";
      } else {
        const nextDue = baselineMinutes + intervalHours * 60;
        const remaining = nextDue - totalMinutes;
        estimate.textContent = remaining >= 0
          ? `点検目安：あと${formatMinutes(remaining)}`
          : `点検目安：設定した目安を${formatMinutes(Math.abs(remaining))}超えています`;
      }
      info.append(estimate);
    }
    for (const text of metaItems) {
      const metaLine = document.createElement("div");
      metaLine.className = "card-meta";
      metaLine.textContent = text;
      info.append(metaLine);
    }
    const actions = document.createElement("div");
    actions.className = "card-actions";
    const editButton = document.createElement("button");
    editButton.className = "subtle";
    editButton.textContent = "編集";
    editButton.addEventListener("click", () => beginEdit(record));
    const deleteButton = document.createElement("button");
    deleteButton.className = "subtle";
    deleteButton.textContent = "削除";
    deleteButton.addEventListener("click", () => deleteAircraft(record));
    actions.append(editButton, deleteButton);
    card.append(info, actions);
    list.append(card);
  }
}
function formatMinutes(total) {
  const value = Number(total) || 0;
  return `${Math.floor(value / 60)}時間${value % 60}分`;
}
async function beginEdit(record) {
  editStartedUpdatedAt = record.updatedAt || "";
  $("aircraftId").value = record.id;
  for (const id of [
      "name", "registrationMark", "aircraftType", "model", "typeCertificationNumber",
      "aircraftCertificationClass", "aircraftCertificationNumber", "manufacturer",
      "serialNumber", "remoteIdType", "notes", "status"
    ]) $(id).value = record[id] ?? "";
  $("hasAircraftCertification").value = String(Boolean(record.hasAircraftCertification));
  $("totalHours").value = String(Math.floor(record.initialTotalFlightMinutes / 60));
  $("totalMinutes").value = String(record.initialTotalFlightMinutes % 60);
  $("inspectionIntervalHours").value = String(record.inspectionIntervalHours ?? 0);
  $("editReason").value = "";
  updateCertificationFields();
  resetDefectSection();
  resetInspectionSection();
  resetMaintenanceSection();
  await renderAircraftDefectsSection(record.id);
  await renderAircraftInspectionsSection(record.id);
  await renderAircraftMaintenancesSection(record.id);
  showEditor(true);
}
async function deleteAircraft(record) {
  const confirmed = window.confirm(`「${record.name}」を削除します。\n飛行記録・不具合・日常点検記録・点検整備記録がない場合に限り削除できます。\n関連する編集履歴も同時に削除します。\nこの操作は元に戻せません。よろしいですか？`);
  if (!confirmed) return;
  try {
    if (!db.objectStoreNames.contains("flightRecords")) {
      throw new Error("飛行記録の保存領域が見つかりません。安全のため機体の削除を停止しました。");
    }
    const tx = db.transaction(
      ["aircraft", "editHistories", "flightRecords", "defects", "inspections", "maintenances"],
      "readwrite"
    );
    const done = transactionDone(tx);
    const aircraftStore = tx.objectStore("aircraft");
    const histories = tx.objectStore("editHistories");
    const flightRecords = tx.objectStore("flightRecords");
    const defects = tx.objectStore("defects");
    const inspections = tx.objectStore("inspections");
    const maintenances = tx.objectStore("maintenances");
    const currentRequest = aircraftStore.get(record.id);
    const flightCountRequest = flightRecords.index("aircraftId").count(
      IDBKeyRange.only(record.id)
    );
    const defectCountRequest = defects.index("aircraftId").count(
      IDBKeyRange.only(record.id)
    );
    const inspectionCountRequest = inspections.index("aircraftId").count(
      IDBKeyRange.only(record.id)
    );
    const maintenanceCountRequest = maintenances.index("aircraftId").count(
      IDBKeyRange.only(record.id)
    );
    const [current, flightCount, defectCount, inspectionCount, maintenanceCount] = await Promise.all([
        requestResult(currentRequest),
        requestResult(flightCountRequest),
        requestResult(defectCountRequest),
        requestResult(inspectionCountRequest),
        requestResult(maintenanceCountRequest)
      ]);
    if (!current) {
      await done;
      throw new Error("削除対象の機体が見つかりません。");
    }
    if (flightCount > 0) {
      await done;
      throw new Error("この機体に紐づく飛行記録が存在するため、削除できません。");
    }
    if (defectCount > 0) {
      await done;
      throw new Error("この機体に紐づく不具合が存在するため、削除できません。");
    }
    if (inspectionCount > 0) {
      await done;
      throw new Error("この機体に紐づく日常点検記録が存在するため、削除できません。");
    }
    if (maintenanceCount > 0) {
      await done;
      throw new Error("この機体に紐づく点検整備記録が存在するため、削除できません。");
    }
    aircraftStore.delete(record.id);
    const cursorRequest = histories.index("recordId").openCursor(
      IDBKeyRange.only(record.id)
    );
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    await done;
    await renderAircraft();
    showBanner("機体と関連する編集履歴を削除しました。", false);
  } catch (error) {
    if (error?.name === "NotFoundError") {
      showBanner("削除に失敗しました。", true);
    } else {
      showBanner(error.message || "削除に失敗しました。", true);
    }
  }
}
// 欠字導線の受け口：pdf.html の欠字提示からのリンク
// （?editInspection=<点検ID> / ?editMaintenance=<整備ID> /
// ?editAircraft=<機体ID>）で、対象の編集画面を開く。
// クエリが無い通常の開き方には影響させない。対象が無ければ通常表示のままにする。
async function handleEditQuery() {
  const params = new URLSearchParams(location.search);
  const editInspectionId = params.get("editInspection");
  const editMaintenanceId = params.get("editMaintenance");
  const editDefectId = params.get("editDefect");
  const editAircraftId = params.get("editAircraft");
  if (!editInspectionId && !editMaintenanceId && !editDefectId && !editAircraftId) return;
  // 編集画面を開いた（または対象が無かった）後はクエリを取り除く。
  // 編集の途中で再読み込みしても、編集画面が開き直さないようにするため。
  const clearEditQuery = () => history.replaceState(null, "", location.pathname);
  try {
    if (editMaintenanceId) {
      const tx = db.transaction(["maintenances"], "readonly");
      const maintenance = await requestResult(tx.objectStore("maintenances").get(editMaintenanceId));
      await transactionDone(tx);
      if (!maintenance) { clearEditQuery(); return; }
      const aircraftTx = db.transaction(["aircraft"], "readonly");
      const aircraft = await requestResult(aircraftTx.objectStore("aircraft").get(maintenance.aircraftId));
      await transactionDone(aircraftTx);
      if (!aircraft) { clearEditQuery(); return; }
      await beginEdit(aircraft);
      await openMaintenanceEditForm(maintenance);
      clearEditQuery();
    } else if (editInspectionId) {
      const tx = db.transaction(["inspections"], "readonly");
      const inspection = await requestResult(tx.objectStore("inspections").get(editInspectionId));
      await transactionDone(tx);
      if (!inspection) { clearEditQuery(); return; }
      const aircraftTx = db.transaction(["aircraft"], "readonly");
      const aircraft = await requestResult(aircraftTx.objectStore("aircraft").get(inspection.aircraftId));
      await transactionDone(aircraftTx);
      if (!aircraft) { clearEditQuery(); return; }
      await beginEdit(aircraft);
      await openInspectionEditForm(inspection);
      clearEditQuery();
    } else if (editDefectId) {
      const tx = db.transaction(["defects"], "readonly");
      const defect = await requestResult(tx.objectStore("defects").get(editDefectId));
      await transactionDone(tx);
      if (!defect) { clearEditQuery(); return; }
      const aircraftTx = db.transaction(["aircraft"], "readonly");
      const aircraft = await requestResult(aircraftTx.objectStore("aircraft").get(defect.aircraftId));
      await transactionDone(aircraftTx);
      if (!aircraft) { clearEditQuery(); return; }
      await beginEdit(aircraft);
      await openDefectEditForm(defect);
      clearEditQuery();
    } else if (editAircraftId) {
      const tx = db.transaction(["aircraft"], "readonly");
      const aircraft = await requestResult(tx.objectStore("aircraft").get(editAircraftId));
      await transactionDone(tx);
      if (!aircraft) { clearEditQuery(); return; }
      await beginEdit(aircraft);
      clearEditQuery();
    }
  } catch (error) {
    console.error(error);
    // 受け口の処理に失敗しても、通常表示は妨げない。
  }
}
async function initialize() {
  try {
    db = await openStep2Database();
    $("dbStatus").textContent = DB_STATUS_READY_TEXT;
    await renderAircraft();
    await handleEditQuery();
  } catch (error) {
    $("dbStatus").textContent = `準備エラー：${error.message}`;
    $("newAircraftButton").disabled = true;
  }
}
$("newAircraftButton").addEventListener("click", () => {
    $("aircraftForm").reset();
    $("aircraftId").value = "";
    editStartedUpdatedAt = "";
    $("totalHours").value = "0";
    $("totalMinutes").value = "0";
    $("inspectionIntervalHours").value = "0";
    $("status").value = "使用中";
    $("hasAircraftCertification").value = "";
    resetDefectSection();
    resetInspectionSection();
    resetMaintenanceSection();
    updateCertificationFields();
    showEditor(false);
  });
$("closeEditorButton").addEventListener("click", closeEditor);
$("cancelEditButton").addEventListener("click", closeEditor);
if ($("aircraftPdfExportButton")) {
  $("aircraftPdfExportButton").addEventListener("click", () => {
    // 編集中の機体を選んだ状態で様式3の出力画面へ入る（W-03）。
    const aircraftId = $("aircraftId").value;
    if (!aircraftId) return;
    location.href = `./pdf.html?form=3&aircraft=${encodeURIComponent(aircraftId)}`;
  });
}
$("hasAircraftCertification").addEventListener("change", updateCertificationFields);
$("aircraftForm").addEventListener("submit", saveAircraft);
if ($("aircraftDefectRegisterButton")) {
  $("aircraftDefectRegisterButton").addEventListener("click", openDefectCreateForm);
}
if ($("aircraftDefectSaveButton")) {
  $("aircraftDefectSaveButton").addEventListener("click", saveAircraftDefect);
}
if ($("aircraftDefectCancelButton")) {
  $("aircraftDefectCancelButton").addEventListener("click", hideDefectEditor);
}
if ($("aircraftDefectAircraftSelect")) {
  $("aircraftDefectAircraftSelect").addEventListener("change", async event => {
      if (defectFormMode !== "edit") return;
      await populateDefectFlightSelect(event.target.value, "");
    });
}
if ($("aircraftInspectionRegisterButton")) {
  $("aircraftInspectionRegisterButton").addEventListener("click", openInspectionCreateForm);
}
if ($("aircraftInspectionSaveButton")) {
  $("aircraftInspectionSaveButton").addEventListener("click", saveAircraftInspection);
}
if ($("aircraftInspectionCancelButton")) {
  $("aircraftInspectionCancelButton").addEventListener("click", hideInspectionEditor);
}
if ($("aircraftMaintenanceRegisterButton")) {
  $("aircraftMaintenanceRegisterButton").addEventListener("click", openMaintenanceCreateForm);
}
if ($("aircraftMaintenanceSaveButton")) {
  $("aircraftMaintenanceSaveButton").addEventListener("click", saveAircraftMaintenance);
}
if ($("aircraftMaintenanceCancelButton")) {
  $("aircraftMaintenanceCancelButton").addEventListener("click", hideMaintenanceEditor);
}
if ($("aircraftMaintenanceDateInput")) {
  $("aircraftMaintenanceDateInput").addEventListener("change", updateMaintenanceTotalDisplay);
}
if ($("aircraftMaintenanceAircraftSelect")) {
  $("aircraftMaintenanceAircraftSelect").addEventListener("change", updateMaintenanceTotalDisplay);
}
// 工程16・変更3：総飛行時間の入力欄を触ったら手動編集として記録する。
if ($("aircraftMaintenanceTotalHours")) {
  $("aircraftMaintenanceTotalHours").addEventListener("input", () => {
    maintenanceTotalManuallyEdited = true;
  });
}
if ($("aircraftMaintenanceTotalMinutes")) {
  $("aircraftMaintenanceTotalMinutes").addEventListener("input", () => {
    maintenanceTotalManuallyEdited = true;
  });
}
initialize();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(error => {
          console.warn("確認用Service Workerの登録に失敗しました。", error);
        });
    });
}
