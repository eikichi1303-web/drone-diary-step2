import { openStep2Database, requestResult, transactionDone } from "./db.js";
import { getLicenseState, initLicense } from "./license.js";
import { refreshQuickSafetyBanner } from "./quick-safety-banner.js";
import { calculateAircraftTotalFlightMinutes, computeSavedTotals, getMaximumAllowedFlightMinutes } from "./flightTime.js";

const $ = id => document.getElementById(id);
const INSPECTION_ITEMS = [
  { key: "item1", name: "機体全般", focus: "機器の取り付け状態（ネジ、コネクタ、ケーブル等）" },
  { key: "item2", name: "プロペラ", focus: "外観、損傷、ゆがみ" },
  { key: "item3", name: "フレーム", focus: "外観、損傷、ゆがみ" },
  { key: "item4", name: "通信系統", focus: "機体と操縦装置の通信品質の健全性" },
  { key: "item5", name: "推進系統", focus: "モーター又は発動機の健全性" },
  { key: "item6", name: "電源系統", focus: "機体及び操縦装置の電源の健全性" },
  { key: "item7", name: "自動制御系統", focus: "飛行制御装置の健全性" },
  { key: "item8", name: "操縦装置", focus: "外観、スティックの健全性、スイッチの健全性" },
  { key: "item9", name: "バッテリー、燃料", focus: "バッテリーの充電状況、残燃料表示機能の健全性" }
];
const RESULTS = ["正常", "異常", "該当なし", "その他・手動で入れる"];
let db;
let state = null;
let aircraft = [];
let pilots = [];
let paidLicense = false;
let firstAircraftId = "";
let actionBusy = false;
let timerId = null;

function uuid() { return crypto.randomUUID(); }
function nowISO() { return new Date().toISOString(); }
function tokyoDate(iso = nowISO()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year:"numeric", month:"2-digit", day:"2-digit" }).format(new Date(iso));
}
function timeInputValue(iso) {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone:"Asia/Tokyo", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).format(d);
  return parts.replace(" ", "T");
}
function txDone(tx) { return transactionDone(tx); }
async function getSetting() {
  const tx = db.transaction(["appSettings"], "readonly");
  const row = await requestResult(tx.objectStore("appSettings").get("quickLogState"));
  await txDone(tx);
  return row?.value || null;
}
async function saveState(next) {
  state = next;
  const tx = db.transaction(["appSettings"], "readwrite");
  tx.objectStore("appSettings").put({ id:"quickLogState", value: next });
  await txDone(tx);
}
function compareAircraftByCreatedAt(a, b) {
  const aMs = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
  const bMs = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
  const aValid = Number.isFinite(aMs), bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) return aMs - bMs;
  if (aValid !== bValid) return aValid ? -1 : 1;
  return String(a.id || "").localeCompare(String(b.id || ""));
}
function canUseSelectedAircraft() {
  return Boolean(state?.aircraftId) && (paidLicense || state.aircraftId === firstAircraftId);
}
async function getMasters() {
  const tx = db.transaction(["aircraft","pilots"], "readonly");
  const [a,p] = await Promise.all([
    requestResult(tx.objectStore("aircraft").getAll()),
    requestResult(tx.objectStore("pilots").getAll())
  ]);
  await txDone(tx);
  try {
    await initLicense();
    paidLicense = getLicenseState().status === "paid";
  } catch {
    paidLicense = false;
  }
  firstAircraftId = [...a].sort(compareAircraftByCreatedAt)[0]?.id || "";
  aircraft = a.filter(x => x.status === "使用中");
  pilots = p.filter(x => x.status === "使用中");
}
function selectedAircraft() { return aircraft.find(x => x.id === state.aircraftId); }
function selectedPilot() { return pilots.find(x => x.id === state.pilotId); }
function setStatus(value) {
  const status = $("quickStatus");
  status.textContent = value || "";
  if (!value) status.setAttribute("role", "status");
}
function showWarning(message) {
  setStatus(message);
  $("quickStatus").setAttribute("role", "alert");
}
function addGuide(root, message) {
  root.prepend(el("p", { class:"quick-guide" }, message));
}
function missingFlightRequirements() {
  const missing = [];
  if (!selectedAircraft()) missing.push("機体");
  if (!selectedPilot()) missing.push("操縦者");
  if (!String(state.location || "").trim()) missing.push("場所");
  if (!String(state.purpose || "").trim()) missing.push("目的");
  if (!canUseSelectedAircraft() && selectedAircraft()) missing.push("この機体を使うにはライセンスが必要です");
  return missing;
}
function el(tag, attrs = {}, text = "") {
  const node = document.createElement(tag);
  for (const [k,v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "hidden") node.hidden = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v);
  }
  if (text !== "") node.textContent = text;
  return node;
}
function button(label, className, handler, disabled = false) {
  const b = el("button", { type:"button", class:className }, label);
  b.addEventListener("click", async event => {
    if (actionBusy) {
      event.preventDefault();
      showWarning("処理中です。完了してからもう一度押してください。");
      return;
    }
    if (disabled) {
      event.preventDefault();
      showWarning("現在は操作できません。画面の説明を確認してください。");
      return;
    }
    await handler(event);
  });
  return b;
}
function renderIdentity() {
  const a = selectedAircraft();
  const p = selectedPilot();
  $("quickAircraft").textContent = a?.name || "";
  $("quickLocationPurpose").textContent = [state.location || "", state.purpose || ""].filter(Boolean).join("｜");
  $("quickPilot").textContent = p?.name || "";
  $("quickIdentity").hidden = !a && !state.location && !state.purpose;
}
function renderEdit() {
  const details = el("details", { class:"quick-edit" });
  details.append(el("summary", {}, "訂正／変更"));
  const grid = el("div", { class:"form-grid" });
  details.open = true;
  const aircraftLabel = el("label", {}, "機体");
  const aircraftSelect = el("select");
  aircraftSelect.add(new Option("", ""));
  aircraft.filter(a => paidLicense || a.id === firstAircraftId).forEach(a => aircraftSelect.add(new Option(a.name, a.id)));
  aircraftSelect.value = state.aircraftId || "";
  aircraftSelect.addEventListener("change", async () => {
    state.aircraftId = aircraftSelect.value;
    await saveState(state);
    if (state.currentFlightId) await updateCurrentRecord({ aircraftId:state.aircraftId }, "訂正／変更");
    render();
  });
  aircraftLabel.append(aircraftSelect);
  const pilotLabel = el("label", {}, "操縦者");
  const pilotSelect = el("select");
  pilotSelect.add(new Option("", ""));
  pilots.forEach(p => pilotSelect.add(new Option(p.name, p.id)));
  pilotSelect.value = state.pilotId || "";
  pilotSelect.addEventListener("change", async () => {
    state.pilotId = pilotSelect.value;
    await saveState(state);
    const p = selectedPilot();
    if (state.currentFlightId && p) await updateCurrentRecord({
      pilotId:p.id,
      pilotSnapshot:{name:p.name || "",hasLicense:Boolean(p.hasLicense),licenseType:p.licenseType || "",licenseNumber:p.licenseNumber || ""}
    }, "訂正／変更");
    render();
  });
  pilotLabel.append(pilotSelect);
  const locationLabel = el("label", {}, "場所");
  const locationInput = el("input", { type:"text", maxlength:"1000", value:state.location || "" });
  locationInput.addEventListener("change", async () => {
    state.location = locationInput.value.trim();
    await saveState(state);
    if (state.currentFlightId) await updateCurrentRecord({takeoffLocation:state.location,landingLocation:state.location}, "訂正／変更");
    renderIdentity();
  });
  locationLabel.append(locationInput);
  const purposeLabel = el("label", {}, "目的");
  const purposeInput = el("input", { type:"text", maxlength:"1000", value:state.purpose || "" });
  purposeInput.addEventListener("change", async () => {
    state.purpose = purposeInput.value.trim();
    await saveState(state);
    if (state.currentFlightId) await updateCurrentRecord({purpose:state.purpose}, "訂正／変更");
    renderIdentity();
  });
  purposeLabel.append(purposeInput);
  grid.append(aircraftLabel,pilotLabel,locationLabel,purposeLabel);
  details.append(grid);
  return details;
}
async function updateCurrentRecord(changes, reason) {
  if (!state.currentFlightId) return;
  const tx = db.transaction(["flightRecords","editHistories"], "readwrite");
  const store = tx.objectStore("flightRecords");
  const current = await requestResult(store.get(state.currentFlightId));
  if (!current || !["飛行中","完了"].includes(current.status)) { tx.abort(); return; }
  const now = nowISO();
  const updated = { ...current, ...changes, updatedAt:now, revision:(current.revision || 1) + 1 };
  store.put(updated);
  tx.objectStore("editHistories").add({
    id:uuid(), recordType:"flightRecord", recordId:current.id,
    previousRevision:current.revision || 1, beforeData:current,
    editedAt:now, editReason:reason
  });
  await txDone(tx);
}
function setScreen(node) {
  const target = $("quickScreen");
  target.replaceChildren(node);
  target.append(renderEdit());
  renderIdentity();
}
function renderIdle() {
  const root = el("div");
  addGuide(root, "機体・操縦者・場所・目的を確認し、必要なら飛行前点検をしてから「離陸」を押してください。");
  root.append(button("前回と同じ", "quick-secondary-button", async () => {
    const last = state.lastPreset || {};
    const lastAircraftId = last.aircraftId && aircraft.some(a => a.id === last.aircraftId) && (paidLicense || last.aircraftId === firstAircraftId) ? last.aircraftId : "";
    state.aircraftId = lastAircraftId || (paidLicense ? state.aircraftId : firstAircraftId) || state.aircraftId || "";
    state.pilotId = last.pilotId || state.pilotId || "";
    state.location = last.location || state.location || "";
    state.purpose = last.purpose || state.purpose || "";
    await saveState(state); render();
  }));
  const check = el("div", { class:"quick-summary" }, state.inspectionId ? "飛行前点検（日常点検）　済" : "飛行前点検（日常点検）　未実施");
  root.append(check);
  root.append(button("飛行前点検（日常点検）　未実施／済", "quick-small-button", () => beginInspection()));
  root.append(button("離陸", "primary quick-main-button", () => requestTakeoff()));
  setScreen(root);
}
function beginInspection() {
  const missing = [];
  if (!selectedAircraft()) missing.push("機体");
  if (!selectedPilot()) missing.push("操縦者");
  if (!String(state.location || "").trim()) missing.push("場所");
  if (missing.length) {
    showWarning("点検を始められません。" + missing.join("・") + "を入力してください。");
    return;
  }
  if (!canUseSelectedAircraft()) {
    showWarning("この機体では点検を開始できません。利用できる機体を選んでください。");
    return;
  }
  state.phase = "preflight";
  state.inspectionStep = 0;
  state.inspectionResults = {};
  state.inspectionDetails = {};
  saveState(state).then(render);
}
function renderInspection() {
  const root = el("div");
  addGuide(root, "表示された項目を確認し、状態を選んでください。異常やその他を選んだ場合は内容を入力して次へ進みます。");
  const i = state.inspectionStep;
  root.append(el("div", { class:"quick-progress" }, `飛行前点検 ${i+1} / 9`));
  root.append(el("div", { class:"quick-question" }, INSPECTION_ITEMS[i].name));
  const choices = el("div", { class:"quick-choice" });
  RESULTS.forEach(result => choices.append(button(result, "subtle", () => {
    state.inspectionResults[INSPECTION_ITEMS[i].key] = result;
    if (result === "異常" || result === "その他・手動で入れる") {
      renderInspectionDetail();
    } else {
      state.inspectionDetails[INSPECTION_ITEMS[i].key] = "";
      nextInspection();
    }
  })));
  root.append(choices);
  const detail = el("div", { id:"inspectionDetail", class:"quick-detail", hidden:true });
  root.append(detail);
  const previous = button("訂正／変更", "quick-link-button", () => { state.inspectionStep = Math.max(0, i-1); render(); });
  root.append(previous);
  setScreen(root);
}
function renderInspectionDetail() {
  const i = state.inspectionStep, key = INSPECTION_ITEMS[i].key;
  const detail = $("inspectionDetail");
  if (!detail) return;
  detail.hidden = false;
  detail.replaceChildren();
  const input = el("textarea", { maxlength:"1000", placeholder:"" });
  input.value = state.inspectionDetails[key] || "";
  detail.append(input);
  detail.append(button("次へ", "primary quick-secondary-button", async () => {
    if (!input.value.trim()) {
      showWarning("内容を入力してから「次へ」を押してください。");
      return;
    }
    state.inspectionDetails[key] = input.value.trim();
    await nextInspection();
  }));
}
async function nextInspection() {
  if (state.inspectionStep < 8) state.inspectionStep++;
  else {
    await saveInspection();
    return;
  }
  await saveState(state);
  render();
}
async function saveInspection() {
  const a = selectedAircraft(), p = selectedPilot();
  const missing = [];
  if (!a) missing.push("機体");
  if (!p) missing.push("操縦者");
  if (!String(state.location || "").trim()) missing.push("場所");
  if (missing.length) {
    showWarning("点検を保存できません。" + missing.join("・") + "を入力してください。");
    return;
  }
  const results = {};
  INSPECTION_ITEMS.forEach(item => {
    results[item.key] = { result:state.inspectionResults[item.key], remark:state.inspectionDetails[item.key] || "" };
  });
  const now = nowISO();
  const tx = db.transaction(["inspections","flightRecords","aircraft","pilots"], "readwrite");
  const records = await requestResult(tx.objectStore("flightRecords").index("aircraftId").getAll(IDBKeyRange.only(a.id)));
  const aircraftRecord = await requestResult(tx.objectStore("aircraft").get(a.id));
  const pilotRecord = await requestResult(tx.objectStore("pilots").get(p.id));
  if (!aircraftRecord || !pilotRecord) {
    tx.abort();
    showWarning("点検を保存できません。機体または操縦者を確認してください。");
    return;
  }
  const inspection = {
    id:uuid(), aircraftId:a.id,
    totalFlightMinutesAtInspection:calculateAircraftTotalFlightMinutes(aircraftRecord, records),
    date:tokyoDate(now), place:state.location, pilotId:p.id, inspectorName:pilotRecord.name || "",
    results, notes:"", revision:1, createdAt:now, updatedAt:now, quickLog:true
  };
  tx.objectStore("inspections").add(inspection);
  await txDone(tx);
  state.inspectionId = inspection.id;
  state.inspectionAt = now;
  state.phase = "idle";
  state.inspectionStep = 0;
  await saveState(state);
  setStatus("点検完了");
  render();
  const root = $("quickScreen");
  const done = el("div");
  addGuide(done, "点検を記録しました。「離陸画面へ」を押して次に進んでください。");
  done.append(el("div", { class:"quick-summary" }, "点検完了"));
  done.append(button("離陸画面へ", "primary quick-secondary-button", () => render()));
  root.replaceChildren(done, renderEdit());
}
async function requestTakeoff() {
  const missing = missingFlightRequirements();
  if (missing.length) {
    showWarning("離陸できません。" + missing.join("・") + "を入力／選択してください。");
    return;
  }
  if (!state.inspectionId) {
    const root = el("div");
    addGuide(root, "飛行前点検を記録してから離陸できます。未記録のまま進む場合は、下の選択肢から進めてください。");
    root.append(el("div", { class:"quick-summary" }, "点検が未記録です"));
    root.append(button("点検する", "primary quick-secondary-button", () => beginInspection()));
    root.append(button("未記録のまま離陸", "subtle quick-secondary-button", () => takeoff()));
    setScreen(root);
    return;
  }
  await takeoff();
}
async function takeoff() {
  if (actionBusy) return;
  actionBusy = true;
  try {
    const a = selectedAircraft(), p = selectedPilot();
    if (!a || !p) {
      showWarning("離陸できません。機体と操縦者を選んでください。");
      return;
    }
    const now = nowISO(), id = uuid();
    const record = {
      id, aircraftId:a.id, pilotId:p.id, purpose:state.purpose, route:"", waypoints:"",
      prohibitedAirspace:"", flightMethod:"", takeoffLocation:state.location, landingLocation:state.location,
      takeoffAt:now, landingAt:"", safetyIssue:"", safetyDetails:"", aircraftCondition:"", specialNotes:"",
      flightMinutes:null, manuallyAdjusted:false, aircraftSnapshot:null, pilotSnapshot:null,
      status:"飛行中", revision:1, createdAt:now, updatedAt:now, completedAt:"", cancelledAt:"", cancelReason:"",
      quickLog:true, preflightInspectionId:state.inspectionId || ""
    };
    const tx = db.transaction(["flightRecords","aircraft","pilots","appSettings"], "readwrite");
    const [ar,pr] = await Promise.all([
      requestResult(tx.objectStore("aircraft").get(a.id)),
      requestResult(tx.objectStore("pilots").get(p.id))
    ]);
    if (!ar || ar.status !== "使用中" || !pr || pr.status !== "使用中") {
      tx.abort();
      showWarning("離陸できません。機体と操縦者が使用中か確認してください。");
      return;
    }
    record.aircraftSnapshot = { name:ar.name || "", registrationMark:ar.registrationMark || "", aircraftType:ar.aircraftType || "", model:ar.model || "", typeCertificationNumber:ar.typeCertificationNumber || "", hasAircraftCertification:Boolean(ar.hasAircraftCertification), aircraftCertificationClass:ar.aircraftCertificationClass || "", aircraftCertificationNumber:ar.aircraftCertificationNumber || "", manufacturer:ar.manufacturer || "", serialNumber:ar.serialNumber || "" };
    record.pilotSnapshot = { name:pr.name || "", hasLicense:Boolean(pr.hasLicense), licenseType:pr.licenseType || "", licenseNumber:pr.licenseNumber || "" };
    tx.objectStore("flightRecords").add(record);
    state.phase = "flying"; state.currentFlightId = id; state.takeoffAt = now;
    state.lastPreset = { aircraftId:a.id, pilotId:p.id, location:state.location, purpose:state.purpose };
    state.undo = { kind:"takeoff", recordId:id, updatedAt:now };
    tx.objectStore("appSettings").put({ id:"quickLogState", value:state });
    await txDone(tx);
    setStatus("");
  } finally { actionBusy = false; render(); }
}
function renderFlying() {
  const root = el("div");
  addGuide(root, "飛行中です。着陸したら「着陸」を押してください。記録内容を直す場合は「訂正／変更」を押します。");
  root.append(el("div", { class:"quick-time-meta" }, `離陸時刻　${timeInputValue(state.takeoffAt).replace("T"," ")}`));
  root.append(el("div", { id:"quickElapsed", class:"quick-elapsed" }, elapsedText()));
  root.append(button("着陸", "primary quick-main-button", () => land()));
  root.append(button("訂正／変更", "quick-link-button", () => renderCorrection()));
  setScreen(root);
  if (timerId) clearInterval(timerId);
  timerId = setInterval(() => { const n=$("quickElapsed"); if(n) n.textContent=elapsedText(); },1000);
}
function elapsedText() {
  const sec = Math.max(0, Math.floor((Date.now()-new Date(state.takeoffAt).getTime())/1000));
  const h=String(Math.floor(sec/3600)).padStart(2,"0"), m=String(Math.floor(sec%3600/60)).padStart(2,"0"), s=String(sec%60).padStart(2,"0");
  return `${h}:${m}:${s}`;
}
function renderCorrection() {
  const root=el("div");
  addGuide(root, "離陸時刻を確認・修正し、「保存」を押してください。");
  const label=el("label",{},"離陸時刻");
  const input=el("input",{type:"datetime-local",value:timeInputValue(state.takeoffAt)});
  label.append(input); root.append(label);
  root.append(button("保存", "primary quick-secondary-button", async()=>{
    const newAt=new Date(input.value).toISOString();
    await correctFlight({takeoffAt:newAt});
  }));
  root.append(button("取り消す", "quick-link-button", ()=>undo()));
  setScreen(root);
}
async function correctFlight(changes, reason="訂正／変更") {
  const tx=db.transaction(["flightRecords","editHistories"],"readwrite");
  const store=tx.objectStore("flightRecords"), current=await requestResult(store.get(state.currentFlightId));
  if(!current || current.status!=="飛行中"){tx.abort();return;}
  const updated={...current,...changes,updatedAt:nowISO(),revision:(current.revision||1)+1};
  store.put(updated);
  tx.objectStore("editHistories").add({id:uuid(),recordType:"flightRecord",recordId:current.id,previousRevision:current.revision||1,beforeData:current,afterData:updated,editedAt:nowISO(),editReason:reason});
  await txDone(tx);
  state.takeoffAt=updated.takeoffAt; await saveState(state); render();
}
async function land() {
  if(actionBusy) return;
  actionBusy=true;
  try {
    const now=nowISO(), tx=db.transaction(["flightRecords","aircraft"],"readwrite");
    const store=tx.objectStore("flightRecords"), current=await requestResult(store.get(state.currentFlightId));
    if(!current || current.status!=="飛行中"){tx.abort();return;}
    const minutes=getMaximumAllowedFlightMinutes(current.takeoffAt,now);
    if(minutes===null){tx.abort();return;}
    const updated={...current,landingAt:now,landingLocation:current.takeoffLocation,flightMinutes:minutes,status:"完了",completedAt:now,updatedAt:now,revision:(current.revision||1)+1};
    store.put(updated);
    const ar=await requestResult(tx.objectStore("aircraft").get(current.aircraftId));
    if(ar){
      const all=await requestResult(store.index("aircraftId").getAll(IDBKeyRange.only(ar.id)));
      const totals=computeSavedTotals(ar,all.map(r=>r.id===updated.id?updated:r));
      for(const r of all){ if(totals.has(r.id)){const v=totals.get(r.id); if(r.id===updated.id) updated.totalFlightMinutesAtCompletion=v; else if(r.totalFlightMinutesAtCompletion!==v) store.put({...r,totalFlightMinutesAtCompletion:v});}}
      store.put(updated);
    }
    state.phase="landed"; state.landedAt=now; state.undo={kind:"landing",recordId:current.id,updatedAt:updated.updatedAt,before:current};
    await txDone(tx);
    await saveState(state);
  } finally {actionBusy=false;render();}
}
function renderLanded() {
  const root=el("div");
  addGuide(root, "着陸を記録しました。続けて飛ぶ場合は「離陸（続ける）」、今日の記録を終える場合は「完了」を押してください。");
  root.append(el("div",{class:"quick-summary"},"今回の飛行時間　保存済み"));
  root.append(button("離陸（続ける）","primary quick-main-button",async()=>{
    state.phase="idle"; state.currentFlightId=""; state.takeoffAt=""; state.undo=null;
    state.inspectionId=""; state.inspectionAt="";
    await saveState(state); render();
  }));
  root.append(button("完了","quick-secondary-button",()=>{state.phase="completion";saveState(state).then(render);}));
  root.append(button("異常があった","quick-link-button",()=>renderAbnormal()));
  root.append(button("訂正／変更","quick-link-button",()=>renderLandedCorrection()));
  setScreen(root);
}
function renderAbnormal() {
  const root=el("div"), area=el("textarea",{maxlength:"3000"});
  addGuide(root, "飛行中に気づいた異常の内容を入力して保存してください。");
  root.append(area);
  root.append(button("保存","primary quick-secondary-button",async()=>{
    if(!area.value.trim()) {
      showWarning("異常の内容を入力してください。");
      return;
    }
    const tx=db.transaction(["flightRecords","editHistories"],"readwrite");
    const store=tx.objectStore("flightRecords"), current=await requestResult(store.get(state.currentFlightId));
    if(!current){tx.abort();return;}
    const now=nowISO();
    const updated={...current,flightAbnormal:true,flightAbnormalDetails:area.value.trim(),updatedAt:now,revision:(current.revision||1)+1};
    store.put(updated);
    const historyTx = tx.objectStore("editHistories");
    historyTx.add({id:uuid(),recordType:"flightRecord",recordId:current.id,previousRevision:current.revision||1,beforeData:current,editedAt:now,editReason:"異常があった"});
    await txDone(tx); render();
  }));
  setScreen(root);
}
function renderLandedCorrection() {
  const root=el("div");
  addGuide(root, "離陸時刻を確認・修正し、「保存」を押してください。");
  const takeoff=el("label",{},"離陸時刻"); const ti=el("input",{type:"datetime-local",value:timeInputValue(state.takeoffAt)}); takeoff.append(ti);
  root.append(takeoff);
  root.append(button("保存","primary quick-secondary-button",async()=>{
    const tx=db.transaction(["flightRecords","editHistories"],"readwrite"), store=tx.objectStore("flightRecords");
    const current=await requestResult(store.get(state.currentFlightId)); if(!current){tx.abort();return;}
    const newAt=new Date(ti.value).toISOString(), updated={...current,takeoffAt:newAt,flightMinutes:getMaximumAllowedFlightMinutes(newAt,current.landingAt),updatedAt:nowISO(),revision:(current.revision||1)+1};
    store.put(updated); tx.objectStore("editHistories").add({id:uuid(),recordType:"flightRecord",recordId:current.id,previousRevision:current.revision||1,beforeData:current,afterData:updated,editedAt:nowISO(),editReason:"訂正／変更"});
    await txDone(tx); state.takeoffAt=newAt; await saveState(state); render();
  }));
  setScreen(root);
}
function renderCompletion() {
  const root=el("div");
  addGuide(root, "本日の飛行を終える前に、安全に影響した事項があったか選んでください。");
  root.append(el("div",{class:"quick-question"},"安全に影響した事項はありましたか"));
  root.append(button("いいえ","primary quick-secondary-button",()=>finishSafety(false)));
  root.append(button("はい","subtle quick-secondary-button",()=>renderSafetyDetails()));
  setScreen(root);
}
function renderSafetyDetails() {
  const root=el("div"), content=el("textarea",{maxlength:"3000"}), response=el("textarea",{maxlength:"3000"});
  addGuide(root, "安全に影響した事項の内容と対応を入力して保存してください。");
  root.append(el("label",{},"内容"),content,el("label",{},"対応"),response);
  root.append(button("保存して完了","primary quick-secondary-button",()=>{
    if(!content.value.trim()||!response.value.trim()) {
      showWarning("内容と対応の両方を入力してください。");
      return;
    }
    finishSafety(true,content.value.trim(),response.value.trim());
  }));
  setScreen(root);
}
async function finishSafety(hasIssue,content="",response="") {
  const tx=db.transaction(["appSettings","flightRecords"],"readwrite");
  const store=tx.objectStore("flightRecords");
  const records=await requestResult(store.getAll());
  const today=tokyoDate();
  const ids=records.filter(r=>r.quickLog && tokyoDate(r.takeoffAt)===today && r.status==="完了").map(r=>r.id);
  const safetyId = "quickLogSafety:" + today;
  const safetyStore = tx.objectStore("appSettings");
  const existingSafety = await requestResult(safetyStore.get(safetyId));
  const appendText = (previous, next) => [previous, next].filter(value => typeof value === "string" && value.trim()).join("\n");
  const safety={
    id:safetyId,
    date:today,
    hasIssue:Boolean(existingSafety?.hasIssue || hasIssue),
    content:hasIssue ? appendText(existingSafety?.content || "", content) : (existingSafety?.content || ""),
    response:hasIssue ? appendText(existingSafety?.response || "", response) : (existingSafety?.response || ""),
    flightRecordIds:[...new Set([...(existingSafety?.flightRecordIds || []), ...ids])],
    completedAt:nowISO()
  };
  safetyStore.put(safety);
  await txDone(tx);
  const minutes=records.filter(r=>r.quickLog && tokyoDate(r.takeoffAt)===today && r.status==="完了").reduce((sum,r)=>sum+(Number(r.flightMinutes)||0),0);
  state.phase="idle"; state.currentFlightId=""; state.takeoffAt=""; state.undo=null;
  await saveState(state);
  await refreshQuickSafetyBanner();
  const root=el("div");
  addGuide(root, "記録を保存しました。続けて飛ぶ場合は、画面上の項目を確認してから操作してください。");
  root.append(el("div",{class:"quick-summary"},"保存完了"));
  root.append(el("div",{class:"quick-summary"},`本日の合計時間　${Math.floor(minutes/60)}時間${minutes%60}分`));
  setScreen(root);
}
async function undo() {
  if (!state.undo) {
    showWarning("取り消せる操作がありません。");
    return;
  }
  if (actionBusy) {
    showWarning("処理中です。完了してから取り消してください。");
    return;
  }
  const action=state.undo, tx=db.transaction(["flightRecords","editHistories","aircraft"],"readwrite"), store=tx.objectStore("flightRecords");
  const current=await requestResult(store.get(action.recordId));
  if(!current || current.updatedAt!==action.updatedAt){tx.abort();return;}
  if(action.kind==="takeoff"){
    const now=nowISO();
    const cancelled={...current,status:"完了",cancelledAt:now,cancelReason:"誤操作として取消",completedAt:now,updatedAt:now,revision:(current.revision||1)+1};
    store.put(cancelled);
    tx.objectStore("editHistories").add({id:uuid(),recordType:"flightRecord",recordId:current.id,previousRevision:current.revision||1,beforeData:current,editedAt:now,editReason:"誤操作として取消"});
    state.phase="idle";state.currentFlightId="";state.takeoffAt="";
  } else if(action.kind==="landing"){
    const restored={...action.before,updatedAt:nowISO(),revision:(current.revision||1)+1};
    store.put(restored);
    const aircraftRecord=await requestResult(tx.objectStore("aircraft").get(restored.aircraftId));
    if(aircraftRecord){
      const records=await requestResult(store.index("aircraftId").getAll(IDBKeyRange.only(restored.aircraftId)));
      const totals=computeSavedTotals(aircraftRecord,records.map(r=>r.id===restored.id?restored:r));
      for(const record of records){
        if(totals.has(record.id)){
          const total=totals.get(record.id);
          if(record.id===restored.id) restored.totalFlightMinutesAtCompletion=total;
          else if(record.totalFlightMinutesAtCompletion!==total) store.put({...record,totalFlightMinutesAtCompletion:total});
        }
      }
    }
    state.phase="flying";state.takeoffAt=restored.takeoffAt;
  }
  await txDone(tx);state.undo=null;await saveState(state);render();
}
function render() {
  if(timerId){clearInterval(timerId);timerId=null;}
  $("quickUndoWrap").hidden=!state.undo;
  if(state.undo) $("quickUndo").onclick=undo;
  renderIdentity();
  if(state.phase==="preflight") renderInspection();
  else if(state.phase==="flying") renderFlying();
  else if(state.phase==="landed") renderLanded();
  else if(state.phase==="completion") renderCompletion();
  else renderIdle();
}
async function initialize() {
  db=await openStep2Database();
  await getMasters();
  state=await getSetting() || {phase:"idle",aircraftId:aircraft.find(a => paidLicense || a.id === firstAircraftId)?.id||"",pilotId:pilots[0]?.id||"",location:"",purpose:"",inspectionId:"",inspectionAt:"",lastPreset:null,undo:null};
  if(!state.phase) state.phase="idle";
  if (!state.currentFlightId && !paidLicense && state.aircraftId !== firstAircraftId) {
    state.aircraftId = aircraft.some(a => a.id === firstAircraftId) ? firstAircraftId : "";
    await saveState(state);
  }
  if(state.currentFlightId){
    const tx=db.transaction(["flightRecords"],"readonly");
    const current=await requestResult(tx.objectStore("flightRecords").get(state.currentFlightId));
    await txDone(tx);
    if(!current){
      state.phase="idle";state.currentFlightId="";state.takeoffAt="";state.undo=null;
      await saveState(state);
    } else if(current.status==="完了" && !current.cancelledAt){
      state.phase="landed";state.takeoffAt=current.takeoffAt;state.landedAt=current.landingAt;
      await saveState(state);
    } else if(current.status==="飛行中"){
      state.phase="flying";state.takeoffAt=current.takeoffAt;
      await saveState(state);
    }
  }
  render();
}
initialize().catch(()=>setStatus(""));
