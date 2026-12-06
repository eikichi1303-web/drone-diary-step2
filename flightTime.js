export function normalizeFlightMinutes(minutes) {
  return minutes === 0 ? 1 : minutes;
}

export function isValidFlightMinutes(minutes) {
  return Number.isInteger(minutes) && minutes >= 1;
}

export function isCountableCompletedFlight(record) {
  return record?.status === "完了" && (record.cancelledAt === "" || record.cancelledAt === null || record.cancelledAt === undefined);
}

export function getFlightMinutesForRecord(record) {
  if (!record || (record.flightMinutes !== null && record.flightMinutes !== undefined)) {
    if (!record) return null;
    // 保存値が非有限または非整数の場合は無視し、日時からの導出にフォールバックする。
    if (Number.isFinite(record.flightMinutes) && Number.isInteger(record.flightMinutes)) {
      return record.flightMinutes;
    }
  }

  if (!record.takeoffAt || !record.landingAt) {
    return null;
  }

  const elapsedMinutes = (new Date(record.landingAt) - new Date(record.takeoffAt)) / 60000;
  if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0) {
    return null;
  }

  return normalizeFlightMinutes(Math.ceil(elapsedMinutes));
}

export function getMaximumAllowedFlightMinutes(takeoffAt, landingAt) {
  const takeoffTime = new Date(takeoffAt).getTime();
  const landingTime = new Date(landingAt).getTime();

  if (!Number.isFinite(takeoffTime) || !Number.isFinite(landingTime)) {
    return null;
  }

  if (landingTime < takeoffTime) {
    return null;
  }

  const elapsedMinutes = (landingTime - takeoffTime) / 60000;

  // 正の日時差は切り上げる。1分未満の場合も上限は1分とする。
  return Math.max(1, Math.ceil(elapsedMinutes));
}

export function sortCompletedFlights(records) {
  return [...records].sort((a, b) => {
    const byTakeoff = String(a?.takeoffAt ?? "").localeCompare(String(b?.takeoffAt ?? ""));
    if (byTakeoff !== 0) {
      return byTakeoff;
    }
    return String(a?.createdAt ?? "").localeCompare(String(b?.createdAt ?? ""));
  });
}

export function calculateAircraftTotalFlightMinutes(aircraft, records) {
  const completedFlights = sortCompletedFlights(records.filter(isCountableCompletedFlight));
  let total = Number.isFinite(aircraft?.initialTotalFlightMinutes)
    ? aircraft.initialTotalFlightMinutes
    : 0;

  for (const record of completedFlights) {
    const minutes = getFlightMinutesForRecord(record);
    if (minutes !== null && minutes !== undefined) {
      total += minutes;
    }
  }

  return total;
}

function getTokyoDateString(isoOrDateValue) {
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

// 様式1の総飛行時間「保存値」のチェーン計算（仕様 12044 4-3・
// 2026-12-05 追補の案B）。数えられる完了記録を離陸順に累積し、
// Map<記録ID, その記録までの累積分> を返す純関数（DBには触れない）。
// 飛行時間の決定は表示用と同じ getFlightMinutesForRecord を使う。
// 導出できない（null）記録は加算せず、その記録自身の値もその時点の
// 累積（加算前と同値）とするため、計算後も保存値が欠けたままの
// 数えられる完了記録は残らない。
export function computeSavedTotals(aircraft, records) {
  const completedFlights = sortCompletedFlights(
    (records ?? []).filter(isCountableCompletedFlight)
  );
  let total = Number.isFinite(aircraft?.initialTotalFlightMinutes)
    ? aircraft.initialTotalFlightMinutes
    : 0;
  const totals = new Map();
  for (const record of completedFlights) {
    const minutes = getFlightMinutesForRecord(record);
    if (minutes !== null && minutes !== undefined) {
      total += minutes;
    }
    totals.set(record.id, total);
  }
  return totals;
}

export function calculateAircraftTotalFlightMinutesAsOf(aircraft, records, dateString) {
  const filtered = records.filter(record => {
    if (!isCountableCompletedFlight(record)) return false;
    const takeoffDate = getTokyoDateString(record?.takeoffAt);
    if (!takeoffDate) return false;
    return takeoffDate <= dateString;
  });
  return calculateAircraftTotalFlightMinutes(aircraft, filtered);
}

