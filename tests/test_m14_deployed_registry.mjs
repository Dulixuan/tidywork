/**
 * M14 部署侧 24 工具注册表核对：对已同步的 INSTALL_A / INSTALL_B 插件包分别加载 index.js，
 * 用宿主桩收集注册工具，断言两侧注册数恰为 24、名称集合与冻结清单一致、三 add 未注册。
 * 只读静态/隔离加载，不连真实服务、不写生产数据。
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOTS = {
  INSTALL_A: "C:\\Users\\dulixuan\\.dsh\\plugins\\tidywork-plugin",
  INSTALL_B: "C:\\Users\\dulixuan\\.dsh\\profiles\\desktop\\node_modules\\@tidywork\\dsh-plugin",
};

const GROUPS = {
  nav: ["tidywork_open_todo_form", "tidywork_todo_list", "tidywork_meeting_list",
        "tidywork_open_meeting_form", "tidywork_open_note", "tidywork_open_archive"],
  mail: ["tidywork_mail_scan", "tidywork_mail_list", "tidywork_mail_rsvp",
         "tidywork_mail_done", "tidywork_mail_add"],
  archive: ["tidywork_open_archive_panel", "tidywork_archive_preview", "tidywork_archive_run",
            "tidywork_archive_job", "tidywork_archive_list_spaces", "tidywork_archive_search",
            "tidywork_archive_detail", "tidywork_archive_open_item"],
  note_parse: ["tidywork_read_minutes_template", "tidywork_read_email_template",
               "tidywork_read_note_contacts"],
  minutes: ["tidywork_transcribe_meeting", "tidywork_generate_meeting_minutes"],
};
const EXPECTED = [...GROUPS.nav, ...GROUPS.mail, ...GROUPS.archive, ...GROUPS.note_parse, ...GROUPS.minutes];
const DISABLED = ["tidywork_add_todo", "tidywork_add_meeting", "tidywork_add_note"];

async function loadTools(root) {
  const tmpA = await mkdtemp(join(tmpdir(), "m14-deploy-"));
  const tmpB = await mkdtemp(join(tmpdir(), "m14-deploy-engine-"));
  process.env.TIDYWORK_DATA_DIR = tmpA;
  process.env.TIDYWORK_ENGINE_DIR = join(tmpB, "engine");
  process.env.TIDYWORK_SMTP_MOCK = "1";
  process.env.TIDYWORK_SMTP_MOCK_DIR = join(tmpA, "smtp-mock");
  await mkdir(tmpA, { recursive: true });
  await writeFile(join(tmpA, "notes.json"), JSON.stringify({ version: 1, items: [] }), "utf8");
  await writeFile(join(tmpA, "meetings.json"), JSON.stringify({ version: 1, items: [] }), "utf8");

  const mod = await import(pathToFileURL(join(root, "lib", "index.js")).href);
  const tools = [];
  const ctx = {
    webServer: { register(meta) { return () => {}; } },
    tools: { register(tool) { tools.push(tool); return () => {}; } },
    workspaceRegistry: { create: async () => ({ id: "ws-deploy" }) },
    effect() { return () => {}; },
    get: () => undefined,
    on: () => {},
    llm: null,
  };
  await mod.apply(ctx);
  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  return tools;
}

for (const [tag, root] of Object.entries(ROOTS)) {
  const tools = await loadTools(root);
  const names = tools.map((t) => t.name);
  assert.equal(tools.length, 24, `${tag} 启用工具应为 24，实际 ${tools.length}`);
  assert.deepEqual([...names].sort(), [...EXPECTED].sort(), `${tag} 注册集合与冻结清单不一致`);
  for (const n of DISABLED) assert.ok(!names.includes(n), `${tag} 停用 add 不应注册：${n}`);
  console.log(`${tag} 24 工具注册表核对通过（${root}）`);
}
console.log("M14 部署侧 A/B 24 工具核对全部通过");
