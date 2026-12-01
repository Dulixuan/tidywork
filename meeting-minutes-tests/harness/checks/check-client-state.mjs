// 独立复核：真实加载生产 dsh-plugin/plugin/lib/client.js（内存副本锚点暴露闭包内组件，不改生产文件），
// 在轻量 React 运行时实例化生产 MinutesModal，用隔离 fetch 桩驱动渲染级交互：
// 入口资格 → 上传/可编辑文字稿 → 第一次确认 → 类型推荐/七类改选（不重新上传）→ 返回改稿 →
// 第二次确认 → 防重复点击 → 失败恢复 → 重载恢复 → 历史下载；冲突提示/人工改选/确认门槛。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { join } from "node:path";
import {
  registerTools, scenarios, PROJECT, summarize, newCase, finalizeCase,
  evaluateProbe, transcriptText, transcriptBase64,
} from "../lib/harness.mjs";

const registry = await registerTools();
const cases = scenarios().cases.filter((c) => c.group === "client-state");
const results = [];

const clientPath = join(PROJECT, "dsh-plugin", "plugin", "lib", "client.js");
const source = readFileSync(clientPath, "utf8");
const clientReady = source.includes("minutesEligible") && source.includes("MinutesModal");

// ---- 生产源码内存副本上的暴露锚点（不回写生产文件） ----
const anchor = "exports.apply = apply;";
let exposedSource = source;
if (clientReady && source.includes(anchor)) {
  exposedSource = source.replace(
    anchor,
    "globalThis.__minutesUi = { minutesEligible, minutesFileKind, minutesIsDeclined, minutesTypeLabel, minutesTypeOptions, minutesConfidenceLabel, MinutesModal };\n\t\t" + anchor
  );
}

// ---- 浏览器/宿主环境桩（仅满足生产客户端加载与渲染，不替代生产实现） ----
globalThis.window = globalThis.window || {};
globalThis.window.__ModuleLoader__ = { load(def) { globalThis.__tidyworkFactory = def.factory; } };
globalThis.window.innerWidth = 1200;
globalThis.window.innerHeight = 800;
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({ style: {}, appendChild() {}, setAttribute() {}, classList: { add() {}, remove() {} } }),
  createTextNode: (t) => ({ text: t }),
  body: { appendChild() {}, querySelectorAll: () => [] },
  head: { appendChild() {} },
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.FileReader = class {
  readAsDataURL(file) {
    this.result = "data:;base64," + (file.base64 || "");
    if (typeof this.onload === "function") this.onload();
  }
};

// ---- 轻量 React 运行时：hook 状态跨渲染保持，cursor 每渲染复位 ----
function resolveVdom(node) {
  if (node == null || node === false || node === true) return null;
  if (typeof node === "string" || typeof node === "number") return { text: String(node) };
  if (Array.isArray(node)) return node.map(resolveVdom).filter(Boolean);
  if (typeof node.type === "function") {
    return resolveVdom(node.type(Object.assign({}, node.props, { children: node.props && node.props.children })));
  }
  return { tag: node.type, props: node.props || {}, children: resolveVdom((node.props || {}).children) };
}

function walk(node, fn) {
  if (!node) return;
  fn(node);
  if (Array.isArray(node.children)) node.children.forEach((c) => walk(c, fn));
}

function treeText(node) {
  const out = [];
  walk(node, (n) => { if (typeof n.text === "string") out.push(n.text); });
  return out.join("");
}

function findAll(node, pred) {
  const out = [];
  walk(node, (n) => { if (pred(n)) out.push(n); });
  return out;
}

function makeRuntime() {
  const states = new Map();
  const refs = new Map();
  let cursor = 0;
  let effectRan = false;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!states.has(i)) states.set(i, typeof initial === "function" ? initial() : initial);
      const set = (next) => states.set(i, typeof next === "function" ? next(states.get(i)) : next);
      return [states.get(i), set];
    },
    useRef(initial) {
      const i = cursor++;
      if (!refs.has(i)) refs.set(i, { current: initial });
      return refs.get(i);
    },
    useEffect(fn) {
      if (!effectRan) {
        effectRan = true;
        const d = fn();
        if (typeof d === "function") refs.set("__cleanup", d);
      }
    },
    useCallback(fn) { cursor++; return fn; },
    useMemo(fn) { cursor++; return fn(); },
    createElement(type, props, ...children) {
      return { type, props: Object.assign({}, props || {}, { children: children.flat(Infinity) }) };
    },
  };
  return {
    react,
    reset() { states.clear(); refs.clear(); cursor = 0; effectRan = false; },
    render(Comp, props) {
      cursor = 0;
      return resolveVdom(Comp(props));
    },
  };
}

// 单一共享 React 运行时：生产工厂在加载时捕获该 react 实例；“重新挂载”通过 reset 清空 hook 状态。
const sharedRt = makeRuntime();

function makeApi() {
  const calls = [];
  const router = {};
  return {
    calls,
    router,
    install() {
      globalThis.fetch = async (url, init) => {
        const path = String(url);
        calls.push({ path, method: (init && init.method) || "GET", body: init && init.body ? JSON.parse(init.body) : null });
        const entry = router[path] || router[path.split("?")[0]];
        if (!entry) return { status: 404, json: async () => ({ ok: false, error: "未桩路由 " + path }) };
        if (entry.error) return { status: entry.status || 500, json: async () => ({ ok: false, error: entry.error, data: entry.data }) };
        return { status: entry.status || 200, json: async () => ({ ok: true, data: entry.data }) };
      };
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let factoryLoaded = false;
let loadError = null;
try {
  vm.runInThisContext(exposedSource, { filename: "tidywork-client.js" });
  globalThis.__tidyworkFactory((name) => {
    if (name === "react") return sharedRt.react;
    throw new Error("未模拟的模块：" + name);
  });
  factoryLoaded = !!globalThis.__tidyworkFactory;
} catch (error) {
  loadError = error;
}

const ui = globalThis.__minutesUi || null;
const MinutesModal = ui && ui.MinutesModal;

// ---- 纯函数保留断言（既有有效断言不放宽） ----
function pureChecks() {
  const errors = [];
  if (!ui) return errors;
  if (ui.minutesFileKind("week.txt") !== "transcript") errors.push("minutesFileKind 未识别 txt 文字稿");
  if (ui.minutesFileKind("a.mp3") !== "media") errors.push("minutesFileKind 未识别 mp3 音视频");
  if (ui.minutesFileKind("b.xyz") !== "unknown") errors.push("minutesFileKind 未识别未知扩展名");
  // ---- 资格口径（4.8.37+，与后端 checkEligibility 同一规则） ----
  // 已结束且未明确拒绝才开放；attend=false 本身不等于明确拒绝。
  // 明确拒绝 rsvp：declined/decline/rejected/未参加/拒绝/no；待确认/未表态/空 rsvp 结束后默认已参加。
  if (ui.minutesIsDeclined("declined") !== true) errors.push("declined 应判定为拒绝");
  if (ui.minutesIsDeclined("rejected") !== true) errors.push("rejected 应判定为拒绝");
  if (ui.minutesIsDeclined("未参加") !== true) errors.push("未参加 应判定为拒绝");
  if (ui.minutesIsDeclined("拒绝") !== true) errors.push("拒绝 应判定为拒绝");
  if (ui.minutesIsDeclined("no") !== true) errors.push("no 应判定为拒绝");
  if (ui.minutesIsDeclined("accepted") !== false) errors.push("accepted 不应判定为拒绝");
  if (ui.minutesIsDeclined("已确认参加") !== false) errors.push("已确认参加 不应判定为拒绝");

  // 已结束 + 已确认参加 → 开放
  if (ui.minutesEligible({ status: "done", attend: true, rsvp_status: "已确认参加" }) !== true) errors.push("已结束已参加应可生成纪要");
  // 已结束 + attend=false 但 rsvp 已确认参加：attend=false 只是历史未确认标记，不视为拒绝 → 开放
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "已确认参加" }) !== true) errors.push("已结束且 rsvp 已确认参加：attend=false 本身不视为拒绝，应开放资格");
  // 已结束 + 待确认 / 未表态 / 空 rsvp：结束后默认已参加 → 开放（用于区分 attend=false 与明确 declined）
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "待确认" }) !== true) errors.push("已结束待确认：结束后默认已参加，应开放资格");
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "" }) !== true) errors.push("已结束且 rsvp 空：历史 attend=false 不算拒绝，应开放资格");
  // 明确拒绝 / 未参加 → 始终禁用
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "declined" }) !== false) errors.push("已婉拒(declined)应禁用纪要资格");
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "拒绝" }) !== false) errors.push("已拒绝应禁用纪要资格");
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "未参加" }) !== false) errors.push("明确未参加应禁用纪要资格");
  if (ui.minutesEligible({ status: "done", attend: false, rsvp_status: "rejected" }) !== false) errors.push("rejected 应禁用纪要资格");
  // 未开始 / 进行中 → 不开放（状态门禁优先，attend 与 rsvp 均不影响）
  if (ui.minutesEligible({ status: "todo", attend: true, rsvp_status: "已确认参加" }) !== false) errors.push("未开始不应有资格");
  if (ui.minutesEligible({ status: "now", attend: true, rsvp_status: "已确认参加" }) !== false) errors.push("进行中不应有资格");
  if (!Array.isArray(ui.minutesTypeOptions([])) || ui.minutesTypeOptions([]).length !== 7) errors.push("类型选项应覆盖七类模板");
  const defaultOptions = ui.minutesTypeOptions([]);
  const weekOption = defaultOptions.find((o) => o.code === "WEEK");
  if (!weekOption || weekOption.name !== "项目例会") errors.push("WEEK 选项用户可见名称应为项目例会");
  if (defaultOptions.some((o) => o.name === "项目周会")) errors.push("UI 选项不得再展示旧名称项目周会");
  if (ui.minutesTypeLabel("WEEK") !== "项目例会") errors.push("WEEK 类型标签应为项目例会");
  return errors;
}

const transcript = transcriptText("week.txt");
const documentView = {
  id: "doc-ui-1",
  filename: "WEEK－回归夹具－2026-11-26.docx",
  template_type: "WEEK",
  created_at: "2026-11-26T15:30",
  download_url: "/tidywork-api/meeting-minutes/download/doc-ui-1",
};
const recommendation = {
  type: "WEEK", type_name: "项目例会", confidence: "high",
  reasons: ["进度", "风险"], conflict: false,
  template_title: "会议纪要模板－项目例会",
};
const typeReadyData = {
  transcript, recommendation,
  types: ["DISC", "REQ", "ARCH", "WEEK", "TECH", "RPT", "MTG"],
  documents: [],
};

function btn(tree, label) {
  return findAll(tree, (n) => n.tag === "button" && treeText(n).includes(label))[0];
}
function inputs(tree, tag) { return findAll(tree, (n) => n.tag === tag); }
function writeCalls(api) {
  return api.calls.filter((c) => c.method !== "GET");
}

async function mountModal(rt, api, meetingId = "mt-ended-attended") {
  const props = { meeting: { id: meetingId }, onClose() {}, onChanged() {} };
  rt.render(MinutesModal, props);
  await tick();
  return rt.render(MinutesModal, props);
}

function freshRt() { sharedRt.reset(); return sharedRt; }

// ================= MM-UI-001：面板状态机渲染级交互 =================
async function runModalStateMachine(result) {
  const errors = [];
  const rt = freshRt();
  const api = makeApi();
  api.install();
  const mid = "mt-ended-attended";
  const getPath = "/tidywork-api/meeting-minutes/" + mid;

  // 1) 初始 upload 阶段：上传入口 + 粘贴框
  api.router[getPath] = { data: { eligible: true, state: "upload", transcript: "", documents: [] } };
  let tree = await mountModal(rt, api, mid);
  if (!btn(tree, "选择录音")) errors.push("upload 阶段未渲染上传入口按钮");
  if (!inputs(tree, "textarea").length) errors.push("upload 阶段未渲染粘贴文字稿框");

  // 2) 文件上传 → transcript 阶段；文字稿可编辑
  const fileInput = inputs(tree, "input").find((n) => n.props.type === "file");
  if (!fileInput) {
    errors.push("未找到隐藏的 file input");
  } else {
    const fakeFile = { name: "week.txt", size: transcript.length, base64: transcriptBase64("week.txt") };
    api.router["/tidywork-api/meeting-minutes/upload"] = { data: { state: "transcript_ready", transcript, documents: [], source_filename: "week.txt" } };
    fileInput.props.onChange({ target: { files: [fakeFile], value: "" } });
    await tick();
    tree = rt.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    const ta = inputs(tree, "textarea").find((n) => String(n.props.value || "") === transcript);
    if (!ta) errors.push("上传后 transcript 阶段未回填可编辑文字稿");
    else if (typeof ta.props.onChange !== "function") errors.push("文字稿框缺少 onChange，不可编辑");
  }

  // 3) 第一次确认 → type_ready：推荐类型 + 置信度 + 七类选项
  api.router["/tidywork-api/meeting-minutes/confirm-transcript"] = { data: typeReadyData };
  let confirmBtn = btn(tree, "确认文字稿，继续");
  if (!confirmBtn) errors.push("transcript 阶段未渲染第一次确认按钮");
  else {
    confirmBtn.props.onClick();
    await tick();
    tree = rt.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    if (!treeText(tree).includes("项目例会")) errors.push("确认后未展示推荐类型名称");
    if (!treeText(tree).includes("置信度 高")) errors.push("确认后未展示置信度");
    const select = inputs(tree, "select")[0];
    const optionCodes = select ? select.props.children.map((o) => o.props.value) : [];
    if (optionCodes.length !== 7) errors.push(`类型下拉应为七类，实际 ${optionCodes.length}`);
    if (!btn(tree, "确认并生成纪要")) errors.push("type_ready 阶段未渲染第二次确认按钮");
  }

  // 4) 人工改选类型：不触发重新上传/确认/生成
  const beforeWrites = writeCalls(api).length;
  const select = inputs(tree, "select")[0];
  if (!select) {
    errors.push("type_ready 阶段未渲染类型下拉");
  } else {
    select.props.onChange({ target: { value: "TECH" } });
    tree = rt.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    const afterSelect = inputs(tree, "select")[0];
    if (afterSelect.props.value !== "TECH") errors.push("人工改选未生效为 TECH");
    if (writeCalls(api).length !== beforeWrites) errors.push("改选模板不应重新上传/转写/确认");
  }

  // 5) 返回修改文字稿：稿件保留
  const backBtn = btn(tree, "返回修改文字稿");
  if (!backBtn) errors.push("type_ready 阶段未渲染返回改稿按钮");
  else {
    backBtn.props.onClick();
    tree = rt.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    const ta = inputs(tree, "textarea").find((n) => String(n.props.value || "") === transcript);
    if (!ta) errors.push("返回改稿后文字稿未保留");
  }

  // 6) 第二次确认（改稿后再次提交）
  const confirmCountBefore = api.calls.filter((c) => c.path.endsWith("/confirm-transcript")).length;
  confirmBtn = btn(tree, "确认文字稿，继续");
  if (confirmBtn) {
    confirmBtn.props.onClick();
    await tick();
    tree = rt.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    const confirmCountAfter = api.calls.filter((c) => c.path.endsWith("/confirm-transcript")).length;
    if (confirmCountAfter !== confirmCountBefore + 1) errors.push("返回改稿后第二次确认未发出请求");
  }

  // 7) 防重复点击：生成按钮连点两次，只发出一次生成请求
  const generateCountBefore = api.calls.filter((c) => c.path.endsWith("/generate")).length;
  api.router["/tidywork-api/meeting-minutes/generate"] = { data: { document: documentView, documents: [documentView], recommendation } };
  const genBtn = btn(tree, "确认并生成纪要");
  if (!genBtn) {
    errors.push("type_ready 阶段未渲染生成按钮");
  } else {
    genBtn.props.onClick();
    genBtn.props.onClick();
    await tick();
    tree = rt.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    const generateCountAfter = api.calls.filter((c) => c.path.endsWith("/generate")).length;
    if (generateCountAfter !== generateCountBefore + 1) errors.push(`防重复点击失效：生成请求 ${generateCountBefore} → ${generateCountAfter}`);
    if (!treeText(tree).includes("会议纪要已生成")) errors.push("生成成功后未展示 generated 阶段提示");
    const anchor = findAll(tree, (n) => n.tag === "a")[0];
    if (!anchor) errors.push("generated 阶段未渲染历史纪要下载链接");
    else if (anchor.props.href !== documentView.download_url) errors.push("下载链接 href 与登记 download_url 不一致");
    else if (anchor.props.download !== documentView.filename) errors.push("下载链接 download 文件名与登记文件名不一致");
  }

  // 8) 失败恢复：首次生成失败 → 错误横幅 + 仍停留在 type_ready；重试成功 → generated
  const rt2 = freshRt();
  const api2 = makeApi();
  api2.install();
  api2.router[getPath] = { data: { ...typeReadyData, state: "type_ready" } };
  api2.router["/tidywork-api/meeting-minutes/generate"] = { error: "纪要生成失败：模型暂时不可用", status: 502 };
  tree = await mountModal(rt2, api2, mid);
  let gBtn = btn(tree, "确认并生成纪要");
  if (gBtn) {
    gBtn.props.onClick();
    await tick();
    tree = rt2.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    if (!treeText(tree).includes("模型暂时不可用")) errors.push("生成失败后未展示错误横幅");
    if (!btn(tree, "确认并生成纪要")) errors.push("生成失败后未保留可重试的生成入口");
    api2.router["/tidywork-api/meeting-minutes/generate"] = { data: { document: documentView, documents: [documentView], recommendation } };
    gBtn = btn(tree, "确认并生成纪要");
    gBtn.props.onClick();
    await tick();
    tree = rt2.render(MinutesModal, { meeting: { id: mid }, onClose() {}, onChanged() {} });
    if (!treeText(tree).includes("会议纪要已生成")) errors.push("失败恢复后重试生成未进入 generated 阶段");
  }

  // 9) 重载恢复：新实例挂载，GET 直接返回 generated + 历史文档
  const rt3 = freshRt();
  const api3 = makeApi();
  api3.install();
  api3.router[getPath] = { data: { state: "generated", transcript, recommendation, documents: [documentView] } };
  tree = await mountModal(rt3, api3, mid);
  if (!treeText(tree).includes(documentView.filename)) errors.push("重载恢复后历史文档未渲染");
  const anchor3 = findAll(tree, (n) => n.tag === "a" && n.props.href === documentView.download_url)[0];
  if (!anchor3) errors.push("重载恢复后历史下载链接未渲染");

  result.actual.steps = ["upload", "upload-editable-transcript", "first-confirm", "type-recommend-7-options", "manual-override-no-resubmit", "return-edit", "second-confirm", "double-click-guard", "failure-recovery", "reload-recovery", "history-download"];
  return errors;
}

// ================= MM-UI-002：冲突提示 / 人工改选 / 确认门槛 / 入口资格 =================
async function runClientLogic(result) {
  const errors = [];

  // 冲突提示：推荐冲突时展示 conflict_message
  const rt1 = freshRt();
  const api1 = makeApi();
  api1.install();
  const conflictRec = Object.assign({}, recommendation, { conflict: true, conflict_message: "主题与正文冲突：标题是架构评审，正文却是项目例会进度" });
  api1.router["/tidywork-api/meeting-minutes/mt-ended-attended"] = {
    data: { state: "type_ready", transcript, recommendation: conflictRec, types: typeReadyData.types, documents: [] },
  };
  let tree = await mountModal(rt1, api1);
  if (!treeText(tree).includes(conflictRec.conflict_message)) errors.push("冲突提示未展示 conflict_message");

  // 人工改选：切换到 RPT，不产生任何写请求
  const writesBefore = writeCalls(api1).length;
  const select = inputs(tree, "select")[0];
  if (select) {
    select.props.onChange({ target: { value: "RPT" } });
    tree = rt1.render(MinutesModal, { meeting: { id: "mt-ended-attended" }, onClose() {}, onChanged() {} });
    if (inputs(tree, "select")[0].props.value !== "RPT") errors.push("人工改选未生效为 RPT");
    if (writeCalls(api1).length !== writesBefore) errors.push("人工改选不应触发上传/确认/生成写请求");
  } else {
    errors.push("冲突场景未渲染类型下拉");
  }

  // 确认门槛：空粘贴稿时继续按钮禁用，点击不发请求
  const rt2 = freshRt();
  const api2 = makeApi();
  api2.install();
  api2.router["/tidywork-api/meeting-minutes/mt-ended-attended"] = { data: { eligible: true, state: "upload", transcript: "", documents: [] } };
  tree = await mountModal(rt2, api2);
  const pasteBtn = btn(tree, "使用粘贴内容继续");
  if (!pasteBtn) errors.push("upload 阶段未渲染粘贴继续按钮");
  else {
    if (pasteBtn.props.disabled !== true) errors.push("空粘贴稿时继续按钮应禁用");
    pasteBtn.props.onClick();
    if (writeCalls(api2).length) errors.push("空稿确认门槛被绕过，发出了写请求");
  }

  // 入口资格：纯函数分支 + 生产列表渲染门禁源码；attend=false 不等于明确拒绝
  const eligible = ui.minutesEligible({ status: "done", attend: true, rsvp_status: "已确认参加" });
  const declined = ui.minutesEligible({ status: "done", attend: false, rsvp_status: "declined" });
  const upcoming = ui.minutesEligible({ status: "todo", attend: true, rsvp_status: "已确认参加" });
  const ongoing = ui.minutesEligible({ status: "now", attend: true, rsvp_status: "已确认参加" });
  const notAttend = ui.minutesEligible({ status: "done", attend: false, rsvp_status: "未参加" });
  const pending = ui.minutesEligible({ status: "done", attend: false, rsvp_status: "待确认" });
  const emptyRsvp = ui.minutesEligible({ status: "done", attend: false, rsvp_status: "" });
  if (eligible !== true) errors.push("入口资格：已结束已参加应为 true");
  if (declined !== false) errors.push("入口资格：已婉拒应为 false");
  if (upcoming !== false) errors.push("入口资格：未开始应为 false");
  if (ongoing !== false) errors.push("入口资格：进行中应为 false");
  if (notAttend !== false) errors.push("入口资格：明确未参加应为 false");
  if (pending !== true) errors.push("入口资格：已结束待确认默认已参加应为 true");
  if (emptyRsvp !== true) errors.push("入口资格：已结束 rsvp 空不算拒绝应为 true");
  if (!source.includes("minutesEligible(m)")) errors.push("生产会议行渲染未挂入口资格门禁");

  result.actual.steps = ["conflict-warning", "manual-override", "empty-transcript-gate", "entry-eligibility", "entry-gate-source"];
  return errors;
}

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    result.actual = { factoryLoaded, clientReady, productionClient: clientPath, loadError: loadError ? String(loadError.message || loadError) : null };
    if (loadError) {
      result.errors.push("生产 client.js 加载失败: " + String(loadError.message || loadError));
    } else if (!clientReady) {
      result.errors.push("客户端纪要面板尚未落地，待联调");
    } else if (!ui || !MinutesModal) {
      result.errors.push("纪要组件未能从工厂闭包暴露，待联调补充探针锚点");
    } else {
      result.errors.push(...pureChecks());
      if (def.id === "MM-UI-001") result.errors.push(...await runModalStateMachine(result));
      else if (def.id === "MM-UI-002") result.errors.push(...await runClientLogic(result));
      else result.errors.push("未实现的客户端用例分支: " + def.id);
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-client-state", results), null, 2));
