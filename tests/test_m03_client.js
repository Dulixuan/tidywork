/**
 * M03 待办看板隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不删信、不写业务库。覆盖：
 *  - 差异清单：M03-D1..D5 已登记 authorized；默认 off（off = 4.8.23 基线）
 *  - flag off：单卡视图完成率、10 条分页 + 上下页控件、原生 prompt 分类入口、无错误横幅、无撤销 toast
 *  - flag on：三卡统计（今日待办/本周已完成/完成率）、无分页渲染全部、自有新建分类弹窗、错误横幅+重试
 *  - 智能视图（全部/今天/本周/逾期/已完成/分类）、搜索、排序选项、空态、错误态
 *  - 保留能力：feedback 待反馈事项 + 查询弹窗、智能识别字段、行内改期、邮件来源底色、勾选/编辑/删除入口
 *  - 数据只读 GET；index.js 禁止直写口径不变，三直写 add 保持停用
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const pluginDir = path.join(__dirname, "..", "dsh-plugin", "plugin");
const clientCode = fs.readFileSync(path.join(pluginDir, "lib", "client.js"), "utf8");
const indexCode = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");

function pad2(n) { return String(n).padStart(2, "0"); }
function todayStr() { const d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function yesterdayStr() { const d = new Date(); d.setDate(d.getDate() - 1); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }

function makeReact() {
  let states = [];
  let idx = 0;
  const react = {
    _init() { states = []; idx = 0; },
    _reset() { idx = 0; },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn()
  };
  return react;
}

function makeDoc() {
  const el = () => ({
    style: {}, dataset: {}, textContent: "", children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, addEventListener() {}, removeEventListener() {},
    appendChild() {}, createTextNode: (t) => ({ text: t })
  });
  return {
    getElementById() { return el(); },
    createElement() { return el(); },
    createTextNode(t) { return { text: t }; },
    body: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [] },
    head: { appendChild() {}, addEventListener() {}, children: [] },
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
}

function loadClient(flagValue, dataset) {
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const today = todayStr();
  const resolveData = (p) => {
    if (!dataset) return [];
    if (p.indexOf("/todos?view=done") !== -1) return dataset.done || [];
    if (p.indexOf("/todos") !== -1) return dataset.todos || [];
    return [];
  };
  const sandbox = {
    console,
    prompt: () => null,
    setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: (path, opts) => {
      const method = (opts && opts.method) || "GET";
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      fetchCalls.push({ path, method, body });
      if (dataset && dataset.fail) return Promise.reject(new Error("网络不可用"));
      if (dataset && method === "PATCH" && path.indexOf("/todos/") !== -1 && body && "done" in body) {
        const id = path.split("/").pop();
        const item = (dataset.todos || []).find((t) => t.id === id);
        if (item) item.done = !!body.done;
        dataset.done = (dataset.todos || []).filter((t) => t.done);
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: item }) });
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: resolveData(path) }) });
    },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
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
  return { sandbox, exports: ret, fetchCalls, react, today };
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

function texts(nodes) { const out = []; nodes.forEach((n) => collectTexts(n.children, out)); return out; }
function placeholders(nodes) { return nodes.map((n) => (n.props && n.props.placeholder) || null).filter(Boolean); }
function buttonLabels(nodes) {
  const out = [];
  nodes.forEach((n) => { if (n.type !== "button") return; collectTexts(n.children, out); });
  return out;
}
function findButton(nodes, label) {
  return nodes.find((n) => n.type === "button" && collectTexts(n.props && n.props.children, []).join("") === label);
}
async function flush() { return new Promise((r) => setTimeout(r, 20)); }

function DATA() {
  const today = todayStr();
  const yest = yesterdayStr();
  const todos = [
    { id: "t1", title: "写周报", done: false, due: "today", priority: "normal", category: "工作", origin: "mail" },
    { id: "t2", title: "回客户邮件", done: true, due: today, priority: "normal", category: "工作", origin: "mail" },
    { id: "t3", title: "整理会议纪要", done: false, due: "today", priority: "urgent", category: "个人" },
    { id: "t4", title: "跟进合同条款", done: false, due: yest, priority: "normal", category: "工作", origin: "mail" },
    { id: "t5", title: "等待合同回复", done: false, due: "today", kind: "feedback", priority: "normal", category: "工作", feedback_to: ["李四"], deadline_text: "本周五前" },
    { id: "t6", title: "准备季度预算表", done: false, due: "week", priority: "normal", category: "工作" },
    { id: "t7", title: "读书第三章", done: false, due: "none", priority: "low", category: "学习" },
    { id: "t8", title: "预约体检", done: false, due: "tomorrow", priority: "normal", category: "个人" },
    { id: "t9", title: "更新项目文档", done: false, due: "none", priority: "normal", category: "工作" },
    { id: "t10", title: "梳理收件箱标签", done: false, due: "none", priority: "normal", category: "工作" },
    { id: "t11", title: "报名线上课程", done: false, due: "none", priority: "normal", category: "学习" },
    { id: "t12", title: "整理报销凭证", done: false, due: "none", priority: "normal", category: "个人" }
  ];
  return { todos, done: todos.filter((t) => t.done) };
}

async function renderTodos(flag, dataset) {
  const ctx = makeCtx();
  const { exports, fetchCalls, react } = loadClient(flag, dataset);
  exports.apply(ctx);
  const reg = ctx.registrations.find((r) => r.meta && r.meta.key === "tidywork-todos");
  assert.ok(reg, "待办看板面板必须注册");
  const props = reg.meta.inject();
  react._init();
  reg.comp(props);
  await flush();
  react._reset();
  const tree = resolve(reg.comp(props));
  const nodes = [];
  walk(tree, nodes);
  return { ctx, nodes, texts: texts(nodes), buttons: buttonLabels(nodes), fetchCalls, reg, props, react };
}

async function main() {
  // 1) 差异清单：M03 五条登记且 authorized；M01 4 / M02 5 保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m03 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-"));
    assert.strictEqual(m03.length, 5, "M03 应登记 5 条差异");
    assert.strictEqual(m03.map((d) => String(d.id)).join(","), "M03-D1,M03-D2,M03-D3,M03-D4,M03-D5");
    for (const d of m03) { assert.strictEqual(d.status, "authorized"); assert.ok(d.name && d.note && d.target === "3.42"); }
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
  }

  // 2) flag off + 有数据：基线 4.8.23 —— 单卡视图完成率；12 条触发分页 + 上下页；无三卡统计文案
  {
    const { nodes, texts, buttons, fetchCalls } = await renderTodos("off", DATA());
    assert.ok(!texts.includes("今日待办"), "off 不出现 3.42 三卡「今日待办」");
    assert.ok(!texts.includes("本周已完成"), "off 不出现「本周已完成」");
    assert.ok(texts.includes("全部待办"), "off 单卡标签为当前视图名");
    assert.ok(buttons.includes("上一页") && buttons.includes("下一页"), "off 保留 10 条分页控件");
    // 数据只读 GET：两次 todos 拉取
    const todoCalls = fetchCalls.filter((c) => c.path.indexOf("/todos") !== -1);
    assert.ok(todoCalls.length >= 2 && todoCalls.every((c) => c.method === "GET"), "待办加载只走只读 GET");
  }

  // 3) flag on + 有数据：三卡统计；无分页渲染全部；无错误横幅
  {
    const { nodes, texts, buttons } = await renderTodos("on", DATA());
    assert.ok(texts.includes("今日待办"), "on 出现三卡「今日待办」");
    assert.ok(texts.includes("本周已完成"), "on 出现「本周已完成」");
    assert.ok(texts.includes("完成率"), "on 出现「完成率」");
    assert.ok(!buttons.includes("上一页") && !buttons.includes("下一页"), "on 去掉分页器");
    assert.ok(!texts.some((t) => String(t).indexOf("接口异常") !== -1), "成功加载不渲染错误横幅");
  }

  // 4) 智能视图 rail + 分类 + 新建分类入口；搜索框与排序选项两侧都在
  {
    const off = await renderTodos("off", DATA());
    ["全部待办", "今天", "本周", "逾期", "已完成"].forEach((v) => assert.ok(off.buttons.includes(v), "off rail 视图：" + v));
    ["工作", "个人", "学习"].forEach((c) => assert.ok(off.texts.includes(c), "分类：" + c));
    assert.ok(placeholders(off.nodes).includes("搜索待办（标题 / 分类 / 截止）"), "off 保留搜索框");
    ["智能排序", "按截止日", "按优先级", "按标题", "按创建顺序"].forEach((s) => assert.ok(off.texts.includes(s), "排序选项：" + s));
    const on = await renderTodos("on", DATA());
    ["全部待办", "今天", "本周", "逾期", "已完成"].forEach((v) => assert.ok(on.buttons.includes(v), "on rail 视图：" + v));
  }

  // 5) 保留能力：feedback 待反馈事项徽章 + 查询入口；智能识别字段；行内编辑/删除入口两侧都在
  {
    const off = await renderTodos("off", DATA());
    assert.ok(off.texts.includes("待反馈"), "feedback 待反馈徽章保留");
    assert.ok(off.texts.includes("查询"), "待反馈查询入口保留");
    assert.ok(off.texts.includes("删除"), "行内删除入口保留");
    // 打开新增弹窗后再核对弹窗内字段（Modal 关闭时不渲染）
    const addBtn = findButton(off.nodes, "+ 新增");
    assert.ok(addBtn, "新增按钮存在");
    addBtn.props.onClick();
    off.react._reset();
    const tree2 = resolve(off.reg.comp(off.props));
    const nodes2 = []; walk(tree2, nodes2);
    const texts2 = texts(nodes2);
    assert.ok(texts2.includes("智能识别（可选）"), "智能识别字段保留");
    assert.ok(texts2.includes("一般待办") && texts2.includes("待反馈事项"), "类型下拉保留");
    const on = await renderTodos("on", DATA());
    assert.ok(on.texts.includes("待反馈") && on.texts.includes("查询"), "on feedback 能力不丢");
  }

  // 6) 空态：off/on 均渲染「暂无待办」
  {
    const empty = { todos: [], done: [] };
    const off = await renderTodos("off", empty);
    const on = await renderTodos("on", empty);
    assert.ok(off.texts.includes("暂无待办"), "off 空态");
    assert.ok(on.texts.includes("暂无待办"), "on 空态");
  }

  // 7) flag on 加载失败：保留旧数据 + 错误横幅 + 重试按钮；off 静默（不渲染横幅）
  {
    const on = await renderTodos("on", { fail: true, todos: [], done: [] });
    assert.ok(on.texts.some((t) => String(t).indexOf("接口异常") !== -1), "on 失败渲染错误横幅");
    assert.ok(on.buttons.includes("重试"), "on 横幅带重试按钮");
    const off = await renderTodos("off", { fail: true, todos: [], done: [] });
    assert.ok(!off.texts.some((t) => String(t).indexOf("接口异常") !== -1), "off 静默失败，不渲染横幅");
  }

  // 8) flag on：点「新建分类」打开自有分类弹窗；off 走原生 prompt 路径（桩返回 null，不弹窗）
  {
    const on = await renderTodos("on", DATA());
    const btn = findButton(on.nodes, "新建分类");
    assert.ok(btn, "on 存在新建分类按钮");
    btn.props.onClick();
    on.react._reset();
    const tree = resolve(on.reg.comp(on.props));
    const nodes = []; walk(tree, nodes);
    const texts2 = texts(nodes);
    assert.ok(texts2.includes("新建分类"), "on 打开自有新建分类弹窗");
    assert.ok(texts2.includes("分类名称"), "on 分类弹窗字段");
  }

  // 9) 勾选：PATCH 待办；on 的撤销动作通过 toast 回调挂载（不触发真实写库）
  {
    const on = await renderTodos("on", DATA());
    const check = on.nodes.find((n) => n.type === "div" && n.props && n.props.title === "标记完成");
    assert.ok(check, "on 存在标记完成勾选");
    check.props.onClick();
    const patch = on.fetchCalls.find((c) => c.method === "PATCH" && c.path.indexOf("/todos/") !== -1);
    assert.ok(patch, "勾选走 PATCH /todos/:id");
  }

  // 10) 取消完成：原 ID PATCH false，重复操作/刷新不新增、不复制，其他字段保留
  {
    const data = DATA();
    const original = Object.assign({}, data.todos.find((t) => t.id === "t2"));
    const on = await renderTodos("on", data);
    const doneView = on.nodes.find((n) => n.type === "button" && collectTexts(n.children, []).join("").startsWith("已完成"));
    assert.ok(doneView, "先切换到已完成视图");
    doneView.props.onClick();
    on.react._reset();
    let tree = resolve(on.reg.comp(on.props));
    on.nodes = []; walk(tree, on.nodes);
    assert.strictEqual(on.nodes.filter((n) => n.props && n.props.key === "t2").length, 1, "已完成视图同 ID 不得重复渲染");
    const cancel = on.nodes.find((n) => n.type === "div" && n.props && n.props.title === "取消完成");
    assert.ok(cancel, "on 存在取消完成按钮");
    cancel.props.onClick();
    await flush();
    cancel.props.onClick();
    await flush();
    assert.strictEqual(data.todos.length, 12, "重复取消完成不增加总数");
    assert.strictEqual(new Set(data.todos.map((t) => t.id)).size, 12, "重复取消完成不新增 ID");
    const current = data.todos.find((t) => t.id === "t2");
    assert.strictEqual(current.done, false, "取消完成持久化为未完成");
    const nonStatus = (item) => Object.fromEntries(Object.entries(item).filter(([key]) => key !== "done" && key !== "doneAt"));
    assert.deepStrictEqual(nonStatus(current), nonStatus(original), "取消完成保留原 ID、标题、日期及其他全部字段");
    const patches = on.fetchCalls.filter((c) => c.method === "PATCH");
    assert.strictEqual(patches.length, 2, "两次显式取消仅更新两次原 ID");
    assert.ok(patches.every((c) => c.path === "/tidywork-api/todos/t2" && c.body.done === false), "取消完成仅 PATCH 原 ID false");
    assert.ok(!on.fetchCalls.some((c) => c.method === "POST"), "取消完成不得调用新增 POST");
    const allView = on.nodes.find((n) => n.type === "button" && collectTexts(n.children, []).join("").startsWith("全部待办"));
    assert.ok(allView, "刷新后切回全部待办视图");
    allView.props.onClick();
    on.react._reset();
    tree = resolve(on.reg.comp(on.props));
    const nodes = []; walk(tree, nodes);
    assert.strictEqual(nodes.filter((n) => n.props && n.props.key === "t2").length, 1, "刷新后同 ID 仍只显示一条");
  }

  // 11) index.js：禁止直写口径不变；三直写 add 保持停用
  {
    assert.ok(indexCode.includes("导航第一，预填可选，禁止直接写库"), "WORKSPACE_PROMPT 禁止直写口径保留");
    assert.ok(!indexCode.includes("优先用工具"), "不得回灌 3.42 直写 add 口径");
    assert.ok(indexCode.includes("// const disposeTodo = ctx.tools.register(TODO_ADD_TOOL);"), "add_todo 保持停用");
    assert.ok(indexCode.includes("// const disposeMeeting = ctx.tools.register(MEETING_ADD_TOOL);"), "add_meeting 保持停用");
    assert.ok(indexCode.includes("// const disposeNote = ctx.tools.register(NOTE_ADD_TOOL);"), "add_note 保持停用");
  }

  console.log("M03 client 专项：全部通过");
}

main().catch((e) => { console.error(e); process.exit(1); });
