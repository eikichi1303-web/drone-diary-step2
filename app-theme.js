import { getLicenseState, initLicense } from "./license.js";

// 課金状態のときだけ画面外周に金枠を表示する。
// 背景色・文字色・既存データは変更しない。
async function initializePaidFrame() {
  document.body.classList.remove("is-paid-frame");
  try {
    await initLicense();
    document.body.classList.toggle(
      "is-paid-frame",
      getLicenseState().status === "paid"
    );
  } catch (_) {
    document.body.classList.remove("is-paid-frame");
  }
}

initializePaidFrame();
