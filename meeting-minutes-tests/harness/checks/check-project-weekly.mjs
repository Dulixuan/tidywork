// 4.8.1「项目例会 / REG」专项离线检查：
//  001 主题明确项目例会直接推荐 WEEK（内部码），用户可见 type_name=项目例会
//  002 描述/议程命中例会、项目进展同步识别 WEEK
//  003 旧「项目周会/周会」关键词仅作兼容命中，显示仍为项目例会
//  004 主题/正文冲突保留冲突提示；人工改选优先于自动推荐
//  005 UI 类型选项只展示项目例会，不展示旧名称项目周会，内部 WEEK 不外显
//  006 只读取当前 rev12 顶层正文；versions 内旧周会正文不得被选中
//  007 初始化幂等：已有项目例会时逐字段不变，不新建旧项目周会、不重复项目例会
//  011 历史 WEEK 文档、生产数据与缓存只读哈希比对不变；旧文件未改名、仍可读
//  012 六类既有类型不被项目例会关键词误伤
// 说明：全部为离线桩/注入证据，不调用真实模型；生产目录只读，不回写。
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname, basename, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import vm from "node:vm";
import {
  registerTools, scenarios, PROJECT, ROOT, freshWorkspace, seedAll, summarize,
  newCase, finalizeCase, evaluateProbe, transcriptText, payloadJson, PATHS,
} from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const cases = scenarios().cases.filter((c) => c.group === "project-weekly" && c.id !== "MM-PW-008" && c.id !== "MM-PW-009" && c.id !== "MM-PW-010");
const results = [];

const PROD_ROOT = process.env.TIDYWORK_PROD_ROOT || join(process.env.USERPROFILE || process.env.HOME || "", ".dsh", "profiles", "desktop", "tidywork");

// ---------------- 路由分类用例共享隔离目录 ----------------
const dataDir = freshWorkspace("project-weekly");
seedAll(dataDir);

async function recommend(meetingId, transcriptFile) {
  const res = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
    meeting_id: meetingId,
    transcript: transcriptText(transcriptFile),
  });
  const data = res.body && res.body.data;
  return { status: res.status, rec: data && data.recommendation, raw: res.raw };
}

// ---------------- 引擎直连服务（006/007） ----------------
const minutesModule = await import(pathToFileURL(join(PROJECT, "dsh-plugin", "plugin", "lib", "minutes.js")).href);
const { createMinutesService } = minutesModule;

function buildService(notesDir) {
  return createMinutesService({
    ctx: {},
    dataRoot: () => notesDir,
    readStore: async (file) => JSON.parse(await readFileSync(file, "utf8")),
    saveStore: async (file, data) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
    },
    resolvePython: () => process.execPath,
    engineDir: () => join(PROJECT, "meeting-minutes"),
  });
}

// 引擎直连用独立子目录；不得复用 freshWorkspace（它会改写全局 TIDYWORK_DATA_DIR，影响后续路由用例）。
function notesSubDir(label) {
  const dir = join(dataDir, "pw-" + label);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// 模拟生产顶层 rev12 项目例会笔记：versions 内保留旧周会正文，运行时不得选中。
const TOP_BODY = readFileSync(join(PATHS.referenceTemplates, "项目例会.md"), "utf8");
const LEGACY_BODY = [
  "# 项目周会",
  "> **会议类型**：项目周会",
  "## 本周进展",
  "旧模板正文：本周进展若干。",
  "## 下周重点",
  "旧模板正文：下周重点安排。",
  ""
].join("\n");

function seedRev12Note(notesDir) {
  const note = {
    id: "n4acc23c1",
    title: "会议纪要模板－项目例会",
    content: TOP_BODY,
    format: "markdown",
    tags: ["会议纪要模板"],
    preview: TOP_BODY.slice(0, 120),
    minutes_template: true,
    minutes_type: "WEEK",
    pinned: false,
    rev: 12,
    createdAt: "2026-11-28T10:36:05",
    updatedAt: "2026-11-28T11:36:05",
    versions: [{
      id: "v-old-1",
      title: "会议纪要模板－项目周会",
      rev: 1,
      content: LEGACY_BODY,
      createdAt: "2026-11-28T09:00:00",
    }],
  };
  writeFileSync(join(notesDir, "notes.json"), JSON.stringify({ items: [note] }, null, 2), "utf8");
  return note;
}

// ---------------- UI 内存副本加载（不回写生产 client.js） ----------------
function loadUi() {
  const clientPath = join(PROJECT, "dsh-plugin", "plugin", "lib", "client.js");
  const source = readFileSync(clientPath, "utf8");
  const anchor = "exports.apply = apply;";
  const exposed = source.replace(
    anchor,
    "globalThis.__pwUi = { minutesTypeOptions, minutesTypeLabel };\n\t\t" + anchor
  );
  globalThis.window = globalThis.window || {};
  globalThis.window.__ModuleLoader__ = { load(def) { globalThis.__tidyworkFactory = def.factory; } };
  vm.runInThisContext(exposed, { filename: "tidywork-client-pw.js" });
  const reactStub = {
    useState: (i) => [typeof i === "function" ? i() : i, () => {}],
    useRef: (i) => ({ current: i }),
    useEffect() {},
    useCallback: (f) => f,
    useMemo: (f) => (typeof f === "function" ? f() : f),
    createElement: (t, p, ...c) => ({ type: t, props: p, children: c.flat(Infinity) }),
  };
  if (typeof globalThis.__tidyworkFactory === "function") {
    globalThis.__tidyworkFactory((name) => (name === "react" ? reactStub : null));
  }
  return globalThis.__pwUi || null;
}

// ---------------- 哈希工具（011 只读比对） ----------------
function sha256File(path) {
  const buf = readFileSync(path);
  return createHash("sha256").update(buf).digest("hex");
}

const LEGACY_MANIFEST = join(ROOT, "results", "project-weekly-4.8.1", "legacy-baseline-sha256.json");

const SKIP_BUCKETS = ["results/work/docx", "results/work/docx-reference", "results/work/gen-debug", "results/work/asr-speaker"];

function resolveManifestPath(rel) {
  if (rel.startsWith("<prod>" + sep) || rel.startsWith("<prod>\\")) {
    return join(PROD_ROOT, rel.slice("<prod>".length + 1));
  }
  return join(ROOT, rel);
}

// 会议/笔记/待办是可追加的可变业务存储：正常使用与既有验收会新增条目，整文件字节哈希必然漂移。
// 因此这三类不做整文件哈希比对，改为记录级不可变校验：基线条目不得缺失、不得被改写；
// 新增条目只记入 actual，不计为回归。历史 docx、旧 state.json 缓存、归档 db、results 工作区夹具
// 等不可变产物仍按整文件 SHA256 比对。
const MUTABLE_STORES = ["notes.json", "meetings.json", "todos.json"];

// 复用 4.8.1 部署前留存的字节级基线备份（与清单 <prod> 哈希一致）；按目录扫描，不硬编码时间戳。
function findBaselineFixture(storeFile) {
  const backupsRoot = join(ROOT, "results", "project-weekly-4.8.1-runtime", "backups");
  if (!existsSync(backupsRoot)) return null;
  let found = null;
  for (const dir of readdirSync(backupsRoot)) {
    const candidate = join(backupsRoot, dir, storeFile);
    if (existsSync(candidate)) found = candidate;
  }
  return found;
}

function normalizeRecord(item) {
  const { updatedAt, ...rest } = item || {};
  return rest;
}

function compareMutableStore(storeFile) {
  const report = { file: storeFile, baseline_fixture: "missing" };
  const prodPath = join(PROD_ROOT, storeFile);
  if (!existsSync(prodPath)) { report.error = "生产存储缺失"; return report; }
  let current;
  try { current = JSON.parse(readFileSync(prodPath, "utf8")); } catch { report.error = "生产存储 JSON 损坏"; return report; }
  if (!Array.isArray(current.items)) { report.error = "生产存储 items 非数组"; return report; }
  const curMap = new Map(current.items.map((x) => [x.id, x]));
  report.current_count = current.items.length;

  const fixturePath = findBaselineFixture(storeFile);
  if (!fixturePath) { report.note = "基线夹具缺失，仅做结构校验"; return report; }
  report.baseline_fixture = "present";
  let baseline;
  try { baseline = JSON.parse(readFileSync(fixturePath, "utf8")); } catch { report.note = "基线夹具不可读，仅做结构校验"; return report; }
  const baseMap = new Map((baseline.items || []).map((x) => [x.id, x]));
  report.baseline_count = baseMap.size;

  const missing = [];
  const altered = [];
  for (const [id, baseItem] of baseMap) {
    const curItem = curMap.get(id);
    if (!curItem) { missing.push(id); continue; }
    if (JSON.stringify(normalizeRecord(baseItem)) !== JSON.stringify(normalizeRecord(curItem))) altered.push(id);
  }
  report.added = [...curMap.keys()].filter((id) => !baseMap.has(id));
  report.missing = missing;
  report.altered = altered;
  if (missing.length) report.error = `基线条目缺失: ${missing.join(",")}`;
  if (altered.length) report.error = [report.error, `基线条目被改写: ${altered.join(",")}`].filter(Boolean).join("; ");
  return report;
}

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    switch (def.id) {
      case "MM-PW-001": {
        const { status, rec } = await recommend("mt-cls-reg", "week.txt");
        result.actual = { status, rec };
        if (status !== 200) result.errors.push(`确认稿接口状态 ${status}`);
        if (!rec) result.errors.push("响应缺少 recommendation");
        else {
          if (rec.type !== "WEEK") result.errors.push(`主题项目例会应推荐 WEEK，实际 ${rec.type}`);
          if (rec.type_name !== "项目例会") result.errors.push(`type_name 应为项目例会，实际 ${rec.type_name}`);
          if (rec.conflict === true) result.errors.push("主题与正文一致时不应标记冲突");
        }
        break;
      }
      case "MM-PW-002": {
        const { status, rec } = await recommend("mt-cls-reg-desc", "generic.text");
        result.actual = { status, rec };
        if (status !== 200) result.errors.push(`确认稿接口状态 ${status}`);
        if (!rec) result.errors.push("响应缺少 recommendation");
        else {
          if (rec.type !== "WEEK") result.errors.push(`描述命中例会/项目进展应识别 WEEK，实际 ${rec.type}`);
          if (rec.type_name !== "项目例会") result.errors.push(`type_name 应为项目例会，实际 ${rec.type_name}`);
        }
        break;
      }
      case "MM-PW-003": {
        const { status, rec } = await recommend("mt-cls-week", "week.txt");
        result.actual = { status, rec };
        if (status !== 200) result.errors.push(`确认稿接口状态 ${status}`);
        if (!rec) result.errors.push("响应缺少 recommendation");
        else {
          if (rec.type !== "WEEK") result.errors.push(`旧周会关键词兼容命中应为 WEEK，实际 ${rec.type}`);
          if (rec.type_name !== "项目例会") result.errors.push(`兼容命中后显示仍应为项目例会，实际 ${rec.type_name}`);
          if (rec.type_name === "项目周会") result.errors.push("旧兼容关键词不得把旧名称回写到用户可见显示");
        }
        break;
      }
      case "MM-PW-004": {
        const { status, rec } = await recommend("mt-cls-conflict", "conflict.txt");
        result.actual = { status, rec };
        if (status !== 200) result.errors.push(`确认稿接口状态 ${status}`);
        if (!rec) result.errors.push("响应缺少 recommendation");
        else {
          if (rec.conflict !== true) result.errors.push("主题与正文冲突时 conflict 应为 true");
          if (!String(rec.conflict_message || "").trim()) result.errors.push("冲突时应给出明确提示文案");
        }
        // 人工改选 REQ 优先于自动推荐：生成文档必须落到 REQ。
        const gen = await request(route, "POST", "/tidywork-api/meeting-minutes/generate", {
          meeting_id: "mt-cls-conflict",
          transcript: transcriptText("conflict.txt"),
          template_type: "REQ",
          confirmed: true,
          minutes: payloadJson("week-complete.json"),
        });
        const doc = gen.body && gen.body.data && gen.body.data.document;
        result.actual.manual_override = { status: gen.status, template_type: doc && doc.template_type };
        if (!doc || doc.template_type !== "REQ") result.errors.push(`人工改选 REQ 未生效，实际 ${doc && doc.template_type}`);
        break;
      }
      case "MM-PW-005": {
        const ui = loadUi();
        if (!ui) { result.errors.push("客户端 UI 锚点未暴露"); break; }
        const options = ui.minutesTypeOptions([]);
        result.actual = { option_count: options.length, week_option: options.find((o) => o.code === "WEEK") };
        if (!Array.isArray(options) || options.length !== 7) result.errors.push("类型选项应覆盖七类模板");
        const weekOption = options.find((o) => o.code === "WEEK");
        if (!weekOption || weekOption.name !== "项目例会") result.errors.push("WEEK 选项用户可见名称应为项目例会");
        if (options.some((o) => o.name === "项目周会")) result.errors.push("UI 选项不得再展示旧名称项目周会");
        if (ui.minutesTypeLabel("WEEK") !== "项目例会") result.errors.push("WEEK 类型标签应为项目例会");
        // 插件类型表同样不得把旧名称作为用户可见展示。
        const week = minutesModule.TYPES.WEEK;
        if (week.name !== "项目例会") result.errors.push("插件类型表 name 应为项目例会");
        if (week.prefix !== "REG") result.errors.push("插件文件前缀应为 REG");
        if (week.title !== "会议纪要模板－项目例会") result.errors.push("插件模板标题应为项目例会");
        break;
      }
      case "MM-PW-006": {
        const notesDir = notesSubDir("notes-read");
        const note = seedRev12Note(notesDir);
        const svc = buildService(notesDir);
        let body = "";
        try {
          body = await svc.readTemplateNoteBody("WEEK");
        } catch (error) {
          result.errors.push("读取模板正文异常: " + String(error?.message || error));
          break;
        }
        result.actual = { body_length: body.length, selected_version: note.versions[0].id };
        if (body !== note.content) result.errors.push("运行正文必须等于顶层 note.content，不得选中 versions 旧正文");
        if (body === LEGACY_BODY) result.errors.push("选中了 versions 内旧周会正文");
        for (const marker of ["项目例会", "一、项目进展", "下一阶段重点方向"]) {
          if (!body.includes(marker)) result.errors.push(`新模板正文缺少标记: ${marker}`);
        }
        for (const legacy of ["本周进展", "下周重点", "项目周会"]) {
          if (body.includes(legacy)) result.errors.push(`新模板正文残留旧标记: ${legacy}`);
        }
        break;
      }
      case "MM-PW-007": {
        const notesDir = notesSubDir("notes-init");
        const note = seedRev12Note(notesDir);
        const svc = buildService(notesDir);
        const beforeFields = ["id", "title", "content", "rev", "updatedAt", "versions", "tags", "minutes_type", "minutes_template", "format", "createdAt"];
        const before = Object.fromEntries(beforeFields.map((k) => [k, note[k]]));
        const resultInit = await svc.initTemplateNotes();
        const store = JSON.parse(readFileSync(join(notesDir, "notes.json"), "utf8"));
        const after = store.items.find((n) => n.id === note.id);
        result.actual = { created: resultInit.created.map((x) => x.code), skipped: resultInit.skipped.map((x) => x.code), notes: store.items.length };
        if (!after) { result.errors.push("初始化后原项目例会笔记丢失"); break; }
        for (const k of beforeFields) {
          if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) result.errors.push(`初始化后字段被改动: ${k}`);
        }
        if (resultInit.created.some((x) => x === "WEEK")) result.errors.push("已有项目例会时不得重复创建 WEEK 模板");
        if (!resultInit.skipped.some((x) => x.code === "WEEK")) result.errors.push("已有项目例会应进入 skipped，保留原文");
        if (store.items.some((n) => n.title === "会议纪要模板－项目周会")) result.errors.push("不得新建旧标题「会议纪要模板－项目周会」");
        if (store.items.filter((n) => n.title === "会议纪要模板－项目例会").length !== 1) result.errors.push("项目例会模板应保持恰好一份");
        if (after.content !== TOP_BODY) result.errors.push("初始化不得覆盖已有顶层正文");
        break;
      }
      case "MM-PW-011": {
        if (!existsSync(LEGACY_MANIFEST)) { result.errors.push(`历史基线清单不存在: ${LEGACY_MANIFEST}`); break; }
        const manifest = JSON.parse(readFileSync(LEGACY_MANIFEST, "utf8"));
        const mismatched = [];
        const missing = [];
        const skipped = [];
        let checked = 0;
        const mutableSkipped = [];
        for (const entry of manifest.files) {
          const rel = entry.rel;
          if (SKIP_BUCKETS.some((b) => rel.includes(b))) { skipped.push(rel); continue; }
          const storeName = rel.replace(/^<prod>[\\/]/, "");
          if (rel.startsWith("<prod>") && MUTABLE_STORES.includes(storeName)) {
            // 可变业务存储：退出整文件哈希比对，改走下方记录级不可变校验。
            mutableSkipped.push(rel);
            continue;
          }
          const path = resolveManifestPath(rel);
          if (!existsSync(path)) { missing.push(rel); continue; }
          const actual = sha256File(path);
          checked += 1;
          if (actual !== entry.sha256) mismatched.push({ rel, expected: entry.sha256, actual });
        }
        // 可变存储记录级校验：基线条目不得缺失/改写；新增条目记入 actual，不计回归。
        const mutableReports = MUTABLE_STORES.map(compareMutableStore);
        for (const rep of mutableReports) {
          if (rep.error) result.errors.push(`${rep.file}: ${rep.error}`);
        }
        // 生产既有 WEEK docx：字节不变、未改名、仍可读。
        const legacyDocx = join(PROD_ROOT, "meeting-minutes", "md69ac6c0", "documents", "WEEK－2222222项目进度同步会议－2026-11-27.docx");
        const stateFile = join(PROD_ROOT, "meeting-minutes", "md69ac6c0", "state.json");
        result.actual = {
          checked, skipped_buckets: skipped.length, missing, mismatched: mismatched.length,
          mutable_stores: mutableReports, mutable_byte_skipped: mutableSkipped,
          legacy_docx_exists: existsSync(legacyDocx)
        };
        if (missing.length) result.errors.push(`历史基线文件缺失: ${missing.slice(0, 5).join(", ")}`);
        if (mismatched.length) result.errors.push(`历史基线哈希不一致 ${mismatched.length} 项: ${mismatched.slice(0, 3).map((m) => m.rel).join(", ")}`);
        if (!existsSync(legacyDocx)) result.errors.push("生产既有 WEEK 文档不存在（可能被删除或改名）");
        else {
          const docxHash = sha256File(legacyDocx);
          result.actual.legacy_docx_sha256 = docxHash;
          if (docxHash !== "8a0264012c558d2d1905178c3c6c710ef4c7f28dc2c23f3a26ea7403ec020702") result.errors.push("生产既有 WEEK 文档字节已被改写");
          if (!basename(legacyDocx).startsWith("WEEK－")) result.errors.push("生产既有文档文件名被改名");
        }
        if (existsSync(stateFile)) {
          const stateHash = sha256File(stateFile);
          result.actual.legacy_state_sha256 = stateHash;
          if (stateHash !== "c651d2630381ea6fad7abccf991bdd7fa0ae2dcc3bd6ad736a3aa3f3dc69994b") result.errors.push("生产旧 state.json 缓存哈希已变化（不得回写）");
        }
        break;
      }
      case "MM-PW-012": {
        const pairs = [
          ["DISC", "mt-cls-discussion", "discussion.md"],
          ["REQ", "mt-cls-req", "review-req.txt"],
          ["ARCH", "mt-cls-arch", "review-arch.txt"],
          ["TECH", "mt-cls-tech", "tech.txt"],
          ["RPT", "mt-cls-report", "report.txt"],
          ["MTG", "mt-cls-generic", "generic.text"],
        ];
        const observed = {};
        for (const [expected, meetingId, transcript] of pairs) {
          const { status, rec } = await recommend(meetingId, transcript);
          observed[expected] = { status, type: rec && rec.type, type_name: rec && rec.type_name };
          if (status !== 200) result.errors.push(`${expected} 确认稿接口状态 ${status}`);
          if (!rec) { result.errors.push(`${expected} 缺少 recommendation`); continue; }
          if (rec.type === "WEEK") result.errors.push(`${expected} 被项目例会关键词误伤为 WEEK`);
          if (rec.type !== expected) result.errors.push(`${expected} 应识别为 ${expected}，实际 ${rec.type}`);
          if (rec.type_name === "项目周会") result.errors.push(`${expected} 用户可见名称回退为旧项目周会`);
        }
        result.actual = observed;
        break;
      }
      default:
        result.errors.push("未实现的用例分支: " + def.id);
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-project-weekly", results), null, 2));
