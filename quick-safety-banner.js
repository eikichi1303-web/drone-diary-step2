import { openStep2Database, requestResult, transactionDone } from "./db.js";

const mount = document.getElementById("quickSafetyBanner");

export async function refreshQuickSafetyBanner() {
  if (!mount) return;
  mount.replaceChildren();
  mount.hidden = true;
  let db;
  try {
    db = await openStep2Database();
    const tx = db.transaction(["appSettings"], "readonly");
    const rows = await requestResult(tx.objectStore("appSettings").getAll());
    await transactionDone(tx);
    const unresolved = rows
      .filter(row => String(row.id || "").startsWith("quickLogSafety:") && row.hasIssue === true && row.form1Reflected !== true)
      .sort((a,b) => String(b.date).localeCompare(String(a.date)));
    if (unresolved.length) {
      const heading = document.createElement("strong");
      heading.textContent = "安全に影響した事項";
      mount.append(heading);
      for (const item of unresolved) {
        const article = document.createElement("div");
        article.className = "quick-safety-item";
        const date = document.createElement("div");
        date.textContent = item.date || "";
        const content = document.createElement("div");
        content.textContent = item.content || "";
        const response = document.createElement("div");
        response.textContent = item.response || "";
        article.append(date, content, response);
        mount.append(article);
      }
      mount.hidden = false;
    }
  } catch {
    // 既存の記録画面の表示・操作は止めない。
  } finally {
    if (db) db.close();
  }
}

if (mount) {
  refreshQuickSafetyBanner();
  window.addEventListener("pageshow", () => refreshQuickSafetyBanner());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshQuickSafetyBanner();
  });
}
