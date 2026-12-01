/**
 * M01 外壳 / 工作项 / fallback / 普通会话路由隔离专项测试。
 * 用最小 react / DOM / localStorage 桩在 vm 里加载 plugin/lib/client.js，不连真实服务、
 * 不发信、不删信、不写业务库。覆盖：
 *  - 宿主契约 inject 五槽不变（不回灌 sessions）；UI 差异清单登记与默认 off
 *  - flag off：品牌槽位保留基线注册；今日工作项走基线链路；归档面板仍在导航
 *  - flag on：品牌槽位交回宿主；3.42 今日会话链路；服务不可用走页内 fallback
 *  - installNewSessionRouting：缺服务不接入；显式 workspaceId / prompt 原样放行；
 *    普通会话走 sessions.create，创建失败退回宿主原行为
 *  - index.js：WORKSPACE_PROMPT 仍是「导航第一/预填可选/禁止直写」；三直写 add 保持停用
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const pluginDir = path.join(__dirname, "..", "dsh-plugin", "plugin");
const clientCode = fs.readFileSync(path.join(pluginDir, "lib", "client.js"), "utf8");
const indexCode = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");

function makeReact() {
  const createElement = (type, props, ...children) => ({ type, props: props || {}, children });
  return {
    createElement,
    useEffect: (fn) => { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn()
  };
}

function makeDoc() {
  const store = new Map();
  const el = () => ({
    style: {}, dataset: {}, textContent: "", children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, addEventListener() {}, removeEventListener() {},
    appendChild() {}, createTextNode: (t) => ({ text: t })
  });
  return {
    _store: store,
    getElementById(id) { if (!store.has(id)) store.set(id, el()); return store.get(id); },
    createElement() { return el(); },
    createTextNode(t) { return { text: t }; },
    body: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [] },
    head: { appendChild() {}, addEventListener() {}, children: [] },
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
}

function loadClient(flagValue) {
  const localStorageMap = new Map();
  const react = makeReact();
  const sandbox = {
    console,
    setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: () => Promise.reject(new Error("isolated: no network")),
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    localStorage: {
      getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
      setItem: (k, v) => localStorageMap.set(k, String(v)),
      removeItem: (k) => localStorageMap.delete(k)
    },
    document: makeDoc(),
    window: {},
    globalThis: {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
  vm.createContext(sandbox);
  if (flagValue !== undefined) localStorageMap.set("tidywork.uiDiff", flagValue);
  vm.runInContext(clientCode, sandbox, { filename: "client.js" });
  const requireStub = (name) => { if (name === "react") return react; throw new Error("unknown require " + name); };
  const factory = sandbox.__factory;
  const ret = factory(requireStub);
  return { sandbox, exports: ret, localStorageMap };
}

function makeCtx(over = {}) {
  const registrations = [];
  const injected = {};
  const slots = {
    inject(name, reg) { injected[name] = reg; if (typeof reg === "function") reg(); },
    register(meta, comp) { registrations.push({ meta, comp }); }
  };
  const snap = { items: [{ title: "tidywork", createdAt: "2026-01-01T00:00:00Z", workspaceId: "ws-1", sessionIds: [] }] };
  const base = {
    slots,
    registrations,
    locale: { register() {}, bind: () => (k) => k },
    layout: { selectPanel(id) { base._panel = id; }, panelInfo: { getSnapshot: () => ({}), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => snap }, create: async () => ({ workspaceId: "ws-new", sessionIds: [] }) },
    uiWorkspace: {
      pickDirectory: async () => "/tmp/tidywork",
      listDirectory: async () => ({ home: "/tmp" }),
      createDirectory: async () => "/tmp/tidywork",
      connectWorkspace: async () => "sid-connected",
      openSession(id) { base._opened = id; }
    },
    sessions: null,
    effect(fn) { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    _panel: null,
    _opened: null
  };
  return Object.assign(base, over);
}

async function main() {
  // 1) 宿主契约：inject 仍是五槽，不回灌 sessions
  {
    const { exports } = loadClient(undefined);
    assert.strictEqual(exports.inject.join(","), "slots,locale,layout,workspaces,uiWorkspace");
    assert.ok(!exports.inject.includes("sessions"), "inject 不得新增 sessions 宿主契约");
  }

  // 2) 差异清单：M01 四条已授权差异仍在，默认 off，开关键固定（M02 条目另行在 M02 专项核对）
  {
    const { exports } = loadClient(undefined);
    assert.strictEqual(exports.uiDiff.key, "tidywork.uiDiff");
    const m01 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-"));
    assert.strictEqual(m01.length, 4);
    for (const d of exports.uiDiff.diffs) {
      assert.strictEqual(d.status, "authorized");
      assert.ok(d.id && d.name && d.note);
    }
  }

  // 3) flag off：品牌槽位按基线注册；归档面板仍在侧边导航；今日工作项走基线链路
  {
    const ctx = makeCtx();
    const { exports } = loadClient("off");
    exports.apply(ctx);
    const brandMark = ctx.registrations.find((r) => r.meta.name === "sidebar.brand.mark");
    const brandName = ctx.registrations.find((r) => r.meta.name === "sidebar.brand.name");
    assert.ok(brandMark, "flag off 应保留基线品牌 mark 槽位");
    assert.ok(brandName, "flag off 应保留基线品牌 name 槽位");
    const panelIds = ctx.registrations.filter((r) => r.meta.name === "sidebar.panellist").map((r) => r.meta.id);
    assert.deepStrictEqual(panelIds.sort(), ["tidywork-archive", "tidywork-home", "tidywork-meetings", "tidywork-notes", "tidywork-todos"].sort());
    assert.ok(panelIds.includes("tidywork-archive"), "当前独有归档面板必须保留清晰可达入口");

    const homeReg = ctx.registrations.find((r) => r.meta.key === "tidywork-home");
    const props = homeReg.meta.inject();
    let fallbackCalled = false;
    props.openTodayWork(() => { fallbackCalled = true; });
    await awaitFlush();
    assert.strictEqual(ctx._opened, "sid-connected");
    assert.strictEqual(fallbackCalled, false, "基线链路不使用页内 fallback");
  }

  // 4) flag on：品牌槽位交回宿主（不注册）；3.42 链路打开今日会话
  {
    const ctx = makeCtx();
    const { exports } = loadClient("on");
    exports.apply(ctx);
    const brandMark = ctx.registrations.find((r) => r.meta.name === "sidebar.brand.mark");
    const brandName = ctx.registrations.find((r) => r.meta.name === "sidebar.brand.name");
    assert.ok(!brandMark, "flag on 不应再遮蔽品牌 mark");
    assert.ok(!brandName, "flag on 不应再遮蔽品牌 name");
    const homeReg = ctx.registrations.find((r) => r.meta.key === "tidywork-home");
    const props = homeReg.meta.inject();
    let fallbackCalled = false;
    await awaitProps(props.openTodayWork(() => { fallbackCalled = true; }));
    assert.strictEqual(ctx._opened, "sid-connected");
    assert.strictEqual(fallbackCalled, false);
  }

  // 5) flag on + 服务不可用：openTodayWorkItem 走页内 fallback，不崩溃、不 toast-only
  {
    const ctx = makeCtx({ workspaces: null, uiWorkspace: null });
    const { exports } = loadClient("on");
    exports.apply(ctx);
    const homeReg = ctx.registrations.find((r) => r.meta.key === "tidywork-home");
    const props = homeReg.meta.inject();
    let fallbackCalled = false;
    await awaitProps(props.openTodayWork(() => { fallbackCalled = true; }));
    assert.strictEqual(fallbackCalled, true, "服务不可用必须触发页内 fallback");
    assert.strictEqual(ctx._opened, null);
  }

  // 6) installNewSessionRouting：缺 startSession 服务时不接入（flag on）
  {
    const ctx = makeCtx();
    delete ctx.uiWorkspace.startSession;
    const { exports } = loadClient("on");
    exports.apply(ctx);
    assert.ok(!ctx.uiWorkspace.__tidyworkRouted, "uiWorkspace.startSession 缺失时不得接入路由");
  }

  // 7) installNewSessionRouting：显式 workspaceId / prompt 原样放行；普通会话走 create；失败回退宿主
  {
    let origCalls = [];
    let createCalls = [];
    const ctx = makeCtx();
    const uw = ctx.uiWorkspace;
    uw.startSession = function (workspaceId, options) { origCalls.push({ workspaceId, options }); };
    ctx.sessions = {
      list: { getSnapshot: () => ({ byId: {} }) },
      create: async (opts) => { createCalls.push(opts); return "sid-plain"; },
      using: async () => ({ ok: true })
    };
    const { exports } = loadClient("on");
    exports.apply(ctx);
    assert.ok(uw.__tidyworkRouted, "服务可用时应接入路由");

    // 显式 workspaceId 原样放行，不走普通会话创建
    uw.startSession("ws-9", {});
    assert.deepStrictEqual(origCalls.pop(), { workspaceId: "ws-9", options: {} });
    assert.strictEqual(createCalls.length, 0);

    // 带 prompt 的预填入口原样放行
    uw.startSession(undefined, { prompt: "hi" });
    assert.deepStrictEqual(origCalls.pop(), { workspaceId: undefined, options: { prompt: "hi" } });
    assert.strictEqual(createCalls.length, 0);

    // 普通新会话 → sessions.create({}) → openSession
    uw.startSession(undefined, {});
    await awaitFlush();
    const createdOpts = createCalls.pop();
    assert.ok(createdOpts && typeof createdOpts === "object");
    assert.strictEqual(Object.keys(createdOpts).length, 0);
    assert.strictEqual(ctx._opened, "sid-plain");

    // create 失败 → 退回宿主原行为
    ctx.sessions.create = async () => { throw new Error("宿主会话服务不可用"); };
    origCalls = [];
    uw.startSession(undefined, {});
    await awaitFlush();
    assert.deepStrictEqual(origCalls.pop(), { workspaceId: undefined, options: {} });
  }

  // 8) index.js：提示词口径不回灌直写 add；三直写 add 保持停用
  {
    assert.ok(indexCode.includes("导航第一，预填可选，禁止直接写库"), "WORKSPACE_PROMPT 必须保留禁止直写口径");
    assert.ok(!indexCode.includes("优先用工具"), "不得回灌 3.42 直写 add 口径");
    assert.ok(indexCode.includes("// const disposeTodo = ctx.tools.register(TODO_ADD_TOOL);"), "add_todo 保持停用");
    assert.ok(indexCode.includes("// const disposeMeeting = ctx.tools.register(MEETING_ADD_TOOL);"), "add_meeting 保持停用");
    assert.ok(indexCode.includes("// const disposeNote = ctx.tools.register(NOTE_ADD_TOOL);"), "add_note 保持停用");
  }

  console.log("M01 client 专项：全部通过");
}

// 让 Promise 微任务排空（桩里 setTimeout 同步执行，但 create/openSession 走 async）
function awaitFlush() {
  return new Promise((r) => setTimeout(r, 20));
}
// openTodayWork 返回 Promise；兼容同步/异步
function awaitProps(p) { return Promise.resolve(p).then(() => new Promise((r) => setImmediate(r))); }

main().catch((e) => { console.error(e); process.exit(1); });
