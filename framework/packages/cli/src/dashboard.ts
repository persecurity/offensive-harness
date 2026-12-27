export const dashboard = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HYDRA · Local review</title>
<link rel="stylesheet" href="/style.css">
<header><div class="brand">HYDRA <span>/</span> Local review</div><div id="sync" role="status">Connecting…</div></header>
<main>
<section class="top"><div><p>Browser control · All local runs</p><h1 id="marker">Checking contexts</h1></div>
<button id="stop">Stop all browsers</button></section>
<div class="panel"><div class="bar"><h2>Browser contexts</h2><strong id="queue"></strong></div>
<div class="scroll"><table><thead><tr><th>Context</th><th>Run / attempt</th><th>State</th><th>Action</th><th>Approval</th><th>Budget</th></tr></thead><tbody id="rows"></tbody></table></div></div>
<section class="top"><div><p>Review snapshot</p><h2 id="run">Loading report</h2></div>
<div class="exports"><button data-format="md">Markdown</button><button data-format="html">HTML</button><button data-format="json">JSON</button></div></section>
<div id="summary" class="panel"></div>
<div id="leaves"></div>
<footer>Evidence references use the saved revision. Restart the monitor with a new snapshot to include later decisions.</footer>
</main><script src="/app.js"></script></html>`;

export const style = `
*{box-sizing:border-box}body{margin:0;background:#f3f5f8;color:#18273e;font:15px/1.5 system-ui,sans-serif}
header,.bar,.top,summary{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
header{background:#11233a;color:white;padding:18px max(5%,(100vw - 1100px)/2)}.brand{font-weight:700;letter-spacing:.04em}.brand span{color:#4acebc;margin:0 12px}
#sync{font-size:13px;color:#b8d7e3}main{width:90%;max-width:1100px;margin:32px auto}
h1,h2,p{margin:0}h1{font-size:30px}h2{font-size:20px}p,th{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#506480;font-weight:650}
.panel,details{background:white;border:1px solid #dfe5ec;border-radius:12px;margin:14px 0;padding:20px;overflow-wrap:anywhere}
.top{margin-top:32px}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;margin-top:12px}
td,th{padding:12px;border-top:1px solid #e8ecf1;white-space:nowrap}td:first-child,pre{font:13px/1.6 ui-monospace,monospace}
dl{display:grid;grid-template-columns: minmax(100px,25%) 1fr;gap:10px}dt{color:#53677b}dd{margin:0}pre{white-space:pre-wrap;overflow-wrap:anywhere}button{background:white;font:inherit;font-weight:600;color:#25445b;cursor:pointer;border:1px solid #ccd5de;border-radius:8px;padding:9px 14px}
button:hover{background:#e0eaf0}button:disabled{opacity:.55;cursor:default}#stop{background:#b6293c;color:white;border:0;padding:13px 20px}
summary{cursor:pointer;font-weight:600}strong,.current{color:#067466}.stale,.unknown,.failed{color:#ad370f}
.exports{display:flex;gap:6px;flex-wrap:wrap}footer{color:#58697b;margin-top:26px}
`;

export const app = String.raw`
const byId=id=>document.getElementById(id);
const token=location.hash.slice(1);
history.replaceState(null,"","/");
async function api(path,method="GET",timeout=10000){
 const res=await fetch(path,{method,headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(timeout)});
 if(!res.ok)throw Error("Unavailable");
 return res;
}
function el(name,text){const node=document.createElement(name);node.textContent=text;return node;}
let shown="";
function display(view){
 const {status,changed,report}=view;
 byId("run").textContent=report.runId+" · Revision "+report.revision;
 const label=el("strong",status.toUpperCase());label.className=status;
 byId("summary").replaceChildren(label,"  ·  "+report.leaves.length+" leaves  ·  "+report.usage.calls+" model calls  ·  "+(report.usage.costUsd===null?"Unknown cost":"$"+report.usage.costUsd)+"  ·  Changed leaves: "+(changed.join(", ")||"none"));
 const key=JSON.stringify(view.decisionStates);
 if(shown===key)return;
 shown=key;
 const open=new Set([...document.querySelectorAll("details[open]")].map(d=>d.dataset.id));
 byId("leaves").replaceChildren();
 for(const leaf of report.leaves){
  const block=el("details","");
  block.dataset.id=leaf.nodeId;block.open=open.has(leaf.nodeId);
  const head=el("summary",leaf.nodeId+" · "+leaf.requirement);
  head.append(el("strong",leaf.status+" / "+leaf.quality.integrity));
  block.append(head);
  for(const entry of view.decisionStates.filter(s=>s.nodeId===leaf.nodeId)){
   const label=el("div","Decision "+entry.decisionId+" · now "+entry.state);label.className=entry.state;block.append(label);
  }
  const info=el("dl","");
  const add=(name,value)=>info.append(el("dt",name),el("dd",value??"—"));
  add("Target / scenario",(leaf.targetId||"—")+" / "+(leaf.scenarioId||"—"));
  add("Attempt",leaf.attemptId||leaf.reservedAttemptId);
  add("Evidence version",leaf.evidenceVersion);
  add("Verification",leaf.quality.verification);
  add("Limitations",leaf.quality.limitations.join(" · ")||"None recorded");
  add("Counterevidence",leaf.quality.counterevidence.join(", ")||"None recorded");
  for(const d of leaf.decisions)add("Review · "+d.revision,d.outcome+" · "+d.ts+" · "+(d.attemptId||"—")+" / v"+(d.evidenceVersion||"—"));
  for(const h of leaf.history)add(h.attemptId+" / v"+h.evidenceVersion,h.evidenceIds.join(", "));
  for(const e of leaf.evidence)add(e.pointer,e.id+" · "+e.traceDigest);
  block.append(info);
  byId("leaves").append(block);
 }
}
async function contexts(){
 try{
  const {stopped,contexts}=await (await api("/contexts")).json();
  byId("marker").textContent=stopped?"Stop requested":"Browser starts allowed";
  byId("stop").disabled=stopped;
  byId("queue").textContent=contexts.filter(c=>c.approvalPending).length+" pending approvals";
  const rows=contexts.map(c=>{
   const row=el("tr","");
   const budget=c.budget;
   for(const v of [c.id,(c.runId||"—")+" / "+(c.attemptId||"—"),c.state,c.action||"—",c.approvalPending?"Pending":"—",budget?budget.attemptsPerModel+" attempts/model · "+(budget.costUsd==null?"no cost cap":"$"+budget.costUsd)+" · "+(budget.wallClockMin==null?"no time cap":budget.wallClockMin+" min"):"—"]){
    row.append(el("td",v));
   }
   return row;
  });
  if(!rows.length){const row=el("tr","");const cell=el("td","No registered contexts");cell.colSpan=6;row.append(cell);rows.push(row);}
  byId("rows").replaceChildren(...rows);
  byId("sync").textContent="Updated "+new Date().toLocaleTimeString();
 }catch{byId("sync").textContent="Disconnected · status unknown";byId("marker").textContent="Status unknown";byId("rows").replaceChildren();byId("queue").textContent="";}
}
byId("stop").onclick=async()=>{
 try{await api("/stop","POST");await contexts();}catch{byId("sync").textContent="Stop not confirmed";}
};
for(const button of document.querySelectorAll("[data-format]"))button.onclick=async()=>{
 try{
  const format=button.dataset.format;
  const url=URL.createObjectURL(await (await api("/export/"+format,"GET",120000)).blob());
  const a=el("a","");a.href=url;a.download="review."+format;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
 }catch{byId("summary").textContent="Export failed";}
};
async function refresh(){
 try{display(await (await api("/report","GET",120000)).json());}catch{byId("summary").textContent="Report status unknown";}
 setTimeout(refresh,5000);
}
async function poll(){await contexts();setTimeout(poll,1000);}
poll();refresh();
`;
