import { openStep2Database, requestResult, transactionDone } from "./db.js";
import {
  getStoredLicenseKey,
  importLicenseFromBackup
} from "./license.js";

const FORMAT_NAME = "DER_FLIGHT_LOG_STEP2";
const FORMAT_VERSION = 4;
const SUPPORTED_VERSIONS = [2, 3, 4];

const STORES = [
  { key: "aircraft", label: "機体" },
  { key: "pilots", label: "操縦者" },
  { key: "flightRecords", label: "飛行記録" },
  { key: "defects", label: "不具合" },
  { key: "inspections", label: "日常点検記録" },
  { key: "maintenances", label: "点検整備記録" },
  { key: "editHistories", label: "編集履歴" },
  { key: "appSettings", label: "アプリ設定" },
  { key: "parts", label: "部品" }
];

const STORE_KEYS = STORES.map(s => s.key);

const V2_STORE_KEYS = ["aircraft", "pilots", "flightRecords", "defects", "editHistories"];
const V3_STORE_KEYS = [
  "aircraft", "pilots", "flightRecords", "defects",
  "inspections", "maintenances", "editHistories"
];

const MSG_EXPORT_SUCCESS = "バックアップファイルを作成しました。";
const MSG_EXPORT_ERROR = "バックアップファイルを作成できませんでした。";
// 工程17・修正ラウンド：dbStatus の完了行（DB名・バージョン等の
// 開発情報を含まない形にした下書き定数）。
const MSG_DB_READY = "データベース準備完了";
const MSG_INVALID_FILE = "ファイルが壊れているか、このアプリのバックアップファイルではない可能性があります。";
const MSG_NO_FILE = "ファイルが選ばれていません。";
const MSG_READ_ERROR = "ファイルを読み取れませんでした。";
const MSG_SAVE_ERROR = "もう一度、同じファイルを読み込んでください。";
const MSG_SKIP = count => `すでにある ${count}件は、そのまま残し、追加しません。`;
const MSG_REVIVE = "削除した機体・操縦者・一時保存の飛行記録も、バックアップの中にあれば復活します。";
const MSG_NO_NEW = "追加されるデータはありません。";
const MSG_IMPORT_DONE = "読み込みが終わりました。";
const MSG_REOPEN_PAGES = "他の画面は、開き直すと反映されます。";
const MSG_CLOSE = "閉じる";
const MSG_CONFIRM = "この内容で読み込む";
const MSG_LICENSE_EXPORT_NOTE = "ライセンスキーも一緒に書き出されます。ファイルの取り扱いに注意してください。";
// 工程17・C-2（Q9）：機種変更の引き継ぎ案内（下書き定数。
// 実機確認で本人が最終判断する前提で、変更はこの定数で済ませる）。
const BACKUP_HANDOVER_NOTE_TEXT = "このファイルは、機種変更のときなどに、新しい端末で取り込むこともできます。";

const elements = {
  dbStatus: document.getElementById("dbStatus"),
  exportButton: document.getElementById("exportButton"),
  exportMessage: document.getElementById("exportMessage"),
  licenseNote: document.getElementById("licenseExportNote"),
  handoverNote: document.getElementById("backupHandoverNote"),
  iosNote1: document.getElementById("iosStorageNote1"),
  iosNote2: document.getElementById("iosStorageNote2"),
  selectFileButton: document.getElementById("selectFileButton"),
  backupFileInput: document.getElementById("backupFileInput"),
  previewArea: document.getElementById("previewArea"),
  resultArea: document.getElementById("resultArea"),
  importMessage: document.getElementById("importMessage")
};

let readSeq = 0;
let pendingImport = null;
let pendingLicenseKey = null;
let isSaving = false;

function setMessage(el, text, type = "") {
  el.textContent = text;
  el.classList.remove("is-error", "is-success");
  if (text && type === "error") {
    el.classList.add("is-error");
  } else if (text && type === "success") {
    el.classList.add("is-success");
  }
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function buildFileName(now = new Date()) {
  const yyyy = String(now.getFullYear());
  const mm = pad2(now.getMonth() + 1);
  const dd = pad2(now.getDate());
  const hh = pad2(now.getHours());
  const min = pad2(now.getMinutes());
  return `der-step2-backup-${yyyy}${mm}${dd}-${hh}${min}.json`;
}

function isPlainObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function isFiniteNumber(val) {
  return typeof val === "number" && Number.isFinite(val);
}

function isString(val) {
  return typeof val === "string";
}

function isBoolean(val) {
  return typeof val === "boolean";
}

function isDateOnlyString(val) {
  return typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function checkFieldType(val, spec) {
  if (val === undefined) return true;
  if (spec.nullable && val === null) return true;

  switch (spec.type) {
    case "string":
      return isString(val);
    case "nonEmptyString":
      return isString(val) && val.trim().length > 0;
    case "dateString":
      return isDateOnlyString(val);
    case "number":
      return isFiniteNumber(val);
    case "boolean":
      return isBoolean(val);
    case "object":
      return isPlainObject(val);
    default:
      return false;
  }
}

const FIELD_SPECS = {
  aircraft: {
    id: { type: "nonEmptyString" },
    name: { type: "string" },
    registrationMark: { type: "string" },
    manufacturer: { type: "string" },
    serialNumber: { type: "string" },
    aircraftType: { type: "string" },
    model: { type: "string" },
    typeCertificationNumber: { type: "string" },
    hasAircraftCertification: { type: "boolean" },
    aircraftCertificationClass: { type: "string" },
    aircraftCertificationNumber: { type: "string" },
    remoteIdType: { type: "string" },
    initialTotalFlightMinutes: { type: "number" },
    status: { type: "string" },
    notes: { type: "string" },
    revision: { type: "number" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  },
  pilots: {
    id: { type: "nonEmptyString" },
    name: { type: "string" },
    hasLicense: { type: "boolean" },
    licenseType: { type: "string" },
    licenseNumber: { type: "string" },
    status: { type: "string" },
    notes: { type: "string" },
    revision: { type: "number" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  },
  flightRecords: {
    id: { type: "nonEmptyString" },
    status: { type: "string" },
    aircraftId: { type: "string" },
    pilotId: { type: "string" },
    purpose: { type: "string" },
    route: { type: "string" },
    waypoints: { type: "string" },
    prohibitedAirspace: { type: "string" },
    flightMethod: { type: "string" },
    takeoffLocation: { type: "string" },
    takeoffAt: { type: "string" },
    landingLocation: { type: "string" },
    landingAt: { type: "string" },
    flightMinutes: { type: "number", nullable: true },
    totalFlightMinutesAtCompletion: { type: "number", nullable: true },
    manuallyAdjusted: { type: "boolean" },
    safetyIssue: { type: "string" },
    safetyDetails: { type: "string" },
    aircraftCondition: { type: "string" },
    specialNotes: { type: "string" },
    aircraftSnapshot: { type: "object", nullable: true },
    pilotSnapshot: { type: "object", nullable: true },
    completedAt: { type: "string" },
    cancelledAt: { type: "string" },
    cancelReason: { type: "string" },
    revision: { type: "number" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  },
  defects: {
    id: { type: "nonEmptyString" },
    aircraftId: { type: "string" },
    flightRecordId: { type: "string" },
    date: { type: "dateString" },
    description: { type: "string" },
    actionDate: { type: "string" },
    actionDescription: { type: "string" },
    confirmedBy: { type: "string" },
    revision: { type: "number" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  },
  inspections: {
    id: { type: "nonEmptyString" },
    aircraftId: { type: "string" },
    date: { type: "dateString" },
    place: { type: "string" },
    pilotId: { type: "string" },
    inspectorName: { type: "string" },
    results: { type: "object" },
    notes: { type: "string" },
    revision: { type: "number" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  },
  maintenances: {
    id: { type: "nonEmptyString" },
    aircraftId: { type: "string" },
    date: { type: "dateString" },
    totalFlightMinutes: { type: "number" },
    content: { type: "string" },
    reason: { type: "string" },
    place: { type: "string" },
    engineer: { type: "string" },
    remarks: { type: "string" },
    revision: { type: "number" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" }
  },
  editHistories: {
    id: { type: "nonEmptyString" },
    recordType: { type: "string" },
    recordId: { type: "string" },
    previousRevision: { type: "number" },
    beforeData: { type: "object" },
    editedAt: { type: "string" },
    editReason: { type: "string" }
  },
  // appSettings は設定値の追加に追随できるよう、id 以外の項目を固定しない。
  appSettings: {
    id: { type: "nonEmptyString" }
  },
  // 部品の将来項目を保持しつつ、機体との関連IDは文字列として検査する。
  parts: {
    id: { type: "nonEmptyString" },
    aircraftId: { type: "string" }
  }
};

function getExpectedStoreKeysForVersion(version) {
  if (version === 2) return V2_STORE_KEYS;
  if (version === 3) return V3_STORE_KEYS;
  return STORE_KEYS;
}

function hasExactStoreKeys(obj, expectedKeys = STORE_KEYS) {
  if (!isPlainObject(obj)) return false;
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) return false;
  return expectedKeys.every(k => Object.prototype.hasOwnProperty.call(obj, k));
}

function validateAndParseBackup(rawText, existingIdsByStore) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;
  if (parsed.format !== FORMAT_NAME) return null;
  if (!SUPPORTED_VERSIONS.includes(parsed.version)) return null;

  const expectedKeys = getExpectedStoreKeysForVersion(parsed.version);
  if (!hasExactStoreKeys(parsed.counts, expectedKeys)) return null;
  if (!hasExactStoreKeys(parsed.data, expectedKeys)) return null;

  const fileIdsByStore = {};
  const normalizedData = {};

  for (const storeKey of STORE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(parsed.data, storeKey)) {
      normalizedData[storeKey] = [];
      fileIdsByStore[storeKey] = new Set();
      continue;
    }

    const records = parsed.data[storeKey];
    const count = parsed.counts[storeKey];
    if (!Array.isArray(records)) return null;
    if (!isFiniteNumber(count) || count !== records.length) return null;

    const specs = FIELD_SPECS[storeKey];
    const idSet = new Set();

    for (const rec of records) {
      if (!isPlainObject(rec)) return null;
      if (typeof rec.id !== "string" || rec.id.length === 0) return null;
      if (idSet.has(rec.id)) return null;
      idSet.add(rec.id);

      for (const [field, spec] of Object.entries(specs)) {
        if (field === "id") continue;
        if (Object.prototype.hasOwnProperty.call(rec, field)) {
          if (!checkFieldType(rec[field], spec)) return null;
        }
      }
    }

    fileIdsByStore[storeKey] = idSet;
    normalizedData[storeKey] = records;
  }

  const aircraftAvailable = id =>
    existingIdsByStore.aircraft.has(id) || fileIdsByStore.aircraft.has(id);
  const pilotAvailable = id =>
    existingIdsByStore.pilots.has(id) || fileIdsByStore.pilots.has(id);

  for (const fr of normalizedData.flightRecords) {
    if (fr.aircraftId && !aircraftAvailable(fr.aircraftId)) return null;
    if (fr.pilotId && !pilotAvailable(fr.pilotId)) return null;
  }

  for (const df of normalizedData.defects) {
    if (df.aircraftId && !aircraftAvailable(df.aircraftId)) return null;
  }

  for (const ins of normalizedData.inspections) {
    if (ins.aircraftId && !aircraftAvailable(ins.aircraftId)) return null;
    if (ins.pilotId && !pilotAvailable(ins.pilotId)) return null;
  }

  for (const mt of normalizedData.maintenances) {
    if (mt.aircraftId && !aircraftAvailable(mt.aircraftId)) return null;
  }

  for (const part of normalizedData.parts) {
    if (part.aircraftId && !aircraftAvailable(part.aircraftId)) return null;
  }

  return normalizedData;
}

async function fetchAllRecords(db) {
  const tx = db.transaction(STORE_KEYS, "readonly");
  const data = {};
  const counts = {};

  for (const key of STORE_KEYS) {
    const list = await requestResult(tx.objectStore(key).getAll());
    data[key] = list;
    counts[key] = list.length;
  }

  await transactionDone(tx);
  return { data, counts };
}

async function fetchExistingIds(db) {
  const tx = db.transaction(STORE_KEYS, "readonly");
  const idsByStore = {};

  for (const key of STORE_KEYS) {
    const keys = await requestResult(tx.objectStore(key).getAllKeys());
    idsByStore[key] = new Set(keys);
  }

  await transactionDone(tx);
  return idsByStore;
}

function clearPreviewAndResult() {
  elements.previewArea.hidden = true;
  elements.previewArea.innerHTML = "";
  elements.resultArea.hidden = true;
  elements.resultArea.innerHTML = "";
}

function resetFileInput() {
  elements.backupFileInput.value = "";
}

function renderPreview(data, existingIdsByStore) {
  clearPreviewAndResult();
  setMessage(elements.importMessage, "");

  const planRows = [];
  let totalToAdd = 0;
  let totalSkipped = 0;

  for (const { key, label } of STORES) {
    const existingSet = existingIdsByStore[key];
    let toAdd = 0;
    let skipped = 0;
    for (const rec of data[key]) {
      if (existingSet.has(rec.id)) {
        skipped += 1;
      } else {
        toAdd += 1;
      }
    }
    totalToAdd += toAdd;
    totalSkipped += skipped;
    planRows.push({ label, toAdd });
  }

  const fragment = document.createDocumentFragment();

  // 追加レコードが0件でも、ライセンス項目付きのバックアップであれば
  // 確認UIを出して executeImport を通し、ライセンスだけを処理する
  // （例：記録を取り込み済みの端末へ、後から購入したライセンスを渡す）。
  // ライセンスが無い場合は従来どおり、確認は出さない。
  if (totalToAdd === 0 && !pendingLicenseKey) {
    const noNewP = document.createElement("p");
    noNewP.textContent = MSG_NO_NEW;
    fragment.appendChild(noNewP);

    if (totalSkipped > 0) {
      const skipP = document.createElement("p");
      skipP.textContent = MSG_SKIP(totalSkipped);
      fragment.appendChild(skipP);
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "subtle";
    closeBtn.textContent = MSG_CLOSE;
    closeBtn.addEventListener("click", () => {
      pendingImport = null;
      pendingLicenseKey = null;
      clearPreviewAndResult();
      resetFileInput();
    });
    actions.appendChild(closeBtn);
    fragment.appendChild(actions);
  } else {
    for (const row of planRows) {
      const p = document.createElement("p");
      p.textContent = `${row.label}：追加予定 ${row.toAdd}件`;
      fragment.appendChild(p);
    }

    if (totalSkipped > 0) {
      const skipP = document.createElement("p");
      skipP.textContent = MSG_SKIP(totalSkipped);
      fragment.appendChild(skipP);
    }

    const reviveP = document.createElement("p");
    reviveP.textContent = MSG_REVIVE;
    fragment.appendChild(reviveP);

    const actions = document.createElement("div");
    actions.className = "actions";

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "primary";
    confirmBtn.textContent = MSG_CONFIRM;
    confirmBtn.addEventListener("click", () => {
      executeImport(confirmBtn);
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "subtle";
    closeBtn.textContent = MSG_CLOSE;
    closeBtn.addEventListener("click", () => {
      pendingImport = null;
      pendingLicenseKey = null;
      clearPreviewAndResult();
      resetFileInput();
    });

    actions.appendChild(confirmBtn);
    actions.appendChild(closeBtn);
    fragment.appendChild(actions);
  }

  elements.previewArea.appendChild(fragment);
  elements.previewArea.hidden = false;
}

function renderResult(addedCounts, totalSkipped) {
  clearPreviewAndResult();

  const fragment = document.createDocumentFragment();

  const doneP = document.createElement("p");
  doneP.textContent = MSG_IMPORT_DONE;
  fragment.appendChild(doneP);

  for (const { key, label } of STORES) {
    const p = document.createElement("p");
    p.textContent = `${label}：追加 ${addedCounts[key]}件`;
    fragment.appendChild(p);
  }

  if (totalSkipped > 0) {
    const skipP = document.createElement("p");
    skipP.textContent = MSG_SKIP(totalSkipped);
    fragment.appendChild(skipP);
  }

  const reopenP = document.createElement("p");
  reopenP.textContent = MSG_REOPEN_PAGES;
  fragment.appendChild(reopenP);

  const actions = document.createElement("div");
  actions.className = "actions";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "subtle";
  closeBtn.textContent = MSG_CLOSE;
  closeBtn.addEventListener("click", () => {
    clearPreviewAndResult();
  });
  actions.appendChild(closeBtn);
  fragment.appendChild(actions);

  elements.resultArea.appendChild(fragment);
  elements.resultArea.hidden = false;
}

async function handleExport() {
  elements.exportButton.disabled = true;
  setMessage(elements.exportMessage, "");

  let db = null;
  try {
    db = await openStep2Database();
    const { data, counts } = await fetchAllRecords(db);

    const payload = {
      format: FORMAT_NAME,
      version: FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      counts,
      data
    };

    // ライセンスは専用経路でのみ扱う（仕様 3.4・3.5）。
    // STORE_KEYS / counts / data には含めず、トップレベルの任意項目として足す。
    const licenseKey = await getStoredLicenseKey();
    if (licenseKey) {
      payload.license = { format: 1, key: licenseKey };
    }

    const jsonText = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonText], { type: "application/json" });
    const fileName = buildFileName(new Date());
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 30000);

    setMessage(elements.exportMessage, MSG_EXPORT_SUCCESS, "success");
  } catch {
    setMessage(elements.exportMessage, MSG_EXPORT_ERROR, "error");
  } finally {
    if (db) db.close();
    elements.exportButton.disabled = false;
  }
}

async function handleFileSelected(event) {
  if (isSaving) return;

  const seq = ++readSeq;
  // 新しいファイル選択が始まったら、前のファイルのプレビューと
  // 保留中の取り込み内容は即座に破棄する。前の確認ボタンが残って
  // いて、読み込み中に前のファイルが取り込まれる窓を閉じるため。
  pendingImport = null;
  pendingLicenseKey = null;
  clearPreviewAndResult();
  const files = event.target.files;
  const file = files && files[0] ? files[0] : null;

  if (!file) {
    resetFileInput();
    if (seq === readSeq) {
      pendingImport = null;
      pendingLicenseKey = null;
      clearPreviewAndResult();
      setMessage(elements.importMessage, MSG_NO_FILE, "error");
    }
    return;
  }

  elements.selectFileButton.disabled = true;

  let rawText;
  try {
    rawText = await file.text();
  } catch {
    resetFileInput();
    if (seq === readSeq) {
      pendingImport = null;
      pendingLicenseKey = null;
      clearPreviewAndResult();
      setMessage(elements.importMessage, MSG_READ_ERROR, "error");
      elements.selectFileButton.disabled = false;
    }
    return;
  }

  if (seq !== readSeq) {
    return;
  }

  let db = null;
  try {
    db = await openStep2Database();
    const existingIdsByStore = await fetchExistingIds(db);

    if (seq !== readSeq) return;

    const validatedData = validateAndParseBackup(rawText, existingIdsByStore);
    if (!validatedData) {
      pendingImport = null;
      pendingLicenseKey = null;
      clearPreviewAndResult();
      setMessage(elements.importMessage, MSG_INVALID_FILE, "error");
      return;
    }

    pendingImport = validatedData;

    // ライセンス項目は validateAndParseBackup の対象外（専用経路。仕様 3.5）。
    // 形だけ確認して控え、記録の取り込みが成功したあとで検証・保存する。
    pendingLicenseKey = null;
    try {
      const parsedRaw = JSON.parse(rawText);
      if (
        isPlainObject(parsedRaw.license) &&
        parsedRaw.license.format === 1 &&
        typeof parsedRaw.license.key === "string"
      ) {
        pendingLicenseKey = parsedRaw.license.key;
      }
    } catch {
      pendingLicenseKey = null;
    }

    renderPreview(validatedData, existingIdsByStore);
  } catch {
    if (seq === readSeq) {
      pendingImport = null;
      pendingLicenseKey = null;
      clearPreviewAndResult();
      setMessage(elements.importMessage, MSG_INVALID_FILE, "error");
    }
  } finally {
    if (db) db.close();
    resetFileInput();
    if (seq === readSeq) {
      elements.selectFileButton.disabled = false;
    }
  }
}

async function executeImport(confirmBtn) {
  if (isSaving || !pendingImport) return;

  const dataToSave = pendingImport;
  const licenseKeyToImport = pendingLicenseKey;
  isSaving = true;
  confirmBtn.disabled = true;
  elements.selectFileButton.disabled = true;
  elements.backupFileInput.disabled = true;
  setMessage(elements.importMessage, "");

  let db = null;
  try {
    db = await openStep2Database();
    const tx = db.transaction(STORE_KEYS, "readwrite");

    const existingIdsByStore = {};
    for (const key of STORE_KEYS) {
      const keys = await requestResult(tx.objectStore(key).getAllKeys());
      existingIdsByStore[key] = new Set(keys);
    }

    const toAddByStore = {};
    const addedCounts = {};
    let totalSkipped = 0;

    for (const key of STORE_KEYS) {
      const existingSet = existingIdsByStore[key];
      const list = [];
      for (const rec of dataToSave[key]) {
        if (existingSet.has(rec.id)) {
          totalSkipped += 1;
        } else {
          list.push(rec);
        }
      }
      toAddByStore[key] = list;
      addedCounts[key] = list.length;
    }

    const aircraftAvailable = id =>
      existingIdsByStore.aircraft.has(id) ||
      toAddByStore.aircraft.some(r => r.id === id);
    const pilotAvailable = id =>
      existingIdsByStore.pilots.has(id) ||
      toAddByStore.pilots.some(r => r.id === id);

    let refInvalid = false;
    for (const fr of toAddByStore.flightRecords) {
      if ((fr.aircraftId && !aircraftAvailable(fr.aircraftId)) ||
          (fr.pilotId && !pilotAvailable(fr.pilotId))) {
        refInvalid = true;
        break;
      }
    }
    if (!refInvalid) {
      for (const df of toAddByStore.defects) {
        if (df.aircraftId && !aircraftAvailable(df.aircraftId)) {
          refInvalid = true;
          break;
        }
      }
    }
    if (!refInvalid) {
      for (const ins of toAddByStore.inspections) {
        if ((ins.aircraftId && !aircraftAvailable(ins.aircraftId)) ||
            (ins.pilotId && !pilotAvailable(ins.pilotId))) {
          refInvalid = true;
          break;
        }
      }
    }
    if (!refInvalid) {
      for (const mt of toAddByStore.maintenances) {
        if (mt.aircraftId && !aircraftAvailable(mt.aircraftId)) {
          refInvalid = true;
          break;
        }
      }
    }
    if (!refInvalid) {
      for (const part of toAddByStore.parts) {
        if (part.aircraftId && !aircraftAvailable(part.aircraftId)) {
          refInvalid = true;
          break;
        }
      }
    }

    if (refInvalid) {
      try {
        tx.abort();
      } catch {
        // ignore
      }
      await transactionDone(tx).catch(() => {});
      throw new Error("Reference check failed");
    }

    try {
      for (const key of STORE_KEYS) {
        const store = tx.objectStore(key);
        for (const rec of toAddByStore[key]) {
          store.add(rec);
        }
      }
    } catch (addError) {
      try {
        tx.abort();
      } catch {
        // ignore
      }
      throw addError;
    }

    await transactionDone(tx);

    // 記録の取り込みが成功したあとに、ライセンスを取り込む（仕様 3.5）。
    // ライセンスの成否は記録の取り込み結果に影響させない。
    // 成否の表示はライセンス画面で確認する運用とし、ここには足さない。
    if (licenseKeyToImport) {
      try {
        await importLicenseFromBackup(licenseKeyToImport);
      } catch {
        // ライセンスを取り込めなくても記録の取り込みは成功として扱う。
      }
    }

    pendingImport = null;
    pendingLicenseKey = null;
    renderResult(addedCounts, totalSkipped);
  } catch {
    pendingImport = null;
    pendingLicenseKey = null;
    clearPreviewAndResult();
    setMessage(elements.importMessage, MSG_SAVE_ERROR, "error");
  } finally {
    if (db) db.close();
    isSaving = false;
    resetFileInput();
    elements.selectFileButton.disabled = false;
    elements.backupFileInput.disabled = false;
  }
}

async function init() {
  // 工程17・C-2：引き継ぎ案内（下書き定数から出す）。
  if (elements.handoverNote) {
    elements.handoverNote.textContent = BACKUP_HANDOVER_NOTE_TEXT;
  }
  // Safari の注意書きは iPhone・iPad のときだけ出す（引き継ぎ案内とは独立に判定する）。
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) {
    if (elements.iosNote1) elements.iosNote1.hidden = false;
    if (elements.iosNote2) elements.iosNote2.hidden = false;
  }
  elements.exportButton.addEventListener("click", handleExport);
  elements.selectFileButton.addEventListener("click", () => {
    if (isSaving) return;
    elements.backupFileInput.click();
  });
  elements.backupFileInput.addEventListener("change", handleFileSelected);

  let db = null;
  try {
    db = await openStep2Database();
    elements.dbStatus.textContent = MSG_DB_READY;
  } catch (error) {
    elements.dbStatus.textContent = error.message || "データベースを開けませんでした。";
  } finally {
    if (db) db.close();
  }

  // ライセンスが保存されている場合だけ、書き出しの注意文を表示する。
  // 判定は保存の有無だけで足りるため、getStoredLicenseKey() のみで見る。
  if (elements.licenseNote) {
    elements.licenseNote.textContent = MSG_LICENSE_EXPORT_NOTE;
    try {
      const storedKey = await getStoredLicenseKey();
      elements.licenseNote.hidden = !storedKey;
    } catch {
      elements.licenseNote.hidden = true;
    }
  }
}

init();
