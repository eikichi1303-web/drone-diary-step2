import {
  openStep2Database,
  requestResult,
  transactionDone
} from "./db.js";
import {
  normalizeFlightMinutes,
  isValidFlightMinutes,
  getMaximumAllowedFlightMinutes,
  isCountableCompletedFlight,
  getFlightMinutesForRecord,
  computeSavedTotals
} from "./flightTime.js";
const $ = id => document.getElementById(id);
let db;
let currentEditStatus = "下書き";
let isCompletedCorrection = false;
let isFlightCancellation = false;
let isFlightDetailView = false;
let flightActionInProgress = false;
let lastFlightActionUndo = null;
import { setFlightInProgress } from "./wake-lock.js";
let editStartedUpdatedAt = "";
let cancelStartedUpdatedAt = "";
let renderSequence = 0;
let defectActionInProgress = false;
let defectFormMode = ""; // "" | "create" | "edit"
let defectEditingId = "";
let defectEditingRevision = null;
let defectEditingUpdatedAt = "";
let defectFixedAircraftId = "";
let defectFixedFlightRecordId = "";
let defectContextFlightRecordId = "";
let defectContextAircraftId = "";
let defectPanelAllowRegister = false;
let defectPanelReadOnly = false;
let defectPanelHasRecord = false;
let filterKeyword = "";
let filterStatus = "ALL";
let filterAircraftId = "";
let filterPilotId = "";
let filterStartDate = "";
let filterEndDate = "";
let sortOrder = "takeoff_desc";
let filterPanelOpen = false;
let completedGroupOpen = false;
const STATUS_LABELS = {
  "下書き": "一時保存",
  "飛行中": "飛行中",
  "完了": "完了"
};
// 工程16の案文言（実機確認で本人が最終判断する前提。変更はこの
// 3定数で済むように集約する）。
// 変更4：完了時に離陸場所・着陸場所・飛行の目的へ空欄がある場合の確認。
const COMPLETION_BLANK_CONFIRM_TEXT = "離陸場所・着陸場所・飛行の目的に空欄があります。このまま完了しますか。";
// 変更4：「安全に影響した事項の有無」が未選択のときの必須メッセージ
// （既存の「〜を選択してください。」の必須系メッセージの流儀）。
const COMPLETION_SAFETY_REQUIRED_TEXT = "安全に影響した事項の有無を選択してください。";
// 変更5：不具合の処置が入力されていて確認者が空欄の場合の確認。
const DEFECT_CONFIRMER_BLANK_CONFIRM_TEXT = "処置が入力されていますが、確認者が空欄です。このまま保存しますか。";
// 工程17・修正ラウンド：dbStatus の完了行（DB名・バージョン等の
// 開発情報を含まない形にした下書き定数）。
const DB_STATUS_READY_TEXT = "データベース準備完了";
// 工程17・ラウンド2：「飛行中」の意味の説明（本人の発案）。着陸
// しても飛行は継続し（バッテリー交換などで再び離陸する運用）、
// 「完了」を押して初めてその飛行が終わる。この説明を、飛行中の
// 記録の編集画面でのみ、着陸・完了ボタンの近くに出す。
const FLIGHT_CONTINUATION_NOTE_TEXT = "着陸しても飛行は継続します（バッテリー交換などで、再び離陸する場合）。この飛行を終えるときは「完了にする」を押してください。";
// 変更4の完了前チェックは「完了にする」経路（completeFlight）でのみ
// 行う。完了済み記録の修正保存（saveCompletedFlight）には適用しない
// （修正ラウンド：Claude 条件1）。安全の有無の必須チェックは
// completeFlight 内で「完了にします」の確認より前に別途行う。
// ここは場所・目的の空欄確認：空欄があれば確認を出し、キャンセル
// されたら false を返す（呼び出し側は完了しない）。
function confirmCompletionBlanks(fields) {
  if (!fields.takeoffLocation || !fields.landingLocation || !fields.purpose) {
    if (!window.confirm(COMPLETION_BLANK_CONFIRM_TEXT)) return false;
  }
  return true;
}
// 変更5の確認（不具合の登録・編集で共用）：処置年月日または処置内容が
// 入力されていて確認者が空欄なら確認を出し、キャンセルされたら
// false を返す（呼び出し側は保存しない）。
function checkDefectConfirmer(rawActionDate, trimmedActionDesc, trimmedConfirmedBy) {
  if ((rawActionDate || trimmedActionDesc) && !trimmedConfirmedBy) {
    if (!window.confirm(DEFECT_CONFIRMER_BLANK_CONFIRM_TEXT)) return false;
  }
  return true;
}
function displayStatus(status) {
  return STATUS_LABELS[status] || status;
}
function isCancelledFlight(record) {
  return record?.status === "完了" && !isCountableCompletedFlight(record);
}
function formatMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}時間${mins}分`;
}
function setFlightFormFieldsDisabled(disabled) {
  for (const id of [
      "aircraftId",
      "pilotId",
      "purpose",
      "route",
      "waypoints",
      "prohibitedAirspace",
      "prohibitedAirspaceNone",
      "flightMethod",
      "flightMethodNone",
      "takeoffLocation",
      "takeoffAt",
      "landingLocation",
      "landingAt",
      "flightMinutesInput",
      "safetyIssue",
      "safetyDetails",
      "aircraftCondition",
      "specialNotes"
    ]) {
    const el = $(id);
    if (el) el.disabled = disabled;
  }
}
function uuidV4() {
  if (crypto.randomUUID) return crypto.randomUUID();
  if (!crypto.getRandomValues) {
    throw new Error("安全なIDを生成できません。このブラウザでは登録できません。");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(v => v.toString(16).padStart(2, "0"));
  return `${hex.slice(0,4).join("")}-${hex.slice(4,6).join("")}-${hex.slice(6,8).join("")}-${hex.slice(8,10).join("")}-${hex.slice(10).join("")}`;
}
function clearMessage() {
  const el = $("formMessage");
  if (!el) return;
  el.textContent = "";
  el.classList.remove("is-error", "is-success");
}
function showMessage(message, isError = true) {
  const el = $("formMessage");
  if (!el) return;
  const text = message ?? "";
  el.textContent = text;
  el.classList.remove("is-error", "is-success");
  if (text !== "") {
    el.classList.add(isError ? "is-error" : "is-success");
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
function compareDefectRecords(a, b) {
  const dateCmp = String(b.date ?? "").localeCompare(String(a.date ?? ""));
  if (dateCmp !== 0) return dateCmp;
  const c1 = compareDateValues(a.createdAt, b.createdAt, false, false);
  if (c1 !== 0) return c1;
  return compareStrings(a.id, b.id, false);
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
  defectFixedFlightRecordId = "";
  const box = $("flightDefectEditor");
  if (box) box.hidden = true;
  if ($("flightDefectId")) $("flightDefectId").value = "";
  if ($("flightDefectTitle")) $("flightDefectTitle").textContent = "";
  if ($("flightDefectAircraftSelect")) {
    $("flightDefectAircraftSelect").replaceChildren();
    $("flightDefectAircraftSelect").disabled = false;
  }
  if ($("flightDefectDateInput")) {
    $("flightDefectDateInput").value = "";
    $("flightDefectDateInput").disabled = false;
  }
  if ($("flightDefectDescInput")) {
    $("flightDefectDescInput").value = "";
    $("flightDefectDescInput").disabled = false;
  }
  if ($("flightDefectActionDateInput")) {
    $("flightDefectActionDateInput").value = "";
    $("flightDefectActionDateInput").disabled = false;
  }
  if ($("flightDefectActionDescInput")) {
    $("flightDefectActionDescInput").value = "";
    $("flightDefectActionDescInput").disabled = false;
  }
  if ($("flightDefectConfirmedByInput")) {
    $("flightDefectConfirmedByInput").value = "";
    $("flightDefectConfirmedByInput").disabled = false;
  }
  if ($("flightDefectFlightSelect")) {
    $("flightDefectFlightSelect").replaceChildren();
    $("flightDefectFlightSelect").disabled = false;
  }
  if ($("flightDefectReasonInput")) {
    $("flightDefectReasonInput").value = "";
    $("flightDefectReasonInput").disabled = false;
  }
  if ($("flightDefectReasonWrap")) {
    $("flightDefectReasonWrap").hidden = true;
  }
  if ($("flightDefectMessage")) {
    $("flightDefectMessage").textContent = "";
    $("flightDefectMessage").classList.remove("is-error", "is-success");
  }
}
function showDefectMessage(message, isError = true) {
  const el = $("flightDefectMessage");
  if (!el) return;
  const text = message ?? "";
  el.textContent = text;
  el.classList.remove("is-error", "is-success");
  if (text !== "") {
    el.classList.add(isError ? "is-error" : "is-success");
  }
}
function resetDefectSection() {
  defectContextFlightRecordId = "";
  defectContextAircraftId = "";
  defectPanelAllowRegister = false;
  defectPanelReadOnly = false;
  defectPanelHasRecord = false;
  hideDefectEditor();
  const sec = $("flightDefectsSection");
  if (sec) sec.hidden = true;
  if ($("flightDefectList")) $("flightDefectList").replaceChildren();
  if ($("flightDefectEmpty")) $("flightDefectEmpty").hidden = true;
  if ($("flightDefectRegisterButton")) {
    $("flightDefectRegisterButton").hidden = true;
    $("flightDefectRegisterButton").disabled = true;
  }
}
async function populateDefectAircraftSelect(selectedAircraftId, includeCurrentEvenIfStopped = false) {
  const select = $("flightDefectAircraftSelect");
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
    if (target && (includeCurrentEvenIfStopped || target.status === "使用中")) {
      const suffix = target.status === "使用停止" ? "（使用停止）" : "";
      select.add(new Option(`${target.name}${suffix}`, target.id));
    }
  }
  select.value = selectedAircraftId || "";
}
async function populateDefectFlightSelect(aircraftId, selectedFlightId, fixedFlightRecordId = "", mode = "create") {
  const select = $("flightDefectFlightSelect");
  if (!select) return;
  const tx = db.transaction(["flightRecords", "aircraft"], "readonly");
  const allFlights = await requestResult(tx.objectStore("flightRecords").getAll());
  const allAircraft = await requestResult(tx.objectStore("aircraft").getAll());
  await transactionDone(tx);
  const aircraftNameById = new Map(allAircraft.map(item => [item.id, item.name ?? ""]));
  select.replaceChildren();
  if (mode === "create" && fixedFlightRecordId) {
    const fixedRecord = allFlights.find(item => item.id === fixedFlightRecordId);
    if (fixedRecord) {
      select.add(new Option(formatFlightOptionLabel(fixedRecord, aircraftNameById), fixedRecord.id));
      select.value = fixedRecord.id;
      return;
    }
  }
  select.add(new Option("選択しない", ""));
  const matchingFlights = aircraftId
  ? allFlights.filter(item => item.aircraftId === aircraftId)
  : [];
  matchingFlights.sort((a, b) => {
      const c1 = compareDateValues(a.takeoffAt, b.takeoffAt, false, true);
      if (c1 !== 0) return c1;
      return compareDateValues(a.createdAt, b.createdAt, false, false);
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
  if (!defectPanelAllowRegister || defectPanelReadOnly || !defectContextFlightRecordId) return;
  const tx = db.transaction(["flightRecords"], "readonly");
  const savedRecord = await requestResult(tx.objectStore("flightRecords").get(defectContextFlightRecordId));
  await transactionDone(tx);
  if (!savedRecord) {
    showDefectMessage("対象の飛行記録が見つかりません。", true);
    return;
  }
  defectFormMode = "create";
  defectEditingId = "";
  defectEditingRevision = null;
  defectEditingUpdatedAt = "";
  defectFixedAircraftId = savedRecord.aircraftId || "";
  defectFixedFlightRecordId = savedRecord.id;
  $("flightDefectId").value = "";
  $("flightDefectTitle").textContent = "不具合の登録";
  if ($("flightDefectReasonWrap")) $("flightDefectReasonWrap").hidden = true;
  if ($("flightDefectReasonInput")) $("flightDefectReasonInput").value = "";
  if ($("flightDefectMessage")) {
    $("flightDefectMessage").textContent = "";
    $("flightDefectMessage").classList.remove("is-error", "is-success");
  }
  await populateDefectAircraftSelect(defectFixedAircraftId, true);
  await populateDefectFlightSelect(defectFixedAircraftId, defectFixedFlightRecordId, defectFixedFlightRecordId, "create");
  $("flightDefectAircraftSelect").disabled = true;
  $("flightDefectFlightSelect").disabled = true;
  $("flightDefectDateInput").value = getTodayJapanDateString();
  $("flightDefectDateInput").disabled = defectActionInProgress;
  $("flightDefectDescInput").value = "";
  $("flightDefectDescInput").disabled = defectActionInProgress;
  if ($("flightDefectActionDateInput")) {
    $("flightDefectActionDateInput").value = "";
    $("flightDefectActionDateInput").disabled = defectActionInProgress;
  }
  if ($("flightDefectActionDescInput")) {
    $("flightDefectActionDescInput").value = "";
    $("flightDefectActionDescInput").disabled = defectActionInProgress;
  }
  if ($("flightDefectConfirmedByInput")) {
    $("flightDefectConfirmedByInput").value = "";
    $("flightDefectConfirmedByInput").disabled = defectActionInProgress;
  }
  $("flightDefectEditor").hidden = false;
  $("flightDefectEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function openDefectEditForm(defectRecord) {
  if (defectPanelReadOnly || !defectRecord) return;
  const tx = db.transaction(["defects"], "readonly");
  const latestDefect = await requestResult(tx.objectStore("defects").get(defectRecord.id));
  await transactionDone(tx);
  if (!latestDefect) {
    await renderFlightDefectsSection(
      defectContextFlightRecordId,
      defectContextAircraftId,
      defectPanelAllowRegister,
      defectPanelReadOnly
    );
    hideDefectEditor();
    showDefectMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
    return;
  }
  defectFormMode = "edit";
  defectEditingId = latestDefect.id;
  defectEditingRevision = latestDefect.revision;
  defectEditingUpdatedAt = latestDefect.updatedAt || "";
  defectFixedAircraftId = "";
  defectFixedFlightRecordId = "";
  $("flightDefectId").value = latestDefect.id;
  $("flightDefectTitle").textContent = "不具合の編集";
  if ($("flightDefectReasonWrap")) $("flightDefectReasonWrap").hidden = false;
  if ($("flightDefectReasonInput")) {
    $("flightDefectReasonInput").value = "";
    $("flightDefectReasonInput").disabled = defectActionInProgress;
  }
  if ($("flightDefectMessage")) {
    $("flightDefectMessage").textContent = "";
    $("flightDefectMessage").classList.remove("is-error", "is-success");
  }
  await populateDefectAircraftSelect(latestDefect.aircraftId || "", true);
  await populateDefectFlightSelect(latestDefect.aircraftId || "", latestDefect.flightRecordId || "", "", "edit");
  $("flightDefectAircraftSelect").disabled = defectActionInProgress;
  $("flightDefectFlightSelect").disabled = defectActionInProgress;
  $("flightDefectDateInput").value = latestDefect.date || "";
  $("flightDefectDateInput").disabled = defectActionInProgress;
  $("flightDefectDescInput").value = latestDefect.description ?? "";
  $("flightDefectDescInput").disabled = defectActionInProgress;
  if ($("flightDefectActionDateInput")) {
    $("flightDefectActionDateInput").value = latestDefect.actionDate || "";
    $("flightDefectActionDateInput").disabled = defectActionInProgress;
  }
  if ($("flightDefectActionDescInput")) {
    $("flightDefectActionDescInput").value = latestDefect.actionDescription ?? "";
    $("flightDefectActionDescInput").disabled = defectActionInProgress;
  }
  if ($("flightDefectConfirmedByInput")) {
    $("flightDefectConfirmedByInput").value = latestDefect.confirmedBy ?? "";
    $("flightDefectConfirmedByInput").disabled = defectActionInProgress;
  }
  $("flightDefectEditor").hidden = false;
  $("flightDefectEditor").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
async function renderFlightDefectsSection(flightRecordId, aircraftId, allowRegister, readOnly) {
  const sec = $("flightDefectsSection");
  if (!sec) return;
  defectContextFlightRecordId = flightRecordId || "";
  defectContextAircraftId = aircraftId || "";
  defectPanelAllowRegister = Boolean(allowRegister);
  defectPanelReadOnly = Boolean(readOnly);
  defectPanelHasRecord = Boolean(flightRecordId);
  if (!flightRecordId) {
    sec.hidden = true;
    hideDefectEditor();
    return;
  }
  sec.hidden = false;
  const regBtn = $("flightDefectRegisterButton");
  if (regBtn) {
    regBtn.hidden = !defectPanelAllowRegister || defectPanelReadOnly;
    regBtn.disabled = defectActionInProgress || !defectPanelAllowRegister || defectPanelReadOnly;
  }
  if (defectPanelReadOnly) {
    hideDefectEditor();
  }
  const tx = db.transaction(["defects"], "readonly");
  const matched = await requestResult(
    tx.objectStore("defects").index("flightRecordId").getAll(IDBKeyRange.only(flightRecordId))
  );
  await transactionDone(tx);
  matched.sort(compareDefectRecords);
  const listEl = $("flightDefectList");
  const emptyEl = $("flightDefectEmpty");
  if (!listEl || !emptyEl) return;
  listEl.replaceChildren();
  if (matched.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  for (const defect of matched) {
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
    if (!defectPanelReadOnly) {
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
    }
    listEl.append(item);
  }
}
async function saveFlightDefect() {
  if (defectActionInProgress || defectPanelReadOnly) return;
  if (defectFormMode !== "create" && defectFormMode !== "edit") return;
  defectActionInProgress = true;
  showDefectMessage("");
  if ($("flightDefectSaveButton")) $("flightDefectSaveButton").disabled = true;
  if ($("flightDefectRegisterButton")) $("flightDefectRegisterButton").disabled = true;
  try {
    if (defectFormMode === "create") {
      const aircraftId = defectFixedAircraftId;
      const flightRecordId = defectFixedFlightRecordId;
      const rawDate = $("flightDefectDateInput") ? $("flightDefectDateInput").value.trim() : "";
      const rawDesc = $("flightDefectDescInput") ? $("flightDefectDescInput").value : "";
      const rawActionDate = $("flightDefectActionDateInput") ? $("flightDefectActionDateInput").value.trim() : "";
      const rawActionDesc = $("flightDefectActionDescInput") ? $("flightDefectActionDescInput").value : "";
      const rawConfirmedBy = $("flightDefectConfirmedByInput") ? $("flightDefectConfirmedByInput").value : "";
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
        flightRecordId: flightRecordId || "",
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
      await renderFlightDefectsSection(
        defectContextFlightRecordId,
        defectContextAircraftId,
        defectPanelAllowRegister,
        defectPanelReadOnly
      );
      hideDefectEditor();
      showDefectMessage("不具合を登録しました。", false);
      return;
    }
    // 編集モード
    const id = $("flightDefectId") ? $("flightDefectId").value : defectEditingId;
    const selectedAircraftId = $("flightDefectAircraftSelect") ? $("flightDefectAircraftSelect").value : "";
    const rawDate = $("flightDefectDateInput") ? $("flightDefectDateInput").value.trim() : "";
    const rawDesc = $("flightDefectDescInput") ? $("flightDefectDescInput").value : "";
    const rawActionDate = $("flightDefectActionDateInput") ? $("flightDefectActionDateInput").value.trim() : "";
    const rawActionDesc = $("flightDefectActionDescInput") ? $("flightDefectActionDescInput").value : "";
    const rawConfirmedBy = $("flightDefectConfirmedByInput") ? $("flightDefectConfirmedByInput").value : "";
    const selectedFlightRecordId = $("flightDefectFlightSelect") ? $("flightDefectFlightSelect").value : "";
    const rawReason = $("flightDefectReasonInput") ? $("flightDefectReasonInput").value : "";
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
    let isNoChangeMsg = false;
    const done = createTransactionWaiter(tx, () => failureReason);
    const defectStore = tx.objectStore("defects");
    const historyStore = tx.objectStore("editHistories");
    const aircraftStore = tx.objectStore("aircraft");
    const flightStore = tx.objectStore("flightRecords");
    const current = await requestResult(defectStore.get(id));
    if (!current) {
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlightDefectsSection(
        defectContextFlightRecordId,
        defectContextAircraftId,
        defectPanelAllowRegister,
        defectPanelReadOnly
      );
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
      await renderFlightDefectsSection(
        defectContextFlightRecordId,
        defectContextAircraftId,
        defectPanelAllowRegister,
        defectPanelReadOnly
      );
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
      isNoChangeMsg = true;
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
    await renderFlightDefectsSection(
      defectContextFlightRecordId,
      defectContextAircraftId,
      defectPanelAllowRegister,
      defectPanelReadOnly
    );
    hideDefectEditor();
    showDefectMessage("不具合を保存しました。", false);
  } catch (error) {
    if (!error?.message) {
      showDefectMessage("保存に失敗しました。", true);
    } else if ($("flightDefectMessage")?.textContent === "") {
      showDefectMessage("保存に失敗しました。", true);
    }
  } finally {
    defectActionInProgress = false;
    if ($("flightDefectSaveButton")) $("flightDefectSaveButton").disabled = false;
    if ($("flightDefectRegisterButton")) {
      $("flightDefectRegisterButton").disabled = defectPanelReadOnly || !defectPanelAllowRegister;
    }
  }
}
function syncReasonFields() {
  const editWrapper = $("editReasonField");
  if (editWrapper) editWrapper.hidden = !isCompletedCorrection;
  const cancelWrapper = $("cancelReasonField");
  if (cancelWrapper) cancelWrapper.hidden = !isFlightCancellation;
}
function syncDetailCancelInfo(record = null) {
  const box = $("detailCancelInfo");
  const atEl = $("detailCancelledAt");
  const reasonEl = $("detailCancelReason");
  if (!box || !atEl || !reasonEl) return;
  if (isFlightDetailView && record && isCancelledFlight(record)) {
    atEl.textContent = `取消し日時：${formatJapanDateTime(record.cancelledAt)}`;
    reasonEl.textContent = `取消理由：${record.cancelReason ?? ""}`;
    box.hidden = false;
  } else {
    atEl.textContent = "";
    reasonEl.textContent = "";
    box.hidden = true;
  }
}
function showEditor(editing = false) {
  $("editorPanel").hidden = false;
  if (isFlightDetailView) {
    $("editorTitle").textContent = "飛行記録の詳細";
  } else if (isFlightCancellation) {
    $("editorTitle").textContent = "完了済み飛行記録の取消し";
  } else if (isCompletedCorrection) {
    $("editorTitle").textContent = "完了済み飛行記録の修正";
  } else {
    $("editorTitle").textContent = editing
    ? (currentEditStatus === "飛行中" ? "飛行中の記録を続ける" : "飛行記録の一時保存を編集")
    : "飛行記録の一時保存";
  }
  syncReasonFields();
  clearMessage();
  updateActionButtons();
  $("editorPanel").scrollIntoView({ behavior: "smooth", block: "start" });
}
function closeEditor() {
  $("flightForm").reset();
  $("flightId").value = "";
  if ($("editReasonInput")) $("editReasonInput").value = "";
  if ($("cancelReasonInput")) $("cancelReasonInput").value = "";
  currentEditStatus = "下書き";
  isCompletedCorrection = false;
  isFlightCancellation = false;
  isFlightDetailView = false;
  editStartedUpdatedAt = "";
  cancelStartedUpdatedAt = "";
  resetDefectSection();
  syncDetailCancelInfo(null);
  setFlightFormFieldsDisabled(false);
  $("safetyDetailsFields").hidden = true;
  $("prohibitedAirspace").disabled = false;
  $("flightMethod").disabled = false;
  syncReasonFields();
  $("editorPanel").hidden = true;
  clearMessage();
  updateActionButtons();
}
function updateSafetyFields() {
  const hasSafetyIssue = $("safetyIssue").value === "あり";
  $("safetyDetailsFields").hidden = !hasSafetyIssue;
  if (!hasSafetyIssue) {
    $("safetyDetails").value = "";
    $("aircraftCondition").value = "";
  }
}
function updateProhibitedAirspaceField() {
  const checked = $("prohibitedAirspaceNone").checked;
  $("prohibitedAirspace").disabled = isFlightDetailView || isFlightCancellation || checked;
  if (checked) $("prohibitedAirspace").value = "";
}
function updateFlightMethodField() {
  const checked = $("flightMethodNone").checked;
  $("flightMethod").disabled = isFlightDetailView || isFlightCancellation || checked;
  if (checked) $("flightMethod").value = "";
}
function updateActionButtons() {
  const saveCompletedBtn = $("saveCompletedFlightButton");
  const executeCancelBtn = $("executeCancelButton");
  const cancelEditBtn = $("cancelEditButton");
  // 「飛行中」の説明は、飛行中の記録を編集している通常フローで
  // だけ出す。それ以外（詳細表示・取消し・完了済み修正など）は
  // 既定で隠し、通常フローの末尾でだけ状態に応じて開く。
  const continuationNote = $("flightContinuationNote");
  if (continuationNote) {
    continuationNote.textContent = FLIGHT_CONTINUATION_NOTE_TEXT;
    continuationNote.hidden = true;
  }
  if (isFlightDetailView) {
    $("takeoffButton").hidden = true;
    $("landingButton").hidden = true;
    $("completeFlightButton").hidden = true;
    $("saveFlightButton").hidden = true;
    $("takeoffButton").disabled = true;
    $("landingButton").disabled = true;
    $("completeFlightButton").disabled = true;
    $("saveFlightButton").disabled = true;
    if (saveCompletedBtn) {
      saveCompletedBtn.hidden = true;
      saveCompletedBtn.disabled = true;
    }
    if (executeCancelBtn) {
      executeCancelBtn.hidden = true;
      executeCancelBtn.disabled = true;
    }
    if (cancelEditBtn) {
      cancelEditBtn.hidden = true;
    }
    return;
  }
  if (cancelEditBtn) {
    cancelEditBtn.hidden = false;
  }
  if (isFlightCancellation) {
    $("takeoffButton").hidden = true;
    $("landingButton").hidden = true;
    $("completeFlightButton").hidden = true;
    $("saveFlightButton").hidden = true;
    $("takeoffButton").disabled = true;
    $("landingButton").disabled = true;
    $("completeFlightButton").disabled = true;
    $("saveFlightButton").disabled = true;
    if (saveCompletedBtn) {
      saveCompletedBtn.hidden = true;
      saveCompletedBtn.disabled = true;
    }
    if (executeCancelBtn) {
      executeCancelBtn.hidden = false;
      executeCancelBtn.disabled = flightActionInProgress;
    }
    return;
  }
  if (executeCancelBtn) {
    executeCancelBtn.hidden = true;
    executeCancelBtn.disabled = true;
  }
  if (isCompletedCorrection) {
    $("takeoffButton").hidden = true;
    $("landingButton").hidden = true;
    $("completeFlightButton").hidden = true;
    $("saveFlightButton").hidden = true;
    $("takeoffButton").disabled = true;
    $("landingButton").disabled = true;
    $("completeFlightButton").disabled = true;
    $("saveFlightButton").disabled = true;
    if (saveCompletedBtn) {
      saveCompletedBtn.hidden = false;
      saveCompletedBtn.disabled = flightActionInProgress;
    }
    return;
  }
  if (saveCompletedBtn) {
    saveCompletedBtn.hidden = true;
    saveCompletedBtn.disabled = true;
  }
  const hasFlightId = Boolean($("flightId").value);
  const isFlying = currentEditStatus === "飛行中";
  const aircraftOption = $("aircraftId").selectedOptions[0];
  const pilotOption = $("pilotId").selectedOptions[0];
  const activeSelections = aircraftOption?.dataset.status === "使用中" && pilotOption?.dataset.status === "使用中";
  $("takeoffButton").disabled = flightActionInProgress || isFlying || !$("aircraftId").value || !$("pilotId").value || !activeSelections;
  $("landingButton").disabled = flightActionInProgress || !hasFlightId || !isFlying;
  $("completeFlightButton").disabled = flightActionInProgress || !hasFlightId || !isFlying;
  $("saveFlightButton").disabled = flightActionInProgress;
  $("takeoffButton").hidden = isFlying;
  $("landingButton").hidden = !isFlying;
  $("completeFlightButton").hidden = !isFlying;
  $("saveFlightButton").hidden = false;
  $("saveFlightButton").textContent = isFlying ? "保存する" : "一時保存する";
  if (continuationNote) {
    continuationNote.hidden = !isFlying;
  }
}
function japanDateTimeToUTC(value) {
  if (!value) return "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new Error("日時の入力形式が正しくありません。");
  }
  const date = new Date(value + ":00+09:00");
  if (Number.isNaN(date.getTime())) throw new Error("日時を正しく読み取れません。");
  return date.toISOString();
}
function utcToJapanDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
function formatJapanDateTime(value) {
  if (!value) return "未入力";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "日時不明";
  return new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).format(date);
}
function formatJapanDatePart(value) {
  if (!value) return "未入力";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "日時不明";
  return new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(date);
}
function formatJapanTimePart(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).format(date);
}
async function loadAircraftAndPilots(selectedAircraftId = "", selectedPilotId = "") {
  const tx = db.transaction(["aircraft", "pilots"], "readonly");
  const aircraftRequest = requestResult(tx.objectStore("aircraft").getAll());
  const pilotRequest = requestResult(tx.objectStore("pilots").getAll());
  const [aircraftRecords, pilotRecords] = await Promise.all([aircraftRequest, pilotRequest]);
  await transactionDone(tx);
  const aircraftSelect = $("aircraftId");
  const pilotSelect = $("pilotId");
  aircraftSelect.replaceChildren();
  pilotSelect.replaceChildren();
  aircraftSelect.add(new Option("選択してください", ""));
  pilotSelect.add(new Option("選択してください", ""));
  const availableAircraft = aircraftRecords.filter(record => record.status === "使用中");
  const availablePilots = pilotRecords.filter(record => record.status === "使用中");
  for (const record of availableAircraft) {
    const option = new Option(`${record.name}（${record.registrationMark || "登録記号なし"}）`, record.id);
    option.dataset.status = record.status;
    aircraftSelect.add(option);
  }
  for (const record of availablePilots) {
    const option = new Option(record.name, record.id);
    option.dataset.status = record.status;
    pilotSelect.add(option);
  }
  if (selectedAircraftId && !availableAircraft.some(record => record.id === selectedAircraftId)) {
    const stopped = aircraftRecords.find(record => record.id === selectedAircraftId);
    if (stopped) {
      const option = new Option(`${stopped.name}（使用停止）`, stopped.id);
      option.dataset.status = stopped.status;
      aircraftSelect.add(option);
    }
  }
  if (selectedPilotId && !availablePilots.some(record => record.id === selectedPilotId)) {
    const stopped = pilotRecords.find(record => record.id === selectedPilotId);
    if (stopped) {
      const option = new Option(`${stopped.name}（使用停止）`, stopped.id);
      option.dataset.status = stopped.status;
      pilotSelect.add(option);
    }
  }
  aircraftSelect.value = selectedAircraftId;
  pilotSelect.value = selectedPilotId;
  updateActionButtons();
}
function updateFilterMasterOptions(aircraftRecords, pilotRecords) {
  const aircraftSelect = $("filterAircraft");
  const pilotSelect = $("filterPilot");
  if (!aircraftSelect || !pilotSelect) return;
  aircraftSelect.replaceChildren();
  aircraftSelect.add(new Option("すべて", ""));
  for (const record of aircraftRecords) {
    aircraftSelect.add(new Option(record.name ?? "", record.id));
  }
  if (filterAircraftId && !aircraftRecords.some(record => record.id === filterAircraftId)) {
    filterAircraftId = "";
  }
  aircraftSelect.value = filterAircraftId;
  pilotSelect.replaceChildren();
  pilotSelect.add(new Option("すべて", ""));
  for (const record of pilotRecords) {
    pilotSelect.add(new Option(record.name ?? "", record.id));
  }
  if (filterPilotId && !pilotRecords.some(record => record.id === filterPilotId)) {
    filterPilotId = "";
  }
  pilotSelect.value = filterPilotId;
}
function resetFilterState() {
  completedGroupOpen = false;
  filterKeyword = "";
  filterStatus = "ALL";
  filterAircraftId = "";
  filterPilotId = "";
  filterStartDate = "";
  filterEndDate = "";
  sortOrder = "takeoff_desc";
  if ($("filterKeyword")) $("filterKeyword").value = "";
  if ($("filterStatus")) $("filterStatus").value = "ALL";
  if ($("filterAircraft")) $("filterAircraft").value = "";
  if ($("filterPilot")) $("filterPilot").value = "";
  if ($("filterStartDate")) $("filterStartDate").value = "";
  if ($("filterEndDate")) $("filterEndDate").value = "";
  if ($("sortOrder")) $("sortOrder").value = "takeoff_desc";
}
function resolveDisplayNames(record, aircraftNameById, pilotNameById) {
  const masterAircraft = record.aircraftId ? aircraftNameById.get(record.aircraftId) : "";
  const snapAircraft = record.aircraftSnapshot?.name ?? "";
  const aircraftName = masterAircraft || snapAircraft || "";
  const masterPilot = record.pilotId ? pilotNameById.get(record.pilotId) : "";
  const snapPilot = record.pilotSnapshot?.name ?? "";
  const pilotName = masterPilot || snapPilot || "";
  return { aircraftName, pilotName };
}
function matchesKeyword(record, aircraftNameById, pilotNameById) {
  const kw = filterKeyword.trim().toLowerCase();
  if (!kw) return true;
  const masterAircraft = record.aircraftId ? (aircraftNameById.get(record.aircraftId) ?? "") : "";
  const snapAircraft = record.aircraftSnapshot?.name ?? "";
  const masterPilot = record.pilotId ? (pilotNameById.get(record.pilotId) ?? "") : "";
  const snapPilot = record.pilotSnapshot?.name ?? "";
  const targets = [
    record.purpose ?? "",
    record.route ?? "",
    record.takeoffLocation ?? "",
    record.landingLocation ?? "",
    record.specialNotes ?? "",
    masterAircraft,
    snapAircraft,
    masterPilot,
    snapPilot
  ];
  return targets.some(val => String(val).toLowerCase().includes(kw));
}
function matchesStatus(record) {
  if (filterStatus === "ALL") return true;
  if (filterStatus === "下書き") return record.status === "下書き";
  if (filterStatus === "飛行中") return record.status === "飛行中";
  if (filterStatus === "完了") return record.status === "完了" && isCountableCompletedFlight(record);
  if (filterStatus === "取消し済み") return record.status === "完了" && isCancelledFlight(record);
  return true;
}
function matchesDateRange(record) {
  if (!filterStartDate && !filterEndDate) return true;
  const takeoffMs = record.takeoffAt ? Date.parse(record.takeoffAt) : Number.NaN;
  if (!Number.isFinite(takeoffMs)) return false;
  if (filterStartDate) {
    const startMs = Date.parse(`${filterStartDate}T00:00:00+09:00`);
    if (!Number.isFinite(startMs) || takeoffMs < startMs) return false;
  }
  if (filterEndDate) {
    const endStartMs = Date.parse(`${filterEndDate}T00:00:00+09:00`);
    if (!Number.isFinite(endStartMs)) return false;
    const endExclusiveMs = endStartMs + 24 * 60 * 60 * 1000;
    if (takeoffMs >= endExclusiveMs) return false;
  }
  if (filterStartDate && filterEndDate) {
    const startMs = Date.parse(`${filterStartDate}T00:00:00+09:00`);
    const endStartMs = Date.parse(`${filterEndDate}T00:00:00+09:00`);
    if (startMs > endStartMs) return false;
  }
  return true;
}
function filterRecords(records, aircraftNameById, pilotNameById) {
  return records.filter(record => {
      if (!matchesStatus(record)) return false;
      if (filterAircraftId && record.aircraftId !== filterAircraftId) return false;
      if (filterPilotId && record.pilotId !== filterPilotId) return false;
      if (!matchesDateRange(record)) return false;
      if (!matchesKeyword(record, aircraftNameById, pilotNameById)) return false;
      return true;
    });
}
function hasNonDefaultFilter() {
  return filterKeyword.trim() !== "" ||
    filterStatus !== "ALL" ||
    filterAircraftId !== "" ||
    filterPilotId !== "" ||
    filterStartDate !== "" ||
    filterEndDate !== "";
}
function isFoldedRecord(record) {
  // 畳み群は「完了」と「取消し済み」。どちらも status は「完了」で、
  // 取消し済みは isCancelledFlight で判別される（従来の出し分けどおり）。
  return record.status === "完了";
}
function applyFilterPanelState() {
  const body = $("filterBody");
  if (body) body.hidden = !filterPanelOpen;
  const mark = $("filterToggleMark");
  if (mark) mark.textContent = filterPanelOpen ? "△" : "▽";
  const toggle = $("filterToggle");
  if (toggle) toggle.setAttribute("aria-expanded", String(filterPanelOpen));
}
function compareDateValues(aVal, bVal, ascending, missingFirst = false) {
  const aMs = aVal ? Date.parse(aVal) : Number.NaN;
  const bMs = bVal ? Date.parse(bVal) : Number.NaN;
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (!aValid && !bValid) return 0;
  if (!aValid) return missingFirst ? -1 : 1;
  if (!bValid) return missingFirst ? 1 : -1;
  if (aMs === bMs) return 0;
  return ascending ? (aMs - bMs) : (bMs - aMs);
}
function compareStrings(aVal, bVal, ascending) {
  const aStr = String(aVal ?? "");
  const bStr = String(bVal ?? "");
  if (aStr === bStr) return 0;
  const cmp = aStr.localeCompare(bStr);
  return ascending ? cmp : -cmp;
}
function sortRecords(records) {
  const copy = [...records];
  copy.sort((a, b) => {
      if (sortOrder === "takeoff_asc") {
        const c1 = compareDateValues(a.takeoffAt, b.takeoffAt, true, true);
        if (c1 !== 0) return c1;
        const c2 = compareDateValues(a.createdAt, b.createdAt, true, false);
        if (c2 !== 0) return c2;
        return compareStrings(a.id, b.id, true);
      }
      if (sortOrder === "updated_desc") {
        const c1 = compareDateValues(a.updatedAt, b.updatedAt, false, false);
        if (c1 !== 0) return c1;
        const c2 = compareDateValues(a.createdAt, b.createdAt, false, false);
        if (c2 !== 0) return c2;
        return compareStrings(a.id, b.id, false);
      }
      // 既定：離陸日時の新しい順
      const c1 = compareDateValues(a.takeoffAt, b.takeoffAt, false, true);
      if (c1 !== 0) return c1;
      const c2 = compareDateValues(a.createdAt, b.createdAt, false, false);
      if (c2 !== 0) return c2;
      return compareStrings(a.id, b.id, false);
    });
  return copy;
}
function collectFormFields() {
  let prohibitedAirspace = $("prohibitedAirspace").value.trim();
  if ($("prohibitedAirspaceNone").checked) prohibitedAirspace = "該当なし";
  let flightMethod = $("flightMethod").value.trim();
  if ($("flightMethodNone").checked) flightMethod = "該当なし";
  const safetyIssue = $("safetyIssue").value;
  return {
    aircraftId: $("aircraftId").value,
    pilotId: $("pilotId").value,
    purpose: $("purpose").value.trim(),
    route: $("route").value.trim(),
    waypoints: $("waypoints").value.trim(),
    prohibitedAirspace,
    flightMethod,
    takeoffLocation: $("takeoffLocation").value.trim(),
    takeoffAt: japanDateTimeToUTC($("takeoffAt").value),
    landingLocation: $("landingLocation").value.trim(),
    landingAt: japanDateTimeToUTC($("landingAt").value),
    safetyIssue,
    safetyDetails: safetyIssue === "あり" ? $("safetyDetails").value.trim() : "",
    aircraftCondition: safetyIssue === "あり" ? $("aircraftCondition").value.trim() : "",
    specialNotes: $("specialNotes").value.trim()
  };
}
function collectFlightTimeFields() {
  const raw = $("flightMinutesInput").value.trim();
  if (raw === "") {
    return { flightMinutes: null, manuallyAdjusted: false };
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error("整数で入力してください（0は1分として保存されます）");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error("整数で入力してください（0は1分として保存されます）");
  }
  const normalized = normalizeFlightMinutes(value);
  if (!isValidFlightMinutes(normalized)) {
    throw new Error("整数で入力してください（0は1分として保存されます）");
  }
  return { flightMinutes: normalized, manuallyAdjusted: true };
}
function newRecord(fields, status, now) {
  return {
    id: uuidV4(), ...fields,
    aircraftSnapshot: null, pilotSnapshot: null,
    flightMinutes: null, status, manuallyAdjusted: false,
    revision: 1, createdAt: now, updatedAt: now,
    completedAt: "", cancelledAt: "", cancelReason: ""
  };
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
async function saveFlight(event) {
  event.preventDefault();
  if (flightActionInProgress) return;
  if (isFlightDetailView) return;
  if (isFlightCancellation) {
    await executeFlightCancellation();
    return;
  }
  if (isCompletedCorrection) {
    await saveCompletedFlight();
    return;
  }
  flightActionInProgress = true;
  updateActionButtons();
  let done;
  try {
    const fields = collectFormFields();
    const flightTimeFields = collectFlightTimeFields();
    const id = $("flightId").value;
    const now = new Date().toISOString();
    if (!id) {
      const record = newRecord(fields, "下書き", now);
      record.flightMinutes = flightTimeFields.flightMinutes;
      record.manuallyAdjusted = flightTimeFields.manuallyAdjusted;
      const tx = db.transaction(["flightRecords"], "readwrite");
      done = createTransactionWaiter(tx);
      tx.objectStore("flightRecords").add(record);
      await done;
      var message = "飛行記録の一時保存を保存しました。";
    } else {
      const tx = db.transaction(["flightRecords"], "readwrite");
      let failureReason = "";
      let isDeletedRecord = false;
      done = createTransactionWaiter(tx, () => failureReason);
      const store = tx.objectStore("flightRecords");
      const current = await requestResult(store.get(id));
      if (!current) {
        isDeletedRecord = true;
        failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderFlights();
        closeEditor();
        showMessage(failureReason, true);
        return;
      }
      if (current.status !== "下書き" && current.status !== "飛行中") {
        failureReason = "この状態の飛行記録は編集できません。";
        tx.abort();
        try { await done; } catch (_) {}
        throw new Error(failureReason);
      }
      if (editStartedUpdatedAt && current.updatedAt !== editStartedUpdatedAt) {
        failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderFlights();
        closeEditor();
        showMessage(failureReason, true);
        return;
      }
      if (current.status === "飛行中" && (!fields.aircraftId || !fields.pilotId || !fields.takeoffAt)) {
        failureReason = "飛行中の記録は、機体・操縦者・離陸日時を空欄にできません。";
        tx.abort();
        try { await done; } catch (_) {}
        throw new Error(failureReason);
      }
      const updated = {
        ...current,
        ...fields,
        flightMinutes: flightTimeFields.flightMinutes,
        manuallyAdjusted: flightTimeFields.manuallyAdjusted,
        revision: current.revision,
        updatedAt: now
      };
      store.put(updated);
      await done;
      var message = current.status === "飛行中" ? "飛行中の記録を保存しました。" : "飛行記録の一時保存を更新しました。";
    }
    await renderFlights();
    closeEditor();
    $("dbStatus").textContent = message;
  } catch (error) {
    if (done) { try { await done; } catch (_) {} }
    showMessage(error.message || "保存に失敗しました。");
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
function createAircraftSnapshot(record) {
  return {
    name: record.name ?? "",
    registrationMark: record.registrationMark ?? "",
    aircraftType: record.aircraftType ?? "",
    model: record.model ?? "",
    typeCertificationNumber: record.typeCertificationNumber ?? "",
    hasAircraftCertification: Boolean(record.hasAircraftCertification),
    aircraftCertificationClass: record.aircraftCertificationClass ?? "",
    aircraftCertificationNumber: record.aircraftCertificationNumber ?? "",
    manufacturer: record.manufacturer ?? "",
    serialNumber: record.serialNumber ?? ""
  };
}
function createPilotSnapshot(record) {
  return {
    name: record.name ?? "",
    hasLicense: Boolean(record.hasLicense),
    licenseType: record.licenseType ?? "",
    licenseNumber: record.licenseNumber ?? ""
  };
}
function collectCompletionFlightTime(fields) {
  if (!fields.takeoffAt || !fields.landingAt) {
    throw new Error("完了するには、離陸日時と着陸日時を入力してください。");
  }
  const takeoffTime = new Date(fields.takeoffAt).getTime();
  const landingTime = new Date(fields.landingAt).getTime();
  if (!Number.isFinite(takeoffTime) || !Number.isFinite(landingTime)) {
    throw new Error("日時を正しく読み取れません。");
  }
  if (landingTime < takeoffTime) {
    throw new Error("着陸日時が離陸日時より前です。日時を確認してください。");
  }
  if (landingTime === takeoffTime) {
    throw new Error("離陸日時と着陸日時が同じです。日時を確認してください。");
  }
  const raw = $("flightMinutesInput").value.trim();
  let flightMinutes;
  let manuallyAdjusted;
  if (raw === "") {
    const elapsedMinutes = (landingTime - takeoffTime) / 60000;
    flightMinutes = normalizeFlightMinutes(Math.ceil(elapsedMinutes));
    manuallyAdjusted = false;
  } else {
    if (!/^\d+$/.test(raw)) {
      throw new Error("飛行時間は1分以上の整数で入力してください。");
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) {
      throw new Error("飛行時間は1分以上の整数で入力してください。");
    }
    // 工程8の完了条件では、入力値0を1分に読み替えず拒否する。
    if (value === 0) {
      throw new Error("飛行時間が1分未満です。1分以上にしてください。");
    }
    flightMinutes = normalizeFlightMinutes(value);
    manuallyAdjusted = true;
  }
  if (!isValidFlightMinutes(flightMinutes)) {
    throw new Error("飛行時間が1分未満です。1分以上にしてください。");
  }
  const maximumAllowed = getMaximumAllowedFlightMinutes(
    fields.takeoffAt,
    fields.landingAt
  );
  if (maximumAllowed === null) {
    throw new Error("着陸日時が離陸日時より前です。日時を確認してください。");
  }
  if (flightMinutes > maximumAllowed) {
    throw new Error("飛行時間が、離陸から着陸までの時間を超えています。");
  }
  return {
    flightMinutes,
    manuallyAdjusted
  };
}
function collectCorrectionFormFields() {
  let prohibitedAirspace = $("prohibitedAirspace").value.trim();
  if ($("prohibitedAirspaceNone").checked) prohibitedAirspace = "該当なし";
  let flightMethod = $("flightMethod").value.trim();
  if ($("flightMethodNone").checked) flightMethod = "該当なし";
  const safetyIssue = $("safetyIssue").value;
  const rawTakeoff = $("takeoffAt").value;
  const rawLanding = $("landingAt").value;
  let takeoffAt = "";
  let landingAt = "";
  let dateParseError = false;
  try {
    takeoffAt = japanDateTimeToUTC(rawTakeoff);
  } catch (_) {
    dateParseError = true;
  }
  try {
    landingAt = japanDateTimeToUTC(rawLanding);
  } catch (_) {
    dateParseError = true;
  }
  return {
    fields: {
      aircraftId: $("aircraftId").value,
      pilotId: $("pilotId").value,
      purpose: $("purpose").value.trim(),
      route: $("route").value.trim(),
      waypoints: $("waypoints").value.trim(),
      prohibitedAirspace,
      flightMethod,
      takeoffLocation: $("takeoffLocation").value.trim(),
      takeoffAt,
      landingLocation: $("landingLocation").value.trim(),
      landingAt,
      safetyIssue,
      safetyDetails: safetyIssue === "あり" ? $("safetyDetails").value.trim() : "",
      aircraftCondition: safetyIssue === "あり" ? $("aircraftCondition").value.trim() : "",
      specialNotes: $("specialNotes").value.trim()
    },
    rawTakeoff,
    rawLanding,
    dateParseError
  };
}
function collectCorrectionFlightTime(fields, rawTakeoff, rawLanding, dateParseError) {
  if (!rawTakeoff || !rawLanding) {
    throw new Error("修正を保存するには、離陸日時と着陸日時を入力してください。");
  }
  if (dateParseError) {
    throw new Error("日時を正しく読み取れません。");
  }
  if (!fields.takeoffAt || !fields.landingAt) {
    throw new Error("修正を保存するには、離陸日時と着陸日時を入力してください。");
  }
  const takeoffTime = new Date(fields.takeoffAt).getTime();
  const landingTime = new Date(fields.landingAt).getTime();
  if (!Number.isFinite(takeoffTime) || !Number.isFinite(landingTime)) {
    throw new Error("日時を正しく読み取れません。");
  }
  if (landingTime < takeoffTime) {
    throw new Error("着陸日時が離陸日時より前です。日時を確認してください。");
  }
  if (landingTime === takeoffTime) {
    throw new Error("離陸日時と着陸日時が同じです。日時を確認してください。");
  }
  const raw = $("flightMinutesInput").value.trim();
  let flightMinutes;
  let manuallyAdjusted;
  if (raw === "") {
    const elapsedMinutes = (landingTime - takeoffTime) / 60000;
    flightMinutes = normalizeFlightMinutes(Math.ceil(elapsedMinutes));
    manuallyAdjusted = false;
  } else {
    if (!/^\d+$/.test(raw)) {
      throw new Error("飛行時間は1分以上の整数で入力してください。");
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) {
      throw new Error("飛行時間は1分以上の整数で入力してください。");
    }
    if (value === 0) {
      throw new Error("飛行時間が1分未満です。1分以上にしてください。");
    }
    flightMinutes = normalizeFlightMinutes(value);
    manuallyAdjusted = true;
  }
  if (!isValidFlightMinutes(flightMinutes)) {
    throw new Error("飛行時間が1分未満です。1分以上にしてください。");
  }
  const maximumAllowed = getMaximumAllowedFlightMinutes(
    fields.takeoffAt,
    fields.landingAt
  );
  if (maximumAllowed === null) {
    throw new Error("着陸日時が離陸日時より前です。日時を確認してください。");
  }
  if (flightMinutes > maximumAllowed) {
    throw new Error("飛行時間が、離陸から着陸までの時間を超えています。");
  }
  return {
    flightMinutes,
    manuallyAdjusted
  };
}
function normalizeComparableString(val) {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}
function deepEqualNormalized(a, b) {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return normalizeComparableString(a) === "" && normalizeComparableString(b) === "";
  }
  if (typeof a === "string" || typeof b === "string") {
    return normalizeComparableString(a) === normalizeComparableString(b);
  }
  if (typeof a !== "object" || typeof b !== "object") {
    return Object.is(a, b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualNormalized(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  const allKeys = new Set([...keysA, ...keysB]);
  for (const key of allKeys) {
    if (!deepEqualNormalized(a[key], b[key])) return false;
  }
  return true;
}
const COMPARABLE_FLIGHT_KEYS = [
  "aircraftId",
  "pilotId",
  "purpose",
  "route",
  "waypoints",
  "prohibitedAirspace",
  "flightMethod",
  "takeoffLocation",
  "takeoffAt",
  "landingLocation",
  "landingAt",
  "safetyIssue",
  "safetyDetails",
  "aircraftCondition",
  "specialNotes",
  "flightMinutes",
  "manuallyAdjusted"
];
function isUnchangedCompletedFlight(currentRecord, candidateRecord) {
  for (const key of COMPARABLE_FLIGHT_KEYS) {
    if (!deepEqualNormalized(currentRecord[key], candidateRecord[key])) {
      return false;
    }
  }
  return true;
}
// 様式1の総飛行時間「保存値」のチェーン書き戻し（仕様 12044 4-3・
// 2026-12-05 追補の案B）。呼び出し側の既存トランザクション内で、
// 対象機体の全記録から保存値を離陸順に計算し直し、値が変わる記録
// だけを書き戻す。書き戻しでは対象記録の updatedAt・revision を
// 変えず、editHistories も書かない（確定事項2）。
async function writeBackSavedTotals(tx, aircraft) {
  if (!aircraft) return;
  const flightStore = tx.objectStore("flightRecords");
  const records = await requestResult(
    flightStore.index("aircraftId").getAll(IDBKeyRange.only(aircraft.id))
  );
  const totals = computeSavedTotals(aircraft, records);
  for (const record of records) {
    if (!totals.has(record.id)) continue;
    const value = totals.get(record.id);
    if (record.totalFlightMinutesAtCompletion !== value) {
      flightStore.put({ ...record, totalFlightMinutesAtCompletion: value });
    }
  }
}
// 【F-6】書き戻しの例外時は、例外を伝える前にトランザクションを
// abort する。abort しないまま呼び出し側の catch が完了待ち（done）を
// await すると、その間に本体の保存（完了化・修正・取消）だけが
// コミットされ、保存値チェーンとずれた状態が残り得るため。
async function writeBackSavedTotalsOrAbort(tx, aircraft) {
  try {
    await writeBackSavedTotals(tx, aircraft);
  } catch (error) {
    try { tx.abort(); } catch (_) {}
    throw error;
  }
}
async function saveCompletedFlight() {
  if (flightActionInProgress) return;
  const id = $("flightId").value;
  if (!id || !isCompletedCorrection) return;
  flightActionInProgress = true;
  updateActionButtons();
  let done;
  let noChangeDetected = false;
  let handledConflict = false;
  try {
    const { fields, rawTakeoff, rawLanding, dateParseError } = collectCorrectionFormFields();
    const flightTimeResult = collectCorrectionFlightTime(fields, rawTakeoff, rawLanding, dateParseError);
    if (!fields.aircraftId || !fields.pilotId) {
      throw new Error("修正を保存するには、機体と操縦者を選択してください。");
    }
    const rawEditReason = $("editReasonInput") ? $("editReasonInput").value : "";
    const tx = db.transaction(
      ["flightRecords", "editHistories", "aircraft", "pilots"],
      "readwrite"
    );
    let failureReason = "";
    done = createTransactionWaiter(tx, () => failureReason);
    const flightStore = tx.objectStore("flightRecords");
    const historyStore = tx.objectStore("editHistories");
    const aircraftStore = tx.objectStore("aircraft");
    const pilotsStore = tx.objectStore("pilots");
    const current = await requestResult(flightStore.get(id));
    if (!current) {
      handledConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (editStartedUpdatedAt && (current.updatedAt || "") !== editStartedUpdatedAt) {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (current.status !== "完了" || !isCountableCompletedFlight(current)) {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    const aircraftChanged = (current.aircraftId || "") !== (fields.aircraftId || "");
    const pilotChanged = (current.pilotId || "") !== (fields.pilotId || "");
    let nextAircraftRecord = null;
    let nextPilotRecord = null;
    if (aircraftChanged) {
      nextAircraftRecord = await requestResult(aircraftStore.get(fields.aircraftId));
      if (!nextAircraftRecord) {
        failureReason = "選択した機体・操縦者が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        throw new Error(failureReason);
      }
      if (nextAircraftRecord.status !== "使用中") {
        failureReason = "使用停止中の機体・操縦者には変更できません。";
        tx.abort();
        try { await done; } catch (_) {}
        throw new Error(failureReason);
      }
    }
    if (pilotChanged) {
      nextPilotRecord = await requestResult(pilotsStore.get(fields.pilotId));
      if (!nextPilotRecord) {
        failureReason = "選択した機体・操縦者が見つかりません。";
        tx.abort();
        try { await done; } catch (_) {}
        throw new Error(failureReason);
      }
      if (nextPilotRecord.status !== "使用中") {
        failureReason = "使用停止中の機体・操縦者には変更できません。";
        tx.abort();
        try { await done; } catch (_) {}
        throw new Error(failureReason);
      }
    }
    const beforeData = structuredClone(current);
    const candidate = {
      ...structuredClone(current),
      ...fields,
      flightMinutes: flightTimeResult.flightMinutes,
      manuallyAdjusted: flightTimeResult.manuallyAdjusted,
      status: "完了",
      createdAt: current.createdAt,
      completedAt: current.completedAt,
      cancelledAt: current.cancelledAt,
      cancelReason: current.cancelReason,
      aircraftSnapshot: current.aircraftSnapshot,
      pilotSnapshot: current.pilotSnapshot
    };
    if (isUnchangedCompletedFlight(current, candidate)) {
      noChangeDetected = true;
      failureReason = "変更箇所がありません。保存・履歴追加・更新日時の変更は行いません。";
      tx.abort();
      try { await done; } catch (_) {}
      showMessage(failureReason, false);
      return;
    }
    const trimmedReason = rawEditReason.trim();
    if (!trimmedReason) {
      failureReason = "修正理由を入力してください。";
      tx.abort();
      try { await done; } catch (_) {}
      throw new Error(failureReason);
    }
    if (aircraftChanged && nextAircraftRecord) {
      candidate.aircraftSnapshot = createAircraftSnapshot(nextAircraftRecord);
    }
    if (pilotChanged && nextPilotRecord) {
      candidate.pilotSnapshot = createPilotSnapshot(nextPilotRecord);
    }
    const now = new Date().toISOString();
    const baseRevision = Number.isFinite(Number(current.revision)) ? Number(current.revision) : 1;
    candidate.revision = baseRevision + 1;
    candidate.updatedAt = now;
    const historyRecord = {
      id: uuidV4(),
      recordType: "flightRecord",
      recordId: current.id,
      previousRevision: baseRevision,
      beforeData,
      editedAt: now,
      editReason: trimmedReason
    };
    historyStore.add(historyRecord);
    flightStore.put(candidate);
    // 保存値のチェーン書き戻し（同じトランザクション内）。機体が
    // 変更された場合は変更前・変更後の両機体を対象にする。
    const newAircraftForChain = aircraftChanged
      ? nextAircraftRecord
      : await requestResult(aircraftStore.get(candidate.aircraftId));
    await writeBackSavedTotalsOrAbort(tx, newAircraftForChain);
    if (aircraftChanged) {
      const oldAircraftForChain = await requestResult(aircraftStore.get(current.aircraftId));
      await writeBackSavedTotalsOrAbort(tx, oldAircraftForChain);
    }
    await done;
    await renderFlights();
    closeEditor();
  } catch (error) {
    if (done) {
      try { await done; } catch (_) {}
    }
    if (!noChangeDetected && !handledConflict) {
      showMessage(error.message || "保存に失敗しました。", true);
    }
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
async function completeFlight() {
  if (flightActionInProgress) return;
  if (!$("flightId").value || currentEditStatus !== "飛行中") return;
  // 工程16・修正ラウンド（再レビュー指摘）：collectFormFields は
  // try の外にあるため、ここで例外が出たら基線（try 内で呼んで
  // いた頃）と同じくエラーメッセージを表示して戻る。
  let fields;
  try {
    fields = collectFormFields();
  } catch (error) {
    showMessage(error.message || "飛行記録の完了に失敗しました。");
    return;
  }
  // 工程16・変更4（修正ラウンド：Claude 条件2）：安全の有無の必須
  // チェックは「完了にします」の確認より前に行う。未選択なら、
  // 確認を出す前に必須メッセージで止める。
  if (!fields.safetyIssue) {
    showMessage(COMPLETION_SAFETY_REQUIRED_TEXT, true);
    return;
  }
  if (!window.confirm(
      "この記録を完了にします。完了後の修正には所定の手順が必要です。よろしいですか？"
    )) {
    return;
  }
  flightActionInProgress = true;
  updateActionButtons();
  let done;
  let handledConflict = false;
  try {
    const completionTimeFields = collectCompletionFlightTime(fields);
    if (!fields.aircraftId || !fields.pilotId) {
      throw new Error("完了するには、機体と操縦者を選択してください。");
    }
    // 工程16・変更4：場所・目的の空欄確認。キャンセルされたら
    // 完了しない。
    if (!confirmCompletionBlanks(fields)) return;
    const id = $("flightId").value;
    const now = new Date().toISOString();
    // 完了対象の最新状態とマスタ情報を同一トランザクション内で取得する。
    const tx = db.transaction(
      ["flightRecords", "aircraft", "pilots"],
      "readwrite"
    );
    let failureReason = "";
    done = createTransactionWaiter(tx, () => failureReason);
    const flightStore = tx.objectStore("flightRecords");
    const [current, aircraft, pilot] = await Promise.all([
        requestResult(flightStore.get(id)),
        requestResult(tx.objectStore("aircraft").get(fields.aircraftId)),
        requestResult(tx.objectStore("pilots").get(fields.pilotId))
      ]);
    if (!current) {
      handledConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (editStartedUpdatedAt && (current.updatedAt || "") !== editStartedUpdatedAt) {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (current.status !== "飛行中") {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (!aircraft) {
      failureReason = "選択した機体が見つかりません。";
      tx.abort();
      try { await done; } catch (_) {}
      throw new Error(failureReason);
    }
    if (!pilot) {
      failureReason = "選択した操縦者が見つかりません。";
      tx.abort();
      try { await done; } catch (_) {}
      throw new Error(failureReason);
    }
    const updated = {
      ...current,
      ...fields,
      ...completionTimeFields,
      aircraftSnapshot: createAircraftSnapshot(aircraft),
      pilotSnapshot: createPilotSnapshot(pilot),
      status: "完了",
      completedAt: now,
      updatedAt: now
    };
    // cancelledAt / cancelReason は current の値をそのまま維持する。
    flightStore.put(updated);
    // 保存値のチェーン書き戻し（同じトランザクション内。完了した
    // 記録自身の保存値もこの手順で揃える）。
    await writeBackSavedTotalsOrAbort(tx, aircraft);
    await done;
    lastFlightActionUndo = null;
    if ($("undoFlightActionButton")) $("undoFlightActionButton").hidden = true;
    await setFlightInProgress(false);
    await renderFlights();
    closeEditor();
    $("dbStatus").textContent = "飛行記録を完了しました。";
  } catch (error) {
    if (done) {
      try { await done; } catch (_) {}
    }
    if (!handledConflict) {
      showMessage(error.message || "飛行記録の完了に失敗しました。");
    }
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
async function undoLastFlightAction() {
  const action = lastFlightActionUndo;
  if (!action || flightActionInProgress) return;
  if (!window.confirm("直前の離陸・着陸記録を元に戻しますか？")) return;
  flightActionInProgress = true;
  try {
    const tx = db.transaction(["flightRecords"], "readwrite");
    const done = createTransactionWaiter(tx, () => "");
    const store = tx.objectStore("flightRecords");
    const current = await requestResult(store.get(action.recordId));
    if (!current || (current.updatedAt || "") !== action.updatedAt) {
      tx.abort();
      try { await done; } catch (_) {}
      throw new Error("記録が別の操作で更新されています。安全のためUndoを中止しました。");
    }
    if (action.before) store.put(action.before);
    else store.delete(action.recordId);
    await done;
    lastFlightActionUndo = null;
    if ($("undoFlightActionButton")) $("undoFlightActionButton").hidden = true;
    await setFlightInProgress(Boolean(action.before && action.before.status === "飛行中"));
    await renderFlights();
    $("dbStatus").textContent = "直前の操作を元に戻しました。";
  } catch (error) {
    $("dbStatus").textContent = error.message || "Undoに失敗しました。";
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
async function recordTakeoff() {
  if (flightActionInProgress) return;
  flightActionInProgress = true;
  updateActionButtons();
  let handledConflict = false;
  try {
    if (currentEditStatus === "飛行中") return;
    if (!$("aircraftId").value || !$("pilotId").value) {
      showMessage("機体と操縦者を選択してください。"); return;
    }
    if ($("takeoffAt").value && !window.confirm("入力されている離陸日時を現在時刻で上書きしますか？")) return;
    const fields = collectFormFields();
    const flightTimeFields = collectFlightTimeFields();
    const nowDate = new Date();
    nowDate.setSeconds(0, 0);
    const now = nowDate.toISOString();
    fields.takeoffAt = now;
    if (!window.confirm("離陸を記録しますか？")) return;
    const id = $("flightId").value;
    let undoBefore = null;
    let undoRecordId = id;
    const tx = db.transaction(["flightRecords", "aircraft", "pilots"], "readwrite");
    let failureReason = "";
    const done = createTransactionWaiter(tx, () => failureReason);
    const store = tx.objectStore("flightRecords");
    const [aircraft, pilot] = await Promise.all([
        requestResult(tx.objectStore("aircraft").get(fields.aircraftId)),
        requestResult(tx.objectStore("pilots").get(fields.pilotId))
      ]);
    if (!aircraft || aircraft.status !== "使用中" || !pilot || pilot.status !== "使用中") {
      failureReason = "使用停止の機体・操縦者では離陸を記録できません。使用中のものを選択してください。";
      tx.abort();
      try { await done; } catch (_) {}
      showMessage(failureReason);
      return;
    }
    if (!id) {
      const record = {
        ...newRecord(fields, "飛行中", now),
        ...flightTimeFields
      };
      undoRecordId = record.id;
      store.add(record);
    } else {
      const current = await requestResult(store.get(id));
      if (!current) {
        handledConflict = true;
        failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderFlights();
        closeEditor();
        showMessage(failureReason, true);
        return;
      }
      undoBefore = structuredClone(current);
      if (editStartedUpdatedAt && (current.updatedAt || "") !== editStartedUpdatedAt) {
        handledConflict = true;
        failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderFlights();
        closeEditor();
        showMessage(failureReason, true);
        return;
      }
      if (current.status !== "下書き") {
        handledConflict = true;
        failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
        tx.abort();
        try { await done; } catch (_) {}
        await renderFlights();
        closeEditor();
        showMessage(failureReason, true);
        return;
      }
      store.put({ ...current, ...fields, ...flightTimeFields, status: "飛行中", updatedAt: now });
    }
    await done;
    lastFlightActionUndo = { recordId: undoRecordId, before: undoBefore, updatedAt: now };
    if ($("undoFlightActionButton")) $("undoFlightActionButton").hidden = false;
    await setFlightInProgress(true);
    await renderFlights();
    closeEditor();
    $("dbStatus").textContent = "離陸を記録しました。状態は『飛行中』です。";
  } catch (error) {
    if (!handledConflict) {
      showMessage(error.message || "離陸の記録に失敗しました。");
    }
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
async function recordLanding() {
  if (flightActionInProgress) return;
  flightActionInProgress = true;
  updateActionButtons();
  let handledConflict = false;
  try {
    if (!$("flightId").value || currentEditStatus !== "飛行中") return;
    if (!window.confirm("着陸を記録しますか？")) return;
    const fields = collectFormFields();
    if (!fields.aircraftId || !fields.pilotId || !fields.takeoffAt) {
      showMessage("着陸を記録するには、機体・操縦者・離陸日時が必要です。");
      return;
    }
    if ($("landingAt").value && !window.confirm("入力されている着陸日時を現在時刻で上書きしますか？")) return;
    const nowDate = new Date();
    nowDate.setSeconds(0, 0);
    const now = nowDate.toISOString();
    fields.landingAt = now;
    const tx = db.transaction(["flightRecords"], "readwrite");
    let failureReason = "";
    const done = createTransactionWaiter(tx, () => failureReason);
    const store = tx.objectStore("flightRecords");
    const current = await requestResult(store.get($("flightId").value));
    if (!current) {
      handledConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (editStartedUpdatedAt && (current.updatedAt || "") !== editStartedUpdatedAt) {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (current.status !== "飛行中") {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    const undoBefore = structuredClone(current);
    store.put({ ...current, ...fields, status: "飛行中", updatedAt: now });
    await done;
    lastFlightActionUndo = { recordId: current.id, before: undoBefore, updatedAt: now };
    if ($("undoFlightActionButton")) $("undoFlightActionButton").hidden = false;
    await renderFlights();
    closeEditor();
    $("dbStatus").textContent = "着陸を記録しました。状態は『飛行中』です。";
  } catch (error) {
    if (!handledConflict) {
      showMessage(error.message || "着陸の記録に失敗しました。");
    }
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
async function returnToDraft(record) {
  if (!window.confirm("この飛行中の記録を一時保存に戻しますか？\n入力内容と離陸・着陸日時は保持されます。")) return;
  try {
    const tx = db.transaction(["flightRecords"], "readwrite");
    let failureReason = "";
    const done = createTransactionWaiter(tx, () => failureReason);
    const store = tx.objectStore("flightRecords");
    const current = await requestResult(store.get(record.id));
    if (!current) { failureReason = "対象の飛行記録が見つかりません。"; tx.abort(); await done; return; }
    if (current.status !== "飛行中") { failureReason = "対象の記録は飛行中ではありません。"; tx.abort(); await done; return; }
    store.put({ ...current, status: "下書き", updatedAt: new Date().toISOString() });
    await done;
    await setFlightInProgress(false);
    await renderFlights();
    $("dbStatus").textContent = "飛行中の記録を一時保存に戻しました。";
  } catch (error) { $("dbStatus").textContent = error.message || "一時保存に戻せませんでした。"; }
}
function buildFlightStrip(record, aircraftNameById, pilotNameById) {
  const strip = document.createElement("article");
  strip.className = "flight-strip";
  const cancelled = isCancelledFlight(record);
  const line1 = document.createElement("div");
  line1.className = "strip-line1";
  const dateSpan = document.createElement("span");
  dateSpan.className = "strip-date";
  dateSpan.textContent = formatJapanDatePart(record.takeoffAt);
  line1.append(dateSpan);
  const takeoffTime = formatJapanTimePart(record.takeoffAt);
  const landingTime = formatJapanTimePart(record.landingAt);
  const timeRange = takeoffTime && landingTime ? `${takeoffTime}–${landingTime}` : takeoffTime;
  if (timeRange) {
    const timeSpan = document.createElement("span");
    timeSpan.className = "strip-times";
    timeSpan.textContent = timeRange;
    line1.append(timeSpan);
  }
  const flightMinutes = getFlightMinutesForRecord(record);
  if (flightMinutes !== null && flightMinutes !== undefined) {
    const minutesSpan = document.createElement("span");
    minutesSpan.className = "strip-minutes";
    minutesSpan.textContent = formatMinutes(flightMinutes);
    line1.append(minutesSpan);
  }
  const status = document.createElement("span");
  status.className = "badge" + (record.status === "下書き" ? "" : " stopped");
  status.textContent = displayStatus(record.status);
  line1.append(status);
  if (cancelled) {
    const cancelBadge = document.createElement("span");
    cancelBadge.className = "badge cancelled";
    cancelBadge.textContent = "取消し済み";
    line1.append(cancelBadge);
  }
  strip.append(line1);
  const { aircraftName, pilotName } = resolveDisplayNames(record, aircraftNameById, pilotNameById);
  const line2Parts = [];
  if (aircraftName) line2Parts.push(aircraftName);
  if (pilotName) line2Parts.push(pilotName);
  if (record.purpose) line2Parts.push(record.purpose);
  if (line2Parts.length > 0) {
    const line2 = document.createElement("div");
    line2.className = "strip-line2";
    line2.textContent = line2Parts.join("｜");
    strip.append(line2);
  }
  const actions = document.createElement("div");
  actions.className = "strip-actions";
  actions.addEventListener("click", event => event.stopPropagation());
  const detailButton = document.createElement("button");
  detailButton.className = "subtle";
  detailButton.textContent = "詳細";
  detailButton.addEventListener("click", () => beginView(record));
  actions.append(detailButton);
  if (record.status === "下書き" || record.status === "飛行中") {
    const editButton = document.createElement("button");
    editButton.className = "subtle";
    editButton.textContent = record.status === "飛行中" ? "続ける" : "編集";
    editButton.addEventListener("click", () => beginEdit(record));
    actions.append(editButton);
    if (record.status === "下書き") {
      const deleteButton = document.createElement("button");
      deleteButton.className = "subtle";
      deleteButton.textContent = "削除";
      deleteButton.addEventListener("click", () => deleteFlight(record));
      actions.append(deleteButton);
    } else {
      const backButton = document.createElement("button");
      backButton.className = "subtle";
      backButton.textContent = "一時保存";
      backButton.addEventListener("click", () => returnToDraft(record));
      actions.append(backButton);
    }
  } else if (record.status === "完了" && !cancelled) {
    const editButton = document.createElement("button");
    editButton.className = "subtle";
    editButton.textContent = "編集";
    editButton.addEventListener("click", () => beginEdit(record));
    const cancelButton = document.createElement("button");
    cancelButton.className = "subtle";
    cancelButton.textContent = "取消し";
    cancelButton.addEventListener("click", () => beginCancel(record));
    actions.append(editButton, cancelButton);
  }
  strip.append(actions);
  strip.addEventListener("click", () => beginView(record));
  return strip;
}
async function renderFlights() {
  const mySequence = ++renderSequence;
  const tx = db.transaction(["flightRecords", "aircraft", "pilots"], "readonly");
  const recordsRequest = requestResult(tx.objectStore("flightRecords").getAll());
  const aircraftRequest = requestResult(tx.objectStore("aircraft").getAll());
  const pilotRequest = requestResult(tx.objectStore("pilots").getAll());
  const [records, aircraftRecords, pilotRecords] = await Promise.all([
      recordsRequest,
      aircraftRequest,
      pilotRequest
    ]);
  await transactionDone(tx);
  if (mySequence !== renderSequence) return;
  const filterBar = $("filterBar");
  const countEl = $("flightCount");
  const list = $("flightList");
  const emptyAllEl = $("emptyMessage");
  const emptyFilteredEl = $("emptyFilteredMessage");
  if (records.length === 0) {
    resetFilterState();
    if (filterBar) filterBar.hidden = true;
    if (countEl) {
      countEl.textContent = "";
      countEl.hidden = true;
    }
    list.replaceChildren();
    emptyAllEl.hidden = false;
    if (emptyFilteredEl) emptyFilteredEl.hidden = true;
    return;
  }
  if (filterBar) filterBar.hidden = false;
  emptyAllEl.hidden = true;
  updateFilterMasterOptions(aircraftRecords, pilotRecords);
  const aircraftNameById = new Map(aircraftRecords.map(item => [item.id, item.name ?? ""]));
  const pilotNameById = new Map(pilotRecords.map(item => [item.id, item.name ?? ""]));
  const filtered = filterRecords(records, aircraftNameById, pilotNameById);
  const sorted = sortRecords(filtered);
  list.replaceChildren();
  if (countEl) {
    countEl.textContent = `${sorted.length}件`;
    countEl.hidden = false;
  }
  if (emptyFilteredEl) {
    emptyFilteredEl.hidden = sorted.length !== 0;
  }
  const folded = sorted.filter(isFoldedRecord);
  const visible = sorted.filter(record => !isFoldedRecord(record));
  for (const record of visible) {
    list.append(buildFlightStrip(record, aircraftNameById, pilotNameById));
  }
  if (folded.length > 0) {
    const groupOpen = completedGroupOpen || hasNonDefaultFilter();
    const foldToggle = document.createElement("button");
    foldToggle.type = "button";
    foldToggle.className = "fold-toggle";
    foldToggle.setAttribute("aria-expanded", String(groupOpen));
    const foldLabel = document.createElement("span");
    foldLabel.textContent = `完了した記録（${folded.length}件）`;
    const foldMark = document.createElement("span");
    foldMark.setAttribute("aria-hidden", "true");
    foldMark.textContent = groupOpen ? "△" : "▽";
    foldToggle.append(foldLabel, foldMark);
    const foldGroup = document.createElement("div");
    foldGroup.className = "fold-group";
    foldGroup.hidden = !groupOpen;
    for (const record of folded) {
      foldGroup.append(buildFlightStrip(record, aircraftNameById, pilotNameById));
    }
    foldToggle.addEventListener("click", () => {
      const willOpen = foldGroup.hidden;
      completedGroupOpen = willOpen;
      foldGroup.hidden = !willOpen;
      foldMark.textContent = willOpen ? "△" : "▽";
      foldToggle.setAttribute("aria-expanded", String(willOpen));
    });
    list.append(foldToggle, foldGroup);
  }
}
async function beginView(record) {
  try {
    const tx = db.transaction(["flightRecords"], "readonly");
    const targetRecord = await requestResult(tx.objectStore("flightRecords").get(record.id));
    await transactionDone(tx);
    if (!targetRecord) {
      await renderFlights();
      showMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
      return;
    }
    currentEditStatus = targetRecord.status;
    isCompletedCorrection = false;
    isFlightCancellation = false;
    isFlightDetailView = true;
    editStartedUpdatedAt = "";
    cancelStartedUpdatedAt = "";
    $("flightId").value = targetRecord.id;
    await loadAircraftAndPilots(targetRecord.aircraftId || "", targetRecord.pilotId || "");
    $("purpose").value = targetRecord.purpose ?? "";
    $("route").value = targetRecord.route ?? "";
    $("waypoints").value = targetRecord.waypoints ?? "";
    if (targetRecord.prohibitedAirspace === "該当なし") {
      $("prohibitedAirspaceNone").checked = true; $("prohibitedAirspace").value = "";
    } else {
      $("prohibitedAirspaceNone").checked = false; $("prohibitedAirspace").value = targetRecord.prohibitedAirspace ?? "";
    }
    if (targetRecord.flightMethod === "該当なし") {
      $("flightMethodNone").checked = true; $("flightMethod").value = "";
    } else {
      $("flightMethodNone").checked = false; $("flightMethod").value = targetRecord.flightMethod ?? "";
    }
    updateProhibitedAirspaceField(); updateFlightMethodField();
    $("takeoffLocation").value = targetRecord.takeoffLocation ?? "";
    $("takeoffAt").value = utcToJapanDateTime(targetRecord.takeoffAt);
    $("landingLocation").value = targetRecord.landingLocation ?? "";
    $("landingAt").value = utcToJapanDateTime(targetRecord.landingAt);
    const resolvedMinutes = getFlightMinutesForRecord(targetRecord);
    $("flightMinutesInput").value = resolvedMinutes === null || resolvedMinutes === undefined ? "" : String(resolvedMinutes);
    $("safetyIssue").value = targetRecord.safetyIssue ?? "";
    $("safetyDetails").value = targetRecord.safetyDetails ?? "";
    $("aircraftCondition").value = targetRecord.aircraftCondition ?? "";
    updateSafetyFields();
    $("specialNotes").value = targetRecord.specialNotes ?? "";
    syncDetailCancelInfo(targetRecord);
    setFlightFormFieldsDisabled(true);
    resetDefectSection();
    await renderFlightDefectsSection(targetRecord.id, targetRecord.aircraftId || "", false, true);
    showEditor(true);
  } catch (error) {
    closeEditor();
    $("dbStatus").textContent = error.message || "飛行記録を開けませんでした。";
  }
}
async function beginEdit(record) {
  try {
    let targetRecord = record;
    if (record.status === "飛行中") {
      const tx = db.transaction(["flightRecords"], "readonly");
      targetRecord = await requestResult(tx.objectStore("flightRecords").get(record.id));
      await transactionDone(tx);
      if (!targetRecord) {
        await renderFlights();
        showMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
        return;
      }
      if (targetRecord.status !== "飛行中") {
        await renderFlights();
        showMessage("記録が他の画面で更新されています。一覧を最新の状態にしました。", true);
        return;
      }
    } else if (record.status === "完了") {
      const tx = db.transaction(["flightRecords"], "readonly");
      targetRecord = await requestResult(tx.objectStore("flightRecords").get(record.id));
      await transactionDone(tx);
      if (!targetRecord) {
        await renderFlights();
        showMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
        return;
      }
      if (targetRecord.status !== "完了" || !isCountableCompletedFlight(targetRecord)) {
        await renderFlights();
        showMessage("記録が他の画面で更新されています。一覧を最新の状態にしました。", true);
        return;
      }
    }
    if (targetRecord.status !== "下書き" && targetRecord.status !== "飛行中" && targetRecord.status !== "完了") return;
    currentEditStatus = targetRecord.status;
    isCompletedCorrection = targetRecord.status === "完了";
    isFlightCancellation = false;
    isFlightDetailView = false;
    syncDetailCancelInfo(null);
    editStartedUpdatedAt = targetRecord.updatedAt || "";
    cancelStartedUpdatedAt = "";
    setFlightFormFieldsDisabled(false);
    $("flightId").value = targetRecord.id;
    await loadAircraftAndPilots(targetRecord.aircraftId || "", targetRecord.pilotId || "");
    $("purpose").value = targetRecord.purpose ?? "";
    $("route").value = targetRecord.route ?? "";
    $("waypoints").value = targetRecord.waypoints ?? "";
    if (targetRecord.prohibitedAirspace === "該当なし") {
      $("prohibitedAirspaceNone").checked = true; $("prohibitedAirspace").value = "";
    } else {
      $("prohibitedAirspaceNone").checked = false; $("prohibitedAirspace").value = targetRecord.prohibitedAirspace ?? "";
    }
    if (targetRecord.flightMethod === "該当なし") {
      $("flightMethodNone").checked = true; $("flightMethod").value = "";
    } else {
      $("flightMethodNone").checked = false; $("flightMethod").value = targetRecord.flightMethod ?? "";
    }
    updateProhibitedAirspaceField(); updateFlightMethodField();
    $("takeoffLocation").value = targetRecord.takeoffLocation ?? "";
    $("takeoffAt").value = utcToJapanDateTime(targetRecord.takeoffAt);
    $("landingLocation").value = targetRecord.landingLocation ?? "";
    $("landingAt").value = utcToJapanDateTime(targetRecord.landingAt);
    if (isCompletedCorrection) {
      if (targetRecord.manuallyAdjusted === true) {
        $("flightMinutesInput").value = targetRecord.flightMinutes === null || targetRecord.flightMinutes === undefined ? "" : String(targetRecord.flightMinutes);
      } else {
        $("flightMinutesInput").value = "";
      }
      if ($("editReasonInput")) $("editReasonInput").value = "";
    } else {
      $("flightMinutesInput").value = targetRecord.flightMinutes === null || targetRecord.flightMinutes === undefined ? "" : String(targetRecord.flightMinutes);
    }
    $("safetyIssue").value = targetRecord.safetyIssue ?? "";
    $("safetyDetails").value = targetRecord.safetyDetails ?? "";
    $("aircraftCondition").value = targetRecord.aircraftCondition ?? "";
    updateSafetyFields();
    $("specialNotes").value = targetRecord.specialNotes ?? "";
    resetDefectSection();
    await renderFlightDefectsSection(targetRecord.id, targetRecord.aircraftId || "", true, false);
    showEditor(true);
  } catch (error) {
    closeEditor();
    $("dbStatus").textContent = error.message || "飛行記録を開けませんでした。";
  }
}
async function beginCancel(record) {
  try {
    const tx = db.transaction(["flightRecords"], "readonly");
    const targetRecord = await requestResult(tx.objectStore("flightRecords").get(record.id));
    await transactionDone(tx);
    if (!targetRecord) {
      await renderFlights();
      showMessage("この記録は、すでに削除されています。一覧を最新の状態にしました。", true);
      return;
    }
    if (targetRecord.status !== "完了" || !isCountableCompletedFlight(targetRecord)) {
      await renderFlights();
      showMessage("記録が他の画面で更新されています。一覧を最新の状態にしました。", true);
      return;
    }
    currentEditStatus = targetRecord.status;
    isCompletedCorrection = false;
    isFlightCancellation = true;
    isFlightDetailView = false;
    syncDetailCancelInfo(null);
    editStartedUpdatedAt = "";
    cancelStartedUpdatedAt = targetRecord.updatedAt || "";
    $("flightId").value = targetRecord.id;
    await loadAircraftAndPilots(targetRecord.aircraftId || "", targetRecord.pilotId || "");
    $("purpose").value = targetRecord.purpose ?? "";
    $("route").value = targetRecord.route ?? "";
    $("waypoints").value = targetRecord.waypoints ?? "";
    if (targetRecord.prohibitedAirspace === "該当なし") {
      $("prohibitedAirspaceNone").checked = true; $("prohibitedAirspace").value = "";
    } else {
      $("prohibitedAirspaceNone").checked = false; $("prohibitedAirspace").value = targetRecord.prohibitedAirspace ?? "";
    }
    if (targetRecord.flightMethod === "該当なし") {
      $("flightMethodNone").checked = true; $("flightMethod").value = "";
    } else {
      $("flightMethodNone").checked = false; $("flightMethod").value = targetRecord.flightMethod ?? "";
    }
    updateProhibitedAirspaceField(); updateFlightMethodField();
    $("takeoffLocation").value = targetRecord.takeoffLocation ?? "";
    $("takeoffAt").value = utcToJapanDateTime(targetRecord.takeoffAt);
    $("landingLocation").value = targetRecord.landingLocation ?? "";
    $("landingAt").value = utcToJapanDateTime(targetRecord.landingAt);
    if (isCompletedCorrection) {
      if (targetRecord.manuallyAdjusted === true) {
        $("flightMinutesInput").value = targetRecord.flightMinutes === null || targetRecord.flightMinutes === undefined ? "" : String(targetRecord.flightMinutes);
      } else {
        $("flightMinutesInput").value = "";
      }
      if ($("editReasonInput")) $("editReasonInput").value = "";
    } else {
      $("flightMinutesInput").value = targetRecord.flightMinutes === null || targetRecord.flightMinutes === undefined ? "" : String(targetRecord.flightMinutes);
    }
    $("safetyIssue").value = targetRecord.safetyIssue ?? "";
    $("safetyDetails").value = targetRecord.safetyDetails ?? "";
    $("aircraftCondition").value = targetRecord.aircraftCondition ?? "";
    updateSafetyFields();
    $("specialNotes").value = targetRecord.specialNotes ?? "";
    if ($("cancelReasonInput")) $("cancelReasonInput").value = "";
    setFlightFormFieldsDisabled(true);
    resetDefectSection();
    showEditor(true);
  } catch (error) {
    closeEditor();
    $("dbStatus").textContent = error.message || "飛行記録を開けませんでした。";
  }
}
async function executeFlightCancellation() {
  if (flightActionInProgress || !isFlightCancellation) return;
  const id = $("flightId").value;
  if (!id) return;
  const rawReason = $("cancelReasonInput") ? $("cancelReasonInput").value : "";
  const trimmedReason = rawReason.trim();
  if (!trimmedReason) {
    showMessage("取消理由を入力してください。", true);
    return;
  }
  if (!window.confirm(
      "この記録を取り消します。取り消した記録は元に戻せず、総飛行時間の計算からも外れます。よろしいですか？"
    )) {
    return;
  }
  flightActionInProgress = true;
  updateActionButtons();
  let done;
  let handledConflict = false;
  try {
    // 保存値のチェーン書き戻しに機体マスター（初期総飛行時間）が要るため、
    // このトランザクションは aircraft ストアも含む（読み取りのみで使う）。
    const tx = db.transaction(["flightRecords", "editHistories", "aircraft"], "readwrite");
    let failureReason = "";
    done = createTransactionWaiter(tx, () => failureReason);
    const flightStore = tx.objectStore("flightRecords");
    const historyStore = tx.objectStore("editHistories");
    const current = await requestResult(flightStore.get(id));
    if (!current) {
      handledConflict = true;
      failureReason = "この記録は、すでに削除されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if ((current.updatedAt || "") !== cancelStartedUpdatedAt) {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    if (current.status !== "完了" || !isCountableCompletedFlight(current)) {
      handledConflict = true;
      failureReason = "記録が他の画面で更新されています。一覧を最新の状態にしました。";
      tx.abort();
      try { await done; } catch (_) {}
      await renderFlights();
      closeEditor();
      showMessage(failureReason, true);
      return;
    }
    const beforeData = structuredClone(current);
    const now = new Date().toISOString();
    const baseRevision = Number.isFinite(Number(current.revision)) ? Number(current.revision) : 1;
    const cancelledRecord = {
      ...structuredClone(current),
      cancelledAt: now,
      cancelReason: trimmedReason,
      updatedAt: now,
      revision: baseRevision + 1,
      status: "完了"
    };
    const historyRecord = {
      id: uuidV4(),
      recordType: "flightRecord",
      recordId: current.id,
      previousRevision: baseRevision,
      beforeData,
      editedAt: now,
      editReason: trimmedReason
    };
    historyStore.add(historyRecord);
    flightStore.put(cancelledRecord);
    // 保存値のチェーン書き戻し（同じトランザクション内）。取り消した
    // 記録自身は数えられる完了記録から外れるため対象外となり、その
    // 保存値は変更されない。
    const aircraftForChain = await requestResult(
      tx.objectStore("aircraft").get(current.aircraftId)
    );
    await writeBackSavedTotalsOrAbort(tx, aircraftForChain);
    await done;
    await renderFlights();
    closeEditor();
    showMessage("飛行記録を取り消しました。", false);
  } catch (error) {
    if (done) {
      try { await done; } catch (_) {}
    }
    if (!handledConflict) {
      showMessage(error.message || "保存に失敗しました。", true);
    }
  } finally {
    flightActionInProgress = false;
    updateActionButtons();
  }
}
async function deleteFlight(record) {
  if (record.status !== "下書き") return;
  if (!window.confirm("この飛行記録の一時保存を削除します。\nこの操作は元に戻せません。よろしいですか？")) return;
  try {
    const tx = db.transaction(["flightRecords"], "readwrite");
    let failureReason = "";
    const done = createTransactionWaiter(tx, () => failureReason);
    const store = tx.objectStore("flightRecords");
    const current = await requestResult(store.get(record.id));
    if (!current) { failureReason = "対象の飛行記録が見つかりません。"; tx.abort(); await done; return; }
    if (current.status !== "下書き") { failureReason = "一時保存以外の飛行記録は削除できません。"; tx.abort(); await done; return; }
    store.delete(record.id);
    await done;
    await renderFlights();
    $("dbStatus").textContent = "飛行記録の一時保存を削除しました。";
  } catch (error) {
    $("dbStatus").textContent = error.message || "削除に失敗しました。";
  }
}
// 欠字パネルからの導線の受け口（様式1の欠字検査で追加）。
// aircraft.js の handleEditQuery と同じ型で ?editFlight=<飛行記録ID> を
// 受け、対象記録の編集画面を既存の編集開始の仕組み（beginEdit）で開く。
async function handleEditFlightQuery() {
  const params = new URLSearchParams(location.search);
  const editFlightId = params.get("editFlight");
  if (!editFlightId) return;
  // 編集画面を開いた（または対象が無かった）後はクエリを取り除く。
  const clearEditQuery = () => history.replaceState(null, "", location.pathname);
  try {
    const tx = db.transaction(["flightRecords"], "readonly");
    const record = await requestResult(tx.objectStore("flightRecords").get(editFlightId));
    await transactionDone(tx);
    if (!record) { clearEditQuery(); return; }
    await beginEdit(record);
    clearEditQuery();
  } catch (error) {
    console.error(error);
    // 受け口の処理に失敗しても、通常表示は妨げない。
  }
}
async function initialize() {
  try {
    db = await openStep2Database();
    $("dbStatus").textContent = DB_STATUS_READY_TEXT;
    await loadAircraftAndPilots();
    const activeTx = db.transaction(["flightRecords"], "readonly");
    const activeFlights = await requestResult(activeTx.objectStore("flightRecords").getAll());
    await transactionDone(activeTx);
    await setFlightInProgress(activeFlights.some(record => record.status === "飛行中"));
    await renderFlights();
    await handleEditFlightQuery();
  } catch (error) {
    $("dbStatus").textContent = `準備エラー：${error.message}`;
    $("newFlightButton").disabled = true;
  }
}
$("newFlightButton").addEventListener("click", async () => {
    $("flightForm").reset();
    $("flightId").value = "";
    if ($("editReasonInput")) $("editReasonInput").value = "";
    if ($("cancelReasonInput")) $("cancelReasonInput").value = "";
    currentEditStatus = "下書き";
    isCompletedCorrection = false;
    isFlightCancellation = false;
    isFlightDetailView = false;
    resetDefectSection();
    syncDetailCancelInfo(null);
    editStartedUpdatedAt = "";
    cancelStartedUpdatedAt = "";
    setFlightFormFieldsDisabled(false);
    $("safetyDetailsFields").hidden = true;
    $("prohibitedAirspace").disabled = false;
    $("flightMethod").disabled = false;
    await loadAircraftAndPilots();
    showEditor(false);
  });
$("closeEditorButton").addEventListener("click", closeEditor);
$("cancelEditButton").addEventListener("click", closeEditor);
$("flightForm").addEventListener("submit", saveFlight);
$("safetyIssue").addEventListener("change", updateSafetyFields);
$("prohibitedAirspaceNone").addEventListener("change", updateProhibitedAirspaceField);
$("flightMethodNone").addEventListener("change", updateFlightMethodField);
$("aircraftId").addEventListener("change", updateActionButtons);
$("pilotId").addEventListener("change", updateActionButtons);
$("takeoffButton").addEventListener("click", recordTakeoff);
$("landingButton").addEventListener("click", recordLanding);
if ($("undoFlightActionButton")) $("undoFlightActionButton").addEventListener("click", undoLastFlightAction);
$("completeFlightButton").addEventListener("click", completeFlight);
$("executeCancelButton").addEventListener("click", executeFlightCancellation);
if ($("flightDefectRegisterButton")) {
  $("flightDefectRegisterButton").addEventListener("click", openDefectCreateForm);
}
if ($("flightDefectSaveButton")) {
  $("flightDefectSaveButton").addEventListener("click", saveFlightDefect);
}
if ($("flightDefectCancelButton")) {
  $("flightDefectCancelButton").addEventListener("click", hideDefectEditor);
}
if ($("flightDefectAircraftSelect")) {
  $("flightDefectAircraftSelect").addEventListener("change", async event => {
      if (defectFormMode !== "edit") return;
      await populateDefectFlightSelect(event.target.value, "", "", "edit");
    });
}
if ($("filterKeyword")) {
  $("filterKeyword").addEventListener("input", async event => {
      filterKeyword = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("filterStatus")) {
  $("filterStatus").addEventListener("change", async event => {
      filterStatus = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("filterAircraft")) {
  $("filterAircraft").addEventListener("change", async event => {
      filterAircraftId = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("filterPilot")) {
  $("filterPilot").addEventListener("change", async event => {
      filterPilotId = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("filterStartDate")) {
  $("filterStartDate").addEventListener("change", async event => {
      filterStartDate = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("filterEndDate")) {
  $("filterEndDate").addEventListener("change", async event => {
      filterEndDate = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("sortOrder")) {
  $("sortOrder").addEventListener("change", async event => {
      sortOrder = event.target.value;
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("clearFilterButton")) {
  $("clearFilterButton").addEventListener("click", async () => {
      resetFilterState();
      try {
        await renderFlights();
      } catch (error) {
        $("dbStatus").textContent = error.message;
      }
    });
}
if ($("filterToggle")) {
  $("filterToggle").addEventListener("click", () => {
      filterPanelOpen = !filterPanelOpen;
      applyFilterPanelState();
    });
}
initialize();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(error => {
          console.warn("確認用ServiceWorkerの登録に失敗しました。", error);
        });
    });
}
