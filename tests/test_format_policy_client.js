/**
 * 笔记格式策略补丁前端隔离专项（vm 最小桩加载，不连真实服务、不写生产库）。
 * 冻结范围：
 *  - 手动新建空白笔记默认 text；草稿恢复缺失/非法 format 回落 text；打开已有笔记保留其有效 format
 *  - 手动切换只改 format 解释方式，不调 setContent 转换正文
 *  - 保存 body 携带当前 format；两个 PDF 入口（M05 打印 / M10 下载）保留
 *  - 静态口径：无残留 markdown 硬编码默认；三直写 add 停用；未新增 scan/rsvp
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
  return {
    _states: () => states,
    _init() { states = []; idx = 0; eidx = 0; effectSeen.length = 0; },
    _reset() { idx = 0; },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => { const k = eidx++; if (effectSeen[k]) return; effectSeen[k] = true; if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn()
  };
}

function loadClient() {
  const localStorageMap = new Map();
  const react = makeReact();
  const el = () => ({ style: {}, dataset: {}, textContent: "", innerHTML: "", children: [], classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, removeEventListener() {}, appendChild(c) { this.children.push(c); }, cloneNode() { return el(); }, querySelectorAll() { return []; }, querySelector() { return null; }, createTextNode: (t) => ({ text: t }) });
  const sandbox = {
    console, confirm: () => true, prompt: () => null,
    setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, data: [] }) }),
    MutationObserver: class { observe() {} disconnect() {} }, AbortController: class { abort() {} signal = {} },
    FileReader: class { readAsDataURL() {} }, Blob: class { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: () => "blob:mock", revokeObjectURL() {} },
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    open: () => ({ document: { write() {}, close() {} }, focus() {}, print() {} }),
    localStorage: { getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null), setItem: (k, v) => localStorageMap.set(k, String(v)), removeItem: (k) => localStorageMap.delete(k) },
    document: { getElementById: () => el(), createElement: () => el(), createTextNode: (t) => ({ text: t }), body: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [] }, head: { appendChild() {}, addEventListener() {}, children: [] }, querySelectorAll() { return []; }, querySelector() { return null; } },
    window: { innerWidth: 1200, addEventListener() {}, removeEventListener() {} },
    globalThis: {}
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {}; sandbox.removeEventListener = () => {};
  sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
  vm.createContext(sandbox);
  vm.runInContext(clientCode, sandbox, { filename: "client.js" });
  const ret = sandbox.__factory((name) => { if (name === "react") return react; throw new Error("unknown " + name); });
  return { sandbox, exports: ret, react, localStorageMap };
}

async function main() {
  // 1) 默认与回退口径：空白新建 / 草稿恢复默认 text；无残留 markdown 硬编码默认
  {
    assert.ok(/useState\("text"\)/.test(clientCode), "初始状态默认 text");
    assert.ok(/setFormat\("text"\)/.test(clientCode), "openAdd 新建默认 text");
    assert.ok(!/setFormat\("markdown"\)/.test(clientCode), "无新建默认 markdown 残留");
    assert.ok(!/useState\("markdown"\)/.test(clientCode), "无初始 markdown 残留");
    assert.ok(/draft\.format === "markdown" \? "markdown" : "text"/.test(clientCode), "草稿恢复缺失/非法回落 text");
    assert.ok(/n\.format === "markdown" \? "markdown" : "text"/.test(clientCode), "打开旧笔记缺失 format 回落 text");
  }

  // 2) 手动切换：只 setFormat，不调 setContent 转换正文
  {
    const switchLine = clientCode.split(/\r?\n/).find((l) => l.indexOf("const next = format ===") !== -1);
    assert.ok(switchLine, "存在 format 切换按钮");
    assert.ok(switchLine.indexOf("setFormat(next)") !== -1, "切换调用 setFormat");
    assert.ok(switchLine.indexOf("setContent") === -1, "切换不重写正文 setContent");
  }

  // 3) 保存 body 携带当前 format
  {
    assert.ok(/format: l\.format/.test(clientCode), "保存请求 body 携带 format");
  }

  // 4) 两个 PDF 入口保留
  {
    assert.ok(clientCode.indexOf("printNotePdf") !== -1, "M05 打印入口函数保留");
    assert.ok(clientCode.indexOf("/pdf") !== -1, "M10 后端下载路径保留");
  }

  // 5) vm 桩加载不崩；apply 注册不依赖真实服务
  {
    const { exports } = loadClient();
    const ctx = {
      slots: { inject() {}, register() {} },
      registrations: [],
      locale: { register() {}, bind: () => (k) => k },
      layout: { selectPanel() {}, panelInfo: { getSnapshot: () => ({}), subscribe: () => () => {} } },
      workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create: async () => ({ workspaceId: "ws-new", sessionIds: [] }) },
      uiWorkspace: { connectWorkspace: async () => "sid-1", openSession() {} },
      sessions: null,
      effect(fn) { if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } }
    };
    exports.apply(ctx);
    assert.ok(exports.uiDiff && Array.isArray(exports.uiDiff.diffs), "uiDiff 清单可读");
  }

  // 6) 静态口径：三直写 add 停用；未新增 scan/rsvp
  {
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
  console.log("格式策略补丁前端隔离专项：全部通过");
}).catch((e) => {
  console.error("格式策略前端专项失败：", e && e.message ? e.message : e);
  console.error(e && e.stack ? e.stack : "");
  process.exit(1);
});
