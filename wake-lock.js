// Wake Lock は飛行中のみ保持する。非対応・拒否時も飛行記録は継続できる。
let flightInProgress = false;
let wakeLock = null;
async function acquireWakeLock() {
  if (!flightInProgress || document.visibilityState !== "visible") return false;
  if (!("wakeLock" in navigator)) {
    const note = document.getElementById("wakeLockNote");
    if (note) { note.textContent = "このブラウザはスリープ防止に対応していません。飛行記録は通常どおり保存されます。"; note.hidden = false; }
    return false;
  }
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { wakeLock = null; });
    const note = document.getElementById("wakeLockNote");
    if (note) { note.textContent = "飛行中の画面スリープを防止しています。"; note.hidden = false; }
    return true;
  } catch (_) {
    const note = document.getElementById("wakeLockNote");
    if (note) { note.textContent = "スリープ防止を開始できませんでした。画面が消える場合があります。"; note.hidden = false; }
    return false;
  }
}
export async function setFlightInProgress(active) {
  flightInProgress = Boolean(active);
  if (!flightInProgress) {
    if (wakeLock) { try { await wakeLock.release(); } catch (_) {} wakeLock = null; }
    const note = document.getElementById("wakeLockNote");
    if (note) note.hidden = true;
    return;
  }
  await acquireWakeLock();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && flightInProgress) acquireWakeLock();
});
