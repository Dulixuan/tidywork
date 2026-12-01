// 共享测试装配：隔离数据目录、夹具播种、生产探针、断言与结果汇总。
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync, mkdtempSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { registerTools, sourceHas, PROJECT, ROOT } from "../register-plugin.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTRACT = join(ROOT, "contract");
const FIXTURES = join(ROOT, "harness", "fixtures");
const REFERENCE = join(ROOT, ".reference");

export const PATHS = {
  contract: CONTRACT,
  fixtures: FIXTURES,
  transcripts: join(FIXTURES, "transcripts"),
  payloads: join(FIXTURES, "minutes-payloads"),
  referenceTemplates: join(REFERENCE, "templates"),
  productionEngine: join(PROJECT, "meeting-minutes"),
};

export function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function scenarios() {
  return loadJson(join(CONTRACT, "scenarios.json"));
}

export function types() {
  return loadJson(join(CONTRACT, "types.json"));
}

/** 每个检查用例独立隔离目录；绝不写真实用户数据。 */
export function freshWorkspace(label) {
  const base = process.env.TIDYWORK_DATA_DIR
    ? join(process.env.TIDYWORK_DATA_DIR, label)
    : mkdtempSync(join(tmpdir(), "tidywork-minutes-"));
  mkdirSync(base, { recursive: true });
  process.env.TIDYWORK_DATA_DIR = base;
  return base;
}

function todayLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function seedMeetings(dataDir) {
  const fixture = loadJson(join(FIXTURES, "meetings.json"));
  const ongoing = fixture.items.find((x) => x.id === "mt-ongoing");
  if (ongoing) {
    // “进行中”夹具按播种时刻的本地日期动态生成 00:00–23:59 窗口；
    // 不写死日期，避免跨午夜后被资格判定为“已结束”。
    // attend / rsvp_status / invitees 等其余字段保持原夹具不变；生产资格逻辑与断言均未改动。
    ongoing.date = todayLocal();
    ongoing.time = "00:00";
    ongoing.meeting_end = "23:59";
    ongoing.duration = "00:00 - 23:59";
  }
  writeFileSync(join(dataDir, "meetings.json"), JSON.stringify(fixture, null, 2), "utf8");
  return fixture;
}

function templateBody(typeName) {
  const file = join(PATHS.referenceTemplates, `${typeName}.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : `# ${typeName}（参考正文缺失）`;
}

/** 按契约播种七类模板笔记：精确标签 + 精确标题 + 完整 Markdown 正文。 */
export function seedNotes(dataDir, { missingCode = null } = {}) {
  const notes = [];
  for (const t of types().types) {
    if (missingCode && t.code === missingCode) continue;
    notes.push({
      id: `tpl-${t.code.toLowerCase()}`,
      title: t.template_title,
      content: templateBody(t.name),
      format: "markdown",
      tags: ["会议纪要模板"],
      minutes_template: true,
      minutes_type: t.code,
      pinned: false,
      rev: 1,
      versions: [],
      createdAt: "2026-08-01T09:00:00",
      updatedAt: "2026-08-01T09:00:00",
    });
  }
  // 非模板标签笔记：验证导航只依赖精确标签，不会被误选。
  notes.push({
    id: "note-other",
    title: "随手记",
    content: "与纪要模板无关的普通笔记。",
    format: "markdown",
    tags: ["日常"],
    pinned: false,
    rev: 1,
    versions: [],
    createdAt: "2026-08-01T09:00:00",
    updatedAt: "2026-08-01T09:00:00",
  });
  writeFileSync(join(dataDir, "notes.json"), JSON.stringify({ items: notes }, null, 2), "utf8");
  return notes;
}

export function seedAll(dataDir, options = {}) {
  seedMeetings(dataDir);
  seedNotes(dataDir, options);
}

export function transcriptText(fileName) {
  return readFileSync(join(PATHS.transcripts, fileName), "utf8");
}

export function transcriptBase64(fileName) {
  return readFileSync(join(PATHS.transcripts, fileName)).toString("base64");
}

export function payloadJson(fileName) {
  return loadJson(join(PATHS.payloads, fileName));
}

/** 生产落地探针：未落地 → pending-integration；已落地 → 真实执行断言。 */
export function evaluateProbe(probe, registry) {
  if (!probe || probe.kind === "none") return { available: true, detail: "无探针" };
  if (probe.kind === "tool") {
    return { available: registry.tools.has(probe.name), detail: `工具 ${probe.name} ${registry.tools.has(probe.name) ? "已注册" : "未注册"}` };
  }
  if (probe.kind === "route") {
    const available = sourceHas(probe.marker);
    return { available, detail: available ? "路由标记已出现在生产源码" : "生产源码未发现路由标记" };
  }
  if (probe.kind === "engine") {
    const available = existsSync(join(PATHS.productionEngine, "run.py")) || existsSync(join(PATHS.productionEngine, "engine.py"));
    return { available, detail: available ? "生产 Python 引擎目录已存在" : "生产 meeting-minutes/ 引擎目录尚未落地" };
  }
  if (probe.kind === "client") {
    const clientPath = join(PROJECT, "dsh-plugin", "plugin", "lib", "client.js");
    let available = false;
    try { available = readFileSync(clientPath, "utf8").includes(probe.marker); } catch { available = false; }
    return { available, detail: available ? "客户端源码发现纪要面板标记" : "客户端源码未发现纪要面板" };
  }
  return { available: false, detail: "未知探针类型" };
}

export function subsetErrors(actual, expected, path = "body") {
  const errors = [];
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null) return [`${path}: 期望对象，实际=${JSON.stringify(actual)}`];
    for (const [key, value] of Object.entries(expected)) {
      if (!(key in actual)) errors.push(`${path}.${key}: 缺失`);
      else errors.push(...subsetErrors(actual[key], value, `${path}.${key}`));
    }
    return errors;
  }
  return actual === expected ? [] : [`${path}: 期望=${JSON.stringify(expected)}，实际=${JSON.stringify(actual)}`];
}

export function missingKeys(actual, keys, path = "body") {
  return keys.filter((key) => !(actual && key in actual)).map((key) => `${path}.${key}: 缺失`);
}

export function newCase(caseDef, probe) {
  return {
    id: caseDef.id,
    title: caseDef.title,
    group: caseDef.group,
    priority: caseDef.priority,
    tags: caseDef.tags,
    probe,
    status: probe && probe.available ? "active" : "pending-integration",
    errors: [],
    expected: caseDef.expect,
    actual: null,
    duration_ms: 0,
  };
}

export function finalizeCase(result) {
  if (result.status === "pending-integration") return;
  result.status = result.errors.length ? "failed" : "passed";
}

/** 汇总一份检查脚本的 JSON 输出。 */
export function summarize(checkName, cases) {
  const counts = { passed: 0, failed: 0, "pending-integration": 0, skipped: 0 };
  for (const c of cases) counts[c.status] += 1;
  return { check: checkName, counts, total: cases.length, cases };
}

export { registerTools, PROJECT, ROOT, existsSync, readdirSync, join };
