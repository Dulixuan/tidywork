// MM-INC-001/002/003/006 前端复核：内存加载生产 client.js，轻量 React 运行时实例化 MinutesModal，
// 用隔离 fetch 桩驱动任务轮询：逐段部分稿渲染、完成后全文可编辑、失败/取消/中断禁确认、取消发请求、
// 重开快照恢复部分稿。不做真实 GUI 点击（无 GUI 能力），仅渲染级交互断言。
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { join } from "node:path";
import {
  registerTools, scenarios, PROJECT, summarize, newCase, finalizeCase, evaluateProbe,
} from "../lib/harness.mjs";

const registry = await registerTools();
const cases = scenarios().cases.filter((c) => c.group === "incremental");
const results = [];

const clientPath = join(PROJECT, "dsh-plugin", "plugin", "lib", "client.js");
const source = readFileSync(clientPath, "utf8");
const clientReady = source.includes("MinutesModal") && source.includes("startTaskPoll");

const anchor = "exports.apply = apply;";
let exposedSource = source;
if (source.includes(anchor)) {
  exposedSource = source.replace(
    anchor,
    "globalThis.__minutesUi = { minutesEligible, minutesFileKind, MinutesModal };\n\t\t" + anchor
  );
}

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

function resolveVdom(node) {
  if (node == null || node === false || node === true) return null;
  if (typeof node === "string" || typeof node === "number") return { text: String(node) };
  if (Array.isArray(node)) return node.map(resolveVdom).filter(Boolean);
  if (typeof node.type === "function") {
    return resolveVdom(node.type(Object.assign({}, node.props, { children: node.props && node.props.children })));
  }
  return { tag: node.type, props: node.props || {}, children: resolveVdom((node.props || {}).children) };
}
function walk(node, fn) { if (!node) return; fn(node); if (Array.isArray(node.children)) node.children.forEach((c) => walk(c, fn)); }
function treeText(node) { const out = []; walk(node, (n) => { if (typeof n.text === "string") out.push(n.text); }); return out.join(""); }
function findAll(node, pred) { const out = []; walk(node, (n) => { if (pred(n)) out.push(n); }); return out; }
function btn(tree, label) { return findAll(tree, (n) => n.tag === "button" && treeText(n).includes(label))[0]; }
function inputs(tree, tag) { return findAll(tree, (n) => n.tag === tag); }

function makeRuntime() {
  const states = new Map(); const refs = new Map();
  let cursor = 0; let effectRan = false;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!states.has(i)) states.set(i, typeof initial === "function" ? initial() : initial);
      const set = (next) => states.set(i, typeof next === "function" ? next(states.get(i)) : next);
      return [states.get(i), set];
    },
    useRef(initial) { const i = cursor++; if (!refs.has(i)) refs.set(i, { current: initial }); return refs.get(i); },
    useEffect(fn) { if (!effectRan) { effectRan = true; const d = fn(); if (typeof d === "function") refs.set("__cleanup", d); } },
    useCallback(fn) { cursor++; return fn; },
    useMemo(fn) { cursor++; return fn(); },
    createElement(type, props, ...children) { return { type, props: Object.assign({}, props || {}, { children: children.flat(Infinity) }) }; },
  };
  return { react, reset() { states.clear(); refs.clear(); cursor = 0; effectRan = false; },
    render(Comp, props) { cursor = 0; return resolveVdom(Comp(props)); } };
}
const sharedRt = makeRuntime();

function makeApi() {
  const calls = []; const router = {};
  return {
    calls, router,
    install() {
      globalThis.fetch = async (url, init) => {
        const path = String(url);
        calls.push({ path, method: (init && init.method) || "GET", body: init && init.body ? JSON.parse(init.body) : null });
        const entry = router[path] || router[path.split("?")[0]];
        if (!entry) return { status: 404, json: async () => ({ ok: false, error: "未桩路由 " + path }) };
        if (entry.error) return { status: entry.status || 500, json: async () => ({ ok: false, error: entry.error, data: entry.data }) };
        return { status: entry.status || 200, json: async () => ({ ok: true, data: entry.data }) };
      };
    }
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let factoryLoaded = false; let loadError = null;
try {
  vm.runInThisContext(exposedSource, { filename: "tidywork-client.js" });
  globalThis.__tidyworkFactory((name) => {
    if (name === "react") return sharedRt.react;
    throw new Error("未模拟的模块：" + name);
  });
  factoryLoaded = !!globalThis.__tidyworkFactory;
} catch (error) { loadError = error; }

const ui = globalThis.__minutesUi || null;
const MinutesModal = ui && ui.MinutesModal;

const SEG1 = "第一段：需求评审通过。";
const SEG2 = "第二段：下周完成文档沉淀。";
const FULL = `${SEG1}\n${SEG2}`;
const MID = "mt-ended-attended";
const getPath = "/tidywork-api/meeting-minutes/" + MID;
const taskPath = "/tidywork-api/meeting-minutes/transcribe-tasks/t1";

async function mount(rt, api) {
  const props = { meeting: { id: MID }, onClose() {}, onChanged() {} };
  rt.render(MinutesModal, props);
  await tick();
  return rt.render(MinutesModal, props);
}

async function uploadMedia(rt, api, tree) {
  const fileInput = inputs(tree, "input").find((n) => n.props.type === "file");
  if (!fileInput) return null;
  fileInput.props.onChange({ target: { files: [{ name: "a.mp3", size: 10, base64: "x" }], value: "" } });
  await tick();
  return rt.render(MinutesModal, { meeting: { id: MID }, onClose() {}, onChanged() {} });
}

// —— 逐段追加 → 完成全文可编辑 ——
async function scenarioAppend(errors) {
  const rt = sharedRt; rt.reset();
  const api = makeApi(); api.install();
  api.router[getPath] = { data: { eligible: true, state: "upload", transcript: "", documents: [] } };
  api.router["/tidywork-api/meeting-minutes/upload"] = { data: { task_id: "t1", state: "transcribing", transcript: "", segments: [], documents: [] } };
  api.router[taskPath] = { data: { status: "running", transcript: SEG1, segments: [{ text: SEG1 }], segment_count: 1 } };

  let tree = await mount(rt, api);
  tree = await uploadMedia(rt, api, tree);
  const ta = inputs(tree, "textarea").find((n) => String(n.props.value || "") === SEG1);
  if (!ta) errors.push("转写中未渲染已到分段的部分稿");
  if (ta && ta.props.disabled !== true) errors.push("转写中部分稿框应为只读禁用");
  if (!treeText(tree).includes("已识别 1 段")) errors.push("转写中未展示分段计数");
  if (btn(tree, "确认文字稿，继续")) errors.push("转写进行中不应出现可点确认按钮");

  // 第二次轮询返回 done：全文回填，部分内容不清空。
  api.router[taskPath] = { data: { status: "done", transcript: FULL, segments: [{ text: SEG1 }, { text: SEG2 }], segment_count: 2 } };
  await sleep(650); await tick();
  tree = rt.render(MinutesModal, { meeting: { id: MID }, onClose() {}, onChanged() {} });
  const fullTa = inputs(tree, "textarea").find((n) => String(n.props.value || "") === FULL);
  if (!fullTa) errors.push("完成后未回填完整文字稿");
  if (fullTa && typeof fullTa.props.onChange !== "function") errors.push("完成稿应可人工编辑");
  const confirm = btn(tree, "确认文字稿，继续");
  if (!confirm) errors.push("完成后应出现确认按钮");
  else if (confirm.props.disabled === true) errors.push("完成稿确认按钮应可用");
}

// —— 失败：保留部分稿，确认禁用，展示失败横幅 ——
async function scenarioFailure(errors) {
  const rt = sharedRt; rt.reset();
  const api = makeApi(); api.install();
  api.router[getPath] = { data: { eligible: true, state: "upload", transcript: "", documents: [] } };
  api.router["/tidywork-api/meeting-minutes/upload"] = { data: { task_id: "t1", state: "transcribing", transcript: "", segments: [], documents: [] } };
  api.router[taskPath] = { data: { status: "error", transcript: SEG1, segments: [{ text: SEG1 }], error: "转写运行失败", error_code: "ASR_RUNTIME_ERROR" } };

  let tree = await mount(rt, api);
  tree = await uploadMedia(rt, api, tree);
  await sleep(650); await tick();
  tree = rt.render(MinutesModal, { meeting: { id: MID }, onClose() {}, onChanged() {} });
  if (!treeText(tree).includes("转写未完成")) errors.push("失败后未展示未完成横幅");
  const ta = inputs(tree, "textarea").find((n) => String(n.props.value || "") === SEG1);
  if (!ta) errors.push("失败后应保留部分稿");
  if (ta && ta.props.disabled !== true) errors.push("失败部分稿框应禁用编辑");
  const confirm = btn(tree, "确认文字稿，继续");
  if (confirm && confirm.props.disabled !== true) errors.push("失败稿确认按钮应禁用");
}

// —— 取消：发出取消请求，部分稿保留且不可确认 ——
async function scenarioCancel(errors) {
  const rt = sharedRt; rt.reset();
  const api = makeApi(); api.install();
  api.router[getPath] = { data: { eligible: true, state: "upload", transcript: "", documents: [] } };
  api.router["/tidywork-api/meeting-minutes/upload"] = { data: { task_id: "t1", state: "transcribing", transcript: "", segments: [], documents: [] } };
  api.router[taskPath] = { data: { status: "running", transcript: SEG1, segments: [{ text: SEG1 }], segment_count: 1 } };
  api.router[taskPath + "/cancel"] = { data: { status: "cancelled", transcript: SEG1, segments: [{ text: SEG1 }] } };

  let tree = await mount(rt, api);
  tree = await uploadMedia(rt, api, tree);
  await tick();
  const cancelBtn = btn(tree, "取消转写");
  if (!cancelBtn) errors.push("转写中未渲染取消按钮");
  else {
    cancelBtn.props.onClick();
    await tick();
    tree = rt.render(MinutesModal, { meeting: { id: MID }, onClose() {}, onChanged() {} });
    const cancelCall = api.calls.find((c) => c.path.endsWith("/cancel") && c.method === "POST");
    if (!cancelCall) errors.push("取消转写未发出 cancel 请求");
    if (!treeText(tree).includes("转写已取消")) errors.push("取消后未展示取消横幅");
    const confirm = btn(tree, "确认文字稿，继续");
    if (confirm && confirm.props.disabled !== true) errors.push("取消稿确认按钮应禁用");
  }
}

// —— 重开：快照恢复部分稿与转写中状态 ——
async function scenarioReopen(errors) {
  const rt = sharedRt; rt.reset();
  const api = makeApi(); api.install();
  api.router[getPath] = { data: { eligible: true, state: "transcribing", transcript: SEG1, segments: [{ text: SEG1 }], task_id: "t1", documents: [] } };
  api.router[taskPath] = { data: { status: "running", transcript: SEG1, segments: [{ text: SEG1 }], segment_count: 1 } };
  const tree = await mount(rt, api);
  const ta = inputs(tree, "textarea").find((n) => String(n.props.value || "") === SEG1);
  if (!ta) errors.push("重开后未恢复部分稿");
  if (!treeText(tree).includes("已识别 1 段")) errors.push("重开后未恢复分段计数");
}

const scenarioFor = {
  "MM-INC-001": scenarioAppend,
  "MM-INC-002": scenarioFailure,
  "MM-INC-003": scenarioCancel,
  "MM-INC-006": scenarioReopen,
};

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    result.actual = { factoryLoaded, clientReady, productionClient: clientPath, loadError: loadError ? String(loadError.message || loadError) : null };
    if (loadError) result.errors.push("生产 client.js 加载失败: " + String(loadError.message || loadError));
    else if (!clientReady) result.errors.push("客户端增量轮询尚未落地，待联调");
    else if (!ui || !MinutesModal) result.errors.push("纪要组件未能暴露，待联调");
    else if (scenarioFor[def.id]) await scenarioFor[def.id](result.errors);
    else {
      // 004 代次隔离、005 空稿无语音由服务级/引擎级检查覆盖，本前端检查不重复断言，记为跳过。
      result.status = "skipped";
      result.actual.note = "由 check-incremental（服务级）/ check-stream-engine（引擎级）覆盖";
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  if (result.status !== "skipped") finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-incremental-client", results), null, 2));
process.exit(0);
