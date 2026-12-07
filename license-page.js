import { initLicense, getLicenseState, activateLicense } from "./license.js";
import { openStep2Database } from "./db.js";

// ======================================================================
// 画面文言（工程15 議題(3)・ライセンスキー仕様に付随する文言案。
// 本人承認前の仮置き。承認時に差し替えやすいよう、ここに集約する。
// これ以外の新しい画面文言は足さない。）
// ======================================================================
const TEXT = {
  statusPaid: "ライセンス：有効（有料機能が使えます）",
  statusFree: "ライセンス：なし（無料版）",
  statusChecking: "ライセンスを確認中です。",
  statusRevoked: "このライセンスキーは無効になっています。",
  statusUnverifiable: "ライセンスを確認できませんでした。",
  guide: "購入時に受け取ったライセンスキーを貼り付けてください。",
  success: "ライセンスキーを有効化しました。",
  failFormat: "キーの形式が正しくありません。貼り付けた内容を確認してください。",
  failUnusable: "このキーは使えません。入力内容を確認してください。",
  failRevoked: "このキーは無効になっています。販売元にお問い合わせください。",
  failUnverifiable: "ライセンスを確認できませんでした。時間をおいてもう一度お試しください。",
  // 工程17・修正ラウンド：dbStatus の完了行（開発情報を含まない形）
  dbReady: "データベース準備完了"
};

const elements = {
  dbStatus: document.getElementById("dbStatus"),
  status: document.getElementById("licenseStatus"),
  info: document.getElementById("licenseInfo"),
  issueNo: document.getElementById("licenseIssueNo"),
  issueDate: document.getElementById("licenseIssueDate"),
  guide: document.getElementById("licenseGuide"),
  keyInput: document.getElementById("licenseKeyInput"),
  activateButton: document.getElementById("activateButton"),
  message: document.getElementById("licenseMessage")
};

function setMessage(text, type = "") {
  elements.message.textContent = text;
  elements.message.classList.remove("is-error", "is-success");
  if (text && type === "error") {
    elements.message.classList.add("is-error");
  } else if (text && type === "success") {
    elements.message.classList.add("is-success");
  }
}

function formatIssueDate(yyyymmdd) {
  if (typeof yyyymmdd !== "string" || yyyymmdd.length !== 8) return yyyymmdd;
  return `${yyyymmdd.slice(0, 4)}/${yyyymmdd.slice(4, 6)}/${yyyymmdd.slice(6, 8)}`;
}

function renderState() {
  const s = getLicenseState();

  switch (s.status) {
    case "paid":
      elements.status.textContent = TEXT.statusPaid;
      break;
    case "revoked":
      elements.status.textContent = TEXT.statusRevoked;
      break;
    case "unverifiable":
      elements.status.textContent = TEXT.statusUnverifiable;
      break;
    case "checking":
      elements.status.textContent = TEXT.statusChecking;
      break;
    case "free":
    case "invalid":
    default:
      // "invalid"（保存済みキーが確定的に壊れている）向けの文言案は無いため、
      // 未有効化の文言で表示する（新しい文言は作らない）。
      elements.status.textContent = TEXT.statusFree;
      break;
  }

  elements.status.classList.toggle("is-paid", s.status === "paid");
  // 未有効化の文言（statusFree）で表示される状態は is-free を付ける（未知の状態値でも文言と見た目を一致させる）。
  elements.status.classList.toggle("is-free",
    s.status !== "paid" && s.status !== "revoked" &&
    s.status !== "unverifiable" && s.status !== "checking");

  if (s.status === "paid" && s.issueNo) {
    elements.issueNo.textContent = `発行番号：${s.issueNo}`;
    elements.issueDate.textContent = `発行日：${formatIssueDate(s.issueDate)}`;
    elements.info.hidden = false;
  } else {
    elements.info.hidden = true;
  }
}

async function handleActivate() {
  elements.activateButton.disabled = true;
  setMessage("");

  try {
    const result = await activateLicense(elements.keyInput.value);

    if (result.ok) {
      // 有効化できたら、貼り付けたキーを入力欄に残さない。
      elements.keyInput.value = "";
      setMessage(TEXT.success, "success");
    } else {
      switch (result.reason) {
        case "format":
          setMessage(TEXT.failFormat, "error");
          break;
        case "revoked":
          setMessage(TEXT.failRevoked, "error");
          break;
        case "unverifiable":
        case "storage":
          // "storage"（保存の失敗）は内部理由の区別のみで、
          // 画面文言は検証不能と同じものに寄せる（新しい文言は作らない）。
          setMessage(TEXT.failUnverifiable, "error");
          break;
        case "signature":
        case "unsupported":
        default:
          setMessage(TEXT.failUnusable, "error");
          break;
      }
    }

    renderState();
  } finally {
    // 例外が起きてもボタン状態が元に戻るようにする。
    elements.activateButton.disabled = false;
  }
}

async function init() {
  elements.guide.textContent = TEXT.guide;
  // 再検証（initLicense）が終わるまで有効化ボタンは無効にする。
  // init 側の renderState がユーザーの有効化直後に割り込む競合を防ぐ。
  elements.activateButton.disabled = true;
  elements.activateButton.addEventListener("click", handleActivate);

  // 起動直後（再検証が終わるまで）は「確認中」を出す（仕様 3.2）。
  renderState();

  let db = null;
  try {
    db = await openStep2Database();
    elements.dbStatus.textContent = TEXT.dbReady;
  } catch (error) {
    elements.dbStatus.textContent = error.message || "データベースを開けませんでした。";
  } finally {
    if (db) db.close();
  }

  try {
    await initLicense();
  } finally {
    renderState();
    elements.activateButton.disabled = false;
  }
}

init();
