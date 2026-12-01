/**
 * M02 主看板隔离专项测试。
 * 用最小 react / DOM / localStorage / fetch 桩在 vm 里加载 plugin/lib/client.js，不连真实服务、
 * 不发信、不删信、不写业务库。覆盖：
 *  - 差异清单：M02-D1..D5 已登记且 authorized；默认 off
 *  - flag off（4.8.22 基线）：无 nextup 摘要条、无空看板引导；进度环保留；tab 今天首；会议 ?month= 拉取
 *  - flag on：nextup 摘要条 / 空引导按数据出现；大数字+量尺进度卡（无 svg 环）；tab 近期首；会议全量拉取
 *  - 有数据 / 空数据两种渲染路径；归档面板入口仍在导航；数据仍走只读 GET，不直写库
 *  - index.js：WORKSPACE_PROMPT 禁止直写口径不变，三直写 add 保持停用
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
  // 带状态的 useState：按 hook 序号持有值，让桩 fetch 回包后重新渲染能读到数据
  let states = [];
  let idx = 0;
  let cleanups = [];
  const react = {
    _init() { states = []; idx = 0; cleanups = []; },
    _reset() { idx = 0; },
    // 模拟卸载：依次执行已登记的 effect 清理函数
    _cleanup() { const cs = cleanups; cleanups = []; cs.forEach((c) => { if (typeof c === "function") { try { c(); } catch (e) {} } }); },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => {
      // 模拟 React：重跑 effect 前先执行上一轮 cleanup，再登记本轮 cleanup
      const prev = cleanups[idx];
      if (typeof prev === "function") { try { prev(); } catch (e) {} }
      const c = typeof fn === "function" ? fn() : undefined;
      cleanups[idx] = typeof c === "function" ? c : null;
      idx++;
    },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn()
  };
  return react;
}

// 可控定时器登记册：setTimeout 不自动触发，按 id 登记；测试手动 fire / 断言清理
function makeTimers() {
  const map = new Map();
  let seq = 0;
  return {
    map,
    setTimeout(fn, ms) { const id = ++seq; map.set(id, { fn, ms: Number(ms) || 0 }); return id; },
    clearTimeout(id) { map.delete(id); },
    fire(id) { const t = map.get(id); if (!t) return false; map.delete(id); t.fn(); return true; },
    pending() { return [...map.values()]; },
    pendingIds() { return [...map.keys()]; }
  };
}

// 可控本地时钟：new Date() / Date.now() 读 ref.ms；可在测试中拨表跨日
function makeClock(now) {
  const ref = { ms: now ? now.getTime() : Date.now() };
  class ClockDate extends Date {
    constructor(...args) { if (args.length === 0) super(ref.ms); else super(...args); }
    static now() { return ref.ms; }
  }
  return { ClockDate, ref };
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

function loadClient(flagValue, dataset, opts) {
  opts = opts || {};
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const timers = opts.timers || makeTimers();
  const clock = opts.now ? makeClock(opts.now) : null;
  const today = todayStr();
  const resolveData = (p) => {
    if (!dataset) return [];
    if (p.indexOf("/todos?view=done") !== -1) return dataset.done || [];
    if (p.indexOf("/todos") !== -1) return dataset.todos || [];
    if (p.indexOf("/meetings") !== -1) return dataset.meetings || [];
    if (p.indexOf("/notes") !== -1) return dataset.notes || [];
    return [];
  };
  const sandbox = {
    console,
    setTimeout: (fn, ms) => timers.setTimeout(fn, ms),
    clearTimeout: (id) => timers.clearTimeout(id),
    setInterval: () => 0,
    clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: (path, opts) => {
      const method = (opts && opts.method) || "GET";
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      fetchCalls.push({ path, method, body });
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
  if (clock) sandbox.Date = clock.ClockDate;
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
  return { sandbox, exports: ret, fetchCalls, react, today, timers, clock };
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

// 桩 react 不会执行函数型组件；这里递归展开 HCard / HCardHead / HLink 等纯函数组件，取到内部 vdom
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
  if (v == null) return;
  if (Array.isArray(v)) return v.forEach((x) => collectTexts(x, out));
  if (typeof v === "object") return collectTexts(v.children, out);
  out.push(String(v));
}

function texts(nodes) {
  const out = [];
  nodes.forEach((n) => collectTexts(n.children, out));
  return out;
}

// tab 按钮文字：只取 button 节点的文本（避免命中副标题「今天 N 场会议」等文案）
function buttonLabels(nodes) {
  const out = [];
  nodes.forEach((n) => {
    if (n.type !== "button") return;
    collectTexts(n.children, out);
  });
  return out;
}

async function flush() { return new Promise((r) => setTimeout(r, 20)); }

const DATA = () => {
  const today = todayStr();
  return {
    todos: [
      { id: "t1", title: "写周报", done: false, due: "today", priority: "normal", category: "工作", origin: "mail" },
      { id: "t2", title: "回客户邮件", done: true, due: today, priority: "normal", category: "工作" }
    ],
    done: [{ id: "t2", title: "回客户邮件", done: true, due: today, priority: "normal", category: "工作" }],
    meetings: [
      { id: "m1", title: "项目例会", date: today, time: "10:00", duration: "10:00-11:00", location: "3F 会议室", participants: 3, rsvp_status: "已确认参加", attend: true, origin: "mail" }
    ],
    notes: [{ id: "n1", title: "需求纪要", preview: "摘要预览", updatedAt: today + "T09:00" }]
  };
};

async function renderHome(flag, dataset, opts) {
  const ctx = makeCtx();
  const loaded = loadClient(flag, dataset, opts);
  const { exports, fetchCalls, react, timers, clock } = loaded;
  exports.apply(ctx);
  const homeReg = ctx.registrations.find((r) => r.meta && r.meta.key === "tidywork-home");
  assert.ok(homeReg, "工作台主面板必须注册");
  const props = homeReg.meta.inject();
  react._init();
  homeReg.comp(props); // 首跑触发 useEffect → reload 发起桩 fetch
  await flush();
  react._reset();
  const tree = resolve(homeReg.comp(props)); // 回包后按更新后的 state 二次渲染
  const nodes = [];
  walk(tree, nodes);
  return { ctx, nodes, texts: texts(nodes), buttons: buttonLabels(nodes), fetchCalls, tree, react, props, homeReg, timers, clock };
}

async function main() {
  // 1) 差异清单：M02 五条登记且 authorized；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m02 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-"));
    assert.strictEqual(m02.length, 5, "M02 应登记 5 条差异");
    const ids = m02.map((d) => String(d.id));
    assert.strictEqual(ids.join(","), "M02-D1,M02-D2,M02-D3,M02-D4,M02-D5");
    for (const d of m02) {
      assert.strictEqual(d.status, "authorized");
      assert.ok(d.name && d.note && d.target === "3.42");
    }
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
  }

  // 2) flag off + 有数据：基线 4.8.22 形态 —— 无 nextup / 无 onboard；保留 svg 进度环；tab 今天首；会议当月拉取
  {
    const { ctx, nodes, texts, buttons, fetchCalls } = await renderHome("off", DATA());
    assert.ok(!nodes.find((n) => n.props && n.props.key === "nextup"), "off 不渲染 nextup 摘要条");
    assert.ok(!nodes.find((n) => n.props && n.props.key === "onboard"), "off 不渲染空看板引导");
    assert.ok(nodes.find((n) => n.type === "svg" && n.props && n.props.viewBox === "0 0 104 104"), "off 保留当前 SVG 进度环");
    assert.ok(!texts.includes("% 完成"), "off 不出现 3.42 大数字口径文案");
    const iToday = buttons.indexOf("今天");
    const iRecent = buttons.indexOf("近期");
    assert.ok(iToday !== -1 && iRecent !== -1 && iToday < iRecent, "off tab 顺序：今天在近期前");
    const meetCall = fetchCalls.find((c) => c.path.indexOf("/meetings") !== -1);
    assert.ok(meetCall.path.indexOf("month=") !== -1, "off 会议走 ?month= 当月拉取");
    assert.strictEqual(meetCall.method, "GET", "会议数据只读 GET");
    // 归档面板入口仍在侧边导航
    const panelIds = ctx.registrations.filter((r) => r.meta && r.meta.name === "sidebar.panellist").map((r) => r.meta.id);
    assert.ok(panelIds.includes("tidywork-archive"), "归档面板必须保留可达入口");
  }

  // 3) flag on + 有数据：nextup 出现；无 onboard；大数字+量尺（无 svg 环）；tab 近期首；会议全量拉取
  {
    const { nodes, texts, buttons, fetchCalls } = await renderHome("on", DATA());
    assert.ok(nodes.find((n) => n.props && n.props.key === "nextup"), "on 有会议时渲染 nextup 摘要条");
    assert.ok(!nodes.find((n) => n.props && n.props.key === "onboard"), "有数据时不渲染空看板引导");
    assert.ok(!nodes.find((n) => n.type === "svg" && n.props && n.props.viewBox === "0 0 104 104"), "on 进度卡不保留 SVG 环");
    assert.ok(texts.includes("% 完成"), "on 使用 3.42 大数字完成率文案");
    const iRecent = buttons.indexOf("近期");
    const iToday = buttons.indexOf("今天");
    assert.ok(iRecent !== -1 && iToday !== -1 && iRecent < iToday, "on tab 顺序：近期在今天前");
    const meetCall = fetchCalls.find((c) => c.path.indexOf("/meetings") !== -1);
    assert.ok(meetCall.path.indexOf("month=") === -1, "on 会议全量拉取（不传 month）");
    assert.strictEqual(meetCall.method, "GET", "会议数据只读 GET");
  }

  // 4) 完成/取消完成：all+done 同 ID 仅渲染一次；原 ID PATCH 更新，重复切换与刷新不复制
  {
    const data = DATA();
    const original = Object.assign({}, data.todos.find((t) => t.id === "t2"));
    const originalOther = Object.assign({}, data.todos.find((t) => t.id === "t1"));
    const on = await renderHome("on", data);
    const titleCount = (nodes) => nodes.filter((n) => n.props && n.props.key === "t2").length;
    assert.strictEqual(titleCount(on.nodes), 1, "view=all 与 view=done 的同 ID 待办只能渲染一次");
    const rerender = () => {
      on.react._reset();
      const tree = resolve(on.homeReg.comp(on.props));
      const nodes = [];
      walk(tree, nodes);
      return nodes;
    };
    const clickToggle = async (label) => {
      const nodes = rerender();
      const button = nodes.find((n) => n.type === "button" && n.props && n.props["aria-label"] === label);
      assert.ok(button, "必须找到状态按钮：" + label);
      button.props.onClick();
      await flush();
      return rerender();
    };
    let nodes = await clickToggle("标记为未完成：回客户邮件");
    assert.strictEqual(data.todos.find((t) => t.id === "t2").done, false, "取消完成必须持久化为 false");
    assert.strictEqual(titleCount(nodes), 1, "取消完成并刷新后仍只有一条");
    nodes = await clickToggle("标记为完成：回客户邮件");
    assert.strictEqual(data.todos.find((t) => t.id === "t2").done, true, "再次完成必须持久化为 true");
    nodes = await clickToggle("标记为未完成：回客户邮件");
    assert.strictEqual(data.todos.find((t) => t.id === "t2").done, false, "重复取消仍保持 false");
    assert.strictEqual(titleCount(nodes), 1, "重复切换后不得复制条目");
    assert.strictEqual(data.todos.length, 2, "切换前后待办总数不变");
    assert.strictEqual(new Set(data.todos.map((t) => t.id)).size, 2, "不得产生新 ID");
    const current = data.todos.find((t) => t.id === "t2");
    const nonStatus = (item) => Object.fromEntries(Object.entries(item).filter(([key]) => key !== "done" && key !== "doneAt"));
    assert.deepStrictEqual(nonStatus(current), nonStatus(original), "切换必须保留原 ID、标题、日期及其他全部字段");
    assert.deepStrictEqual(data.todos.find((t) => t.id === "t1"), originalOther, "其他待办不得被修改");
    const patches = on.fetchCalls.filter((c) => c.method === "PATCH");
    assert.strictEqual(patches.length, 3, "三次显式切换只产生三次原 ID PATCH");
    assert.ok(patches.every((c) => c.path === "/tidywork-api/todos/t2"), "所有状态更新均指向原 ID");
    assert.ok(!on.fetchCalls.some((c) => c.method === "POST"), "完成/取消完成不得调用新增 POST");
  }

  // 4b) 近期时间窗（最终口径）：成员资格只看日期范围（昨天为包含式下界，无上限），done 不单独排除；
  //     昨天逾期项完成后仍保留并划线沉底；窗口外 done/undone 都不显示；取消完成保留并恢复未完成排序。
  //     另覆盖 00:00 跨日链式刷新、定时器去重清理、徽标与列表一致、总数/唯一 ID 不复制、无写请求。
  {
    const TODAY = "2026-12-01";
    const YEST = "2026-11-30";
    const DAY_BEFORE = "2026-11-29";
    const FUTURE = "2026-12-03";
    const mk = (id, title, done, due) => ({ id, title, done, due, priority: "normal", category: "工作" });
    const data = {
      todos: [
        mk("a1", "今日未办", false, "today"),
        mk("a2", "今日已办", true, TODAY),
        mk("b1", "昨日未办", false, YEST),
        mk("b2", "昨日已办", true, YEST),
        mk("c1", "前日未办", false, DAY_BEFORE),
        mk("c2", "前日已办", true, DAY_BEFORE),
        mk("f1", "未来未办", false, FUTURE)
      ],
      done: [mk("a2", "今日已办", true, TODAY), mk("b2", "昨日已办", true, YEST), mk("c2", "前日已办", true, DAY_BEFORE)],
      meetings: [],
      notes: []
    };
    const clockNow = new Date(2026, 11, 1, 23, 59, 50); // T0 本地 2026-12-01 23:59:50
    const timers = makeTimers();
    const on = await renderHome("on", data, { now: clockNow, timers });

    const rerender = () => {
      on.react._reset();
      const tree = resolve(on.homeReg.comp(on.props));
      const ns = [];
      walk(tree, ns);
      return ns;
    };
    const rowKeys = (ns) => ns.filter((n) => n.props && typeof n.props.key === "string" && /^[abcf]\d$/.test(n.props.key)).map((n) => n.props.key);
    const findTab = (ns, label) => ns.find((n) => n.type === "button" && texts([n]).includes(label));
    const rowOf = (ns, id) => ns.find((n) => n.props && n.props.key === id);
    const subtree = (node) => { const out = []; const walk2 = (x) => { if (!x) return; out.push(x); const ch = x.children; (Array.isArray(ch) ? ch : ch ? [ch] : []).forEach(walk2); }; walk2(node); return out; };
    const struckThrough = (ns, id) => { const row = rowOf(ns, id); return row ? subtree(row).some((x) => x.props && x.props.style && x.props.style.textDecoration === "line-through") : false; };

    // T0 时间窗：昨天及以后在窗（a1/a2/b1/b2/f1）；前天出窗（c1/c2 无论 done 与否）
    let nodes = rerender();
    let keys = rowKeys(nodes);
    ["a1", "a2", "b1", "b2", "f1"].forEach((k) => assert.ok(keys.includes(k), "T0 在窗近期必须显示：" + k));
    ["c1", "c2"].forEach((k) => assert.ok(!keys.includes(k), "T0 窗口外不得显示：" + k));
    assert.ok(struckThrough(nodes, "b2"), "昨日已办保留时必须带完成划线样式");
    assert.ok(!struckThrough(nodes, "b1"), "昨日未办不得带完成划线");

    // 徽标计数与列表 key 数一致
    const recentBtn = findTab(nodes, "近期");
    const recentBadge = Number(texts([recentBtn]).find((x) => /^\d+$/.test(x)));
    assert.strictEqual(recentBadge, keys.length, "近期徽标计数必须与列表条目数一致");

    // 取消完成：b2 仍保留，恢复未完成排序与样式；PATCH 原 ID，不新增 POST
    const cancelBtn = nodes.find((n) => n.type === "button" && n.props && n.props["aria-label"] === "标记为未完成：昨日已办");
    assert.ok(cancelBtn, "必须找到 b2 的取消完成按钮");
    cancelBtn.props.onClick();
    await flush();
    nodes = rerender();
    keys = rowKeys(nodes);
    assert.ok(keys.includes("b2"), "取消完成后条目仍须保留在近期");
    assert.strictEqual(data.todos.find((t) => t.id === "b2").done, false, "取消完成持久化为 false");
    assert.ok(!struckThrough(nodes, "b2"), "取消完成后划线样式移除");
    // 再次完成：仍保留并回到完成样式
    const doneBtn = nodes.find((n) => n.type === "button" && n.props && n.props["aria-label"] === "标记为完成：昨日已办");
    doneBtn.props.onClick();
    await flush();
    nodes = rerender();
    keys = rowKeys(nodes);
    assert.ok(keys.includes("b2"), "再次完成后条目仍须保留");
    assert.ok(struckThrough(nodes, "b2"), "再次完成恢复划线样式");

    // 总数与唯一 ID 不复制；无新增 POST；状态更新只走原 ID PATCH
    assert.strictEqual(data.todos.length, 7, "切换前后待办总数不变");
    assert.strictEqual(new Set(data.todos.map((t) => t.id)).size, 7, "不得产生新 ID 或重复节点");
    assert.ok(!on.fetchCalls.some((c) => c.method === "POST"), "近期操作不得调用新增 POST");
    const b2Patches = on.fetchCalls.filter((c) => c.method === "PATCH" && c.path === "/tidywork-api/todos/b2");
    assert.strictEqual(b2Patches.length, 2, "取消/完成各一次原 ID PATCH");

    // 00:00 跨日刷新：挂载后仅一个跨日定时器（≥5s 视为跨日类，与侧边栏 120ms 等一次性定时器区分），指向次日本地 00:00
    const midnightTimers = () => timers.pending().filter((t) => t.ms >= 5000);
    assert.strictEqual(midnightTimers().length, 1, "近期挂载后只应有一个跨日定时器");
    const t0 = midnightTimers()[0];
    assert.ok(t0.ms >= 9000 && t0.ms <= 11000, "首次定时器应指向本地下一个 00:00（约 10s）");
    const getBaseline = on.fetchCalls.filter((c) => c.method === "GET").length;

    // 时钟拨到 T1（2026-12-02 00:00:05）后到点触发：复用现有 reload 只读 GET；随后链式重排下一天 00:00（约 24h）
    on.clock.ref.ms = new Date(2026, 11, 2, 0, 0, 5).getTime();
    timers.fire(timers.pendingIds().find((id) => timers.map.get(id) === t0));
    await flush();
    const getsAfterFire = on.fetchCalls.filter((c) => c.method === "GET").length;
    assert.ok(getsAfterFire > getBaseline, "到点后应触发一次 reload 只读 GET");
    assert.ok(!on.fetchCalls.some((c) => c.method !== "GET" && c.method !== "PATCH"), "跨日刷新不得产生 POST/DELETE 等写请求");
    assert.strictEqual(midnightTimers().length, 1, "到点重排后仍只保留一个次日定时器");
    const t1 = midnightTimers()[0];
    assert.ok(t1.ms >= 80000000 && t1.ms <= 90000000, "链式定时器应指向下一天 00:00（约 24h）");

    // T1 重算：b1/b2 变成两天前出窗；a1 今日、a2 昨天、f1 未来仍在窗
    nodes = rerender();
    keys = rowKeys(nodes);
    ["a1", "a2", "f1"].forEach((k) => assert.ok(keys.includes(k), "T1 仍在窗：" + k));
    ["b1", "b2", "c1", "c2"].forEach((k) => assert.ok(!keys.includes(k), "T1 已出窗：" + k));
    const recentBtnT1 = findTab(nodes, "近期");
    const recentBadgeT1 = Number(texts([recentBtnT1]).find((x) => /^\d+$/.test(x)));
    assert.strictEqual(recentBadgeT1, keys.length, "T1 徽标计数仍须与列表一致");

    // 切走近期：effect 清理，跨日定时器清空；切回近期重新调度，仍只一个
    const todayTab = findTab(nodes, "今天");
    todayTab.props.onClick();
    nodes = rerender();
    assert.strictEqual(midnightTimers().length, 0, "切走近期后跨日定时器必须清理");
    findTab(nodes, "近期").props.onClick();
    nodes = rerender();
    assert.strictEqual(midnightTimers().length, 1, "切回近期后重新调度一个定时器");

    // 卸载：跨日定时器全部清理
    on.react._cleanup();
    assert.strictEqual(midnightTimers().length, 0, "卸载后跨日定时器必须全部清理");

    // 其他标签口径不回归：今天标签只显示今日到期项
    findTab(nodes, "今天").props.onClick();
    nodes = rerender();
    const todayKeys = rowKeys(nodes);
    assert.ok(todayKeys.includes("a1"), "今天标签保留今日未办");
    assert.ok(!todayKeys.includes("f1"), "今天标签不得混入未来项");
    on.react._cleanup();
  }

  // 5) flag on + 空数据：onboard 三步引导出现；nextup 不出现；不崩溃
  {
    const empty = { todos: [], done: [], meetings: [], notes: [] };
    const { nodes, texts } = await renderHome("on", empty);
    assert.ok(nodes.find((n) => n.props && n.props.key === "onboard"), "on 全空时渲染三步引导");
    assert.ok(!nodes.find((n) => n.props && n.props.key === "nextup"), "无会议时不渲染 nextup");
    assert.ok(texts.includes("三步把工作台用起来"), "引导标题文案存在");
  }

  // 5) flag off + 空数据：基线空态，不出现引导卡片
  {
    const empty = { todos: [], done: [], meetings: [], notes: [] };
    const { nodes } = await renderHome("off", empty);
    assert.ok(!nodes.find((n) => n.props && n.props.key === "onboard"), "off 空态不渲染引导卡片");
  }

  // 6) 看板入口可达：待办 / 会议 / 笔记 / 归档四个面板均注册；home 打开会议面板的导航回调存在
  {
    const ctx = makeCtx();
    const { exports } = loadClient("on", DATA());
    exports.apply(ctx);
    const ids = ctx.registrations.filter((r) => r.meta && r.meta.name === "main").map((r) => r.meta.key);
    ["tidywork-home", "tidywork-todos", "tidywork-meetings", "tidywork-notes", "tidywork-archive"].forEach((id) => {
      assert.ok(ids.includes(id), "面板 " + id + " 必须保留");
    });
  }

  // 7) index.js：提示词口径不回灌直写 add；三直写 add 保持停用
  {
    assert.ok(indexCode.includes("导航第一，预填可选，禁止直接写库"), "WORKSPACE_PROMPT 必须保留禁止直写口径");
    assert.ok(!indexCode.includes("优先用工具"), "不得回灌 3.42 直写 add 口径");
    assert.ok(indexCode.includes("// const disposeTodo = ctx.tools.register(TODO_ADD_TOOL);"), "add_todo 保持停用");
    assert.ok(indexCode.includes("// const disposeMeeting = ctx.tools.register(MEETING_ADD_TOOL);"), "add_meeting 保持停用");
    assert.ok(indexCode.includes("// const disposeNote = ctx.tools.register(NOTE_ADD_TOOL);"), "add_note 保持停用");
  }

  console.log("M02 client 专项：全部通过");
}

main().catch((e) => { console.error(e); process.exit(1); });
