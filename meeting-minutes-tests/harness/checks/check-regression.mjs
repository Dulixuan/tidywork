// 既有功能不回归：基线 16 工具仍注册、既有路由在隔离夹具下可用、写入不越出隔离目录、
// 既有契约/UI 测试资产保留且未被本套件修改。
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  registerTools, scenarios, freshWorkspace, seedAll, summarize, newCase,
  finalizeCase, PROJECT, PATHS, subsetErrors,
} from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const BASELINE_TOOLS = [
  "tidywork_open_todo_form", "tidywork_open_meeting_form", "tidywork_open_note",
  "tidywork_mail_scan", "tidywork_mail_list", "tidywork_mail_add", "tidywork_mail_done",
  "tidywork_mail_rsvp", "tidywork_open_archive_panel", "tidywork_archive_preview",
  "tidywork_archive_run", "tidywork_archive_job", "tidywork_archive_list_spaces",
  "tidywork_archive_search", "tidywork_archive_detail", "tidywork_archive_open_item",
];

const registry = await registerTools();
const cases = scenarios().cases.filter((c) => c.group === "regression");
const results = [];

for (const def of cases) {
  const result = newCase(def, { available: true, detail: "回归探针恒可用" });
  const started = performance.now();
  try {
    if (def.id === "MM-REG-001") {
      const missing = BASELINE_TOOLS.filter((name) => !registry.tools.has(name));
      if (missing.length) result.errors.push("基线工具未注册: " + missing.join(", "));
      result.actual = { registered_baseline: BASELINE_TOOLS.length - missing.length, total_tools: registry.tools.size };
    } else if (def.id === "MM-REG-002") {
      const dataDir = freshWorkspace("regression-legacy");
      seedAll(dataDir);
      const route = findPrefixRoute(registry.routes);
      assert.ok(route, "未注册 /tidywork-api 前缀路由");
      const meetings = await request(route, "GET", "/tidywork-api/meetings");
      const notes = await request(route, "GET", "/tidywork-api/notes");
      const todos = await request(route, "GET", "/tidywork-api/todos?view=all");
      if (meetings.status !== 200) result.errors.push(`meetings 读取状态 ${meetings.status}: ${meetings.raw}`);
      if (notes.status !== 200) result.errors.push(`notes 读取状态 ${notes.status}: ${notes.raw}`);
      if (todos.status !== 200) result.errors.push(`todos 读取状态 ${todos.status}: ${todos.raw}`);
      const created = await request(route, "POST", "/tidywork-api/meetings", {
        title: "回归隔离会议", date: "2026-11-20", time: "09:00", meeting_end: "10:00",
      });
      if (created.status !== 200) result.errors.push(`隔离目录新建会议失败: ${created.raw}`);
      result.actual = { meetings_status: meetings.status, notes_status: notes.status, todos_status: todos.status, write_dir: dataDir };
    } else if (def.id === "MM-REG-003") {
      const dataDir = freshWorkspace("regression-isolation");
      seedAll(dataDir);
      // 生产 dataRoot() 在 TIDYWORK_DATA_DIR 存在时必须直接使用该目录（见 index.js dataRoot）。
      const meetingFile = join(dataDir, "meetings.json");
      const noteFile = join(dataDir, "notes.json");
      if (!existsSync(meetingFile) || !existsSync(noteFile)) result.errors.push("隔离夹具未就位");
      const route = findPrefixRoute(registry.routes);
      const created = await request(route, "POST", "/tidywork-api/meetings", {
        title: "隔离写入校验", date: "2026-11-20", time: "09:00", meeting_end: "10:00",
      });
      const after = JSON.parse(readFileSync(meetingFile, "utf8"));
      if (!after.items.some((m) => m.title === "隔离写入校验")) result.errors.push("写入未落在隔离 meetings.json");
      result.actual = { data_dir: dataDir, env_data_dir: process.env.TIDYWORK_DATA_DIR };
    } else if (def.id === "MM-REG-004") {
      const legacyRoot = join(PROJECT, "DSH工具测试用例");
      const required = ["run_contract_tests.py", "suite.json", "manifest.json", "case-schema.json"];
      const missing = required.filter((f) => !existsSync(join(legacyRoot, f)));
      if (missing.length) result.errors.push("既有测试资产缺失: " + missing.join(", "));
      const suite = JSON.parse(readFileSync(join(legacyRoot, "suite.json"), "utf8"));
      const contractCases = suite.cases.filter((c) => c.driver === "contract").length;
      if (contractCases !== def.expect.contract_cases) {
        result.errors.push(`既有契约场景数为 ${contractCases}，基线应为 ${def.expect.contract_cases}（不得删减）`);
      }
      const harnessDir = join(legacyRoot, "harness");
      const uiScripts = readdirSync(harnessDir).filter((f) => f.startsWith("check-") && f.endsWith(".mjs"));
      result.actual = { contract_cases: contractCases, ui_check_scripts: uiScripts.length, scripts: uiScripts };
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-regression", results), null, 2));
