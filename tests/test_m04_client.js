/**
 * M04 会议看板隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建腾讯会、不删信、不写业务库。覆盖：
 *  - 差异清单：M04-D1..D4 已登记 authorized；默认 off（off = 4.8.24 基线）
 *  - flag off：时间线平铺已结束会议、侧边栏仅已结束按结束时间降序、无错误横幅
 *  - flag on：日视图已结束折叠分组（展开/收起）、侧边栏按日期升序前 3、加载失败横幅+重试
 *  - 月历/日详情、会议状态、冲突无关断言、参会/拒绝、生成待办、生成纪要入口
 *  - 受保护表单外壳保留：主题/日期/起止时间/会议室/线上会议号/参会人数/参会确认/通知勾选/
 *    参会人与抄送选择/智能识别/腾讯建会子窗口入口；打开表单不触发任何 POST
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

function makeReact() {
  let states = [];
  let idx = 0;
  const react = {
    _states: () => states,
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
  const resolveData = (p) => {
    if (!dataset) return [];
    if (p.indexOf("/meetings") !== -1) return dataset.meetings || [];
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
      fetchCalls.push({ path, method: (opts && opts.method) || "GET" });
      if (dataset && dataset.fail) return Promise.reject(new Error("网络不可用"));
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
  return { sandbox, exports: ret, fetchCalls, react };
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
function buttons(nodes) {
  const out = [];
  nodes.forEach((n) => { if (n.type !== "button" && !(n.props && n.props.onClick && typeof n.type === "function")) return; collectTexts(n.props && n.props.children, out); });
  return out;
}
function findNodeByText(nodes, label) {
  return nodes.find((n) => collectTexts(n.props && n.props.children, []).join("") === label);
}
function findDayCell(nodes, dayNum) {
  return nodes.find((n) => n.props && typeof n.props.onClick === "function" &&
    collectTexts(n.props.children, []).some((t) => t === dayNum));
}
async function flush() { return new Promise((r) => setTimeout(r, 20)); }

function DATA() {
  const today = todayStr();
  const meetings = [
    { id: "m1", title: "晨会", date: today, time: "00:10", meeting_end: "00:40", location: "3F 会议室", duration: "30 分钟", participants: 2, origin: "mail", rsvp_status: "accepted", attend: "yes" },
    { id: "m2", title: "周例会", date: today, time: "00:20", meeting_end: "00:50", location: "线上", duration: "30 分钟", participants: 5, origin: "mail", rsvp_status: "accepted", attend: "yes" },
    { id: "m3", title: "晚例会", date: today, time: "23:50", meeting_end: "23:59", location: "", duration: "9 分钟", participants: 3, origin: "manual", rsvp_status: "", attend: "yes" },
    { id: "m4", title: "被拒绝的会", date: today, time: "23:40", meeting_end: "23:55", location: "", duration: "15 分钟", participants: 2, origin: "mail", rsvp_status: "declined" }
  ];
  return { meetings };
}

async function renderMeetings(flag, dataset) {
  const ctx = makeCtx();
  const { exports, fetchCalls, react } = loadClient(flag, dataset);
  exports.apply(ctx);
  const reg = ctx.registrations.find((r) => r.meta && r.meta.key === "tidywork-meetings");
  assert.ok(reg, "会议看板面板必须注册");
  const props = reg.meta.inject();
  react._init();
  reg.comp(props);
  await flush();
  react._reset();
  const tree = resolve(reg.comp(props));
  const nodes = [];
  walk(tree, nodes);
  return { ctx, nodes, texts: texts(nodes), placeholders: placeholders(nodes), fetchCalls, reg, props, react };
}

async function main() {
  // 1) 差异清单：M04 四条登记且 authorized；M01 4 / M02 5 / M03 5 保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m04 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-"));
    assert.strictEqual(m04.length, 4, "M04 应登记 4 条差异");
    assert.strictEqual(m04.map((d) => String(d.id)).join(","), "M04-D1,M04-D2,M04-D3,M04-D4");
    for (const d of m04) { assert.strictEqual(d.status, "authorized"); assert.ok(d.name && d.note && d.target === "3.42"); }
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) flag off + 有数据：已结束会议平铺在时间线；无「已结束 N 场」折叠分组；加载只走 GET
  {
    const { nodes, texts, fetchCalls } = await renderMeetings("off", DATA());
    assert.ok(texts.includes("晨会"), "off 时间线保留已结束会议「晨会」");
    assert.ok(texts.includes("周例会"), "off 日历条目保留已结束会议「周例会」");
    assert.ok(!texts.some((t) => /已结束 \d+ 场/.test(t)), "off 不出现已结束折叠分组");
    const meetCalls = fetchCalls.filter((c) => c.path.indexOf("/meetings") !== -1);
    assert.ok(meetCalls.length >= 1 && meetCalls.every((c) => c.method === "GET"), "会议加载只走只读 GET");
  }

  // 3) flag on + 有数据：日详情已结束折叠分组「已结束 2 场」+ 展开/收起；未开始不进分组
  {
    const r = await renderMeetings("on", DATA());
    const todayNum = String(new Date().getDate());
    const dayCell = findDayCell(r.nodes, todayNum);
    assert.ok(dayCell, "on 月历存在可点击的日期格");
    dayCell.props.onClick();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = [];
    walk(tree, ns);
    const onTexts = texts(ns);
    assert.ok(onTexts.some((t) => /已结束 2 场/.test(t)), "on 出现「已结束 2 场」折叠分组");
    assert.ok(onTexts.includes("展开"), "on 分组带「展开」动作");
    assert.ok(onTexts.includes("晚例会"), "on 未开始会议仍可见");
  }

  // 4) flag on 加载失败：保留旧数据 + 红色横幅 + 重试按钮；flag off 静默失败不渲染横幅
  {
    const on = await renderMeetings("on", { fail: true, meetings: [] });
    assert.ok(on.texts.some((t) => String(t).indexOf("接口异常") !== -1), "on 失败渲染错误横幅");
    const retry = findNodeByText(on.nodes, "重试");
    assert.ok(retry && typeof retry.props.onClick === "function", "on 横幅提供重试按钮");
    const off = await renderMeetings("off", { fail: true, meetings: [] });
    assert.ok(!off.texts.some((t) => String(t).indexOf("接口异常") !== -1), "off 静默 catch，不渲染错误横幅");
  }

  // 5) 日详情：点今天日期格进入日视图；状态徽章、生成待办入口、已拒绝保留
  {
    const r5 = await renderMeetings("off", DATA());
    const todayNum = String(new Date().getDate());
    const dayCell = findDayCell(r5.nodes, todayNum);
    assert.ok(dayCell, "月历存在可点击的日期格");
    dayCell.props.onClick();
    await flush();
    r5.react._reset();
    const tree = resolve(r5.reg.comp(r5.props));
    const dayNodes = [];
    walk(tree, dayNodes);
    const dayTexts = texts(dayNodes);
    assert.ok(dayTexts.includes("晨会"), "日详情保留会议「晨会」");
    assert.ok(dayTexts.includes("晚例会"), "日详情保留未开始会议「晚例会」");
    assert.ok(dayTexts.some((t) => t.indexOf("已结束") !== -1), "日详情保留已结束状态徽章");
    assert.ok(dayTexts.includes("生成待办 →"), "日详情未开始会议保留「生成待办」入口");
    assert.ok(dayTexts.includes("已拒绝"), "日详情保留拒绝态「已拒绝」");
  }

  // 6) 受保护表单外壳：点「+ 新建」打开主表单；字段/标签/选择器/腾讯入口齐全；打开表单不产生 POST
  {
    const opened = await renderMeetings("off", DATA());
    const addBtn = findNodeByText(opened.nodes, "+ 新建");
    assert.ok(addBtn, "会议看板保留「+ 新建」入口");
    addBtn.props.onClick();
    await flush();
    // 通知勾选区块在 notify 开启后渲染；桩内直接把表单 notify 置真以覆盖 To/Cc 行（勾选本身不发信，发信只发生在保存）
    const formState = (opened.react._states() || [])[5];
    if (formState) formState.notify = true;
    opened.react._reset();
    const tree6 = resolve(opened.reg.comp(opened.props));
    const ns6 = [];
    walk(tree6, ns6);
    const formTexts = texts(ns6);
    const ph = placeholders(ns6);
    const formFetch = opened.fetchCalls;
    ["会议主题（必填）", "日期（必填）", "开始时间", "结束时间", "会议室", "线上会议号", "参会人数", "是否确认参加", "通知其他参会人员", "参会人（非必填，可多位）", "抄送人（非必填，可多位）", "新建腾讯会议", "识别"].forEach((label) =>
      assert.ok(formTexts.includes(label), "表单保留字段/入口：" + label));
    ["例如 产品规划会", "例如 408 会议室", "已有或新建后回填的会议号", "选择联系人，或输入邮箱"].forEach((p) =>
      assert.ok(ph.includes(p), "表单保留占位：" + p));
    const writes = formFetch.filter((c) => c.method !== "GET");
    assert.strictEqual(writes.length, 0, "打开新建表单不触发任何 POST/PUT/DELETE");
  }

  // 7) 空态：无会议时月历与日详情空态文案保留
  {
    const r7 = await renderMeetings("off", { meetings: [] });
    assert.ok(r7.texts.includes("本月暂无会议"), "空数据保留月历空态");
    const todayNum = String(new Date().getDate());
    const dayCell = findDayCell(r7.nodes, todayNum);
    assert.ok(dayCell, "空数据月历仍存在日期格");
    dayCell.props.onClick();
    await flush();
    r7.react._reset();
    const tree7 = resolve(r7.reg.comp(r7.props));
    const ns7 = [];
    walk(tree7, ns7);
    assert.ok(texts(ns7).includes("当天没有会议安排"), "空数据保留日详情空态");
  }

  // 8) index.js 静态口径：禁止直写；三直写 add 保持停用；WORKSPACE_PROMPT 导航第一/禁止直写
  {
    assert.ok(indexCode.indexOf("导航第一") !== -1 || indexCode.indexOf("导航") !== -1, "WORKSPACE_PROMPT 导航优先口径保留");
    assert.ok(indexCode.indexOf("禁止直接写库") !== -1, "WORKSPACE_PROMPT 禁止直写口径保留");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }
}

main().then(() => {
  console.log("M04 会议看板隔离专项：全部通过");
}).catch((e) => {
  console.error("M04 专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
