// 会议看板「今天/明天」快速导航定向测试（隔离 vm + react/DOM/fetch 桩，只读内存）。
// 覆盖：历史月→今天、未来月→今天、历史月→明天、明天跨月/跨年、active 状态、旧 selectedMeetingId 清理。
// 不依赖宿主真实日期：每个场景注入可控 FixedDate 时钟。不跑 M01–M12 全套、纪要 106、无关 M04。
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
function collectTexts(v, out) { if (v == null) return out; if (Array.isArray(v)) { v.forEach((x) => collectTexts(x, out)); return out; } if (typeof v === "object") return collectTexts(v.children, out); out.push(String(v)); return out; }

const ACTIVE_BG = "color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 12%, transparent)";

const DATA = [
  { id: "m-nov30", title: "产品需求评审会", date: "2026-11-30", time: "15:00", meeting_end: "16:00", rsvp_status: "待确认", attend: false },
  { id: "m-dec01", title: "跨月周二会", date: "2026-12-01", time: "10:00", meeting_end: "11:00", rsvp_status: "已确认参加", attend: true },
  { id: "m-dec31", title: "年终总结会", date: "2026-12-31", time: "17:00", meeting_end: "18:00", rsvp_status: "确认参加", attend: true },
  { id: "m-jan01", title: "新年例会", date: "2027-01-01", time: "09:30", meeting_end: "10:30", rsvp_status: "待确认", attend: false }
];

function makeReact() {
  let states = []; let idx = 0;
  return {
    _states: () => states,
    _init() { states = []; idx = 0; },
    _reset() { idx = 0; },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn, useRef: (v) => ({ current: v }), useMemo: (fn) => fn()
  };
}
function makeDoc() {
  const el = () => ({ style: {}, dataset: {}, textContent: "", children: [], classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, addEventListener() {}, removeEventListener() {}, appendChild() {}, createTextNode: (t) => ({ text: t }) });
  return { getElementById() { return el(); }, createElement() { return el(); }, createTextNode(t) { return { text: t }; }, body: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [] }, head: { appendChild() {}, addEventListener() {}, children: [] }, querySelectorAll() { return []; }, querySelector() { return null; } };
}

function harness(fixedNow) {
  class FixedDate extends Date {
    constructor(...args) { if (args.length === 0) { super(fixedNow.getTime()); } else { super(...args); } }
    static now() { return fixedNow.getTime(); }
    static parse(...a) { return Date.parse(...a); }
    static UTC(...a) { return Date.UTC(...a); }
  }
  function loadClient(react) {
    const code = readFileSync(CLIENT, "utf8");
    const sandbox = {
      console, prompt: () => null,
      setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
      setImmediate: (fn) => process.nextTick(fn),
      fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, data: DATA }) }),
      MutationObserver: class { observe() {} disconnect() {} }, AbortController: class { abort() {} signal = {} },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      document: makeDoc(), Date: FixedDate, window: { innerWidth: 1200, addEventListener() {}, removeEventListener() {} }, globalThis: {}
    };
    sandbox.window = sandbox; sandbox.globalThis = sandbox;
    sandbox.addEventListener = () => {}; sandbox.removeEventListener = () => {};
    sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
    vm.createContext(sandbox); vm.runInContext(code, sandbox, { filename: "client.js" });
    const ret = sandbox.__factory((name) => { if (name === "react") return react; throw new Error("unknown " + name); });
    return { exports: ret };
  }
  function resolveNode(node) {
    if (node == null) return null;
    if (Array.isArray(node)) return node.map(resolveNode).filter((x) => x != null);
    if (typeof node === "object") { if (typeof node.type === "function") return resolveNode(node.type(node.props)); node.children = resolveNode(node.children); return node; }
    return node;
  }
  function walk(node, out) { if (node == null) return; if (Array.isArray(node)) { node.forEach((n) => walk(n, out)); return; } if (typeof node === "object") { out.push(node); if (node.children) walk(node.children, out); } }
  function makeCtx() {
    const ctx = { registrations: [], slots: { inject(name, reg) { if (typeof reg === "function") reg(); }, register(meta, comp) { ctx.registrations.push({ meta, comp }); } }, locale: { register() {}, bind: () => (k) => k }, layout: { selectPanel() {}, panelInfo: { getSnapshot: () => ({}), subscribe: () => () => {} } }, workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create: async () => ({ workspaceId: "ws-new", sessionIds: [] }) }, uiWorkspace: { connectWorkspace: async () => "sid-1", openSession() {} }, sessions: null, effect(fn) { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } } };
    return ctx;
  }
  const flush = () => new Promise((r) => setTimeout(r, 50));

  async function setup() {
    const react = makeReact(); const ctx = makeCtx();
    const { exports } = loadClient(react);
    exports.apply(ctx);
    const reg = ctx.registrations.find((r) => r.meta && r.meta.key === "tidywork-meetings");
    assert.ok(reg, "会议面板未注册");
    const props = reg.meta.inject();
    react._init(); reg.comp(props); await flush();
    const rerender = async () => { react._reset(); const tree = resolveNode(reg.comp(props)); const nodes = []; walk(tree, nodes); return nodes; };
    const nodes = await rerender();
    return { react, reg, props, nodes, rerender, flush, states: () => react._states() };
  }
  return { setup, collectTexts };
}

function findByText(nodes, label) { return nodes.find((n) => n.props && collectTexts(n.props && n.props.children, []).join("") === label); }
function findQuickBtn(nodes, prefix) { return nodes.find((n) => n.props && typeof n.props.onClick === "function" && collectTexts(n.props.children, []).some((t) => t.startsWith(prefix))); }
function findChip(nodes, title) { return nodes.find((n) => n.props && typeof n.props.onClick === "function" && collectTexts(n.props.children, []).some((t) => t.includes(title)) && n.props.style && n.props.style.fontSize === 11); }
const isActive = (n) => !!(n.props.style && n.props.style.background === ACTIVE_BG);

let pass = 0;
function check(name, cond) { assert.ok(cond, name); pass++; }

async function backToMonth(scope) {
  const back = findByText(scope.nodes, "‹ 返回月历");
  if (back) { back.props.onClick(); await scope.flush(); scope.nodes = await scope.rerender(); }
}

async function main() {
  // —— 场景 A：固定 2026-11-30 23:00（周一）；today=2026-11-30，tomorrow=2026-12-01 ——
  const A = harness(new Date(2026, 10, 30, 23, 0, 0));
  const scopeA = await A.setup();
  let s = scopeA.states();
  check("A 初始 month=2026-11", s[0] === "2026-11");

  // A1 未来月 → 今天：切到 2026-12 后点今天，应回到 2026-11 并选中 2026-11-30
  const nextChip = findByText(scopeA.nodes, "›");
  assert.ok(nextChip, "A 存在下月按钮");
  nextChip.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A1 浏览未来月 2026-12", s[0] === "2026-12");
  const todayBtnA = findQuickBtn(scopeA.nodes, "今天 · ");
  assert.ok(todayBtnA, "A 存在今天按钮");
  todayBtnA.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A1 未来月点今天后 month=2026-11", s[0] === "2026-11");
  check("A1 未来月点今天后选中 2026-11-30", s[2] === "2026-11-30");
  check("A1 选中会议已清理", s[19] == null);

  // A2 历史月 → 今天：回月历，切到 2026-10 后点今天
  await backToMonth(scopeA);
  const prevChipA = findByText(scopeA.nodes, "‹");
  assert.ok(prevChipA, "A 存在上月按钮");
  prevChipA.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A2 浏览历史月 2026-10", s[0] === "2026-10");
  const todayBtnA2 = findQuickBtn(scopeA.nodes, "今天 · ");
  todayBtnA2.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A2 历史月点今天后 month=2026-11", s[0] === "2026-11");
  check("A2 历史月点今天后选中 2026-11-30", s[2] === "2026-11-30");

  // A3 历史月 → 明天：回到月历再切到 2026-10，点明天应跨月到 2026-12-01
  await backToMonth(scopeA);
  const prevChipA2 = findByText(scopeA.nodes, "‹");
  prevChipA2.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A3 再次浏览历史月 2026-10", s[0] === "2026-10");
  const tomorrowBtnA = findQuickBtn(scopeA.nodes, "明天 · ");
  assert.ok(tomorrowBtnA, "A 存在明天按钮");
  tomorrowBtnA.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A3 历史月点明天后 month=2026-12", s[0] === "2026-12");
  check("A3 历史月点明天后选中 2026-12-01", s[2] === "2026-12-01");
  check("A3 选中会议已清理", s[19] == null);

  // A4 active 状态：当前选中 12-01（明天），明天按钮 active，今天按钮不 active
  const todayBtnA3 = findQuickBtn(scopeA.nodes, "今天 · ");
  const tomorrowBtnA2 = findQuickBtn(scopeA.nodes, "明天 · ");
  check("A4 明天按钮为 active", isActive(tomorrowBtnA2));
  check("A4 今天按钮非 active", !isActive(todayBtnA3));

  // A5 清理旧 selectedMeetingId：先点具体会议选中，再切月后点今天，选中会议被清空
  await backToMonth(scopeA);
  const chipA = findChip(scopeA.nodes, "跨月周二会");
  if (chipA) {
    chipA.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
    check("A5 点选会议后 selectedMeetingId=m-dec01", scopeA.states()[19] === "m-dec01");
  }
  await backToMonth(scopeA);
  const prevChipA3 = findByText(scopeA.nodes, "‹");
  prevChipA3.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  const todayBtnA4 = findQuickBtn(scopeA.nodes, "今天 · ");
  todayBtnA4.props.onClick(); await scopeA.flush(); scopeA.nodes = await scopeA.rerender();
  s = scopeA.states();
  check("A5 点今天后旧选中会议已清理", s[19] == null);
  check("A5 点今天后回到 2026-11-30", s[2] === "2026-11-30");

  // —— 场景 B：固定 2026-12-31 23:00（周四）；today=2026-12-31，tomorrow=2027-01-01（跨年） ——
  const B = harness(new Date(2026, 11, 31, 23, 0, 0));
  const scopeB = await B.setup();
  s = scopeB.states();
  check("B 初始 month=2026-12", s[0] === "2026-12");

  // B1 历史月 → 明天：切到 2026-11 后点明天，应跨年到 2027-01-01
  const prevChipB = findByText(scopeB.nodes, "‹");
  assert.ok(prevChipB, "B 存在上月按钮");
  prevChipB.props.onClick(); await scopeB.flush(); scopeB.nodes = await scopeB.rerender();
  s = scopeB.states();
  check("B1 浏览历史月 2026-11", s[0] === "2026-11");
  const tomorrowBtnB = findQuickBtn(scopeB.nodes, "明天 · ");
  assert.ok(tomorrowBtnB, "B 存在明天按钮");
  tomorrowBtnB.props.onClick(); await scopeB.flush(); scopeB.nodes = await scopeB.rerender();
  s = scopeB.states();
  check("B1 跨年点明天后 month=2027-01", s[0] === "2027-01");
  check("B1 跨年点明天后选中 2027-01-01", s[2] === "2027-01-01");

  // B2 历史月 → 今天：回到月历再切到 2026-11，点今天回到 2026-12-31
  await backToMonth(scopeB);
  const prevChipB2 = findByText(scopeB.nodes, "‹");
  prevChipB2.props.onClick(); await scopeB.flush(); scopeB.nodes = await scopeB.rerender();
  const todayBtnB = findQuickBtn(scopeB.nodes, "今天 · ");
  todayBtnB.props.onClick(); await scopeB.flush(); scopeB.nodes = await scopeB.rerender();
  s = scopeB.states();
  check("B2 历史月点今天后 month=2026-12", s[0] === "2026-12");
  check("B2 历史月点今天后选中 2026-12-31", s[2] === "2026-12-31");

  console.log(`\n会议看板今天/明天快速导航定向测试通过：${pass} 例`);
}

main().catch((e) => { console.error("快速导航专项失败：", e && e.message ? e.message : e); process.exit(1); });
