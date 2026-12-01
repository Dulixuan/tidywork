/**
 * M08 导入导出前端隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建会、不删信、不写业务库。覆盖：
 *  - 差异清单：M08-D1 authorized；M01 4 / M02 5 / M03 5 / M04 4 / M05 2 / M06 1 / M07 1 保留；默认 off
 *  - off：不注册数据迁移入口；原五入口保留；无任何 /export、/import 请求
 *  - on：注册数据迁移面板；导出按钮 GET /export；选择包先 POST /import/preview（碰撞/无效/附件清单），
 *    确认后才 POST /import；结果报告渲染；导入默认不覆盖口径由后端专项保证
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
  let refs = [];
  let refIdx = 0;
  let idx = 0;
  let eidx = 0;
  const effectSeen = [];
  const react = {
    _states: () => states,
    _init() { states = []; refs = []; refIdx = 0; idx = 0; eidx = 0; effectSeen.length = 0; },
    _reset() { idx = 0; eidx = 0; },
    createElement: (type, props, ...children) => {
      const node = { type, props: Object.assign({ children }, props || {}), children };
      if (props && props.ref && typeof props.ref === "object") props.ref.current = node;
      return node;
    },
    useEffect: (fn) => { const k = eidx++; if (effectSeen[k]) return; effectSeen[k] = true; if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => { const i = refIdx++; if (!(i in refs)) refs[i] = { current: v }; return refs[i]; },
    useMemo: (fn) => fn()
  };
  return react;
}

function makeDoc(scripts) {
  const el = () => ({
    style: {}, dataset: {}, textContent: "", innerHTML: "", children: [],
    listeners: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    removeEventListener() {},
    appendChild(c) { this.children.push(c); }, cloneNode() { return el(); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    createTextNode: (t) => ({ text: t })
  });
  const toastEl = el();
  return {
    _scripts: scripts,
    __toast: toastEl,
    getElementById(id) { return id === "tw-toast" ? toastEl : el(); },
    createElement(tag) {
      const node = el();
      node.tag = tag;
      if (tag === "script" || tag === "link") scripts.push(node);
      return node;
    },
    createTextNode(t) { return { text: t }; },
    body: { appendChild(c) { toastEl.children.push(c); }, addEventListener() {}, removeEventListener() {}, children: [], hasAttribute: () => false },
    head: { appendChild() {}, addEventListener() {}, children: [] },
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
}

function loadClient(flagValue, dataset, confirmResult) {
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const scripts = [];
  const timers = [];

  const resolveData = (p) => {
    if (p.indexOf("/export") !== -1) return dataset.export || { counts: {}, todos: [], meetings: [], notes: [], attachments: [] };
    if (p.indexOf("/import/preview") !== -1) return dataset.preview || { candidates: { todos: 0, meetings: 0, notes: 0 }, collisions: [], invalid: [], attachments: { included: 0, existing: 0, skipped: [] }, checksumOk: true };
    if (p.indexOf("/import") !== -1) return dataset.importResult || { counts: { imported: { todos: 0, meetings: 0, notes: 0 }, skipped: { todos: 0, meetings: 0, notes: 0 } }, collisions: [], invalid: [], attachments: { restored: 0, existing: 0, skipped: [] } };
    if (!dataset) return [];
    if (p.indexOf("/trash") !== -1) return dataset.trash || [];
    if (p.indexOf("/notes/") !== -1) { const id = p.split("/")[3].split("?")[0]; return (dataset.notes || []).find((n) => n.id === id) || null; }
    if (p.indexOf("/notes") !== -1) return dataset.notes || [];
    if (p.indexOf("/meetings") !== -1) return dataset.meetings || [];
    if (p.indexOf("/todos") !== -1) return dataset.todos || [];
    return [];
  };

  const sandbox = {
    console,
    confirm: () => confirmResult !== false,
    prompt: () => null,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: (path, opts) => {
      const call = { path, method: (opts && opts.method) || "GET", body: null };
      if (opts && opts.body) { try { call.body = JSON.parse(opts.body); } catch (e) { call.body = opts.body; } }
      fetchCalls.push(call);
      if (dataset && dataset.fail) return Promise.reject(new Error("网络不可用"));
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: resolveData(path) }) });
    },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    FileReader: class { readAsText() {} },
    Blob: class { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: () => "blob:mock", revokeObjectURL() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    open: () => ({ document: { write() {}, close() {} }, focus() {}, print() {} }),
    localStorage: {
      getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
      setItem: (k, v) => localStorageMap.set(k, String(v)),
      removeItem: (k) => localStorageMap.delete(k)
    },
    document: makeDoc(scripts),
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
    slots,
    registrations,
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
  if (typeof node === "object") {
    out.push(node);
    if (node.children) walk(node.children, out);
  }
}

function collectTexts(v, out) {
  if (v == null) return out;
  if (Array.isArray(v)) { v.forEach((x) => collectTexts(x, out)); return out; }
  if (typeof v === "object") return collectTexts(v.children, out);
  out.push(String(v));
  return out;
}
function texts(nodes) { const out = []; nodes.forEach((n) => collectTexts(n.props && n.props.children, out)); return out; }
function findClickableByText(nodes, label) { return nodes.find((n) => n.props && typeof n.props.onClick === "function" && collectTexts(n.props.children, []).join("").indexOf(label) !== -1); }
function findFileInput(nodes) { return nodes.find((n) => n.props && n.props.type === "file"); }
function rerender(r) {
  r.react._reset();
  const tree = resolve(r.reg.comp(r.props));
  const nodes = [];
  walk(tree, nodes);
  return nodes;
}
async function flush() { return new Promise((r) => setImmediate(r)); }

function registeredIds(ctx) {
  return ctx.registrations.map((x) => x.meta.id || x.meta.key).filter(Boolean);
}

async function renderPanel(flag, dataset, panelKey) {
  const ctx = makeCtx();
  const r = loadClient(flag, dataset, true);
  r.exports.apply(ctx);
  const reg = ctx.registrations.find((x) => x.meta && x.meta.key === panelKey)
    || ctx.registrations.find((x) => x.meta && x.meta.id === panelKey);
  assert.ok(reg, panelKey + " 面板必须注册");
  const props = reg.meta.inject ? reg.meta.inject() : {};
  r.react._init();
  reg.comp(props);
  await flush();
  r.react._reset();
  const tree = resolve(reg.comp(props));
  const nodes = [];
  walk(tree, nodes);
  return Object.assign({ ctx, nodes, texts: texts(nodes), fetchCalls: r.fetchCalls, reg, props, react: r.react }, r);
}

function DATA() {
  return {
    notes: [{ id: "n1", title: "随手记", tags: [], format: "markdown", pinned: false, rev: 2, preview: "草稿", content: "正文", versions: [] }],
    meetings: [{ id: "m1", title: "方案评审", rsvp_status: "accepted", participants: 2 }],
    todos: [{ id: "t1", title: "待办一", kind: "todo", origin: "manual", mail_key: "", done: false }],
    trash: []
  };
}

async function main() {
  // 1) 差异清单登记：M08-D1 authorized；既有阶段计数保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m08 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M08-"));
    assert.strictEqual(m08.length, 1, "M08 应登记 1 条差异");
    assert.strictEqual(m08[0].id, "M08-D1");
    assert.strictEqual(m08[0].status, "authorized");
    assert.ok(m08[0].name && m08[0].note);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M05-")).length, 2);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M06-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M07-")).length, 1);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) off：不注册数据迁移入口；原入口保留；无导出/导入请求
  {
    const ctx = makeCtx();
    const r = loadClient("off", DATA());
    r.exports.apply(ctx);
    const ids = registeredIds(ctx);
    assert.ok(!ids.includes("tidywork-transfer"), "off 不注册数据迁移入口");
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive"].forEach((k) =>
      assert.ok(ids.includes(k), "off 原入口保留：" + k));
    const transferCalls = r.fetchCalls.filter((c) => c.path.indexOf("/export") !== -1 || c.path.indexOf("/import") !== -1);
    assert.strictEqual(transferCalls.length, 0, "off 不发任何导出/导入请求");
  }

  // 3) on：注册数据迁移面板；原入口仍保留
  {
    const ctx = makeCtx();
    const r = loadClient("on", DATA());
    r.exports.apply(ctx);
    const ids = registeredIds(ctx);
    assert.ok(ids.includes("tidywork-transfer"), "on 注册数据迁移入口");
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive", "tidywork-trash"].forEach((k) =>
      assert.ok(ids.includes(k), "on 原入口保留：" + k));
  }

  // 4) on：导出按钮 GET /tidywork-api/export
  {
    const page = await renderPanel("on", DATA(), "tidywork-transfer");
    const exportBtn = findClickableByText(page.nodes, "导出整库 JSON");
    assert.ok(exportBtn, "导出按钮存在");
    exportBtn.props.onClick();
    await flush();
    const getExport = page.fetchCalls.find((c) => c.method === "GET" && c.path.indexOf("/tidywork-api/export") !== -1);
    assert.ok(getExport, "导出走 GET /tidywork-api/export");
  }

  // 5) on：选择导入包 → 先 POST /import/preview（不直接导入）；预览渲染候选与碰撞
  {
    const dataset = DATA();
    dataset.preview = {
      candidates: { todos: 1, meetings: 1, notes: 2 },
      collisions: [{ type: "todo", id: "t-old", mail_key: "mail:inbox:1", title: "既有待办", reason: "id 已存在" }],
      invalid: [{ type: "note", index: 3, reason: "content 类型非法" }],
      attachments: { included: 1, existing: 0, skipped: [] },
      checksumOk: true
    };
    const page = await renderPanel("on", dataset, "tidywork-transfer");
    const input = findFileInput(page.nodes);
    assert.ok(input, "存在隐藏文件选择输入");
    const pkg = { schema: "tidywork-export", todos: [{ id: "t-new", title: "新待办" }], meetings: [], notes: [] };
    input.props.onChange({ target: { files: [{ name: "backup.json", text: async () => JSON.stringify(pkg) }] } });
    await flush();
    const previewCall = page.fetchCalls.find((c) => c.method === "POST" && c.path.indexOf("/import/preview") !== -1);
    assert.ok(previewCall, "选择包后先调 /import/preview");
    assert.deepEqual(previewCall.body, pkg, "预览请求携带完整包体");
    assert.ok(!page.fetchCalls.some((c) => c.method === "POST" && c.path === "/tidywork-api/import"), "预览阶段不执行导入");
    const nodes5 = rerender(page);
    const texts5 = texts(nodes5);
    assert.ok(texts5.some((t) => t.indexOf("候选：待办 1") !== -1), "渲染候选计数");
    assert.ok(texts5.some((t) => t.indexOf("既有待办") !== -1), "渲染碰撞条目");
    assert.ok(texts5.some((t) => t.indexOf("content 类型非法") !== -1), "渲染无效条目");
  }

  // 6) on：预览后点「确认导入」才 POST /import；结果报告渲染导入计数
  {
    const dataset = DATA();
    dataset.preview = {
      candidates: { todos: 1, meetings: 0, notes: 0 },
      collisions: [], invalid: [],
      attachments: { included: 0, existing: 0, skipped: [] },
      checksumOk: true
    };
    dataset.importResult = {
      counts: { imported: { todos: 1, meetings: 0, notes: 0 }, skipped: { todos: 0, meetings: 0, notes: 0 } },
      collisions: [], invalid: [], attachments: { restored: 0, existing: 0, skipped: [] }
    };
    const page = await renderPanel("on", dataset, "tidywork-transfer");
    const input = findFileInput(page.nodes);
    const pkg = { schema: "tidywork-export", todos: [{ id: "t-new", title: "新待办" }], meetings: [], notes: [] };
    input.props.onChange({ target: { files: [{ name: "backup.json", text: async () => JSON.stringify(pkg) }] } });
    await flush();
    const nodes6 = rerender(page);
    const confirmBtn = findClickableByText(nodes6, "确认导入");
    assert.ok(confirmBtn, "预览后出现确认导入按钮");
    confirmBtn.props.onClick();
    await flush();
    const importCall = page.fetchCalls.find((c) => c.method === "POST" && c.path === "/tidywork-api/import");
    assert.ok(importCall, "确认后才 POST /import");
    assert.deepEqual(importCall.body, pkg, "导入请求携带完整包体");
    const nodes6b = rerender(page);
    const texts6b = texts(nodes6b);
    assert.ok(texts6b.some((t) => t.indexOf("导入完成") !== -1 && t.indexOf("待办 1") !== -1), "渲染导入结果计数");
  }

  // 7) 静态口径：前端登记导出/预览/导入路径；后端三直写 add 仍停用
  {
    assert.ok(clientCode.indexOf("/tidywork-api/export") !== -1, "前端登记导出入口");
    assert.ok(clientCode.indexOf("/tidywork-api/import/preview") !== -1, "前端登记预览入口");
    assert.ok(clientCode.indexOf("/tidywork-api/import") !== -1, "前端登记导入入口");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }
}

main().then(() => {
  console.log("M08 导入导出前端隔离专项：全部通过");
}).catch((e) => {
  console.error("M08 前端专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
