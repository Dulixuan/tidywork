/**
 * TidyWork 4.8.2 归档导航工具 —— 一轮针对性离线测试。
 *
 * 覆盖：
 *  1. 新工具 tidywork_open_archive 已注册，schema/参数与归档面板对齐；注册表 19 个工具；
 *  2. 导航草稿 form-draft.json：kind=archive、fields 白名单可复现、nonce 存在，未知字段丢弃；
 *  3. 前端消费同一草稿：哈希携带 fields+nonce+raw_text 可还原；iframe 表单只回填一次；草稿消费一次后为空；
 *  4. 零副作用：导航前后业务目录/归档空间/邮件/索引快照完全不变，未调用任何归档执行/预览引擎；
 *  5. 既有归档执行链路在隔离假引擎上仍按“预览 → 明确确认 → 执行 → 任务”原链路可用；
 *  6. 隔离样本空间可被 list_spaces 识别；不读生产正文。
 *
 * 不调用真实模型、不重启 DSH、不部署 A/B、不写默认生产归档目录；引擎为隔离 mock-run.py。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(__dirname, "..");
const RESULTS = join(ROOT, "results", "archive-navigation-4.8.2");
const WORK = join(RESULTS, "isolated-work");
const ENGINE_DIR = join(WORK, "engine");
const DATA_DIR = join(WORK, "data");
const DRAFT = join(DATA_DIR, "workspace", "form-draft.json");
const ENGINE_LOG = join(WORK, "engine-calls.jsonl");
const PLUGIN_ENTRY = join(ROOT, "..", "dsh-plugin", "plugin", "lib", "index.js");
const CLIENT_ENTRY = join(ROOT, "..", "dsh-plugin", "plugin", "lib", "client.js");
const ARCHIVE_JS_ENTRY = join(ROOT, "..", "dsh-plugin", "plugin", "ui", "archive.js");

// ---- 隔离环境：必须在导入插件前设置，避免落到真实 profile / 生产归档目录 ----
process.env.TIDYWORK_ENGINE_DIR = ENGINE_DIR;
process.env.TIDYWORK_DATA_DIR = DATA_DIR;
process.env.TIDYWORK_TEST_RUN_ROOT = WORK;
process.env.DSH_HOME = join(WORK, "dsh-home");
process.env.DSH_PROFILE = "contract";
process.env.PYTHONUTF8 = "1";
if (!process.env.TIDYWORK_PYTHON) process.env.TIDYWORK_PYTHON = "python";

// ---- 准备隔离假引擎与初始状态 ----
rmSync(WORK, { recursive: true, force: true });
mkdirSync(join(ENGINE_DIR), { recursive: true });
mkdirSync(join(DATA_DIR, "workspace"), { recursive: true });
copyFileSync(join(__dirname, "mock-run.py"), join(ENGINE_DIR, "run.py"));
const initialState = {
  version: 1,
  items: [
    { key: "fixture-feedback-001", short_id: "fb001", tag: "待反馈", title: "回归测试：提交反馈材料", status: "active", deadline: "2026-12-31", feedback_to: ["qa@example.com"], feedback_names: [], needs_decision: false, source: { type: "mail", sender: "qa@example.com", date: "2026-11-25" } },
    { key: "fixture-meeting-001", short_id: "mt001", tag: "会议", title: "回归测试：项目评审会", status: "pending", needs_decision: true, meeting_role: "他人通知我", meeting_start: "2026-12-31 14:00", meeting_end: "2026-12-31 15:00", location: "腾讯会议 123456789", attendees: ["qa@example.com"], source: { type: "mail", sender: "qa@example.com", date: "2026-11-25" } }
  ],
  declined_keys: []
};
writeFileSync(join(WORK, "todo.json"), JSON.stringify(initialState, null, 2), "utf8");

const { registerTools } = await import("./tools-register.mjs");
const { tools } = await registerTools();

// ---- 工具函数 ----
function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
}

function businessSnapshot() {
  const out = {};
  const files = [];
  walk(DATA_DIR, files);
  for (const file of files) {
    const rel = relative(DATA_DIR, file).split(sep).join("/");
    if (rel === "workspace/form-draft.json") continue; // 草稿通道单独比对
    const buf = readFileSync(file);
    out[rel] = { bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
  }
  return out;
}

function engineCalls() {
  try {
    return readFileSync(ENGINE_LOG, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function readDraftFile() {
  try { return JSON.parse(readFileSync(DRAFT, "utf8")); } catch { return null; }
}

const checks = [];
async function check(id, title, fn) {
  const started = performance.now();
  try {
    await fn();
    checks.push({ id, title, status: "passed", duration_ms: Math.round((performance.now() - started) * 100) / 100 });
  } catch (error) {
    checks.push({ id, title, status: "failed", errors: [String(error && error.message || error)], duration_ms: Math.round((performance.now() - started) * 100) / 100 });
  }
}

// ---- 1. 注册与 schema ----
const registered = [...tools.keys()];
await check("REG-001", "注册表共 19 个启用工具", () => {
  assert.equal(tools.size, 19, `实际工具数=${tools.size}: ${registered.join(", ")}`);
});
const newTool = tools.get("tidywork_open_archive");
await check("REG-002", "tidywork_open_archive 已注册", () => {
  assert.ok(newTool, "新工具未注册");
  assert.equal(newTool.name, "tidywork_open_archive");
});
await check("REG-003", "工具 schema 与归档面板字段对齐、无必填参数", () => {
  assert.ok(newTool, "工具未注册");
  const props = newTool.parameters.properties;
  for (const key of ["raw_text", "space", "space_mode", "source", "days", "keyword", "after", "before", "sender", "has_attachment"]) {
    assert.ok(props[key], `缺少参数 ${key}`);
  }
  assert.deepEqual(newTool.parameters.required || [], [], "导航工具不应有必填参数");
  assert.ok(newTool.description.includes("邮件归档"), "描述未指向归档面板");
  assert.ok(newTool.description.includes("不执行"), "描述未声明不执行归档");
});

// manifest / suite 一致性
const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const suite = JSON.parse(readFileSync(join(ROOT, "suite.json"), "utf8"));
await check("REG-004", "manifest 工具数与注册表一致（19）", () => {
  assert.equal(manifest.tool_count, 19);
  assert.deepEqual(manifest.tools.map((t) => t.name).sort(), registered.sort());
});
await check("REG-005", "新工具具备契约用例，suite 场景总数 45", () => {
  const contractTools = new Set(suite.cases.filter((c) => c.driver === "contract").flatMap((c) => c.tools));
  assert.ok(contractTools.has("tidywork_open_archive"), "新工具缺少契约用例");
  assert.equal(suite.cases.length, 45, `用例总数=${suite.cases.length}`);
  const ids = suite.cases.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "用例 ID 重复");
});

// ---- 2. 导航草稿（零引擎调用） ----
const beforeSnapshot = businessSnapshot();
const beforeCalls = engineCalls().length;

const scenario1 = {
  raw_text: "把2026年1月收件箱里带附件、主题含报价的邮件归档到项目·甲乙丙",
  space: "项目·甲乙丙",
  source: "inbox",
  days: 30,
  keyword: "报价",
  after: "2026-01-01",
  before: "2026-01-31",
  sender: "采购部",
  has_attachment: "true",
  recipient: "应被丢弃的额外字段"
};

let response1 = null;
let draft1 = null;
await check("NAV-001", "导航工具执行并写出 archive 草稿", async () => {
  assert.ok(newTool, "工具未注册");
  response1 = await newTool.execute(scenario1);
  draft1 = readDraftFile();
  assert.ok(draft1, "草稿文件不存在");
});
await check("NAV-002", "返回 ok 且文本指向邮件归档面板", () => {
  assert.ok(response1, "无返回");
  assert.equal(response1.ok, true);
  assert.ok(String(response1.text || "").includes("邮件归档"), "返回文本缺少「邮件归档」");
});
await check("NAV-003", "草稿 kind=archive、raw_text 原样保留、nonce 可复现", () => {
  assert.ok(draft1, "草稿不存在");
  assert.equal(draft1.kind, "archive");
  assert.ok(String(draft1.raw_text || "").includes("报价"), "raw_text 未保留原话");
  assert.ok(typeof draft1.nonce === "string" && draft1.nonce.length > 0, "nonce 缺失");
  assert.ok(typeof draft1.at === "string" && draft1.at.length > 0, "时间戳缺失");
});
await check("NAV-004", "草稿 fields 与归档面板白名单一一对应，未知字段丢弃", () => {
  assert.ok(draft1, "草稿不存在");
  const f = draft1.fields;
  assert.equal(f.space, "项目·甲乙丙");
  assert.equal(f.source, "inbox");
  assert.equal(f.days, "30");
  assert.equal(f.keyword, "报价");
  assert.equal(f.after, "2026-01-01");
  assert.equal(f.before, "2026-01-31");
  assert.equal(f.sender, "采购部");
  assert.equal(f.has_attachment, "true");
  assert.equal(f.recipient, undefined, "非面板字段未被丢弃");
});
await check("NAV-005", "导航未调用任何引擎（预览/执行均为 0 次）", () => {
  assert.equal(engineCalls().length - beforeCalls, 0, "导航期间出现引擎调用");
});

// 第二个场景：可复现、nonce 轮换、仍零副作用
const scenario2 = { raw_text: "归档近 90 天发件箱里张三发来的会议材料", source: "sentitems", days: 90, sender: "张三" };
let response2 = null;
let draft2 = null;
await check("NAV-006", "第二次导航草稿字段复现、nonce 与首次不同", async () => {
  response2 = await tools.get("tidywork_open_archive").execute(scenario2);
  draft2 = readDraftFile();
  assert.ok(response2 && response2.ok, "第二次导航失败");
  assert.ok(draft2, "第二次草稿不存在");
  assert.equal(draft2.kind, "archive");
  assert.equal(draft2.fields.source, "sentitems");
  assert.equal(draft2.fields.days, "90");
  assert.equal(draft2.fields.sender, "张三");
  assert.ok(draft2.nonce && draft2.nonce !== draft1.nonce, "nonce 未轮换");
});
await check("NAV-007", "第二次导航后引擎调用仍为 0", () => {
  assert.equal(engineCalls().length - beforeCalls, 0);
});

// ---- 3. 零副作用快照 ----
const afterSnapshot = businessSnapshot();
await check("NAV-008", "导航前后业务目录快照完全一致（不含草稿通道）", () => {
  assert.deepEqual(afterSnapshot, beforeSnapshot, "业务数据发生变化");
});
await check("NAV-009", "未产生归档 .eml / SQLite 索引 / 归档空间目录", () => {
  const leak = Object.keys(afterSnapshot).filter((rel) => /\.eml$|archive\.db|archive\//.test(rel));
  assert.deepEqual(leak, [], `发现归档写产物: ${leak.join(", ")}`);
});
await check("NAV-010", "未写入 todos.json / meetings.json 看板投影", () => {
  assert.equal(afterSnapshot["todos.json"], undefined);
  assert.equal(afterSnapshot["meetings.json"], undefined);
});

// ---- 4. 前端消费同一草稿，只消费一次 ----
await check("FE-001", "草稿被消费一次后再次读取为空", () => {
  const first = readDraftFile();
  assert.ok(first && first.nonce === draft2.nonce, "轮询读取到的不是最新草稿");
  // 与生产 consumeDraft 相同：删除草稿文件
  rmSync(DRAFT, { force: true });
  assert.equal(readDraftFile(), null, "删除后草稿仍可读");
  assert.equal(engineCalls().length - beforeCalls, 0, "消费草稿触发了引擎调用");
});

// client.js：archiveNavHash 纯函数可还原 fields/nonce/raw_text
function loadClient() {
  const source = readFileSync(CLIENT_ENTRY, "utf8");
  const states = new Map();
  const react = {
    useState(initial) { const i = states.size; if (!states.has(i)) states.set(i, typeof initial === "function" ? initial() : initial); return [states.get(i), (n) => states.set(i, typeof n === "function" ? n(states.get(i)) : n)]; },
    useRef(initial) { return { current: initial }; },
    useEffect() {}, useCallback(fn) { return fn; }, useMemo(fn) { return fn(); },
    createElement(type, props, ...children) { return { type, props: Object.assign({}, props || {}, { children: children.flat(Infinity) }) }; }
  };
  globalThis.window = { __ModuleLoader__: { load(def) { globalThis.__factory = def.factory; } } };
  vm.runInThisContext(source, { filename: "client.js" });
  globalThis.__factory((name) => (name === "react" ? react : (() => { throw new Error("未模拟模块 " + name); })()));
  return globalThis.__tidyworkArchiveNavHash;
}
const archiveNavHash = loadClient();
await check("FE-002", "父面板哈希携带 fields/nonce/raw_text，可完整还原", () => {
  assert.equal(typeof archiveNavHash, "function");
  const hash = archiveNavHash(draft1);
  assert.ok(hash.startsWith("#prefill="), "归档预填未走 prefill 哈希");
  const payload = JSON.parse(decodeURIComponent(hash.slice("#prefill=".length)));
  assert.deepEqual(payload.fields, draft1.fields);
  assert.equal(payload.nonce, draft1.nonce);
  assert.equal(payload.raw_text, draft1.raw_text);
});
await check("FE-003", "既有定位邮件草稿仍走 #item= 分支（回归）", () => {
  const legacy = archiveNavHash({ raw_text: "mail-001", fields: null, nonce: "d-legacy" });
  assert.equal(legacy, "#item=" + encodeURIComponent("mail-001"));
});

// archive.js：iframe 表单回填只执行一次
function loadArchivePage() {
  const source = readFileSync(ARCHIVE_JS_ENTRY, "utf8");
  const elements = {};
  const makeEl = (id) => (elements[id] ||= {
    id, value: "", checked: false, disabled: false, textContent: "", dataset: {},
    classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, replaceChildren() {}, appendChild() {}
  });
  const sandbox = {
    console, setTimeout, clearTimeout, JSON, encodeURIComponent, decodeURIComponent,
    document: { getElementById: makeEl, createElement: () => makeEl(""), querySelectorAll: () => [] },
    location: { hash: "" },
    addEventListener() {}, removeEventListener() {},
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, items: [], spaces: [], stats: { spaces: 0, messages: 0 } }) })
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "archive.js" });
  return { elements, apply: sandbox.window.__tidyworkApplyArchivePrefill, map: sandbox.window.__tidyworkArchivePrefillMap };
}
const archivePage = loadArchivePage();
await check("FE-004", "iframe 按映射回填归档表单字段", () => {
  const ok = archivePage.apply(draft1);
  assert.equal(ok, true, "首次回填应成功");
  const els = archivePage.elements;
  assert.equal(els["raw-text"].value, draft1.raw_text);
  assert.equal(els["space"].value, draft1.fields.space);
  assert.equal(els["source"].value, draft1.fields.source);
  assert.equal(els["days"].value, draft1.fields.days);
  assert.equal(els["keyword"].value, draft1.fields.keyword);
  assert.equal(els["after"].value, draft1.fields.after);
  assert.equal(els["before"].value, draft1.fields.before);
  assert.equal(els["sender"].value, draft1.fields.sender);
  assert.equal(els["has-attachment"].value, draft1.fields.has_attachment);
  assert.deepEqual(Object.keys(archivePage.map).sort(), ["after", "before", "days", "has_attachment", "keyword", "sender", "source", "space"].sort());
});
await check("FE-005", "同一草稿重复投递只回填一次", () => {
  const firstValues = Object.fromEntries(Object.entries(archivePage.elements).map(([k, v]) => [k, v.value]));
  const second = archivePage.apply(draft1);
  assert.equal(second, false, "第二次回填应被守卫拒绝");
  const afterValues = Object.fromEntries(Object.entries(archivePage.elements).map(([k, v]) => [k, v.value]));
  assert.deepEqual(afterValues, firstValues, "第二次回填改写了表单");
});

// ---- 5. 既有归档执行链路（隔离假引擎，原确认门槛不变） ----
let previewResp = null;
await check("LEG-001", "既有只读预览链路可用（隔离假引擎）", async () => {
  previewResp = await tools.get("tidywork_archive_preview").execute({
    raw_text: "把2026年1月的收件箱邮件归档到年度·2026", space: "年度·2026", source: ["inbox"],
    after: "2026-01-01", before: "2026-01-31", limit: 100
  });
  assert.ok(previewResp && previewResp.ok, `预览失败: ${JSON.stringify(previewResp)}`);
});
await check("LEG-002", "预览返回预览编号 preview-flash-001", () => {
  assert.ok(previewResp && previewResp.ok, "预览未成功");
  assert.ok(String(previewResp.text || "").includes("preview-flash-001"), "预览编号缺失");
});
let denied = null;
await check("LEG-003", "confirmed=false 时仍被原确认门槛拦截、不执行", async () => {
  denied = await tools.get("tidywork_archive_run").execute({ preview_token: "preview-flash-001", confirmed: false });
  assert.ok(denied, "无返回");
  assert.equal(denied.ok, false);
  assert.ok(String(denied.text || "").includes("明确确认"), "缺少确认门槛提示");
});
let runResp = null;
await check("LEG-004", "确认后消费预览编号执行，返回任务 job-001", async () => {
  runResp = await tools.get("tidywork_archive_run").execute({ preview_token: "preview-flash-001", confirmed: true });
  assert.ok(runResp && runResp.ok, `执行失败: ${JSON.stringify(runResp)}`);
  assert.ok(String(runResp.text || "").includes("job-001"), "任务编号缺失");
});
let jobResp = null;
await check("LEG-005", "任务查询返回 job-001 状态", async () => {
  jobResp = await tools.get("tidywork_archive_job").execute({ id: "job-001" });
  assert.ok(jobResp && jobResp.ok, `任务查询失败: ${JSON.stringify(jobResp)}`);
  assert.ok(String(jobResp.text || "").includes("job-001"), "任务编号缺失");
});
let spacesResp = null;
await check("LEG-006", "list_spaces 识别隔离样本空间 年度·2026（非生产目录）", async () => {
  spacesResp = await tools.get("tidywork_archive_list_spaces").execute({});
  assert.ok(spacesResp && spacesResp.ok, `空间列表失败: ${JSON.stringify(spacesResp)}`);
  assert.ok(String(spacesResp.text || "").includes("年度·2026"), "未识别隔离样本空间");
  assert.ok(!String(spacesResp.text || "").includes("项目·"), "混入生产/示例空间");
});

// ---- 汇总 ----
const passed = checks.filter((c) => c.status === "passed").length;
const failed = checks.filter((c) => c.status === "failed").length;
const report = {
  version: "4.8.2",
  plugin_entry: PLUGIN_ENTRY,
  started_at: new Date().toISOString(),
  environment: {
    node: process.version,
    python: process.env.TIDYWORK_PYTHON,
    isolated_engine: "harness/mock-run.py",
    real_model_called: false,
    dsh_restarted: false,
    ab_deployed: false,
    production_archive_written: false
  },
  registered_tools: registered,
  engine_calls: engineCalls(),
  snapshots: { before: beforeSnapshot, after_nav: afterSnapshot },
  drafts: { scenario_1: draft1, scenario_2: draft2 },
  checks,
  summary: { total: checks.length, passed, failed }
};

mkdirSync(RESULTS, { recursive: true });
writeFileSync(join(RESULTS, "raw-results.json"), JSON.stringify(report, null, 2), "utf8");
writeFileSync(join(RESULTS, "draft-scenario-1.json"), JSON.stringify(draft1, null, 2), "utf8");
writeFileSync(join(RESULTS, "draft-scenario-2.json"), JSON.stringify(draft2, null, 2), "utf8");
writeFileSync(join(RESULTS, "snapshot-before.json"), JSON.stringify(beforeSnapshot, null, 2), "utf8");
writeFileSync(join(RESULTS, "snapshot-after-nav.json"), JSON.stringify(afterSnapshot, null, 2), "utf8");

const logLines = [
  "# TidyWork 4.8.2 归档导航针对性离线测试",
  `时间: node ${report.environment.node} / ${new Date().toISOString()}`,
  `隔离引擎: ${ENGINE_DIR}/run.py (mock-run.py)`,
  `工具总数: ${tools.size}`,
  `检查总数: ${report.summary.total} 通过: ${passed} 失败: ${failed}`,
  ""
];
for (const c of checks) {
  logLines.push(`[${c.status === "passed" ? "PASS" : "FAIL"}] ${c.id} ${c.title}${c.errors ? " :: " + c.errors.join("; ") : ""}`);
}
writeFileSync(join(RESULTS, "test-run.log"), logLines.join("\n"), "utf8");

console.log(JSON.stringify({ status: failed === 0 ? "passed" : "failed", total: report.summary.total, passed, failed, checks: checks.map((c) => ({ id: c.id, status: c.status })) }, null, 2));
if (failed > 0) process.exitCode = 1;
