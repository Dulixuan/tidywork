import { readFileSync } from "node:fs";
import { join } from "node:path";
import { registerTools } from "./tools-register.mjs";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
const { tools, workspaces } = await registerTools();
const runRoot = process.env.TIDYWORK_TEST_RUN_ROOT;
const dataDir = process.env.TIDYWORK_DATA_DIR || join(runRoot, "dsh-home", "profiles", "contract", "tidywork");

function engineCalls() {
  try {
    return readFileSync(join(runRoot, "engine-calls.jsonl"), "utf8")
      .split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function readText(path) {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

const results = [];
for (const call of request.calls || []) {
  const before = engineCalls().length;
  const started = performance.now();
  let response;
  try {
    const tool = tools.get(call.tool);
    if (!tool) throw new Error("工具未注册: " + call.tool);
    response = await tool.execute(call.args || {});
  } catch (error) {
    response = { ok: false, result: "执行异常: " + String(error?.message || error) };
  }
  const afterCalls = engineCalls();
  let draft = null;
  const draftText = readText(join(dataDir, "workspace", "form-draft.json"));
  if (draftText) {
    try { draft = JSON.parse(draftText); } catch { draft = { parse_error: true }; }
  }
  results.push({
    tool: call.tool,
    args: call.args || {},
    response,
    duration_ms: Math.round((performance.now() - started) * 100) / 100,
    engine_calls_added: afterCalls.length - before,
    last_engine_args: afterCalls.length ? afterCalls[afterCalls.length - 1] : null,
    draft,
    draft_text: draftText,
  });
}

const files = {};
for (const name of ["todos.json", "meetings.json"]) {
  const text = readText(join(dataDir, name));
  if (text !== null) {
    try { files[name] = JSON.parse(text); } catch { files[name] = { parse_error: true }; }
  }
}

console.log(JSON.stringify({
  registered_tools: [...tools.keys()],
  workspaces: workspaces.map((item) => item.id),
  results,
  files,
}));
