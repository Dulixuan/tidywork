/**
 * M09 邮箱配置 / 状态 / 自检前端隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建会、不删信、不写业务库。覆盖：
 *  - 差异清单：M09-D1 authorized/area settings；M01..M08 既有计数保留；默认 off
 *  - off：不注册邮箱设置入口；原五入口 + 回收站 + 数据迁移不出现；无 mail-config/mail-selfcheck 请求
 *  - on：注册邮箱设置面板；原入口仍保留
 *  - on：页面加载 GET /mail-config；渲染配置完整性、引擎条目数、最近扫描；授权码掩码不回显
 *  - 显式保存才 POST /mail-config；非法输入渲染后端 errors；自检按钮 POST /mail-selfcheck 并渲染检查项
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
    head: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [] },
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

  const resolveData = (p, opts) => {
    if (p.indexOf("/mail-selfcheck") !== -1) return dataset.selfcheck || { ok: true, checks: [] };
    if (p.indexOf("/mail-config") !== -1) return dataset.mailConfig || null;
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
      if (dataset && dataset.saveFail && path.indexOf("/mail-config") !== -1 && call.method === "POST") {
        return Promise.resolve({ json: () => Promise.resolve({ ok: false, data: { errors: dataset.saveFail.errors || [] } }) });
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: resolveData(path, opts) }) });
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

function MAIL_DATA() {
  return {
    notes: [{ id: "n1", title: "随手记", tags: [], format: "markdown", pinned: false, rev: 2, preview: "草稿", content: "正文", versions: [] }],
    meetings: [{ id: "m1", title: "方案评审", rsvp_status: "accepted", participants: 2 }],
    todos: [{ id: "t1", title: "待办一", kind: "todo", origin: "manual", mail_key: "", done: false }],
    trash: [],
    mailConfig: {
      config: {
        account: { email: "test@example.com", display_name: "", auth_code: "masked" },
        imap: { host: "imap.qq.com", port: 993, ssl: true },
        smtp: { host: "smtp.qq.com", port: 465, ssl: true },
        caldav: { enabled: true, url: "https://dav.qq.com/" },
        carddav: { enabled: false, url: "https://dav.qq.com/" },
        storage: { download_dir: "", contact_cache: "", archive_root: "/tmp/archive" }
      },
      completeness: { status: "configured", missing: [], checks: [
        { key: "email", label: "邮箱地址", ok: true },
        { key: "auth_code", label: "授权码", ok: true },
        { key: "imap", label: "IMAP 主机/端口", ok: true },
        { key: "smtp", label: "SMTP 主机/端口", ok: true }
      ] },
      engine: { engine_dir: "/tmp/engine", run_py_exists: true, updated_at: "2026-11-30T09:00:00+08:00", counts: { total: 9, declined: 2, by_tag: { "会议": 3, "待办": 6 } } }
    },
    selfcheck: {
      ok: true,
      checks: [
        { key: "config_file", label: "配置文件", ok: true, detail: "已读取 config.ini" },
        { key: "email", label: "邮箱地址", ok: true, detail: "" },
        { key: "network", label: "IMAP/SMTP 连通性", ok: null, skipped: true, detail: "生产环境：IMAP/SMTP 网络自检禁用，仅执行本地配置/依赖检查" }
      ]
    }
  };
}

async function main() {
  // 1) 差异清单登记：M09-D1 authorized/area settings；既有阶段计数保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m09 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M09-"));
    assert.strictEqual(m09.length, 1, "M09 应登记 1 条差异");
    assert.strictEqual(m09[0].id, "M09-D1");
    assert.strictEqual(m09[0].status, "authorized");
    assert.strictEqual(m09[0].area, "settings");
    assert.ok(m09[0].name && m09[0].note);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M05-")).length, 2);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M06-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M07-")).length, 1);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M08-")).length, 1);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) off：不注册邮箱设置入口；原五入口保留；无 mail-config/mail-selfcheck 请求
  {
    const ctx = makeCtx();
    const r = loadClient("off", MAIL_DATA());
    r.exports.apply(ctx);
    const ids = registeredIds(ctx);
    assert.ok(!ids.includes("tidywork-settings"), "off 不注册邮箱设置入口");
    assert.ok(!ids.includes("tidywork-trash"), "off 回收站入口不出现");
    assert.ok(!ids.includes("tidywork-transfer"), "off 数据迁移入口不出现");
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive"].forEach((k) =>
      assert.ok(ids.includes(k), "off 原入口保留：" + k));
    const cfgCalls = r.fetchCalls.filter((c) => c.path.indexOf("/mail-config") !== -1 || c.path.indexOf("/mail-selfcheck") !== -1);
    assert.strictEqual(cfgCalls.length, 0, "off 不发任何配置/自检请求");
  }

  // 3) on：注册邮箱设置面板；原入口 + 回收站 + 数据迁移仍保留
  {
    const ctx = makeCtx();
    const r = loadClient("on", MAIL_DATA());
    r.exports.apply(ctx);
    const ids = registeredIds(ctx);
    assert.ok(ids.includes("tidywork-settings"), "on 注册邮箱设置入口");
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive", "tidywork-trash", "tidywork-transfer"].forEach((k) =>
      assert.ok(ids.includes(k), "on 原有入口保留：" + k));
  }

  // 4) on：页面加载 GET /mail-config；渲染配置状态、引擎计数；明文授权码不回显
  {
    const page = await renderPanel("on", MAIL_DATA(), "tidywork-settings");
    const getCfg = page.fetchCalls.find((c) => c.method === "GET" && c.path.indexOf("/mail-config") !== -1);
    assert.ok(getCfg, "页面加载 GET /mail-config");
    const nodes4 = rerender(page);
    const texts4 = texts(nodes4);
    assert.ok(texts4.some((t) => t.indexOf("已配置") !== -1), "渲染配置完整性状态");
    assert.ok(texts4.some((t) => t.indexOf("9") !== -1), "渲染引擎条目计数");
    assert.ok(texts4.some((t) => t.indexOf("2026-11-30T09:00:00") !== -1), "渲染最近扫描时间");
    assert.ok(!texts4.some((t) => t.indexOf("example-auth-code") !== -1), "明文授权码不出现在界面");
  }

  // 5) on：点「保存配置」才 POST /mail-config；携带表单；响应掩码
  {
    const page = await renderPanel("on", MAIL_DATA(), "tidywork-settings");
    const nodes5 = rerender(page);
    const saveBtn = findClickableByText(nodes5, "保存配置");
    assert.ok(saveBtn, "保存按钮存在");
    saveBtn.props.onClick();
    await flush();
    const postCfg = page.fetchCalls.find((c) => c.method === "POST" && c.path.indexOf("/mail-config") !== -1);
    assert.ok(postCfg, "显式保存才 POST /mail-config");
    assert.ok(postCfg.body && postCfg.body.email === "test@example.com", "保存请求携带邮箱字段");
    assert.ok(!JSON.stringify(postCfg.body).includes("example-auth-code"), "保存请求不要求回传明文授权码");
  }

  // 6) on：非法输入由后端返回 errors，界面逐条渲染
  {
    const dataset = MAIL_DATA();
    dataset.saveFail = { errors: [{ field: "email", reason: "邮箱地址格式不正确" }, { field: "auth_code", reason: "授权码应为 16 位字母" }] };
    const page = await renderPanel("on", dataset, "tidywork-settings");
    const nodes6 = rerender(page);
    const saveBtn = findClickableByText(nodes6, "保存配置");
    saveBtn.props.onClick();
    await flush();
    const nodes6b = rerender(page);
    const texts6b = texts(nodes6b);
    assert.ok(texts6b.some((t) => t.indexOf("邮箱地址格式不正确") !== -1), "渲染邮箱校验错误");
    assert.ok(texts6b.some((t) => t.indexOf("授权码应为 16 位字母") !== -1), "渲染授权码校验错误");
  }

  // 7) on：点「运行本地自检」POST /mail-selfcheck；渲染检查项；网络项在生产标记跳过
  {
    const page = await renderPanel("on", MAIL_DATA(), "tidywork-settings");
    const nodes7 = rerender(page);
    const checkBtn = findClickableByText(nodes7, "运行本地自检");
    assert.ok(checkBtn, "自检按钮存在");
    checkBtn.props.onClick();
    await flush();
    const postCheck = page.fetchCalls.find((c) => c.method === "POST" && c.path.indexOf("/mail-selfcheck") !== -1);
    assert.ok(postCheck, "自检 POST /mail-selfcheck");
    const nodes7b = rerender(page);
    const texts7b = texts(nodes7b);
    assert.ok(texts7b.some((t) => t.indexOf("配置文件") !== -1), "渲染本地检查项");
    assert.ok(texts7b.some((t) => t.indexOf("IMAP/SMTP 连通性") !== -1), "渲染网络检查项");
  }

  // 8) 静态口径：前端登记配置/自检路径；后端未新增独立 scan/rsvp 路由；三直写 add 仍停用
  {
    assert.ok(clientCode.indexOf("/tidywork-api/mail-config") !== -1, "前端登记配置入口");
    assert.ok(clientCode.indexOf("/tidywork-api/mail-selfcheck") !== -1, "前端登记自检入口");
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
  console.log("M09 邮箱配置/状态/自检前端隔离专项：全部通过");
}).catch((e) => {
  console.error("M09 前端专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
