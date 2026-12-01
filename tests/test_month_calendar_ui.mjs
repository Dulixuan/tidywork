// 月历/周条会议 UI 定向修复 隔离专项测试（不跑 M01–M12 全套、不跑纪要 106 项）。
// 覆盖：
//  1) 周条跨月跳转：11-30 周点 12-01 → month=2026-12、selected=2026-12-01（不再落到 2026-11-01）；反向跨月同样正确
//  2) 周条/月历/日视图/会议列表共用完整日期，同日期同月份
//  3) 普通日期点击只选日期；具体会议点击带选中会议 id + 箭头选中态；无效选中随切月/切日清理
//  4) 当前月标题「本月会议」，浏览非当前月「当月历史会议」，切回当前月恢复
// 只读内存桩：不连真实服务、不发信、不建会、不删信、不写生产数据；不打开编辑、不修改会议。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJ = join(HERE, "..");
const CLIENT = join(PROJ, "dsh-plugin", "plugin", "lib", "client.js");

function pad2(n) { return String(n).padStart(2, "0"); }
function isoOf(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }

// 固定场景时钟为 2026-11-30 23:00（周一），避免宿主机器跨午夜后今天月份漂移导致断言失配。
const FIXED_NOW = new Date(2026, 10, 30, 23, 0, 0);
class FixedDate extends Date {
  constructor(...args) {
    if (args.length === 0) { super(FIXED_NOW.getTime()); } else { super(...args); }
  }
  static now() { return FIXED_NOW.getTime(); }
  static parse(...a) { return Date.parse(...a); }
  static UTC(...a) { return Date.UTC(...a); }
}

const DATA = [
  { id: "m-nov30", title: "产品需求评审会", date: "2026-11-30", time: "15:00", meeting_end: "16:00", location: "线上", duration: "60 分钟", participants: 3, origin: "mail", rsvp_status: "待确认", attend: false },
  { id: "m-dec01", title: "跨月周二会", date: "2026-12-01", time: "10:00", meeting_end: "11:00", location: "线上", duration: "60 分钟", participants: 2, origin: "manual", rsvp_status: "已确认参加", attend: true },
  { id: "m-dec02", title: "项目周会", date: "2026-12-02", time: "10:00", meeting_end: "11:00", location: "线上", duration: "60 分钟", participants: 5, origin: "mail", rsvp_status: "确认参加", attend: true }
];

function makeReact() {
  let states = [];
  let idx = 0;
  return {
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

function loadClient(react) {
  const code = readFileSync(CLIENT, "utf8");
  const fetchCalls = [];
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
      // 隔离桩返回全量数据集（按日号入 byDay）；月份/选中日期对齐以组件状态断言为准，不依赖网络重装载时序。
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: DATA }) });
    },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: makeDoc(),
    Date: FixedDate,
    window: { innerWidth: 1200, addEventListener() {}, removeEventListener() {} },
    globalThis: {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "client.js" });
  const requireStub = (name) => { if (name === "react") return react; throw new Error("unknown require " + name); };
  const ret = sandbox.__factory(requireStub);
  return { exports: ret, fetchCalls };
}

function resolveNode(node) {
  if (node == null) return null;
  if (Array.isArray(node)) return node.map(resolveNode).filter((x) => x != null);
  if (typeof node === "object") {
    if (typeof node.type === "function") return resolveNode(node.type(node.props));
    node.children = resolveNode(node.children);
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
const flush = () => new Promise((r) => setTimeout(r, 50));

function makeCtx() {
  const ctx = {
    registrations: [],
    slots: { inject(name, reg) { if (typeof reg === "function") reg(); }, register(meta, comp) { ctx.registrations.push({ meta, comp }); } },
    locale: { register() {}, bind: () => (k) => k },
    layout: { selectPanel() {}, panelInfo: { getSnapshot: () => ({}), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create: async () => ({ workspaceId: "ws-new", sessionIds: [] }) },
    uiWorkspace: { connectWorkspace: async () => "sid-1", openSession() {} },
    sessions: null,
    effect(fn) { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } }
  };
  return ctx;
}

async function setup() {
  const react = makeReact();
  const ctx = makeCtx();
  const { exports, fetchCalls } = loadClient(react);
  exports.apply(ctx);
  const reg = ctx.registrations.find((r) => r.meta && r.meta.key === "tidywork-meetings");
  assert.ok(reg, "会议面板未注册");
  const props = reg.meta.inject();
  react._init();
  reg.comp(props);
  await flush();
  return { react, reg, props, fetchCalls };
}

async function rerender(scope) {
  scope.react._reset();
  const tree = resolveNode(scope.reg.comp(scope.props));
  const nodes = [];
  walk(tree, nodes);
  return nodes;
}

const WEEK_DAYS = ["一", "二", "三", "四", "五", "六", "日"];
const state = (scope) => scope.react._states();

// 找周条/月历里日号等于 dayNum 的可点击格子（children 含 “周X” 视为周条格）
function findDayCell(nodes, dayNum, inStrip) {
  return nodes.find((n) => n.props && typeof n.props.onClick === "function" &&
    collectTexts(n.props.children, []).some((t) => t === String(dayNum)) &&
    (!inStrip || collectTexts(n.props.children, []).some((t) => /^周/.test(t))));
}
function findChip(nodes, title) {
  return nodes.find((n) => n.props && typeof n.props.onClick === "function" &&
    collectTexts(n.props.children, []).some((t) => t.includes(title)) &&
    n.props.style && n.props.style.fontSize === 11);
}
function findByText(nodes, label) {
  return nodes.find((n) => collectTexts(n.props && n.props.children, []).join("") === label);
}

let pass = 0;
function check(name, cond) { assert.ok(cond, name); pass++; }

const TODAY = new Date(2026, 10, 30); // 2026-11-30 周一（固定场景日，与系统时钟一致）

async function main() {
  const scope = await setup();
  let nodes = await rerender(scope);
  const st = state(scope);

  // 初始：当前月标题「本月会议」
  check("初始为当前月，标题「本月会议」", texts(nodes).includes("本月会议"));
  check("初始 month 为 2026-11", st[0] === "2026-11");

  // 进入今天 11-30 日视图
  const todayCell = findDayCell(nodes, TODAY.getDate(), false);
  assert.ok(todayCell, "月历存在今天日期格");
  todayCell.props.onClick();
  await flush();
  nodes = await rerender(scope);
  check("进入日视图：dayView=2026-11-30", state(scope)[2] === "2026-11-30");

  // 1) 周条点 12-01（周二）：应切到 2026-12，选中 2026-12-01，而不是 2026-11-01
  const strip01 = findDayCell(nodes, 1, true);
  assert.ok(strip01, "周条存在 12-01 格子");
  strip01.props.onClick();
  await flush();
  await flush();
  nodes = await rerender(scope);
  let s = state(scope);
  check("跨月后 month=2026-12", s[0] === "2026-12");
  check("跨月后选中 2026-12-01", s[2] === "2026-12-01");
  check("未误选 2026-11-01", s[2] !== "2026-11-01");

  // 2) 列表同日期：byDay 按日号分组，选中 12-01 的日列表只取 day=1 的会（m-dec01）；11-30 的会归 day=30
  const dayTexts = texts(nodes);
  const byDay = s[1] || {};
  check("日列表分组含 12-01 会议", (byDay["1"] || []).some((m) => m.id === "m-dec01"));
  check("11-30 会议归入独立日号 30", (byDay["30"] || []).some((m) => m.id === "m-nov30"));
  check("日视图区域出现 12-01 会议标题", dayTexts.includes("跨月周二会"));

  // 反向跨月：周条点回 11-30（周一）→ month=2026-11，选中 2026-11-30
  const strip30 = findDayCell(nodes, 30, true);
  assert.ok(strip30, "周条存在 11-30 格子");
  strip30.props.onClick();
  await flush();
  nodes = await rerender(scope);
  s = state(scope);
  check("反向跨月后 month=2026-11", s[0] === "2026-11");
  check("反向跨月后选中 2026-11-30", s[2] === "2026-11-30");

  // 4) 切到下月：标题变「当月历史会议」（先回到月历视图再切月）
  const backTo = findByText(nodes, "‹ 返回月历");
  if (backTo) { backTo.props.onClick(); await flush(); nodes = await rerender(scope); }
  const nextChip = findByText(nodes, "›");
  assert.ok(nextChip, "存在下月按钮");
  nextChip.props.onClick();
  await flush();
  nodes = await rerender(scope);
  s = state(scope);
  check("切到 2026-12", s[0] === "2026-12");
  check("非当前月标题「当月历史会议」", texts(nodes).includes("当月历史会议"));
  check("非当前月不再显示「本月会议」", !texts(nodes).includes("本月会议"));

  // 3a) 普通日期点击：只选日期，selectedMeetingId 为空，不伪装选中会议
  const cell01 = findDayCell(nodes, 1, false);
  assert.ok(cell01, "月历存在 12-01 日期格");
  cell01.props.onClick();
  await flush();
  nodes = await rerender(scope);
  s = state(scope);
  check("普通日期选中 2026-12-01", s[2] === "2026-12-01");
  check("普通日期不选中会议 id", s[19] == null);

  // 回到月历视图，再点具体会议条目：选中会议 id，日列表出现箭头与选中态
  const backToGrid = findByText(nodes, "‹ 返回月历");
  if (backToGrid) { backToGrid.props.onClick(); await flush(); nodes = await rerender(scope); }
  const chip = findChip(nodes, "跨月周二会");
  assert.ok(chip, "月历存在具体会议条目");
  chip.props.onClick();
  await flush();
  nodes = await rerender(scope);
  s = state(scope);
  check("点选会议后 selectedMeetingId=m-dec01", s[19] === "m-dec01");
  const selectedCard = nodes.find((n) => {
    const t = collectTexts(n.props && n.props.children, []);
    return t.includes("跨月周二会") && t.includes("▶");
  });
  check("选中会议卡片带小箭头 ▶", !!selectedCard);

  // 3c) 切到另一个普通日期（周条 12-02）：清理无效选中会议
  const strip02 = findDayCell(nodes, 2, true);
  assert.ok(strip02, "周条存在 12-02 格子");
  strip02.props.onClick();
  await flush();
  nodes = await rerender(scope);
  s = state(scope);
  check("切日后清理无效选中会议", s[19] == null);

  // 3d) 切月：所选会议不在新月份列表 → 清理选中态
  const backBtn0 = findByText(nodes, "‹ 返回月历");
  if (backBtn0) { backBtn0.props.onClick(); await flush(); nodes = await rerender(scope); }
  const chip2 = findChip(nodes, "项目周会");
  if (chip2) {
    chip2.props.onClick();
    await flush();
    nodes = await rerender(scope);
    check("点选 12-02 会议后选中 id", state(scope)[19] === "m-dec02");
  }
  const backBtn1 = findByText(nodes, "‹ 返回月历");
  if (backBtn1) { backBtn1.props.onClick(); await flush(); nodes = await rerender(scope); }
  const prevChip = findByText(nodes, "‹");
  if (prevChip) {
    prevChip.props.onClick();
    await flush();
    nodes = await rerender(scope);
    check("切月后清理无效选中会议", state(scope)[19] == null);
  }

  // 4) 切回当前月（2026-11）：标题恢复「本月会议」
  check("切回当前月标题恢复「本月会议」", texts(nodes).includes("本月会议"));

  console.log(`\n月历/周条会议 UI 定向测试通过：${pass} 例`);
}

main().catch((e) => { console.error("月历/周条 UI 专项失败：", e && e.message ? e.message : e); process.exit(1); });

