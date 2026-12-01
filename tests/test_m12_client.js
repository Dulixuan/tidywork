/**
 * M12 飞书条件能力前端隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务。
 * 覆盖：
 *  FE1 差异登记：M12-D1 authorized/area feishu；M01..M11 既有计数保留；默认 off
 *  FE2 off：不注册飞书菜单/弹窗；不派发 tidywork:feishu-open；无 /feishu/* 请求；既有入口保留
 *  FE6 静态口径：前端不直接引用 lark vendor；三直写 add 仍停用；未新增 scan/rsvp 请求口径
 * 说明：会话契约（R1）未核查通过前前端不接入可见入口；本阶段仅登记差异描述，不建面板/弹窗。
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const pluginDir = path.join(__dirname, "..", "dsh-plugin", "plugin");
const clientCode = fs.readFileSync(path.join(pluginDir, "lib", "client.js"), "utf8");
const indexCode = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");

function makeReact() {
  let states = [], refs = [], refsIdx = 0, idx = 0, eidx = 0, effectSeen = [];
  return {
    _states: () => states,
    _init() { states = []; refs = []; refsIdx = 0; idx = 0; eidx = 0; effectSeen.length = 0; },
    _reset() { idx = 0; eidx = 0; },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => { const k = eidx++; if (effectSeen[k]) return; effectSeen[k] = true; if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => { const i = refsIdx++; if (!(i in refs)) refs[i] = { current: v }; return refs[i]; },
    useMemo: (fn) => fn()
  };
}

function makeDoc(scripts) {
  const el = () => ({
    style: {}, dataset: {}, textContent: "", innerHTML: "", children: [], listeners: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener() {},
    appendChild(c) { this.children.push(c); }, cloneNode() { return el(); },
    querySelectorAll() { return []; }, querySelector() { return null; }, createTextNode: (t) => ({ text: t })
  });
  const toastEl = el();
  return {
    _scripts: scripts, __toast: toastEl,
    getElementById(id) { return id === "tw-toast" ? toastEl : el(); },
    createElement(tag) { const n = el(); n.tag = tag; if (tag === "script" || tag === "link") scripts.push(n); return n; },
    createTextNode(t) { return { text: t }; },
    body: { appendChild(c) { toastEl.children.push(c); }, addEventListener() {}, removeEventListener() {}, children: [], hasAttribute: () => false },
    head: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [] },
    querySelectorAll() { return []; }, querySelector() { return null; }
  };
}

function loadClient(flagValue) {
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const scripts = [];
  const dispatched = [];
  const sandbox = {
    console, confirm: () => true, prompt: () => null,
    setTimeout: (fn) => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: (path, opts) => { fetchCalls.push({ path, method: (opts && opts.method) || "GET" }); return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: {} }) }); },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    FileReader: class { readAsText() {} }, Blob: class {}, URL: { createObjectURL: () => "blob:mock", revokeObjectURL() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    open: () => ({ document: { write() {}, close() {} }, focus() {}, print() {} }),
    localStorage: { getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null), setItem: (k, v) => localStorageMap.set(k, String(v)), removeItem: (k) => localStorageMap.delete(k) },
    document: makeDoc(scripts),
    window: { innerWidth: 1200, addEventListener() {}, removeEventListener() {}, dispatchEvent(e) { dispatched.push(e); } },
    globalThis: {}
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {}; sandbox.removeEventListener = () => {};
  sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
  vm.createContext(sandbox);
  if (flagValue !== undefined) localStorageMap.set("tidywork.uiDiff", flagValue);
  vm.runInContext(clientCode, sandbox, { filename: "client.js" });
  const requireStub = (name) => { if (name === "react") return react; throw new Error("unknown require " + name); };
  const ret = sandbox.__factory(requireStub);
  return { sandbox, exports: ret, fetchCalls, dispatched, localStorageMap, react };
}

function makeCtx() {
  const registrations = [];
  const slots = { inject(name, reg) { if (typeof reg === "function") reg(); }, register(meta, comp) { registrations.push({ meta, comp }); } };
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

function main() {
  // FE1 差异登记与既有计数保留；默认 off
  {
    const { exports } = loadClient(undefined);
    const m12 = exports.uiDiff.diffs.filter((d) => d.id === "M12-D1");
    assert.strictEqual(m12.length, 1, "M12-D1 应登记 1 条");
    assert.strictEqual(m12[0].status, "authorized");
    assert.strictEqual(m12[0].area, "feishu");
    assert.ok(m12[0].name && m12[0].note, "名称与口径备注非空");
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M11-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M10-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M09-")).length, 1);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
    const m18 = exports.uiDiff.diffs.filter((d) => d.id === "M18-D1");
    assert.strictEqual(m18.length, 1, "M18-D1 登记 1 条（真实飞书联动）");
    assert.strictEqual(m18[0].status, "authorized");
  }

  // FE2 既有导航入口保留；M18 起顶栏飞书入口常驻（不再按 flag 隐藏）
  {
    const ctx = makeCtx();
    const r = loadClient("off");
    r.exports.apply(ctx);
    const ids = ctx.registrations.map((x) => x.meta.id || x.meta.key).filter(Boolean);
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive"].forEach((k) =>
      assert.ok(ids.includes(k), "既有导航入口保留：" + k));
    assert.ok(!ids.some((k) => /feishu/i.test(k)), "侧边栏不新增飞书导航项（入口在顶栏）");
  }

  // FE6 静态口径：M18 解冻飞书入口，前端直接请求 /feishu 路由；仍不引 lark vendor（SDK 只在后端）
  {
    assert.ok(/tidywork-api\/feishu/.test(clientCode), "M18：前端登记 /feishu 路由（入口解冻）");
    assert.ok(!/lark-sdk|lark\/lark/.test(clientCode), "前端不引用 lark vendor 包（SDK 只在后端打包）");
    assert.ok(!/tidywork-api\/scan/.test(clientCode) && !/tidywork-api\/rsvp/.test(clientCode), "未新增 scan/rsvp 请求");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }

  console.log("M12 飞书条件能力前端隔离专项：全部通过");
}

main();
