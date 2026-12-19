// ======================================================================
// 機能アクセス判定の一元管理
// 課金状態は license.js が返す state.status === "paid" のみを有効とする。
// ======================================================================

export const FEATURE = Object.freeze({
  FIRST_AIRCRAFT_RECORDING: "firstAircraftRecording",
  OFFICIAL_FORM_PDF: "officialFormPdf",
  INSPECTION_ESTIMATE: "inspectionEstimate",
  TAKEOFF_LANDING_CONTROLS: "takeoffLandingControls",
  FLIGHT_WAKE_LOCK: "flightWakeLock",
  MULTIPLE_AIRCRAFT: "multipleAircraft",
  PARTS_MANAGEMENT: "partsManagement",
  LEATHER_COVER_THEME: "leatherCoverTheme"
});

const FREE_FEATURES = new Set([
  FEATURE.FIRST_AIRCRAFT_RECORDING,
  FEATURE.OFFICIAL_FORM_PDF,
  FEATURE.INSPECTION_ESTIMATE,
  FEATURE.TAKEOFF_LANDING_CONTROLS,
  FEATURE.FLIGHT_WAKE_LOCK
]);

const PAID_FEATURES = new Set([
  FEATURE.MULTIPLE_AIRCRAFT,
  FEATURE.PARTS_MANAGEMENT,
  FEATURE.LEATHER_COVER_THEME
]);

export function isFeatureAllowed(feature, licenseState, context = {}) {
  if (FREE_FEATURES.has(feature)) {
    if (feature === FEATURE.FIRST_AIRCRAFT_RECORDING) {
      return Number.isInteger(context.aircraftCount)
        ? context.aircraftCount <= 1
        : true;
    }
    return true;
  }
  return PAID_FEATURES.has(feature) && licenseState?.status === "paid";
}

export function getFeatureAccess(feature, licenseState, context = {}) {
  const allowed = isFeatureAllowed(feature, licenseState, context);
  return {
    allowed,
    reason: allowed ? null :
      (FREE_FEATURES.has(feature) ? "free-limit" : "paid-required")
  };
}

export function isPaidFeatureUnlocked(licenseState) {
  return licenseState?.status === "paid";
}
