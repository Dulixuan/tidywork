/**
 * M10 笔记 PDF 导出前端隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建会、不删信、不写业务库。覆盖：
 *  - 差异清单：M10-D1 authorized/area note-pdf-file；M01..M09 既有计数保留；默认 off
 *  - off：不渲染「下载 PDF」入口；不发 /pdf 请求；M05-D1 打印入口同样不出现
 *  - on：出现「下载 PDF」按钮，且 M05-D1「导出 PDF」打印入口保留；选中笔记后点击走 GET /notes/<id>/pdf
 *  - 后端 422/404 错误：回显错误提示，不产生写请求
 *  - 静态口径：前端登记 /pdf 路径；三直写 add 仍停用；未新增 scan/rsvp 请求口径
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const pluginDir = path.join(__dirname, "..", "dsh-plugin", "plugin");
const clientCode = fs.readFileSync(path.join(pluginDir, "lib", "client.js"), "utf8");
const indexCode = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");

function makeReact() {
  let states = [];
  let idx = 0;
  let eidx = 0;
  const effectSeen = [];
  const react = {
    _states: () => states,
    _init() { states = []; idx = 0; eidx = 0; effectSeen.length = 0; },
    _reset() { idx = 0; },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => { const k = eidx++; if (effectSeen[k]) return; effectSeen[k] = true; if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn()
  };
  return react;
}

function makeDoc() {
  const el = () => ({
    style: {}, dataset: {}, textContent: "", innerHTML: "", children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, removeEventListener() {},
    appendChild(c) { this.children.push(c); }, cloneNode() { return el(); },
    querySelectorAll() { return []; }, querySelector() { return null; },
    createTextNode: (t) => ({ text: t })
  });
  const toastEl = el();
  return {
    _toast: toastEl,
    getElementById(id) { return id === "tw-toast" ? toastEl : el(); },
    createElement() { return el(); },
    createTextNode(t) { return { text: t }; },
    body: { appendChild(c) { toastEl.children.push(c); }, addEventListener() {}, removeEventListener() {}, children: [] },
    head: { appendChild() {}, addEventListener() {}, children: [] },
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
}

function loadClient(flagValue, dataset) {
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const scripts = [];

  const resolveData = (p) => {
    if (!dataset) return [];
    if (p.indexOf("/notes/") !== -1) {
      const id = p.split("/")[3].split("?")[0];
      return (dataset.notes || []).find((n) => n.id === id) || null;
    }
    if (p.indexOf("/notes") !== -1) return dataset.notes || [];
    if (p.indexOf("/meetings") !== -1) return dataset.meetings || [];
    if (p.indexOf("/todos") !== -1) return dataset.todos || [];
    return [];
  };

  const sandbox = {
    console,
    confirm: () => true,
    prompt: () => null,
    setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: (path, opts) => {
      const call = { path, method: (opts && opts.method) || "GET", body: null };
      if (opts && opts.body) { try { call.body = JSON.parse(opts.body); } catch (e) { call.body = opts.body; } }
      fetchCalls.push(call);
      if (path.indexOf("/pdf") !== -1) {
        if (dataset && dataset.pdfFail) {
          return Promise.resolve({
            ok: false, status: dataset.pdfFail.status || 422,
            json: async () => ({ ok: false, error: dataset.pdfFail.error || "导出 PDF 失败" })
          });
        }
        return Promise.resolve({ ok: true, status: 200, blob: async () => ({ size: 1234 }) });
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: resolveData(path) }) });
    },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    FileReader: class { readAsDataURL() {} },
    Blob: class { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: () => "blob:mock", revokeObjectURL() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    open: () => ({ document: { write() {}, close() {} }, focus() {}, print() {} }),
    localStorage: {
      getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
      setItem: (k, v) => localStorageMap.set(k, String(v)),
      removeItem: (k) => localStorageMap.delete(k)
    },
    document: makeDoc(),
    window: { innerWidth: 1200, addEventListener() {}, removeEventListener() {} },
    globalThis: {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
  vm.createContext(sandbox);
  if (flagValue !== undefined) localStorageMap.set("tidywork.uiDiff", flagValue);
  vm.runInContext(clientCode, sandbox, { filename: "client.js" });
  const requireStub = (name) => { if (name === "react") return react; throw new Error("unknown require " + name); };
  const ret = sandbox.__factory(requireStub);
  return { sandbox, exports: ret, fetchCalls, react, localStorageMap, scripts };
}

function makeCtx() {
  const registrations = [];
  const slots = {
    inject(name, reg) { if (typeof reg === "function") reg(); },
    register(meta, comp) { registrations.push({ meta, comp }); }
  };
  return {
    slots, registrations,
    locale: { register() {}, bind: () => (k) => k },
    layout: { selectPanel(id) { this._panel = id; }, panelInfo: { getSnapshot: () => ({}), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create: async () => ({ workspaceId: "ws-new", sessionIds: [] }) },
    uiWorkspace: { connectWorkspace: async () => "sid-1", openSession() {} },
    sessions: null,
    effect(fn) { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } }
  };
}

function resolve(node) {
  if (node == null) return null;
  if (Array.isArray(node)) return node.map(resolve).filter((x) => x != null);
  if (typeof node === "object") {
    if (typeof node.type === "function") return resolve(node.type(node.props));
    node.children = resolve(node.children);
    return node;
  }
  return node;
}
function walk(node, out) {
  if (node == null) return;
  if (Array.isArray(node)) { node.forEach((n) => walk(n, out)); return; }
  if (typeof node === "object") { out.push(node); if (node.children) walk(node.children, out); }
}
function collectTexts(v, out) {
  if (v == null) return out;
  if (Array.isArray(v)) { v.forEach((x) => collectTexts(x, out)); return out; }
  if (typeof v === "object") return collectTexts(v.children, out);
  out.push(String(v));
  return out;
}
function texts(nodes) { const out = []; nodes.forEach((n) => collectTexts(n.props && n.props.children, out)); return out; }
function findByLabel(nodes, label) {
  return nodes.find((n) => n.props && typeof n.props.onClick === "function" && collectTexts(n.props.children, []).join("").indexOf(label) !== -1);
}
async function flush() { return new Promise((r) => setImmediate(r)); }

function DATA() {
  return {
    notes: [{ id: "n-m10", title: "季度总结", tags: [], format: "markdown", pinned: false, rev: 1, preview: "正文", content: "正文内容", versions: [] }],
    meetings: [], todos: []
  };
}

async function renderNotes(flag, dataset) {
  const ctx = makeCtx();
  const r = loadClient(flag, dataset);
  r.exports.apply(ctx);
  const reg = ctx.registrations.find((x) => x.meta && x.meta.key === "tidywork-notes");
  assert.ok(reg, "笔记面板必须注册");
  const props = reg.meta.inject();
  r.react._init();
  reg.comp(props);
  await flush();
  r.react._reset();
  const tree = resolve(reg.comp(props));
  const nodes = [];
  walk(tree, nodes);
  return Object.assign({ ctx, nodes, texts: texts(nodes), fetchCalls: r.fetchCalls, reg, props, react: r.react }, r);
}

async function main() {
  // 1) 差异清单：M10-D1 登记；M01..M09 计数保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m10 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M10-"));
    assert.strictEqual(m10.length, 1, "M10 应登记 1 条差异");
    assert.strictEqual(m10[0].id, "M10-D1");
    assert.strictEqual(m10[0].status, "authorized");
    assert.strictEqual(m10[0].area, "note-pdf-file");
    assert.ok(m10[0].name && m10[0].note);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M05-")).length, 2);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M06-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M07-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M08-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M09-")).length, 1);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) off：无下载/打印 PDF 入口；不发 /pdf 请求
  {
    const off = await renderNotes("off", DATA());
    assert.ok(!findByLabel(off.nodes, "下载 PDF"), "off 不渲染「下载 PDF」入口");
    assert.ok(!findByLabel(off.nodes, "导出 PDF"), "off 不渲染 M05 打印入口");
    assert.ok(!off.fetchCalls.some((c) => c.path.indexOf("/pdf") !== -1), "off 不发 /pdf 请求");
  }

  // 3) on：「下载 PDF」与 M05「导出 PDF」并存；点击走 GET /notes/<id>/pdf
  {
    const on = await renderNotes("on", DATA());
    const dl = findByLabel(on.nodes, "下载 PDF");
    assert.ok(dl, "on 出现「下载 PDF」按钮");
    assert.ok(findByLabel(on.nodes, "导出 PDF"), "on 保留 M05-D1 打印入口");
    dl.props.onClick();
    await flush();
    const pdfCall = on.fetchCalls.find((c) => c.method === "GET" && c.path.indexOf("/pdf") !== -1);
    assert.ok(pdfCall, "下载点击发 GET /notes/<id>/pdf");
    assert.ok(pdfCall.path.indexOf("/notes/n-m10/pdf") !== -1, "请求路径带笔记 id");
    assert.strictEqual(pdfCall.method, "GET", "PDF 导出为只读 GET");
    assert.ok(!on.fetchCalls.some((c) => c.method === "POST" || c.method === "PUT" || c.method === "DELETE"), "下载不产生写请求");
  }

  // 4) 后端错误态：422 回显错误提示；不写库
  {
    const dataset = DATA();
    dataset.pdfFail = { status: 422, error: "笔记内容为空，无法导出 PDF" };
    const err = await renderNotes("on", dataset);
    const dl = findByLabel(err.nodes, "下载 PDF");
    dl.props.onClick();
    await flush();
    const toastText = err.sandbox.document._toast.children.map((c) => c.text || "").join("");
    assert.ok(toastText.indexOf("笔记内容为空") !== -1, "422 回显后端错误提示");
    assert.ok(!err.fetchCalls.some((c) => c.method !== "GET"), "错误态仍不产生写请求");
  }

  // 5) 静态口径：前端登记 /pdf 路径；M05 打印函数保留；三直写 add 停用；未新增 scan/rsvp
  {
    assert.ok(clientCode.indexOf("/tidywork-api/notes/") !== -1, "前端登记笔记基础路径");
    assert.ok(clientCode.indexOf("/pdf") !== -1, "前端登记 /pdf 路径");
    assert.ok(clientCode.indexOf("printNotePdf") !== -1, "M05-D1 打印函数保留");
    assert.ok(!/tidywork-api\/scan/.test(indexCode), "后端未新增独立 scan 路由");
    assert.ok(!/tidywork-api\/rsvp/.test(indexCode), "后端未新增独立 rsvp 路由");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }
}

main().then(() => {
  console.log("M10 笔记 PDF 导出前端隔离专项：全部通过");
}).catch((e) => {
  console.error("M10 前端专项失败：", e && e.message ? e.message : e);
  console.error(e && e.stack ? e.stack : "");
  process.exit(1);
});
