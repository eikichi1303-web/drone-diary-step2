import {
  openStep2Database,
  requestResult,
  transactionDone
} from "./db.js";
import {
  isCountableCompletedFlight,
  getFlightMinutesForRecord
} from "./flightTime.js";
import { initLicense, isPaidUnlocked } from "./license.js";

// ======================================================================
// 全機体の記録一覧（工程18・横断表示）
// 仕様：step18-features/spec-v1.0-1208.md
// 画面文言のうちJSが生成するものは UI_TEXT に集約する
// （実機確認で本人が最終判断する前提）。
// この画面は読み取り専用で、DB へは書き込まない。行を選ぶと
// 既存の記録画面（flights.html の ?editFlight= 受け口）を開く。
// ======================================================================
const UI_TEXT = {
  // 有料ゲートの知らせ文（仕様 v1.0 の文言案どおり）
  licenseRequired: "全機体の記録一覧は、ライセンスキーの有効化が必要です。",
  // dbStatus の完了行（flights.js / pdf-export.js と同じ文言）
  dbReady: "データベース準備完了",
  dbOpenFailed: "データベースを開けませんでした。",
  completedGroupLabel: count => `完了した記録（${count}件）`,
  cancelledBadge: "取消し済み",
  countSuffix: "件"
};

// flights.js の STATUS_LABELS と同じ。
const STATUS_LABELS = {
  "下書き": "一時保存",
  "飛行中": "飛行中",
  "完了": "完了"
};

// 絞り込み状態の保持（記録画面から戻ってきたときに復元する）。
const FILTER_STORAGE_KEY = "derStep2.allFlights.v1";

const $ = id => document.getElementById(id);

let db;
let flightRecords = [];
let aircraftRecords = [];
let pilotRecords = [];
let filterAircraftId = "";
let filterStartDate = "";
let filterEndDate = "";
let filterPanelOpen = false;
let completedGroupOpen = false;

// ----------------------------------------------------------------------
// flights.js と同じ流儀のヘルパー
// ----------------------------------------------------------------------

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

function resolveDisplayNames(record, aircraftNameById, pilotNameById) {
  const masterAircraft = record.aircraftId ? aircraftNameById.get(record.aircraftId) : "";
  const snapAircraft = record.aircraftSnapshot?.name ?? "";
  const aircraftName = masterAircraft || snapAircraft || "";
  const masterPilot = record.pilotId ? pilotNameById.get(record.pilotId) : "";
  const snapPilot = record.pilotSnapshot?.name ?? "";
  const pilotName = masterPilot || snapPilot || "";
  return { aircraftName, pilotName };
}

function isFoldedRecord(record) {
  // 畳み群は「完了」と「取消し済み」。どちらも status は「完了」で、
  // 取消し済みは isCancelledFlight で判別される（flights.js と同じ）。
  return record.status === "完了";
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

// flights.js の既定の並び（離陸日時の新しい順）と同じ。
function sortRecords(records) {
  const copy = [...records];
  copy.sort((a, b) => {
    const c1 = compareDateValues(a.takeoffAt, b.takeoffAt, false, true);
    if (c1 !== 0) return c1;
    const c2 = compareDateValues(a.createdAt, b.createdAt, false, false);
    if (c2 !== 0) return c2;
    return compareStrings(a.id, b.id, false);
  });
  return copy;
}

// flights.js の matchesDateRange と同じ（離陸日の期間、両端を含む）。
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

function filterRecords(records) {
  return records.filter(record => {
    if (filterAircraftId && record.aircraftId !== filterAircraftId) return false;
    if (!matchesDateRange(record)) return false;
    return true;
  });
}

// ----------------------------------------------------------------------
// 絞り込み状態の保存・復元（sessionStorage）
// ----------------------------------------------------------------------

function saveFilterState() {
  try {
    sessionStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify({
      filterAircraftId,
      filterStartDate,
      filterEndDate,
      filterPanelOpen,
      completedGroupOpen
    }));
  } catch {
    // 保存できなくても一覧表示は続ける。
  }
}

function loadFilterState() {
  try {
    const raw = sessionStorage.getItem(FILTER_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    filterAircraftId = typeof parsed.filterAircraftId === "string" ? parsed.filterAircraftId : "";
    filterStartDate = typeof parsed.filterStartDate === "string" ? parsed.filterStartDate : "";
    filterEndDate = typeof parsed.filterEndDate === "string" ? parsed.filterEndDate : "";
    filterPanelOpen = Boolean(parsed.filterPanelOpen);
    completedGroupOpen = Boolean(parsed.completedGroupOpen);
  } catch {
    // 復元できなければ既定の状態で表示する。
  }
}

// ----------------------------------------------------------------------
// 描画
// ----------------------------------------------------------------------

function applyFilterPanelState() {
  const body = $("filterBody");
  if (body) body.hidden = !filterPanelOpen;
  const mark = $("filterToggleMark");
  if (mark) mark.textContent = filterPanelOpen ? "△" : "▽";
  const toggle = $("filterToggle");
  if (toggle) toggle.setAttribute("aria-expanded", String(filterPanelOpen));
}

// flights.js の buildFlightStrip と同じ構造・クラス。ただしこの画面には
// ボタン類を付けず、行全体のクリックで既存の記録画面へ遷移する。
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
    cancelBadge.textContent = UI_TEXT.cancelledBadge;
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
  strip.addEventListener("click", () => {
    saveFilterState();
    location.href = `./flights.html?editFlight=${encodeURIComponent(record.id)}`;
  });
  return strip;
}

function updateFilterMasterOptions() {
  const aircraftSelect = $("filterAircraft");
  aircraftSelect.replaceChildren();
  aircraftSelect.add(new Option("すべて", ""));
  for (const record of aircraftRecords) {
    aircraftSelect.add(new Option(record.name ?? "", record.id));
  }
  if (filterAircraftId && !aircraftRecords.some(record => record.id === filterAircraftId)) {
    filterAircraftId = "";
  }
  aircraftSelect.value = filterAircraftId;
  $("filterStartDate").value = filterStartDate;
  $("filterEndDate").value = filterEndDate;
}

function renderList() {
  if (!isPaidUnlocked()) return;

  const filterBar = $("filterBar");
  const countEl = $("flightCount");
  const list = $("flightList");
  const emptyAllEl = $("emptyMessage");
  const emptyFilteredEl = $("emptyFilteredMessage");

  if (flightRecords.length === 0) {
    filterBar.hidden = true;
    countEl.textContent = "";
    countEl.hidden = true;
    list.replaceChildren();
    emptyAllEl.hidden = false;
    emptyFilteredEl.hidden = true;
    return;
  }

  filterBar.hidden = false;
  emptyAllEl.hidden = true;
  updateFilterMasterOptions();
  applyFilterPanelState();

  const aircraftNameById = new Map(aircraftRecords.map(item => [item.id, item.name ?? ""]));
  const pilotNameById = new Map(pilotRecords.map(item => [item.id, item.name ?? ""]));
  const filtered = filterRecords(flightRecords);
  const sorted = sortRecords(filtered);

  list.replaceChildren();
  countEl.textContent = `${sorted.length}${UI_TEXT.countSuffix}`;
  countEl.hidden = false;
  emptyFilteredEl.hidden = sorted.length !== 0;

  const folded = sorted.filter(isFoldedRecord);
  const visible = sorted.filter(record => !isFoldedRecord(record));
  for (const record of visible) {
    list.append(buildFlightStrip(record, aircraftNameById, pilotNameById));
  }

  if (folded.length > 0) {
    const foldToggle = document.createElement("button");
    foldToggle.type = "button";
    foldToggle.className = "fold-toggle";
    foldToggle.setAttribute("aria-expanded", String(completedGroupOpen));
    const foldLabel = document.createElement("span");
    foldLabel.textContent = UI_TEXT.completedGroupLabel(folded.length);
    const foldMark = document.createElement("span");
    foldMark.setAttribute("aria-hidden", "true");
    foldMark.textContent = completedGroupOpen ? "△" : "▽";
    foldToggle.append(foldLabel, foldMark);
    const foldGroup = document.createElement("div");
    foldGroup.className = "fold-group";
    foldGroup.hidden = !completedGroupOpen;
    const foldedByAircraft = new Map();
    for (const record of folded) {
      const groupKey = record.aircraftId || `name:${resolveDisplayNames(record, aircraftNameById, pilotNameById).aircraftName}`;
      if (!foldedByAircraft.has(groupKey)) foldedByAircraft.set(groupKey, []);
      foldedByAircraft.get(groupKey).push(record);
    }
    for (const groupRecords of foldedByAircraft.values()) {
      const subhead = document.createElement("div");
      subhead.className = "aircraft-subhead";
      const groupName = resolveDisplayNames(groupRecords[0], aircraftNameById, pilotNameById).aircraftName || "未設定";
      subhead.textContent = `${groupName}（${groupRecords.length}件）`;
      foldGroup.append(subhead);
      for (const record of groupRecords) {
        foldGroup.append(buildFlightStrip(record, aircraftNameById, pilotNameById));
      }
    }
    foldToggle.addEventListener("click", () => {
      completedGroupOpen = !completedGroupOpen;
      saveFilterState();
      renderList();
    });
    list.append(foldToggle, foldGroup);
  }
}

// ----------------------------------------------------------------------
// 初期化
// ----------------------------------------------------------------------

function bindEvents() {
  $("filterToggle").addEventListener("click", () => {
    filterPanelOpen = !filterPanelOpen;
    saveFilterState();
    applyFilterPanelState();
  });

  $("filterAircraft").addEventListener("change", event => {
    filterAircraftId = event.target.value;
    saveFilterState();
    renderList();
  });

  $("filterStartDate").addEventListener("change", event => {
    filterStartDate = event.target.value;
    saveFilterState();
    renderList();
  });

  $("filterEndDate").addEventListener("change", event => {
    filterEndDate = event.target.value;
    saveFilterState();
    renderList();
  });

  $("clearFilterButton").addEventListener("click", () => {
    filterAircraftId = "";
    filterStartDate = "";
    filterEndDate = "";
    saveFilterState();
    renderList();
  });
}

async function loadData() {
  const tx = db.transaction(["flightRecords", "aircraft", "pilots"], "readonly");
  const recordsRequest = requestResult(tx.objectStore("flightRecords").getAll());
  const aircraftRequest = requestResult(tx.objectStore("aircraft").getAll());
  const pilotRequest = requestResult(tx.objectStore("pilots").getAll());
  const [records, aircraft, pilots] = await Promise.all([
    recordsRequest,
    aircraftRequest,
    pilotRequest
  ]);
  await transactionDone(tx);
  flightRecords = records;
  aircraftRecords = aircraft;
  pilotRecords = pilots;
}

async function init() {
  loadFilterState();

  // pdf-export.js の方式：initLicense() を await してから判定する。
  try {
    await initLicense();
  } catch (error) {
    console.error(error);
  }

  if (!isPaidUnlocked()) {
    // 未購入時は知らせ文だけを表示し、一覧の描画を一切しない。
    $("dbStatus").textContent = "";
    $("licenseGateMessage").textContent = UI_TEXT.licenseRequired;
    $("licenseGateMessage").hidden = false;
    $("licenseGateLink").hidden = false;
    return;
  }

  try {
    db = await openStep2Database();
    $("dbStatus").textContent = UI_TEXT.dbReady;
  } catch (error) {
    $("dbStatus").textContent = error.message || UI_TEXT.dbOpenFailed;
    return;
  }

  $("listWorkspace").hidden = false;
  bindEvents();

  try {
    await loadData();
    renderList();
  } catch (error) {
    console.error(error);
    $("pageMessage").textContent = error.message || UI_TEXT.dbOpenFailed;
  }
}

init();
