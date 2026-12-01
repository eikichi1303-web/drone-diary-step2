import { openStep2Database, requestResult, transactionDone } from "./db.js";
import { calculateAircraftTotalFlightMinutes, isCountableCompletedFlight } from "./flightTime.js";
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
      const now = new Date().toISOString();
      const newDefect = {
        id: uuidV4(),
        aircraftId,
        flightRecordId: selectedFlightRecordId || "",
        date: rawDate,
        description: trimmedDesc,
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
  }
}
function showEditor(editing = false) {
  $("editorPanel").hidden = false;
  $("editorTitle").textContent = editing ? "機体を編集" : "機体を登録";
  $("editReasonWrap").hidden = !editing;
  clearMessage();
  $("editorPanel").scrollIntoView({ behavior: "smooth", block: "start" });
}
function closeEditor() {
  $("aircraftForm").reset();
  $("aircraftId").value = "";
  editStartedUpdatedAt = "";
  $("totalHours").value = "0";
  $("totalMinutes").value = "0";
  $("aircraftCertificationFields").hidden = true;
  $("aircraftCertificationClass").required = false;
  $("aircraftCertificationNumber").required = false;
  resetDefectSection();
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
    notes: $("notes").value.trim(),
    status: $("status").value
  };
  for (const field of ["name", "registrationMark", "manufacturer", "serialNumber"]) {
    if (!data[field]) throw new Error("必須項目を入力してください。");
  }
  if (certified && (!data.aircraftCertificationClass || !data.aircraftCertificationNumber)) {
    throw new Error("機体認証が「あり」の場合、区分と番号を入力してください。");
  }
  if (!["使用中", "使用停止"].includes(data.status)) throw new Error("使用状態が正しくありません。");
  return data;
}
function comparableAircraft(record) {
  const fields = [
    "name", "registrationMark", "aircraftType", "model", "typeCertificationNumber",
    "hasAircraftCertification", "aircraftCertificationClass", "aircraftCertificationNumber",
    "manufacturer", "serialNumber", "remoteIdType", "initialTotalFlightMinutes", "notes", "status"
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
      const record = {
        id: uuidV4(),
        ...formData,
        revision: 1,
        createdAt: now,
        updatedAt: now
      };
      const tx = db.transaction(["aircraft"], "readwrite");
      tx.objectStore("aircraft").add(record);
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
  $("editReason").value = "";
  updateCertificationFields();
  resetDefectSection();
  await renderAircraftDefectsSection(record.id);
  showEditor(true);
}
async function deleteAircraft(record) {
  const confirmed = window.confirm(`「${record.name}」を削除します。\n飛行記録・不具合がない場合に限り削除できます。\n関連する編集履歴も同時に削除します。\nこの操作は元に戻せません。よろしいですか？`);
  if (!confirmed) return;
  try {
    if (!db.objectStoreNames.contains("flightRecords")) {
      throw new Error("飛行記録の保存領域が見つかりません。安全のため機体の削除を停止しました。");
    }
    const tx = db.transaction(
      ["aircraft", "editHistories", "flightRecords", "defects"],
      "readwrite"
    );
    const done = transactionDone(tx);
    const aircraftStore = tx.objectStore("aircraft");
    const histories = tx.objectStore("editHistories");
    const flightRecords = tx.objectStore("flightRecords");
    const defects = tx.objectStore("defects");
    const currentRequest = aircraftStore.get(record.id);
    const flightCountRequest = flightRecords.index("aircraftId").count(
      IDBKeyRange.only(record.id)
    );
    const defectCountRequest = defects.index("aircraftId").count(
      IDBKeyRange.only(record.id)
    );
    const [current, flightCount, defectCount] = await Promise.all([
        requestResult(currentRequest),
        requestResult(flightCountRequest),
        requestResult(defectCountRequest)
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
async function initialize() {
  try {
    db = await openStep2Database();
    $("dbStatus").textContent = `STEP2データベース準備完了｜${db.name}｜DBバージョン ${db.version}`;
    await renderAircraft();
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
    $("status").value = "使用中";
    $("hasAircraftCertification").value = "";
    resetDefectSection();
    updateCertificationFields();
    showEditor(false);
  });
$("closeEditorButton").addEventListener("click", closeEditor);
$("cancelEditButton").addEventListener("click", closeEditor);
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
initialize();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(error => {
          console.warn("確認用Service Workerの登録に失敗しました。", error);
        });
    });
}
