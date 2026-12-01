import { readFileSync } from "node:fs";
import vm from "node:vm";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ARCHIVE_JS = join(__dirname, "..", "..", "dsh-plugin", "plugin", "ui", "archive.js");

function makeElement(id) {
  const el = {
    id, className: "", value: "", checked: false, disabled: false, textContent: "",
    dataset: {}, style:{}, children: [], listeners: {},
    classList: { set: new Set(), add(c){this.set.add(c)}, remove(c){this.set.delete(c)}, toggle(c,f){ f?this.set.add(c):this.set.delete(c)} },
    append(...kids) { el.children.push(...kids); },
    replaceChildren(...kids) { el.children = [...kids]; },
    addEventListener(t,fn){(el.listeners[t]||=[]).push(fn);}
  };
  return el;
}
function deferred(){ let res,rej; const p=new Promise((r,j)=>{res=r;rej=j;}); return {promise:p,resolve:res,reject:rej,body:null}; }

const registry = {}; const created = []; const calls = [];
const getEl = (id) => (registry[id] ||= makeElement(id));
const fetch = (path) => { const d=deferred(); const call={path,body:null,resolve(b){d.body=b;d.resolve();},response:{ok:true,json:async()=>d.body}}; calls.push(call); return d.promise.then(()=>call.response); };
const document = { getElementById:getEl, createElement:(t)=>{const e=makeElement(t);created.push(e);return e;}, querySelectorAll:()=>[] };
const sandbox = { console, setTimeout, clearTimeout, JSON, encodeURIComponent, decodeURIComponent, URLSearchParams, document, fetch, Option:class{}, location:{hash:""}, window:{addEventListener(){}} };
sandbox.globalThis=sandbox; vm.createContext(sandbox);
vm.runInContext(readFileSync(ARCHIVE_JS,"utf8"), sandbox, {filename:"archive.js"});
for (const c of calls) { if (c.path.includes("/spaces")) c.resolve({ok:true,spaces:[],stats:{}}); else c.resolve({ok:true,count:0,items:[]}); }
await new Promise(r=>setTimeout(r,0));

const item = { id:"mail-a", subject:"例会纪要示例", from_name:"主持人", date_received:"", spaces:["x"], attachment_count:0, eml_path:"p", body_text:"b" };
sandbox.window.__tidyworkArchiveDetail.openDetail("mail-a").catch(e=>console.log("OPEN ERR:", e && e.message));
await new Promise(r=>setTimeout(r,0));
const call = calls.find(c=>c.path.includes("/item?id=mail-a"));
console.log("item call found:", !!call);
call.resolve({ok:true,item});
await new Promise(r=>setTimeout(r,0));
const api2 = sandbox.window.__tidyworkArchiveDetail;
console.log("expandedId:", api2.expandedId, "cacheSize:", api2.cacheSize);
const detail = registry["detail"];
console.log("after open: detail children:", detail.children.length);
// 切空间
registry["search-space"].value = "客户";
registry["search-space"].listeners.change[0]();
console.log("after change: expandedId:", api2.expandedId, "cache:", api2.cacheSize, "kids:", detail.children.length);
for (const c of detail.children) console.log("  child:", c.className, JSON.stringify(c.textContent));
while (calls.length) calls.shift().resolve({ok:true,count:0,items:[]});
await new Promise(r=>setTimeout(r,0));
console.log("detail children:", detail.children.length);
function dump(n, d=0){ if(!n||typeof n!=="object") return; console.log(" ".repeat(d*2)+`[${n.id||n.className||"?"}] text="${n.textContent}" kids=${(n.children||[]).length} listeners=${Object.keys(n.listeners||{})}`); for(const k of n.children||[]) dump(k,d+1); }
dump(detail);
