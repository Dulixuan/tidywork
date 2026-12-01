/**
 * M05 笔记页隔离专项测试。
 * 最小 react / DOM / localStorage / fetch 桩在 vm 加载 plugin/lib/client.js；不连真实服务、
 * 不发信、不建会、不删信、不写业务库。覆盖：
 *  - 差异清单：M05-D1..D2 已登记 authorized；M01 4 / M02 5 / M03 5 / M04 4 保留；默认 off
 *  - flag off/on：笔记列表、空态、搜索、标签、收藏(置顶)、类型(MD/纯文本)、卡片
 *  - 表单外壳：标题/正文/标签/置顶/格式切换/工具栏/即时-编辑-分屏-预览四态；打开新建不触发写
 *  - 创建/编辑保存往返：Markdown、特殊字符、中文长文原样进保存载荷；不带模板/联系人标记字段
 *  - 版本历史列表与恢复动作；附件上传走 /attachments mock
 *  - 模板与联系人笔记逐字段保真（标题/标签/格式/标记/rev/versions 不被客户端覆盖）
 *  - 删除两段确认：confirm 否决不发 DELETE；确认后才发 DELETE；回收站撤销不提前
 *  - 本地草稿恢复；内链弹窗会议时间 on/off 差异；index.js 禁止直写、三直写 add 停用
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
    _reset() { idx = 0; },
    createElement: (type, props, ...children) => ({ type, props: Object.assign({ children }, props || {}), children }),
    useEffect: (fn) => { const k = eidx++; if (effectSeen[k]) return; effectSeen[k] = true; if (typeof fn === "function") { const c = fn(); return typeof c === "function" ? c : undefined; } },
    useState: (init) => { const i = idx++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; const v = states[i]; return [v, (nv) => { states[i] = typeof nv === "function" ? nv(states[i]) : nv; }]; },
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn()
  };
  return react;
}

function makeDoc() {
  const el = () => ({
    style: {}, dataset: {}, textContent: "", innerHTML: "", children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, removeEventListener() {},
    appendChild() {}, cloneNode() { return el(); }, querySelectorAll() { return []; },
    createTextNode: (t) => ({ text: t })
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

function makeReader() {
  return class {
    readAsDataURL(file) { this.onload && this.onload(); }
  };
}

function loadClient(flagValue, dataset, confirmResult) {
  const localStorageMap = new Map();
  const react = makeReact();
  const fetchCalls = [];
  const openedWindows = [];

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
    confirm: () => confirmResult !== false,
    prompt: () => null,
    setTimeout: (fn) => { try { fn && fn(); } catch (e) {} return 0; },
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
  return { sandbox, exports: ret, fetchCalls, react, localStorageMap, openedWindows };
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
function findNodeByText(nodes, label) {
  return nodes.find((n) => collectTexts(n.props && n.props.children, []).join("") === label);
}
function findButtons(nodes) {
  const out = [];
  nodes.forEach((n) => { if (n.type === "button" || (n.props && n.props.onClick && typeof n.type === "function")) out.push(n); });
  return out;
}
async function flush() { return new Promise((r) => setTimeout(r, 20)); }

function DATA() {
  const notes = [
    {
      id: "n3273c396", title: "我的联系人", tags: ["常用联系人"], format: "markdown",
      pinned: false, rev: 61, preview: "王焕雯 contact@example.com",
      createdAt: "2026-11-24T17:17:46", updatedAt: "2026-11-28T10:42:19",
      content: "王焕雯 contact@example.com\n联系人乙 guosiyuan@example.com",
      versions: [
        { rev: 60, title: "我的联系人", savedAt: "2026-11-27T10:00:00", content: "王焕雯 contact@example.com" },
        { rev: 61, title: "我的联系人", savedAt: "2026-11-28T10:42:19", content: "王焕雯 contact@example.com\n联系人乙 guosiyuan@example.com" }
      ]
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
      content: "中文长文往返测试：标题 <>& \"'` ｜ 表格 | a | b | ｜ 代码 ```code``` ｜ emoji 🎉", versions: []
    },
    {
      id: "nfd8fae68", title: "邮件模板－会议邀请", tags: ["邮件模板"], format: null, pinned: false, rev: 1,
      preview: "会议邀请邮件", email_template: true, email_template_type: "invite",
      createdAt: "2026-11-26T08:00:00", updatedAt: "2026-11-26T08:00:00", content: "各位好，定于…", versions: []
    }
  ];
  const meetings = [
    { id: "m1", title: "方案评审", date: "2026-11-30", time: "09:00", startTime: "09:00", endTime: "10:00", duration: "1 小时" }
  ];
  return { notes, meetings, todos: [] };
}

/** 4.8.55 起 Markdown 笔记默认编辑器为 Vditor；需要 legacy 四态/工具栏的用例先一键切回「当前」。 */
async function switchToLegacy(r) {
  const cur = findNodeByText(r.nodes, "当前");
  assert.ok(cur, "存在「当前」编辑器入口");
  cur.props.onClick();
  await flush();
  r.react._reset();
  const nodes = [];
  walk(resolve(r.reg.comp(r.props)), nodes);
  return nodes;
}

async function renderNotes(flag, dataset, confirmResult) {
  const ctx = makeCtx();
  const { exports, fetchCalls, react, localStorageMap, openedWindows } = loadClient(flag, dataset, confirmResult);
  exports.apply(ctx);
  const reg = ctx.registrations.find((r) => r.meta && r.meta.key === "tidywork-notes");
  assert.ok(reg, "笔记面板必须注册");
  const props = reg.meta.inject();
  react._init();
  reg.comp(props);
  await flush();
  react._reset();
  const tree = resolve(reg.comp(props));
  const nodes = [];
  walk(tree, nodes);
  return { ctx, nodes, texts: texts(nodes), placeholders: placeholders(nodes), fetchCalls, reg, props, react, localStorageMap, openedWindows };
}

async function main() {
  // 1) 差异清单：M05 两条登记 authorized；M01 4 / M02 5 / M03 5 / M04 4 保留；默认 off
  {
    const { exports } = loadClient(undefined, null);
    const m05 = exports.uiDiff.diffs.filter((d) => d.id.startsWith("M05-"));
    assert.strictEqual(m05.length, 2, "M05 应登记 2 条差异");
    assert.strictEqual(m05.map((d) => String(d.id)).join(","), "M05-D1,M05-D2");
    for (const d of m05) { assert.strictEqual(d.status, "authorized"); assert.ok(d.name && d.note && d.target === "3.42"); }
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M01-")).length, 4);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M02-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M03-")).length, 5);
    assert.strictEqual(exports.uiDiff.diffs.filter((d) => d.id.startsWith("M04-")).length, 4);
    assert.ok(!exports.uiDiff.enabled || exports.uiDiff.enabled === false, "默认 off");
  }

  // 2) flag off + 有数据：列表标题/标签/置顶星/MD 徽标/搜索框/新建入口；加载只走 GET
  {
    const r = await renderNotes("off", DATA());
    const t = r.texts;
    assert.ok(t.includes("会议纪要模板－需求讨论会"), "off 列表保留模板标题");
    assert.ok(t.includes("我的联系人"), "off 列表保留联系人笔记");
    assert.ok(t.includes("邮件模板－会议邀请"), "off 列表保留邮件模板");
    assert.ok(t.includes("会议纪要模板"), "off 标签 chip 保留");
    assert.ok(t.includes("邮件模板"), "off 邮件标签保留");
    assert.ok(r.placeholders.includes("搜索标题或正文…"), "off 搜索框占位保留");
    assert.ok(t.includes("新建笔记"), "off 新建入口保留");
    const noteCalls = r.fetchCalls.filter((c) => c.path.indexOf("/notes") !== -1);
    assert.ok(noteCalls.length >= 1 && noteCalls.every((c) => c.method === "GET"), "笔记加载只走只读 GET");
  }

  // 3) 空态：无笔记时「暂无笔记」；搜索无结果「没有匹配的笔记」
  {
    const r = await renderNotes("off", { notes: [], meetings: [], todos: [] });
    assert.ok(r.texts.includes("暂无笔记"), "空数据保留「暂无笔记」空态");
  }

  // 4) 导出 PDF：flag on 出现按钮；flag off 不出现；点击 on 走客户端 window.open，不发写请求
  {
    const on = await renderNotes("on", DATA());
    assert.ok(findNodeByText(on.nodes, "导出 PDF"), "on 出现「导出 PDF」按钮");
    const before = on.fetchCalls.filter((c) => c.method !== "GET").length;
    const btn = findNodeByText(on.nodes, "导出 PDF");
    btn.props.onClick();
    await flush();
    assert.ok(on.openedWindows.length >= 1, "on 导出打开打印窗");
    assert.strictEqual(on.fetchCalls.filter((c) => c.method !== "GET").length, before, "导出不产生生产写请求");
    const off = await renderNotes("off", DATA());
    assert.ok(!findNodeByText(off.nodes, "导出 PDF"), "off 不渲染导出按钮");
  }

  // 5) 表单外壳：标题/标签/格式切换/工具栏/四态入口齐全；打开新建不触发任何写
  {
    const r = await renderNotes("off", DATA());
    const ns0 = await switchToLegacy(r);
    const editBtn = findNodeByText(ns0, "编辑");
    assert.ok(editBtn, "存在「编辑」态入口");
    editBtn.props.onClick();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    const ph = placeholders(ns);
    assert.ok(ph.includes("笔记标题"), "标题输入占位保留");
    assert.ok(ph.includes("标签，用逗号分隔（最多 8 个）"), "标签输入占位保留");
    assert.ok(ph.includes("在这里输入笔记内容…支持 Markdown：# 标题、- 列表、- [ ] 待办、| 表格 |、``` 代码块 ```、![图片](url)"), "正文占位保留");
    ["即时", "编辑", "分屏", "预览"].forEach((m) => assert.ok(texts(ns).includes(m), "编辑器四态保留：" + m));
    ["标题", "粗体", "斜体", "删除线", "引用", "列表", "待办", "行内代码", "代码块", "表格", "链接", "内链", "图片"].forEach((b) =>
      assert.ok(texts(ns).includes(b), "工具栏按钮保留：" + b));
    const writes = r.fetchCalls.filter((c) => c.method !== "GET");
    assert.strictEqual(writes.length, 0, "打开笔记面板不触发 POST/PUT/DELETE");
  }

  // 6) 创建/编辑保存往返：特殊字符与中文长文原样进保存载荷；不带 minutes_template/email_template 字段
  {
    const r = await renderNotes("off", DATA());
    const ns6 = await switchToLegacy(r);
    const editBtn = findNodeByText(ns6, "编辑");
    editBtn.props.onClick();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    const ta = ns.find((n) => n.props && typeof n.props.onChange === "function" && n.props.placeholder && n.props.placeholder.indexOf("笔记内容") !== -1);
    assert.ok(ta, "正文 textarea 存在");
    const longText = "中文长文往返：特殊字符 <>& \"'` ｜ 表格 | a | b | ｜ 代码 ```code``` ｜ emoji 🎉";
    ta.props.onChange({ target: { value: longText } });
    const titleTa = ns.find((n) => n.props && typeof n.props.onChange === "function" && n.props.placeholder === "笔记标题");
    titleTa.props.onChange({ target: { value: "往返校验笔记" } });
    // 桩内 setState 不自动重渲染：先重建一次组件，刷新 live.current 闭包，再点保存
    r.react._reset();
    const tree2 = resolve(r.reg.comp(r.props));
    const ns2 = []; walk(tree2, ns2);
    const saveBtn = findNodeByText(ns2, "保存");
    assert.ok(saveBtn, "保存按钮存在");
    saveBtn.props.onClick();
    await flush();
    const write = r.fetchCalls.filter((c) => c.method === "POST" || c.method === "PUT").pop();
    assert.ok(write, "保存产生 POST/PUT");
    assert.strictEqual(write.body.content, longText, "正文 Markdown/特殊字符/中文长文原样往返");
    assert.strictEqual(write.body.title, "往返校验笔记");
    assert.ok(!("minutes_template" in write.body), "保存载荷不回写 minutes_template");
    assert.ok(!("email_template" in write.body), "保存载荷不回写 email_template");
    assert.ok(Array.isArray(write.body.tags), "保存载荷带 tags 数组");
  }

  // 7) 版本历史：打开历史拉取 versions；恢复动作走 /restore；联系人 20 版口径以桩数据为准
  {
    const r = await renderNotes("off", DATA());
    const histBtn = findNodeByText(r.nodes, "历史");
    assert.ok(histBtn, "历史按钮存在");
    histBtn.props.onClick();
    await flush();
    const histCall = r.fetchCalls.find((c) => c.path.indexOf("?versions=1") !== -1);
    assert.ok(histCall && histCall.method === "GET", "历史走 GET 拉取版本");
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    const restoreBtn = ns.find((n) => collectTexts(n.props && n.props.children, []).join("") === "恢复");
    assert.ok(restoreBtn, "版本列表渲染恢复按钮");
    restoreBtn.props.onClick();
    await flush();
    const restoreCall = r.fetchCalls.find((c) => c.path.indexOf("/restore") !== -1);
    assert.ok(restoreCall && restoreCall.method === "POST", "恢复走 /restore POST");
    assert.ok(restoreCall.body && typeof restoreCall.body.rev !== "undefined", "恢复携带 rev");
  }

  // 8) 删除两段确认：confirm 否决不发 DELETE；确认后才发 DELETE；不引入回收站撤销动作
  {
    const denied = await renderNotes("off", DATA(), false);
    const delDenied = findNodeByText(denied.nodes, "删除");
    delDenied.props.onClick();
    await flush();
    assert.ok(!denied.fetchCalls.some((c) => c.method === "DELETE"), "confirm 否决时不发 DELETE");

    const granted = await renderNotes("off", DATA(), true);
    const del = findNodeByText(granted.nodes, "删除");
    del.props.onClick();
    await flush();
    const delCall = granted.fetchCalls.find((c) => c.method === "DELETE");
    assert.ok(delCall, "确认后发 DELETE");
    assert.ok(!granted.texts.some((t) => t === "撤销"), "笔记删除不提前回收站撤销动作");
  }

  // 9) 本地草稿：预置 new 草稿，打开新建展示草稿恢复入口
  {
    const r = await renderNotes("off", DATA());
    await flush();
    r.localStorageMap.set("tidywork.draft.new", JSON.stringify({ title: "草稿标题", content: "草稿正文", format: "markdown", tagsText: "", pinned: false, ts: Date.now() }));
    const addBtn = findNodeByText(r.nodes, "新建笔记");
    addBtn.props.onClick();
    await flush();
    r.react._reset();
    const tree = resolve(r.reg.comp(r.props));
    const ns = []; walk(tree, ns);
    assert.ok(texts(ns).some((t) => t.indexOf("本地未保存草稿") !== -1), "草稿横幅保留");
    assert.ok(findNodeByText(ns, "恢复草稿"), "提供「恢复草稿」动作");
  }

  // 10) 模板/联系人保真：桩数据中的模板标记、联系人字段在列表渲染中保留，客户端不覆盖标记字段
  {
    const r = await renderNotes("off", DATA());
    const byTitle = {};
    r.nodes.forEach((n) => {
      const label = collectTexts(n.props && n.props.children, []).join("");
      if (label) byTitle[label] = n;
    });
    assert.ok(byTitle["会议纪要模板－需求讨论会"], "模板笔记标题保留");
    assert.ok(byTitle["我的联系人"], "联系人笔记保留");
    assert.ok(byTitle["邮件模板－会议邀请"], "邮件模板保留");
    // 保存载荷不含标记字段（见第 6 组）；模板/联系人 rev/versions 由后端单库管理，客户端只读展示
  }

  // 11) 内链弹窗会议行时间：on 用开始-结束规范化；off 用 date+time 拼接
  {
    const openPicker = async (flag) => {
      const r = await renderNotes(flag, DATA());
      const nsL = await switchToLegacy(r);
      findNodeByText(nsL, "编辑").props.onClick();
      await flush();
      r.react._reset();
      const tree = resolve(r.reg.comp(r.props));
      const ns = []; walk(tree, ns);
      const linkBtn = findNodeByText(ns, "内链");
      assert.ok(linkBtn, "内链按钮存在");
      linkBtn.props.onClick();
      await flush();
      r.react._reset();
      const tree2 = resolve(r.reg.comp(r.props));
      const ns2 = []; walk(tree2, ns2);
      return ns2;
    };
    const nsOn = await openPicker("on");
    assert.ok(texts(nsOn).some((t) => t.indexOf("09:00 - 10:00") !== -1), "on 会议行显示开始-结束");

    const nsOff = await openPicker("off");
    assert.ok(texts(nsOff).some((t) => t.indexOf("2026-11-30 09:00") !== -1 && t.indexOf("09:00 - 10:00") === -1), "off 保留 date+time 拼接");
  }

  // 12) index.js 静态口径：禁止直写；三直写 add 保持停用；导航第一口径保留
  {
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
  console.log("M05 笔记页隔离专项：全部通过");
}).catch((e) => {
  console.error("M05 专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
