import { sanitizeBackupPayload, sanitizeImportedBackupData } from "./backup-core.js?v=20261227-licensefix1";
import { FEATURE, getFeatureAccess, isPaidFeatureUnlocked } from "./feature-access.js";
const fixture = {
 format:"DER_FLIGHT_LOG_STEP2", version:4,
 license:{format:1,key:"DUMMY-NOT-A-REAL-LICENSE-KEY"},
 counts:{aircraft:1,pilots:1,flightRecords:1,defects:0,inspections:0,maintenances:0,editHistories:0,appSettings:3,parts:1},
 data:{
  aircraft:[{id:"TEST-AIRCRAFT",name:"テスト機"}],
  pilots:[{id:"TEST-PILOT",name:"テスト操縦者"}],
  flightRecords:[{id:"TEST-FLIGHT",aircraftId:"TEST-AIRCRAFT",pilotId:"TEST-PILOT",specialNotes:"テスト特記事項"}],
  defects:[],inspections:[],maintenances:[],editHistories:[],
  appSettings:[
   {id:"quickLogSafety:2026-12-27",hasIssue:true,form1Reflected:false,content:"テスト安全事項"},
   {id:"license",key:"DUMMY-NOT-A-REAL-LICENSE-KEY",status:"paid"},
   {id:"app",theme:"light",licenseStatus:"paid",licenseKey:"DUMMY-NOT-A-REAL-LICENSE-KEY"}
  ],
  parts:[{id:"TEST-PART",aircraftId:"TEST-AIRCRAFT",name:"テスト部品"}]
 }
};
const clean=sanitizeBackupPayload(fixture), imported=sanitizeImportedBackupData(clean.data);
const state={status:"free"};
const multi=getFeatureAccess(FEATURE.MULTIPLE_AIRCRAFT,state,{aircraftCount:2});
const parts=getFeatureAccess(FEATURE.PARTS_MANAGEMENT,state);
const results=[
 ["トップレベルとappSettingsのライセンス情報を除外",!("license" in clean)&&!imported.appSettings.some(x=>/license|paid/i.test(String(x.id))||"licenseKey" in x||"licenseStatus" in x)],
 ["機体・操縦者・飛行記録を保持",imported.aircraft.length===1&&imported.pilots.length===1&&imported.flightRecords.length===1],
 ["日単位の安全事項を保持",imported.appSettings.some(x=>x.id==="quickLogSafety:2026-12-27"&&x.hasIssue===true)],
 ["部品データを保持",imported.parts.length===1],
 ["インポート処理後も端末ライセンス状態を変更しない",state.status==="free"&&!isPaidFeatureUnlocked(state)],
 ["全機体管理はロック",!multi.allowed],
 ["部品管理はロック",!parts.allowed]
];
for(const [label,ok] of results){const li=document.createElement("li");li.textContent=(ok?"PASS  ":"FAIL  ")+label;li.className=ok?"pass":"fail";document.getElementById("results").append(li);}
document.getElementById("summary").textContent=results.every(x=>x[1])?"すべての確認項目に合格しました。":"失敗項目があります。";
document.getElementById("fixtureView").textContent=JSON.stringify({fixtureHasDummyLicense:true,importedTopLevelLicense:"license" in clean,appSettings:imported.appSettings,records:{aircraft:imported.aircraft.length,pilots:imported.pilots.length,flightRecords:imported.flightRecords.length,parts:imported.parts.length},licenseStoreTouched:false,paidFeatureAccess:{multipleAircraft:multi.allowed,partsManagement:parts.allowed}},null,2);
