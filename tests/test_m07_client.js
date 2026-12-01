/**
 * M07 统一回收站前端隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建会、不删信、不写业务库。覆盖：
 *  - 差异清单：M07-D1 authorized；M01 4 / M02 5 / M03 5 / M04 4 / M05 2 / M06 1 保留；默认 off
 *  - off：不注册回收站入口；五类面板保留；笔记删除走原物理 DELETE（无 recycle=1），无撤销动作
 *  - on：注册回收站面板；笔记删除走 ?recycle=1；回收站列表 GET /trash；恢复按钮 POST /trash/:id/restore
 *  - 回收站页面：列表渲染 + 恢复调用；无手工永久删除按钮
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
    _reset() { idx = 0; eidx = 0; },
    createElement: (type, props, ...children) => {
      const node = { type, props: Object.assign({ children }, props || {}), children };
      if (props && props.ref && typeof props.ref === "object") props.ref.current = node;
      return node;
    },
    useEffect: (fn) => { const k = eidx++; if (effectSeen[k]) return; effectSeen[k] = true; if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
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
  // 持久化 toast 容器：toast() 按 id 取回同一节点，撤销按钮挂在其 children 上供断言点击。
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

function makeReader() {
  return class { readAsDataURL(file) { this.onload && this.onload(); } };
}

function loadClient(flagValue, dataset, confirmResult) {
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const scripts = [];
  const timers = [];

  const resolveData = (p) => {
    if (!dataset) return [];
    if (p.indexOf("/trash") !== -1) return dataset.trash || [];
    if (p.indexOf("/notes/") !== -1 && p.indexOf("?versions=1") !== -1) {
      const id = p.split("/")[3].split("?")[0];
      return (dataset.notes || []).find((n) => n.id === id) || null;
    }
    if (p.indexOf("/notes/") !== -1) {
      const id = p.split("/")[3];
      return (dataset.notes || []).find((n) => n.id === id) || null;
    }
    if (p.indexOf("/notes") !== -1) return dataset.notes || [];
    if (p.indexOf("/meetings") !== -1) return dataset.meetings || [];
    if (p.indexOf("/todos") !== -1) return dataset.todos || [];
    return [];
  };

  const sandbox = {
    console,
    confirm: () => confirmResult !== false,
    prompt: () => null,
    // 定时器回调只登记不立即触发：保留待办两段删除确认态，避免 3s 复位回调在两次点击间立即清空；flush 走 nextTick。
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
      if (path.indexOf("/attachments") !== -1) return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: { url: "attachments/mock.png" } }) });
      if (path.indexOf("/restore") !== -1) return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: { ok: true } }) });
      if (call.method === "DELETE" && path.indexOf("recycle=1") !== -1) {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: { trashId: "tr-mock-1", type: "note", origId: "n1" } }) });
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: resolveData(path) }) });
    },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    FileReader: makeReader(),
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
function findNodeByText(nodes, label) { return nodes.find((n) => collectTexts(n.props && n.props.children, []).join("") === label); }
function findClickableByText(nodes, label) { return nodes.find((n) => n.props && typeof n.props.onClick === "function" && collectTexts(n.props.children, []).join("").indexOf(label) !== -1); }
async function flush() { return new Promise((r) => setImmediate(r)); }

function todayStr() { const d = new Date(); const p = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
function findDayCell(nodes, dayNum) { return nodes.find((n) => n.props && typeof n.props.onClick === "function" && collectTexts(n.props.children, []).some((t) => t === dayNum)); }

function DATA() {
  const notes = [
    { id: "n1", title: "随手记", tags: [], format: "markdown", pinned: false, rev: 2, preview: "草稿", createdAt: "2026-11-25T09:00:00", updatedAt: "2026-11-25T09:30:00", content: "正文", versions: [] }
  ];
  const meetings = [{ id: "m1", title: "方案评审", date: todayStr(), time: "23:50", meeting_end: "23:59", rsvp_status: "accepted", participants: 1, origin: "manual" }];
  const todos = [{ id: "t1", title: "待办一", kind: "todo", origin: "manual", mail_key: "", done: false, due: "today", priority: "normal", category: "工作" }];
  const trash = [
    { trashId: "tr-1", type: "note", origId: "n-old", source: "manual", mail_key: "", title: "已删笔记", deletedAt: "2026-11-30T08:00:00", expireAt: "2026-12-07T08:00:00" },
    { trashId: "tr-2", type: "todo", origId: "t-old", source: "manual", mail_key: "", title: "已删待办", deletedAt: "2026-11-30T08:05:00", expireAt: "2026-12-07T08:05:00" }
  ];
  return { notes, meetings, todos, trash };
}

async function renderPanel(flag, dataset, panelKey, confirmResult) {
  const ctx = makeCtx();
  const r = loadClient(flag, dataset, confirmResult);
  r.exports.apply(ctx);
  const reg = ctx.registrations.find((x) => x.meta && x.meta.key === panelKey)
    || ctx.registrations.find((x) => x.meta && x.meta.id === panelKey);
  assert.ok(reg, panelKey + " 面板必须注册");
  const props = reg.meta.inject ? reg.meta.inject() : {};
  r.react._init();
  reg.comp(props);
  await flush();
  r.react._reset();
  let tree;
  try { tree = resolve(reg.comp(props)); } catch (e) { tree = null; throw e; }
  const nodes = [];
  walk(tree, nodes);
  return Object.assign({ ctx, nodes, texts: texts(nodes), fetchCalls: r.fetchCalls, reg, props, react: r.react }, r);
}

function rerender(r) {
  r.react._reset();
  const tree = resolve(r.reg.comp(r.props));
  const nodes = [];
  walk(tree, nodes);
  return nodes;
}

function toastUndoBtn(r) {
  const toast = r.sandbox && r.sandbox.document && r.sandbox.document.__toast;
  if (!toast) return null;
  return (toast.children || []).find((c) => c && c.textContent === "撤销" && typeof c.onclick === "function") || null;
}

function registeredIds(ctx) {
  return ctx.registrations.map((x) => x.meta.id || x.meta.key).filter(Boolean);
}

async function main() {
  // 1) 差异清单登记：M07-D1 authorized；既有阶段计数保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m07 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M07-"));
    assert.strictEqual(m07.length, 1, "M07 应登记 1 条差异");
    assert.strictEqual(m07[0].id, "M07-D1");
    assert.strictEqual(m07[0].status, "authorized");
    assert.ok(m07[0].name && m07[0].note);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M05-")).length, 2);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M06-")).length, 1);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) off：不注册回收站入口；五入口保留；笔记删除走原物理 DELETE（无 recycle=1），无撤销
  {
    const ctx = makeCtx();
    const r = loadClient("off", DATA());
    r.exports.apply(ctx);
    const ids = registeredIds(ctx);
    assert.ok(!ids.includes("tidywork-trash"), "off 不注册回收站入口");
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive"].forEach((k) =>
      assert.ok(ids.includes(k), "off 原入口保留：" + k));
    const notes = await renderPanel("off", DATA(), "tidywork-notes", true);
    const del = findNodeByText(notes.nodes, "删除");
    assert.ok(del, "off 笔记删除按钮存在");
    del.props.onClick();
    await flush();
    const delCall = notes.fetchCalls.find((c) => c.method === "DELETE");
    assert.ok(delCall, "off 发原物理 DELETE");
    assert.strictEqual(delCall.path.indexOf("recycle=1"), -1, "off 不带 recycle 参数");
    assert.ok(!notes.texts.includes("撤销"), "off 不出现回收站撤销动作");
  }

  // 3) on：注册回收站面板；笔记删除走 ?recycle=1；返回 trashId
  {
    const ctx = makeCtx();
    const r = loadClient("on", DATA());
    r.exports.apply(ctx);
    const ids = registeredIds(ctx);
    assert.ok(ids.includes("tidywork-trash"), "on 注册回收站入口");
    ["tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive"].forEach((k) =>
      assert.ok(ids.includes(k), "on 原入口仍保留：" + k));
    const notes = await renderPanel("on", DATA(), "tidywork-notes", true);
    const del = findNodeByText(notes.nodes, "删除");
    assert.ok(del, "on 笔记删除按钮存在");
    del.props.onClick();
    await flush();
    const delCall = notes.fetchCalls.find((c) => c.method === "DELETE");
    assert.ok(delCall, "on 发 DELETE");
    assert.ok(delCall.path.indexOf("recycle=1") !== -1, "on 带 recycle=1 软删除");
  }

  // 3b) 待办 off：两段确认；第一阶段不发 DELETE；第二阶段原物理 DELETE，无 recycle、无撤销；删除后刷新列表
  {
    const todo = await renderPanel("off", DATA(), "tidywork-todos", true);
    const del = findClickableByText(todo.nodes, "删除");
    assert.ok(del, "off 待办删除入口存在");
    const before = todo.fetchCalls.filter((c) => c.method === "DELETE").length;
    del.props.onClick(); // 第一阶段：仅置确认态，不发请求
    await flush();
    assert.strictEqual(todo.fetchCalls.filter((c) => c.method === "DELETE").length, before, "待办第一阶段确认不发 DELETE（两段确认未绕过）");
    const nodes2 = rerender(todo);
    const confirmBtn = findClickableByText(nodes2, "确认删除？");
    assert.ok(confirmBtn, "待办第二阶段出现「确认删除？」");
    confirmBtn.props.onClick();
    await flush();
    const delCall = todo.fetchCalls.find((c) => c.method === "DELETE" && c.path.indexOf("/todos/") !== -1);
    assert.ok(delCall, "off 发待办 DELETE");
    assert.strictEqual(delCall.path.indexOf("recycle=1"), -1, "off 待办 DELETE 不带 recycle");
    assert.ok(!toastUndoBtn(todo), "off 待办无撤销动作");
    assert.ok(todo.fetchCalls.some((c) => c.method === "GET" && c.path.indexOf("/todos") !== -1), "删除后刷新待办列表");
  }

  // 3c) 待办 on：两段确认后 ?recycle=1；返回 trashId，toast 带「撤销」；点撤销 POST /trash/:id/restore；刷新列表
  {
    const todo = await renderPanel("on", DATA(), "tidywork-todos", true);
    const del = findClickableByText(todo.nodes, "删除");
    assert.ok(del, "on 待办删除入口存在");
    del.props.onClick();
    await flush();
    assert.strictEqual(todo.fetchCalls.filter((c) => c.method === "DELETE").length, 0, "待办第一阶段不发 DELETE");
    const nodes2 = rerender(todo);
    const confirmBtn = findClickableByText(nodes2, "确认删除？");
    assert.ok(confirmBtn, "待办第二阶段出现「确认删除？」");
    confirmBtn.props.onClick();
    await flush();
    const delCall = todo.fetchCalls.find((c) => c.method === "DELETE" && c.path.indexOf("/todos/") !== -1);
    assert.ok(delCall, "on 发待办 DELETE");
    assert.ok(delCall.path.indexOf("recycle=1") !== -1, "on 待办 DELETE 带 recycle=1");
    const undo = toastUndoBtn(todo);
    assert.ok(undo, "on 待办删除 toast 带「撤销」");
    undo.onclick();
    await flush();
    const restoreCall = todo.fetchCalls.find((c) => c.method === "POST" && c.path.indexOf("/trash/") !== -1 && c.path.indexOf("/restore") !== -1);
    assert.ok(restoreCall, "待办撤销走 POST /trash/:id/restore");
    assert.ok(todo.fetchCalls.some((c) => c.method === "GET" && c.path.indexOf("/todos") !== -1), "撤销后刷新待办列表");
  }

  // 3d) 会议 off：确认取消不发 DELETE；确认后原物理 DELETE 无 recycle、无撤销；刷新会议列表
  {
    const todayNum = String(new Date().getDate());
    const refused = await renderPanel("off", DATA(), "tidywork-meetings", false);
    const dayCell = findDayCell(refused.nodes, todayNum);
    assert.ok(dayCell, "off 月历存在可点击日期格");
    dayCell.props.onClick();
    await flush();
    const dayNodes = rerender(refused);
    const del = findClickableByText(dayNodes, "删除");
    assert.ok(del, "off 会议删除入口存在");
    del.props.onClick();
    await flush();
    assert.strictEqual(refused.fetchCalls.filter((c) => c.method === "DELETE").length, 0, "会议确认取消不发 DELETE");

    const off = await renderPanel("off", DATA(), "tidywork-meetings", true);
    const dayCell2 = findDayCell(off.nodes, todayNum);
    assert.ok(dayCell2, "off 月历存在可点击日期格");
    dayCell2.props.onClick();
    await flush();
    const dayNodes2 = rerender(off);
    const del2 = findClickableByText(dayNodes2, "删除");
    assert.ok(del2, "off 会议删除入口存在");
    del2.props.onClick();
    await flush();
    const delCall = off.fetchCalls.find((c) => c.method === "DELETE" && c.path.indexOf("/meetings/") !== -1);
    assert.ok(delCall, "off 发会议 DELETE");
    assert.strictEqual(delCall.path.indexOf("recycle=1"), -1, "off 会议 DELETE 不带 recycle");
    assert.ok(!toastUndoBtn(off), "off 会议无撤销动作");
    assert.ok(off.fetchCalls.some((c) => c.method === "GET" && c.path.indexOf("/meetings") !== -1), "删除后刷新会议列表");
  }

  // 3e) 会议 on：?recycle=1；trashId + 撤销；撤销 POST restore；刷新会议列表
  {
    const todayNum = String(new Date().getDate());
    const on = await renderPanel("on", DATA(), "tidywork-meetings", true);
    const dayCell = findDayCell(on.nodes, todayNum);
    assert.ok(dayCell, "on 月历存在可点击日期格");
    dayCell.props.onClick();
    await flush();
    const dayNodes = rerender(on);
    const del = findClickableByText(dayNodes, "删除");
    assert.ok(del, "on 会议删除入口存在");
    del.props.onClick();
    await flush();
    const delCall = on.fetchCalls.find((c) => c.method === "DELETE" && c.path.indexOf("/meetings/") !== -1);
    assert.ok(delCall, "on 发会议 DELETE");
    assert.ok(delCall.path.indexOf("recycle=1") !== -1, "on 会议 DELETE 带 recycle=1");
    const undo = toastUndoBtn(on);
    assert.ok(undo, "on 会议删除 toast 带「撤销」");
    undo.onclick();
    await flush();
    const restoreCall = on.fetchCalls.find((c) => c.method === "POST" && c.path.indexOf("/trash/") !== -1 && c.path.indexOf("/restore") !== -1);
    assert.ok(restoreCall, "会议撤销走 POST /trash/:id/restore");
    assert.ok(on.fetchCalls.some((c) => c.method === "GET" && c.path.indexOf("/meetings") !== -1), "撤销后刷新会议列表");
  }

  // 4) 回收站页面：GET /trash 列表渲染；恢复按钮 POST /trash/:id/restore；无永久删除按钮
  {
    const trash = await renderPanel("on", DATA(), "tidywork-trash");
    const getCall = trash.fetchCalls.find((c) => c.method === "GET" && c.path.indexOf("/trash") !== -1);
    assert.ok(getCall, "回收站列表 GET /trash");
    assert.ok(trash.texts.includes("已删笔记"), "回收站渲染笔记条目");
    assert.ok(trash.texts.includes("已删待办"), "回收站渲染待办条目");
    const restoreBtn = findClickableByText(trash.nodes, "恢复");
    assert.ok(restoreBtn, "存在恢复按钮");
    restoreBtn.props.onClick();
    await flush();
    const restoreCall = trash.fetchCalls.find((c) => c.method === "POST" && c.path.indexOf("/trash/") !== -1 && c.path.indexOf("/restore") !== -1);
    assert.ok(restoreCall, "恢复走 POST /trash/:id/restore");
    const permanent = trash.nodes.filter((n) => {
      const label = collectTexts(n.props && n.props.children, []).join("");
      return /彻底删除|清空回收站|永久删除/.test(label);
    });
    assert.strictEqual(permanent.length, 0, "回收站页面无手工永久删除入口");
  }

  // 5) 静态口径：后端回收站路由；前端恢复走 restore；三直写 add 仍停用
  {
    assert.ok(indexCode.indexOf("/tidywork-api/trash") !== -1, "后端登记 trash 路由");
    assert.ok(indexCode.indexOf("TRASH_TTL_MS") !== -1 && indexCode.indexOf("TRASH_MAX") !== -1, "TTL/上限常量");
    assert.ok(clientCode.indexOf("restoreTrashEntry") !== -1, "前端复用统一恢复函数");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }
}

main().then(() => {
  console.log("M07 回收站前端隔离专项：全部通过");
}).catch((e) => {
  console.error("M07 前端专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
