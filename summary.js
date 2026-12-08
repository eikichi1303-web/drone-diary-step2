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
// 集計レポート（工程18）
// 仕様：step18-features/spec-v1.0-1208.md
// 画面文言はこの UI_TEXT に集約する（実機確認で本人が最終判断する前提）。
// この画面は読み取り専用で、DB へは書き込まない。
// ======================================================================
const UI_TEXT = {
  // 有料ゲートの知らせ文（仕様 v1.0 の文言案どおり）
  licenseRequired: "集計レポートは、ライセンスキーの有効化が必要です。",
  // dbStatus の完了行（flights.js / pdf-export.js と同じ文言）
  dbReady: "データベース準備完了",
  dbOpenFailed: "データベースを開けませんでした。",
  groupByLabel: "集計単位",
  groupAircraft: "機体別",
  groupPilot: "操縦者別",
  presetLabel: "対象期間",
  presetMonth: "今月",
  presetYear: "今年",
  presetAll: "全期間",
  presetCustom: "任意期間",
  periodLegend: "期間（離陸日）",
  startDateLabel: "開始日",
  endDateLabel: "終了日",
  colTargetAircraft: "機体",
  colTargetPilot: "操縦者",
  colFlightMinutes: "期間の飛行時間",
  colFlightCount: "飛行回数",
  colFlightDays: "飛行日数",
  totalLabel: "合計",
  unitCount: "回",
  unitDays: "日",
  unassignedName: "未設定",
  emptyResult: "対象期間に実績のある記録はありません。",
  periodAllLabel: "対象期間：全期間",
  periodRangePrefix: "対象期間：",
  periodRangeSeparator: " 〜 ",
  periodUnspecified: "指定なし",
  invalidRangeWarning: "終了日は開始日以降の日付を指定してください。"
};

const $ = id => document.getElementById(id);

const state = {
  groupBy: "aircraft",
  preset: "year",
  startDate: "",
  endDate: "",
  aircraftList: [],
  pilotsList: [],
  flightRecords: []
};

let db;

// ----------------------------------------------------------------------
// 純粋関数（DB・DOM に触れない。テスト対象）
// ----------------------------------------------------------------------

// flightTime.js の getTokyoDateString と同じ方式（Intl・Asia/Tokyo）。
// 日またぎは離陸日に寄せるため、集計の日付はすべてこの変換で得る。
export function getTokyoDateString(isoOrDateValue) {
  if (!isoOrDateValue) return "";
  const date = new Date(isoOrDateValue);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// プリセットから期間（開始日・終了日、どちらも含む）を JST の
// YYYY-MM-DD で返す。"all" は両端とも空（無制限）。
export function resolvePeriod(preset, nowDate = new Date()) {
  const today = getTokyoDateString(nowDate);
  if (preset === "month") {
    return { startDate: `${today.slice(0, 7)}-01`, endDate: today };
  }
  if (preset === "year") {
    return { startDate: `${today.slice(0, 4)}-01-01`, endDate: today };
  }
  return { startDate: "", endDate: "" };
}

// flights.js の formatMinutes と同じ表記。
export function formatMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}時間${mins}分`;
}

function timestampOf(value) {
  if (!value) return Number.NEGATIVE_INFINITY;
  const ts = new Date(value).getTime();
  return Number.isNaN(ts) ? Number.NEGATIVE_INFINITY : ts;
}

// 集計本体。
// data: { flightRecords, aircraftList, pilotsList }
// options: { groupBy: "aircraft" | "pilot", startDate, endDate }
//   startDate / endDate は "" なら無制限（両方空＝全期間）。
// 対象は isCountableCompletedFlight を満たす記録のみ。
// 期間が指定されている場合、takeoffAt のない記録は除外する。
// 全期間では takeoffAt のない記録も時間と回数に含め、日数には数えない。
// 飛行時間は getFlightMinutesForRecord の合計で、null の記録は
// 回数には数えるが時間には加えない。初期飛行時間は含めない。
export function aggregateReport(data, options) {
  const { groupBy, startDate, endDate } = options;
  const bounded = Boolean(startDate || endDate);

  const targetRecords = (data.flightRecords ?? []).filter(record => {
    if (!isCountableCompletedFlight(record)) return false;
    if (!bounded) return true;
    const ymd = getTokyoDateString(record.takeoffAt);
    if (!ymd) return false;
    if (startDate && ymd < startDate) return false;
    if (endDate && ymd > endDate) return false;
    return true;
  });

  // 名前解決は flights.js の resolveDisplayNames と同じ：
  // マスタの現在名 → スナップショット（record.*Snapshot?.name）。
  const aircraftNameById = new Map(
    (data.aircraftList ?? []).map(item => [item.id, item.name ?? ""])
  );
  const pilotNameById = new Map(
    (data.pilotsList ?? []).map(item => [item.id, item.name ?? ""])
  );

  // 操縦者IDごとに、対象記録の中で最新のスナップショット名を保持する
  // （マスタに無い操縦者の表示名に使う）。
  const latestPilotSnapshot = new Map();
  for (const record of targetRecords) {
    if (!record.pilotId) continue;
    const snapName = record.pilotSnapshot?.name ?? "";
    if (!snapName) continue;
    const prev = latestPilotSnapshot.get(record.pilotId);
    const ts = timestampOf(record.takeoffAt);
    const createdTs = timestampOf(record.createdAt);
    if (!prev || ts > prev.ts || (ts === prev.ts && createdTs >= prev.createdTs)) {
      latestPilotSnapshot.set(record.pilotId, { ts, createdTs, name: snapName });
    }
  }

  function groupOf(record) {
    if (groupBy === "pilot") {
      if (record.pilotId) {
        const master = pilotNameById.get(record.pilotId) || "";
        const snap = latestPilotSnapshot.get(record.pilotId)?.name || "";
        const ownSnap = record.pilotSnapshot?.name ?? "";
        return { key: `id:${record.pilotId}`, label: master || snap || ownSnap || "" };
      }
      const snapName = record.pilotSnapshot?.name ?? "";
      if (snapName) return { key: `name:${snapName}`, label: snapName };
      return { key: "unassigned", label: UI_TEXT.unassignedName };
    }
    if (record.aircraftId) {
      const master = aircraftNameById.get(record.aircraftId) || "";
      const snap = record.aircraftSnapshot?.name ?? "";
      return { key: `id:${record.aircraftId}`, label: master || snap || "" };
    }
    const snapName = record.aircraftSnapshot?.name ?? "";
    if (snapName) return { key: `name:${snapName}`, label: snapName };
    return { key: "unassigned", label: UI_TEXT.unassignedName };
  }

  const rowsMap = new Map();
  const allDays = new Set();
  let totalMinutes = 0;
  let totalCount = 0;

  for (const record of targetRecords) {
    const minutes = getFlightMinutesForRecord(record);
    const ymd = getTokyoDateString(record.takeoffAt);

    if (minutes !== null && minutes !== undefined) {
      totalMinutes += minutes;
    }
    totalCount += 1;
    if (ymd) allDays.add(ymd);

    const group = groupOf(record);
    let bucket = rowsMap.get(group.key);
    if (!bucket) {
      bucket = { key: group.key, label: group.label, minutes: 0, count: 0, daysSet: new Set() };
      rowsMap.set(group.key, bucket);
    }
    if (minutes !== null && minutes !== undefined) {
      bucket.minutes += minutes;
    }
    bucket.count += 1;
    if (ymd) bucket.daysSet.add(ymd);
  }

  const rows = [...rowsMap.values()]
    .filter(bucket => bucket.count > 0)
    .map(bucket => ({
      key: bucket.key,
      label: bucket.label,
      minutes: bucket.minutes,
      count: bucket.count,
      days: bucket.daysSet.size
    }));

  if (groupBy === "pilot") {
    // 操縦者別は操縦者リストの順。リストに無い行は後に回し、
    // 「未設定」は最後にする。
    const orderById = new Map(
      (data.pilotsList ?? []).map((item, index) => [item.id, index])
    );
    const rank = row => {
      if (row.key === "unassigned") return 2000000;
      if (row.key.startsWith("id:")) {
        const id = row.key.slice(3);
        return orderById.has(id) ? orderById.get(id) : 1000000;
      }
      return 1000000;
    };
    rows.sort((a, b) => rank(a) - rank(b));
  } else {
    // 機体別は機体リストの名前順。
    rows.sort((a, b) => {
      const byLabel = a.label.localeCompare(b.label, "ja");
      if (byLabel !== 0) return byLabel;
      return a.key.localeCompare(b.key);
    });
  }

  return {
    rows,
    totals: { minutes: totalMinutes, count: totalCount, days: allDays.size }
  };
}

// ----------------------------------------------------------------------
// 画面
// ----------------------------------------------------------------------

function applyStaticTexts() {
  $("groupByLabel").textContent = UI_TEXT.groupByLabel;
  $("presetLabel").textContent = UI_TEXT.presetLabel;
  $("periodLegend").textContent = UI_TEXT.periodLegend;
  $("startDateLabel").textContent = UI_TEXT.startDateLabel;
  $("endDateLabel").textContent = UI_TEXT.endDateLabel;
  const groupBySelect = $("groupBySelect");
  groupBySelect.options[0].textContent = UI_TEXT.groupAircraft;
  groupBySelect.options[1].textContent = UI_TEXT.groupPilot;
  const presetSelect = $("presetSelect");
  presetSelect.options[0].textContent = UI_TEXT.presetMonth;
  presetSelect.options[1].textContent = UI_TEXT.presetYear;
  presetSelect.options[2].textContent = UI_TEXT.presetAll;
  presetSelect.options[3].textContent = UI_TEXT.presetCustom;
  $("colFlightMinutesHeader").textContent = UI_TEXT.colFlightMinutes;
  $("colFlightCountHeader").textContent = UI_TEXT.colFlightCount;
  $("colFlightDaysHeader").textContent = UI_TEXT.colFlightDays;
  $("totalRowLabel").textContent = UI_TEXT.totalLabel;
  $("emptyMessage").textContent = UI_TEXT.emptyResult;
}

function syncControls() {
  $("groupBySelect").value = state.groupBy;
  $("presetSelect").value = state.preset;
  $("startDateInput").value = state.startDate;
  $("endDateInput").value = state.endDate;
  const custom = state.preset === "custom";
  $("startDateInput").disabled = !custom;
  $("endDateInput").disabled = !custom;
  $("colTargetHeader").textContent =
    state.groupBy === "pilot" ? UI_TEXT.colTargetPilot : UI_TEXT.colTargetAircraft;
}

function formatPeriodCaption() {
  if (state.preset === "all") {
    return UI_TEXT.periodAllLabel;
  }
  const start = state.startDate || UI_TEXT.periodUnspecified;
  const end = state.endDate || UI_TEXT.periodUnspecified;
  return `${UI_TEXT.periodRangePrefix}${start}${UI_TEXT.periodRangeSeparator}${end}`;
}

function renderReport() {
  if (!isPaidUnlocked()) return;

  syncControls();
  $("periodText").textContent = formatPeriodCaption();

  const messageEl = $("pageMessage");
  if (state.startDate && state.endDate && state.endDate < state.startDate) {
    messageEl.textContent = UI_TEXT.invalidRangeWarning;
    $("tableWrap").hidden = true;
    $("emptyMessage").hidden = true;
    return;
  }
  messageEl.textContent = "";

  const { rows, totals } = aggregateReport(
    {
      flightRecords: state.flightRecords,
      aircraftList: state.aircraftList,
      pilotsList: state.pilotsList
    },
    { groupBy: state.groupBy, startDate: state.startDate, endDate: state.endDate }
  );

  const tbody = $("reportTableBody");
  tbody.replaceChildren();

  if (rows.length === 0) {
    $("emptyMessage").hidden = false;
    $("tableWrap").hidden = true;
  } else {
    $("emptyMessage").hidden = true;
    $("tableWrap").hidden = false;
    for (const row of rows) {
      const tr = document.createElement("tr");
      const tdLabel = document.createElement("td");
      tdLabel.textContent = row.label;
      const tdMinutes = document.createElement("td");
      tdMinutes.className = "num";
      tdMinutes.textContent = formatMinutes(row.minutes);
      const tdCount = document.createElement("td");
      tdCount.className = "num";
      tdCount.textContent = `${row.count}${UI_TEXT.unitCount}`;
      const tdDays = document.createElement("td");
      tdDays.className = "num";
      tdDays.textContent = `${row.days}${UI_TEXT.unitDays}`;
      tr.append(tdLabel, tdMinutes, tdCount, tdDays);
      tbody.append(tr);
    }
  }

  $("totalFlightMinutesCell").textContent = formatMinutes(totals.minutes);
  $("totalFlightCountCell").textContent = `${totals.count}${UI_TEXT.unitCount}`;
  $("totalFlightDaysCell").textContent = `${totals.days}${UI_TEXT.unitDays}`;
}

function bindEvents() {
  $("groupBySelect").addEventListener("change", event => {
    state.groupBy = event.target.value;
    renderReport();
  });

  $("presetSelect").addEventListener("change", event => {
    state.preset = event.target.value;
    if (state.preset !== "custom") {
      const range = resolvePeriod(state.preset);
      state.startDate = range.startDate;
      state.endDate = range.endDate;
    }
    renderReport();
  });

  $("startDateInput").addEventListener("change", event => {
    state.startDate = event.target.value;
    renderReport();
  });

  $("endDateInput").addEventListener("change", event => {
    state.endDate = event.target.value;
    renderReport();
  });
}

async function loadData() {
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
  state.flightRecords = records;
  state.aircraftList = aircraftRecords;
  state.pilotsList = pilotRecords;
}

async function init() {
  applyStaticTexts();

  // pdf-export.js の方式：initLicense() を await してから判定する。
  try {
    await initLicense();
  } catch (error) {
    console.error(error);
  }

  if (!isPaidUnlocked()) {
    // 未購入時は知らせ文だけを表示し、集計・描画を一切しない。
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

  const initialRange = resolvePeriod(state.preset);
  state.startDate = initialRange.startDate;
  state.endDate = initialRange.endDate;

  $("reportWorkspace").hidden = false;
  bindEvents();

  try {
    await loadData();
    renderReport();
  } catch (error) {
    console.error(error);
    $("pageMessage").textContent = error.message || UI_TEXT.dbOpenFailed;
  }
}

// ブラウザ以外（テスト）から import されたときは初期化しない。
if (typeof document !== "undefined") {
  init();
}
