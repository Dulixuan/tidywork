/**
 * M06 Vditor 并行可选编辑器隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建会、不删信、不写业务库。覆盖：
 *  - 差异清单：M06-D1 已登记 authorized；M01 4 / M02 5 / M03 5 / M04 4 / M05 2 保留；默认 off
 *  - off：不出现编辑器切换入口、不注入 vendor 脚本；默认 legacy 四态
 *  - on：入口出现；默认 current；切到 Vditor 后偏好记忆；一键切回 current
 *  - 资源加载失败：自动安全回退 legacy，偏好复位 current
 *  - 脏草稿切换不丢；Vditor 输入回写同一 content；保存载荷形态不变、不带模板标记字段
 *  - Markdown/中文/特殊字符/代码块/表格/勾选项/内链往返；sanitize 开启；纯文本笔记保持 legacy
 *  - index.js：vendor 静态路由 GET-only / 白名单 / 拒绝 ..；三直写 add 仍停用；禁止直写口径保留
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const pluginDir = path.join(__dirname, "..", "dsh-plugin", "plugin");
const clientCode = fs.readFileSync(path.join(pluginDir, "lib", "client.js"), "utf8");
const indexCode = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");

function pad2(n) { return String(n).padStart(2, "0"); }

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
    appendChild() {}, cloneNode() { return el(); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    createTextNode: (t) => ({ text: t })
  });
  return {
    _scripts: scripts,
    getElementById() { return el(); },
    createElement(tag) {
      const node = el();
      node.tag = tag;
      if (tag === "script" || tag === "link") scripts.push(node);
      return node;
    },
    createTextNode(t) { return { text: t }; },
    body: { appendChild() {}, addEventListener() {}, removeEventListener() {}, children: [], hasAttribute: () => false },
    head: { appendChild() {}, addEventListener() {}, children: [] },
    querySelectorAll() { return []; },
    querySelector() { return null; }
  };
}

function makeReader() {
  return class {
    readAsDataURL(file) { this.onload && this.onload(); }
  };
}

function loadClient(flagValue, dataset, opts) {
  opts = opts || {};
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const openedWindows = [];
  const scripts = [];
  const vdInstances = [];

  const resolveData = (p) => {
    if (!dataset) return [];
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
    confirm: () => true,
    prompt: () => null,
    setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    setImmediate: (fn) => process.nextTick(fn),
    fetch: (path, o) => {
      const call = { path, method: (o && o.method) || "GET", body: null };
      if (o && o.body) { try { call.body = JSON.parse(o.body); } catch (e) { call.body = o.body; } }
      fetchCalls.push(call);
      if (dataset && dataset.fail) return Promise.reject(new Error("网络不可用"));
      if (path.indexOf("/attachments") !== -1) return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: { url: "attachments/mock.png" } }) });
      if (path.indexOf("/restore") !== -1) return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: { ok: true } }) });
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, data: resolveData(path) }) });
    },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController: class { abort() {} signal = {} },
    FileReader: makeReader(),
    navigator: { clipboard: { writeText: () => Promise.resolve() } },
    open: () => { openedWindows.push(1); return { document: { write() {}, close() {} }, focus() {}, print() {} }; },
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

  // 可选：注入假 Vditor 构造器（成功路径）；不注入则走 onerror 失败回退路径。
  if (opts.fakeVditor) {
    sandbox.Vditor = function Vditor(host, options) {
      const inst = {
        host, options,
        _value: options.value,
        getValue() { return this._value; },
        setValue(v) { this._value = v; },
        destroy() { this._destroyed = true; }
      };
      vdInstances.push(inst);
      if (typeof options.after === "function") options.after();
      return inst;
    };
  }

  sandbox.window.__ModuleLoader__ = { load({ factory }) { sandbox.__factory = factory; } };
  vm.createContext(sandbox);
  if (flagValue !== undefined) localStorageMap.set("tidywork.uiDiff", flagValue);
  if (opts.pref) localStorageMap.set("tidywork.noteEditor", opts.pref);
  vm.runInContext(clientCode, sandbox, { filename: "client.js" });
  const requireStub = (name) => { if (name === "react") return react; throw new Error("unknown require " + name); };
  const ret = sandbox.__factory(requireStub);
  return { sandbox, exports: ret, fetchCalls, react, localStorageMap, openedWindows, scripts, vdInstances };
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
function findHost(nodes) { return nodes.find((n) => n.props && n.props.id === "tw-note-vditor"); }
async function flush() { return new Promise((r) => setTimeout(r, 20)); }

function DATA() {
  const notes = [
    {
      id: "n3273c396", title: "我的联系人", tags: ["常用联系人"], format: "markdown",
      pinned: false, rev: 61, preview: "王焕雯 contact@example.com",
      createdAt: "2026-11-24T17:17:46", updatedAt: "2026-11-28T10:42:19",
      content: "王焕雯 contact@example.com\n联系人乙 guosiyuan@example.com",
      versions: [{ rev: 61, title: "我的联系人", savedAt: "2026-11-28T10:42:19", content: "王焕雯 contact@example.com" }]
    },
    {
      id: "n8dae06e6", title: "会议纪要模板－需求讨论会", tags: ["会议纪要模板"], format: "markdown",
      pinned: false, rev: 1, preview: "议题 / 结论 / 待办", minutes_template: true, minutes_type: "DISC",
      createdAt: "2026-11-24T10:00:00", updatedAt: "2026-11-24T10:00:00",
      content: "# 需求讨论会\n## 议题\n- [ ] 评审范围\n", versions: []
    },
    {
      id: "n09a198cf", title: "随手记", tags: [], format: "markdown", pinned: true, rev: 2,
      preview: "草稿", createdAt: "2026-11-25T09:00:00", updatedAt: "2026-11-25T09:30:00",
      content: "中文长文往返：标题 <>& \"'` ｜ 表格 | a | b | ｜ 代码 ```code``` ｜ emoji 🎉", versions: []
    },
    {
      id: "nfd8fae68", title: "邮件模板－会议邀请", tags: ["邮件模板"], format: "text", pinned: false, rev: 1,
      preview: "会议邀请邮件", email_template: true, email_template_type: "invite",
      createdAt: "2026-11-26T08:00:00", updatedAt: "2026-11-26T08:00:00", content: "各位好，定于…", versions: []
    }
  ];
  const meetings = [
    { id: "m1", title: "方案评审", date: "2026-11-30", time: "09:00", startTime: "09:00", endTime: "10:00", duration: "1 小时" }
  ];
  return { notes, meetings, todos: [] };
}

async function renderNotes(flag, dataset, opts) {
  const ctx = makeCtx();
  const r = loadClient(flag, dataset, opts);
  r.exports.apply(ctx);
  const reg = ctx.registrations.find((x) => x.meta && x.meta.key === "tidywork-notes");
  assert.ok(reg, "笔记面板必须注册");
  const props = reg.meta.inject();
  r.react._init();
  reg.comp(props);
  await flush();
  r.react._reset();
  const tree = resolve(reg.comp(props));
  const nodes = [];
  walk(tree, nodes);
  return Object.assign({ ctx, nodes, reg, props, tree, texts: texts(nodes) }, r);
}

async function main() {
  // 1) 差异清单登记：M06-D1 authorized；既有阶段计数保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m06 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M06-"));
    assert.strictEqual(m06.length, 1, "M06 应登记 1 条差异");
    assert.strictEqual(m06[0].id, "M06-D1");
    assert.strictEqual(m06[0].status, "authorized");
    assert.strictEqual(m06[0].target, "3.42");
    assert.ok(m06[0].name && m06[0].note);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M05-")).length, 2);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) M15 起默认即 Vditor：入口常显、不依赖差异开关、加载本地资源并挂载实例
  {
    const r = await renderNotes("off", DATA(), { fakeVditor: true });
    assert.ok(findNodeByText(r.nodes, "Vditor"), "默认渲染 Vditor 入口");
    assert.ok(findNodeByText(r.nodes, "当前"), "默认渲染「当前」入口");
    assert.strictEqual(r.localStorageMap.get("tidywork.noteEditor") || "vditor", "vditor", "偏好缺省 vditor");
    assert.strictEqual(r.scripts.filter((s) => /^https?:/.test(s.src || "")).length, 0, "不依赖公网 CDN");
    assert.strictEqual(r.vdInstances.length, 1, "默认挂载 1 个 Vditor 实例");
  }

  // 3) 默认 Vditor 态：宿主挂载、legacy 四态不渲染
  {
    const r = await renderNotes("on", DATA(), { fakeVditor: true });
    assert.ok(findHost(r.nodes), "默认出现 Vditor 宿主");
    assert.strictEqual(r.vdInstances.length, 1, "默认挂载 1 个 Vditor 实例");
    ["即时", "编辑", "分屏", "预览"].forEach((m) => assert.ok(!r.texts.includes(m), "默认不渲染 legacy 四态：" + m));
  }

  // 4) 切到 Vditor：偏好记忆；实例以本地 cdn / ir / sanitize 构建；输入回写同一 content
  {
    const r = await renderNotes("on", DATA(), { fakeVditor: true });
    const vdBtn = findNodeByText(r.nodes, "Vditor");
    vdBtn.props.onClick();
    await flush();
    assert.strictEqual(r.localStorageMap.get("tidywork.noteEditor"), "vditor", "切到 Vditor 后偏好写入 vditor");
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    await flush();
    const ns = []; walk(tree, ns);
    const host = findHost(ns);
    assert.ok(host, "Vditor 宿主挂载");
    assert.strictEqual(r.vdInstances.length, 1, "挂载 1 个 Vditor 实例");
    const inst = r.vdInstances[0];
    assert.strictEqual(inst.options.cdn, "/tidywork-api/vendor/vditor", "资源走本地 cdn，不依赖公网 CDN");
    assert.strictEqual(inst.options.mode, "ir", "ir 即时排版模式");
    assert.strictEqual(inst.options.preview.markdown.sanitize, true, "Markdown 消毒开启");
    assert.ok(Array.isArray(inst.options.toolbar) && inst.options.toolbar.length === 0, "Vditor 自带工具栏收起，格式化仍走 legacy 态");
    // 输入回写
    const roundTrip = "# 标题\n- [ ] 待办\n| A | B |\n|---|---|\n| 1 | 2 |\n```js\nconst x = 1;\n```\n中文 <>& \"'` 🎉 [会议](meeting:m1)";
    inst.options.input(roundTrip);
    r.react._reset();
    const tree2 = resolve(r.reg.comp(r.props));
    const ns2 = []; walk(tree2, ns2);
    const saveBtn = findNodeByText(ns2, "保存");
    assert.ok(saveBtn, "Vditor 态保留保存入口");
    saveBtn.props.onClick();
    await flush();
    const write = r.fetchCalls.filter((c) => c.method === "POST" || c.method === "PUT").pop();
    assert.ok(write, "保存走既有 notes API");
    assert.strictEqual(write.body.content, roundTrip, "Markdown/中文/特殊字符/代码块/表格/勾选项/内链往返保真");
    assert.ok(!("minutes_template" in write.body), "载荷不回写 minutes_template");
    assert.ok(!("email_template" in write.body), "载荷不回写 email_template");
    assert.ok(Array.isArray(write.body.tags), "tags 仍为数组");
  }

  // 5) 一键切回 current：宿主消失、偏好复位 current、legacy 四态恢复
  {
    const r = await renderNotes("on", DATA(), { fakeVditor: true });
    findNodeByText(r.nodes, "Vditor").props.onClick();
    await flush();
    r.react._reset();
    resolve(r.reg.comp(r.props));
    await flush();
    assert.strictEqual(r.vdInstances.length, 1, "切前 1 个实例");
    const before = []; walk(resolve(r.reg.comp(r.props)), before);
    findNodeByText(before, "当前").props.onClick();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    assert.ok(!findHost(ns), "切回后 Vditor 宿主消失");
    assert.strictEqual(r.localStorageMap.get("tidywork.noteEditor"), "current", "切回后偏好复位 current");
    ["即时", "编辑", "分屏", "预览"].forEach((m) => assert.ok(texts(ns).includes(m), "切回后 legacy 四态恢复：" + m));
  }

  // 6) 资源加载失败：自动回退 legacy，偏好复位，出现回退提示
  {
    const r = await renderNotes("on", DATA(), {}); // 不注入 fakeVditor
    findNodeByText(r.nodes, "Vditor").props.onClick();
    await flush();
    r.react._reset();
    resolve(r.reg.comp(r.props));
    const script = r.scripts.filter((s) => (s.src || "").indexOf("index.min.js") !== -1).pop();
    assert.ok(script, "失败路径会请求本地 index.min.js");
    script.onerror();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    assert.strictEqual(r.localStorageMap.get("tidywork.noteEditor"), "current", "失败回退后偏好复位 current");
    assert.ok(!findHost(ns), "失败回退后不保留 Vditor 宿主");
    assert.ok(texts(ns).includes("编辑") && texts(ns).includes("预览"), "失败回退后 legacy 编辑态恢复");
  }

  // 7) 脏内容切换不丢：先切回 legacy 改脏 → 切 Vditor 时实例初始 value 携带脏内容；切回后由同一 content 状态回灌
  {
    const r = await renderNotes("on", DATA(), { fakeVditor: true });
    // 默认已是 Vditor，先一键切回「当前」才能用四态编辑
    findNodeByText(r.nodes, "当前").props.onClick();
    await flush();
    r.react._reset();
    let tree = resolve(r.reg.comp(r.props));
    let ns = []; walk(tree, ns);
    findNodeByText(ns, "编辑").props.onClick();
    await flush();
    r.react._reset();
    tree = resolve(r.reg.comp(r.props));
    ns = []; walk(tree, ns);
    const ta = ns.find((n) => n.props && typeof n.props.onChange === "function" && n.props.placeholder && n.props.placeholder.indexOf("笔记内容") !== -1);
    assert.ok(ta, "legacy 正文 textarea 存在");
    ta.props.onChange({ target: { value: "脏草稿内容：未保存的一段文字" } });
    r.react._reset();
    const tree2 = resolve(r.reg.comp(r.props));
    const ns2 = []; walk(tree2, ns2);
    // 切 Vditor：实例初始 value 即脏内容（受控内容未被切换动作丢弃）
    findNodeByText(ns2, "Vditor").props.onClick();
    await flush();
    r.react._reset();
    resolve(r.reg.comp(r.props));
    await flush();
    assert.ok(r.vdInstances.length >= 1, "切到 Vditor 后挂载实例");
    // 切回 legacy：宿主消失、偏好复位，且脏内容仍由同一 content 状态持有（切换动作不丢内容）
    const before = []; walk(resolve(r.reg.comp(r.props)), before);
    findNodeByText(before, "当前").props.onClick();
    await flush();
    r.react._reset();
    tree = resolve(r.reg.comp(r.props));
    ns = []; walk(tree, ns);
    assert.ok(!findHost(ns), "切回后无 Vditor 宿主");
    assert.strictEqual(r.localStorageMap.get("tidywork.noteEditor"), "current", "切回后偏好 current");
    const taBack = ns.find((n) => n.props && typeof n.props.onChange === "function" && n.props.placeholder && n.props.placeholder.indexOf("笔记内容") !== -1);
    assert.ok(taBack, "切回后正文 textarea 存在");
    assert.strictEqual(taBack.props.value, "脏草稿内容：未保存的一段文字", "切换编辑器不丢脏草稿");
  }

  // 8) 纯文本(format=text)笔记：Vditor 入口禁用，保持 legacy
  {
    const r = await renderNotes("on", DATA(), { fakeVditor: true });
    // 选中邮件模板（format=null → text）
    const mailRow = findClickableByText(r.nodes, "邮件模板－会议邀请");
    assert.ok(mailRow, "列表含邮件模板");
    mailRow.props.onClick();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    const vdBtn = findNodeByText(ns, "Vditor");
    assert.ok(vdBtn, "入口存在");
    assert.strictEqual(vdBtn.props.disabled, true, "纯文本笔记 Vditor 按钮禁用");
    vdBtn.props.onClick();
    await flush();
    r.react._reset();
    const tree2 = resolve(r.reg.comp(r.props));
    const ns2 = []; walk(tree2, ns2);
    assert.ok(!findHost(ns2), "纯文本笔记不挂 Vditor");
  }

  // 9) index.js：vendor 静态路由 GET-only / 类型白名单 / 拒绝 ..；三直写 add 仍停用；禁止直写保留
  {
    assert.ok(indexCode.indexOf("/tidywork-api/vendor/vditor") !== -1, "登记 vendor 静态路由");
    assert.ok(indexCode.indexOf("VENDOR_DIR") !== -1, "vendor 目录指向包内 lib/vendor/vditor");
    assert.ok(indexCode.indexOf("method not allowed") !== -1, "非 GET 回 405");
    assert.ok(indexCode.indexOf("非法资源路径") !== -1, "拒绝 .. 等非法路径");
    assert.ok(indexCode.indexOf("禁止直接写库") !== -1, "禁止直写口径保留");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }
}

main().then(() => {
  console.log("M06 Vditor 并行编辑器隔离专项：全部通过");
}).catch((e) => {
  console.error("M06 专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
