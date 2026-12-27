const LICENSE_SETTING_KEY = /license|licence|premium|paid|entitlement|subscription|activation/i;
function stripLicenseFields(value) {
  if (Array.isArray(value)) return value.map(stripLicenseFields);
  if (!value || typeof value !== "object") return value;
  const clean = {};
  for (const [key, child] of Object.entries(value)) {
    if (LICENSE_SETTING_KEY.test(key)) continue;
    clean[key] = stripLicenseFields(child);
  }
  return clean;
}
export function sanitizeAppSettingsRecords(records) {
  if (!Array.isArray(records)) return [];
  return records.filter(record => {
    if (!record || typeof record !== "object" || Array.isArray(record)) return true;
    return !(typeof record.id === "string" && LICENSE_SETTING_KEY.test(record.id));
  }).map(stripLicenseFields);
}
export function sanitizeBackupPayload(payload) {
  const clean = { ...payload };
  for (const key of Object.keys(clean)) if (LICENSE_SETTING_KEY.test(key)) delete clean[key];
  if (clean.data && typeof clean.data === "object") {
    clean.data = { ...clean.data };
    clean.data.appSettings = sanitizeAppSettingsRecords(clean.data.appSettings || []);
    if (clean.counts && typeof clean.counts === "object") clean.counts = { ...clean.counts, appSettings: clean.data.appSettings.length };
  }
  return clean;
}
export function sanitizeImportedBackupData(data) {
  return { ...data, appSettings: sanitizeAppSettingsRecords(data.appSettings || []) };
}
