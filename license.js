import { openStep2Database, requestResult, transactionDone} from "./db.js";

// ======================================================================
// ライセンスキー検証・保存（アプリ側）
// 根拠仕様：ライセンスキー仕様書 v1.0（12042）第2・3節と第5節の決定1〜4。
// このモジュールは DOM を持たない。画面は license-page.js が担う。
// ======================================================================

// ライセンス対象の製品メジャーバージョン（仕様 2.2 の ver の判定用）。
// 判定は「アプリのメジャー ≤ キーの ver」（仕様 3.2 手順3）。
export const APP_LICENSE_MAJOR = 1;

const PAYLOAD_RE = /^DERFLIGHTLOG-v1\|[0-9]+\|[0-9]{6}\|[0-9]{8}\|[A-Z]\|[0-9]+$/;
const KNOWN_PLANS = ["P"];
const SIGNATURE_BYTES = 64;
// 2.2 の形式で作れる最小のペイロード長（kid・ver が各1桁の場合の 37 バイト）。
const MIN_PAYLOAD_BYTES = 37;
// 入力欄の長さ上限（仕様 3.1。表示形 194 文字に対して十分な余裕を持たせた値）。
const MAX_INPUT_LENGTH = 400;

const LICENSE_STORE = "license";
const LICENSE_RECORD_ID = "license";

// ======================================================================
//
// 下の PUBLIC_KEYS に入っている公開鍵は、開発・テスト専用（kid=901・
// kid=902）のテスト鍵ペアの公開鍵である。テスト用秘密鍵で発行した
// キーは、この表のままでも有効化できてしまう。
// 公開時はこの表を丸ごと、発行ツールの初期セットアップで作った
// 本鍵（kid=1）・予備鍵（kid=2）の公開鍵に差し替えること。
// 公開鍵表は公開後の追記のみ運用とする：一度同梱した kid の公開鍵は、
// 後の版でも削除しない（仕様 3.3）。
// ======================================================================
export const PUBLIC_KEYS = {
901: {
kty: "EC",
crv: "P-256",
x: "rs232tXYTWNP_3Ztt3OPaLEE13fadgKngVp-P6DqaVY",
y: "BXlUfUEgEmtpY2hqWlkQ9CYpJTOiS8Cj03W6gYgXo2E"
},
902: {
kty: "EC",
crv: "P-256",
x: "U9-KJj3lKrfMARB3P1MmEeChHT5w8QaS2yEGbWceUhk",
y: "aoJgRxQZNw6vLVjfa9tTM1SEbpgawLr-r0vPknQ7wI8"
}
};

// 失効リスト（仕様 3.3）。アプリ更新で配る。初期は空。
// numbers: 発行番号（6桁文字列）の失効。kid を問わない。
// kids: kid 一括失効。
// ranges: { kid, after} = その kid で発行番号が after より大きいものを失効。
export const REVOCATION = {
numbers: [],
kids: [],
ranges: []
};

// ----------------------------------------------------------------------
// Crockford Base32（仕様 2.4・3.1）
// 発行ツール側の実装（key-tool/core.js）と同一の規則にそろえる。
// ----------------------------------------------------------------------
const B32_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // I・L・O・U を除く
const B32_REV = (() => {
const m = new Map();
for (let i = 0; i < B32_ALPHABET.length; i++) m.set(B32_ALPHABET[i], i);
return m;
})();

function b32Encode(bytes) {
let out = "";
let buf = 0;
let bits = 0;
for (const b of bytes) {
buf = (buf << 8) | b;
bits += 8;
while (bits >= 5) {
bits -= 5;
out += B32_ALPHABET[(buf >>> bits) & 0x1f];
}
buf &= (1 << bits) - 1;
}
if (bits > 0) {
out += B32_ALPHABET[(buf << (5 - bits)) & 0x1f];
}
return out;
}

// 正規化（仕様 3.1）：NFKC → 空白類除去 → ハイフン類除去 → 大文字化。
// 全角英数字は NFKC で半角化される。
// Web・チャット経由のコピーで混じりやすい不可視文字（ソフトハイフン
// U+00AD、ゼロ幅スペース等 U+200B–U+200D、ワードジョイナー U+2060、
// BOM U+FEFF）も除去する。これらは \s や NFKC では消えない。
function b32Normalize(input) {
let s = input.normalize("NFKC");
s = s.replace(/[\s　]/g, "");
s = s.replace(/[-\u2010-\u2015\u2212\u30FC]/g, "");
s = s.replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "");
s = s.toUpperCase();
return s;
}

// 復号。余りビットが5以上（基準形より長い）、または余りビットが
// 非ゼロなら不正（仕様 3.1）。O→0、I・L→1 の読み替えを許容し、
// U は不正。復号したバイト列を再エンコードして入力と一致することも
// 確認する（基準形チェック）。
function b32Decode(normalized) {
if (!/^[0-9A-Z]*$/.test(normalized)) throw new Error("invalid character in key");
const bytes = [];
let buf = 0;
let bits = 0;
for (const rawCh of normalized) {
let ch = rawCh;
if (ch === "O") ch = "0";
else if (ch === "I" || ch === "L") ch = "1";
const v = B32_REV.get(ch);
if (v === undefined) throw new Error("invalid character: " + rawCh);
buf = (buf << 5) | v;
bits += 5;
if (bits >= 8) {
bits -= 8;
bytes.push((buf >>> bits) & 0xff);
}
buf &= (1 << bits) - 1;
}
if (bits >= 5) throw new Error("non-canonical key length");
if (bits > 0 && buf!== 0) throw new Error("slack bits are not zero");
const mapped = normalized.replace(/O/g, "0").replace(/[IL]/g, "1");
if (b32Encode(new Uint8Array(bytes))!== mapped) {
throw new Error("non-canonical key form");
}
return new Uint8Array(bytes);
}

// ----------------------------------------------------------------------
// 失効照合（仕様 3.3）
// ----------------------------------------------------------------------
function isRevoked(fields) {
if (REVOCATION.numbers.includes(fields.issueNo)) return true;
if (REVOCATION.kids.includes(fields.kid)) return true;
const issueNum = parseInt(fields.issueNo, 10);
for (const range of REVOCATION.ranges) {
if (range.kid === fields.kid && issueNum > range.after) return true;
}
return false;
}

// ----------------------------------------------------------------------
// 検証本体（仕様 3.2 の手順1〜7）
// 戻り値：
// { outcome: "ok", canonical, fields}
// { outcome: "fail", reason: "format" | "signature" | "revoked" | "unsupported"}
// { outcome: "unverifiable"} … 一時的に検証できなかった（保存は消さない）
// ----------------------------------------------------------------------
async function verifyKeyString(rawInput) {
if (typeof rawInput!== "string" || rawInput.length > MAX_INPUT_LENGTH) {
return { outcome: "fail", reason: "format"};
}

let bytes;
try {
bytes = b32Decode(b32Normalize(rawInput));
} catch {
return { outcome: "fail", reason: "format"};
}

if (bytes.length < MIN_PAYLOAD_BYTES + SIGNATURE_BYTES) {
return { outcome: "fail", reason: "format"};
}

const payloadBytes = bytes.slice(0, bytes.length - SIGNATURE_BYTES);
const signature = bytes.slice(bytes.length - SIGNATURE_BYTES);

let payloadText;
try {
payloadText = new TextDecoder("utf-8", { fatal: true}).decode(payloadBytes);
} catch {
return { outcome: "fail", reason: "format"};
}

for (const b of payloadBytes) {
if (b < 0x20 || b > 0x7e) return { outcome: "fail", reason: "format"};
}

if (!PAYLOAD_RE.test(payloadText)) {
return { outcome: "fail", reason: "format"};
}

const parts = payloadText.split("|");
const fields = {
kid: parseInt(parts[1], 10),
issueNo: parts[2],
issueDate: parts[3],
plan: parts[4],
ver: parseInt(parts[5], 10)
};

if (!KNOWN_PLANS.includes(fields.plan)) {
return { outcome: "fail", reason: "unsupported"};
}

if (!(APP_LICENSE_MAJOR <= fields.ver)) {
return { outcome: "fail", reason: "unsupported"};
}

const jwk = PUBLIC_KEYS[fields.kid];
if (!jwk) {
return { outcome: "fail", reason: "unsupported"};
}

const subtle = globalThis.crypto && globalThis.crypto.subtle;
if (!subtle) {
return { outcome: "unverifiable"};
}

let publicKey;
try {
publicKey = await subtle.importKey(
"jwk",
{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y},
{ name: "ECDSA", namedCurve: "P-256"},
false,
["verify"]
);
} catch {
// 公開鍵の読み込みが実行できなかった場合は「検証できなかった」扱い。
return { outcome: "unverifiable"};
}

let verified;
try {
verified = await subtle.verify(
{ name: "ECDSA", hash: "SHA-256"},
publicKey,
signature,
payloadBytes
);
} catch {
// 署名検証そのものが実行できなかった場合は「検証できなかった」扱い。
// （r/s が範囲外の署名は、仕様上は例外ではなく false が返るので、ここには来ない。）
return { outcome: "unverifiable"};
}

if (!verified) {
return { outcome: "fail", reason: "signature"};
}

if (isRevoked(fields)) {
return { outcome: "fail", reason: "revoked"};
}

return { outcome: "ok", canonical: b32Encode(bytes), fields};
}

// ----------------------------------------------------------------------
// 保存（仕様 3.4）：license ストアに固定キー id="license" の1レコード。
// 記録データのストアには一切触れない。
// ----------------------------------------------------------------------
async function readStoredRecord() {
let db = null;
try {
db = await openStep2Database();
const tx = db.transaction([LICENSE_STORE], "readonly");
const record = await requestResult(
tx.objectStore(LICENSE_STORE).get(LICENSE_RECORD_ID)
);
await transactionDone(tx);
return record || null;
} finally {
if (db) db.close();
}
}

async function writeStoredRecord(record) {
let db = null;
try {
db = await openStep2Database();
const tx = db.transaction([LICENSE_STORE], "readwrite");
tx.objectStore(LICENSE_STORE).put(record);
await transactionDone(tx);
} finally {
if (db) db.close();
}
}

function buildRecord(canonical, fields) {
return {
id: LICENSE_RECORD_ID,
key: canonical,
kid: fields.kid,
issueNo: fields.issueNo,
issueDate: fields.issueDate,
plan: fields.plan,
ver: fields.ver,
verifiedAt: new Date().toISOString()
};
}

// ----------------------------------------------------------------------
// 状態管理
// status: "checking" | "paid" | "free" | "revoked" | "invalid" | "unverifiable"
// ----------------------------------------------------------------------
let state = {
status: "checking",
kid: null,
issueNo: null,
issueDate: null,
plan: null,
ver: null
};

function setStateFromFields(status, fields) {
state = {
status,
kid: fields? fields.kid: null,
issueNo: fields? fields.issueNo: null,
issueDate: fields? fields.issueDate: null,
plan: fields? fields.plan: null,
ver: fields? fields.ver: null
};
}

export function getLicenseState() {
return {...state};
}

export function isPaidUnlocked() {
return state.status === "paid";
}

// 起動時：保存済みキーを読み、再検証して状態を確定する（仕様 3.4）。
export async function initLicense() {
state = {
status: "checking",
kid: null,
issueNo: null,
issueDate: null,
plan: null,
ver: null
};

let record;
try {
record = await readStoredRecord();
} catch {
// IndexedDB の読み取り失敗など。保存済みキーは消さない。
state = {...state, status: "unverifiable"};
return getLicenseState();
}

if (!record) {
state = {...state, status: "free"};
return getLicenseState();
}

const storedFields = {
kid: record.kid,
issueNo: record.issueNo,
issueDate: record.issueDate,
plan: record.plan,
ver: record.ver
};

const result = await verifyKeyString(record.key);

if (result.outcome === "ok") {
setStateFromFields("paid", result.fields);
} else if (result.outcome === "unverifiable") {
// 検証できなかった場合は保存を消さず、「確認中」相当の状態にする。
setStateFromFields("unverifiable", storedFields);
} else if (result.reason === "revoked") {
setStateFromFields("revoked", storedFields);
} else {
setStateFromFields("invalid", storedFields);
}

return getLicenseState();
}

// 入力されたキーで有効化する（仕様 3.2）。
export async function activateLicense(rawInput) {
const result = await verifyKeyString(rawInput);

if (result.outcome === "unverifiable") {
return { ok: false, reason: "unverifiable"};
}

if (result.outcome === "fail") {
return { ok: false, reason: result.reason};
}

// すでに有効化済みで同じキーの再入力は、成功として扱い状態を変えない。
let existing = null;
try {
existing = await readStoredRecord();
} catch {
return { ok: false, reason: "unverifiable"};
}

if (existing && existing.key === result.canonical && state.status === "paid") {
return { ok: true};
}

try {
await writeStoredRecord(buildRecord(result.canonical, result.fields));
} catch {
// 保存（書き込み）の失敗は、検証不能とは別の内部理由 "storage" で返す。
// 画面文言は license-page.js 側で従来の検証不能と同じ文言に寄せる。
return { ok: false, reason: "storage"};
}

setStateFromFields("paid", result.fields);
return { ok: true};
}

// バックアップ書き出し用：保存中の基準形キー文字列（なければ null）。
export async function getStoredLicenseKey() {
try {
const record = await readStoredRecord();
return record && typeof record.key === "string"? record.key: null;
} catch {
return null;
}
}

// バックアップ取り込み用（仕様 3.5）：
// 検証を通ったキーを、既存の保存が無い場合に保存する。既存の保存が
// ある場合は、既存の検証が format / signature / revoked で確定的に
// 失敗したときだけ置き換える。unsupported（この版では判断できない）
// と unverifiable（検証できなかった）の場合は置き換えない。
export async function importLicenseFromBackup(keyString) {
if (typeof keyString!== "string" || keyString.length === 0) {
return false;
}

let existing = null;
try {
existing = await readStoredRecord();
} catch {
return false;
}

if (existing) {
const existingResult = await verifyKeyString(existing.key);
const replaceable =
existingResult.outcome === "fail" &&
(existingResult.reason === "format" ||
existingResult.reason === "signature" ||
existingResult.reason === "revoked");
if (!replaceable) {
// 既存が有効・unsupported・検証不能の場合は置き換えない。
return false;
}
// 既存が確定的に無効（形式不正・署名不正・失効）の場合だけ、
// 取り込み側のキーで置き換えてよい。
}

const result = await verifyKeyString(keyString);
if (result.outcome!== "ok") {
return false;
}

try {
await writeStoredRecord(buildRecord(result.canonical, result.fields));
} catch {
return false;
}

setStateFromFields("paid", result.fields);
return true;
}
