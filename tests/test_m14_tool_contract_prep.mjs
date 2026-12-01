/**
 * M14 准备阶段 · 24 工具注册契约 / 分组 / 分流边界静态核对（Node ESM，隔离临时目录 + 宿主桩）。
 *
 * 性质：M14-prep 只读静态契约核对，不依赖 M13 前端 client/CSS，不连真实服务/生产数据。
 * 核对项：
 *  - 启用工具恰为 24 个，名称集合与冻结清单一致；三直写 add 继续停用、不计入；
 *  - 分组计数：导航/清单 6、邮箱 5、归档 8、笔记解析助手 3、会议纪要助手 2；
 *  - 分流边界描述不串用；归档 G8 红线（预览令牌 + confirmed）、转写不生成、生成 confirmed 门槛在描述中保留；
 *  - 两个 4.8.41 新工具（read_email_template / read_note_contacts）注册且只读口径在案。
 *
 * 注意：本测试只核对注册契约与描述边界，不放宽/不收窄既有 22 工具 schema；
 * 既有行为回归仍以各阶段定向测试与 M15 全量门禁为准，本测试不替代 M01–M12 全套与纪要 106 套件。
 */
import assert from "node:assert/strict";
process.on("unhandledRejection", (e) => console.error("UNHANDLED_REJECTION:", e));
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PLUGIN = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "m14-prep-"));
const tmpB = await mkdtemp(join(tmpdir(), "m14-prep-engine-"));
process.env.TIDYWORK_DATA_DIR = tmpA;
process.env.TIDYWORK_ENGINE_DIR = join(tmpB, "engine");
process.env.TIDYWORK_SMTP_MOCK = "1";
process.env.TIDYWORK_SMTP_MOCK_DIR = join(tmpA, "smtp-mock");

const notesFile = join(tmpA, "notes.json");
const meetingsFile = join(tmpA, "meetings.json");

async function seedEmpty() {
  await mkdir(tmpA, { recursive: true });
  await writeFile(notesFile, JSON.stringify({ version: 1, items: [] }), "utf8");
  await writeFile(meetingsFile, JSON.stringify({ version: 1, items: [] }), "utf8");
}

const mod = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

// 冻结分组（与 4.8.41 发布口径一致）
const GROUPS = {
  nav: [
    "tidywork_open_todo_form", "tidywork_todo_list", "tidywork_meeting_list",
    "tidywork_open_meeting_form", "tidywork_open_note", "tidywork_open_archive"
  ],
  mail: [
    "tidywork_mail_scan", "tidywork_mail_list", "tidywork_mail_rsvp",
    "tidywork_mail_done", "tidywork_mail_add"
  ],
  archive: [
    "tidywork_open_archive_panel", "tidywork_archive_preview", "tidywork_archive_run",
    "tidywork_archive_job", "tidywork_archive_list_spaces", "tidywork_archive_search",
    "tidywork_archive_detail", "tidywork_archive_open_item"
  ],
  note_parse: [
    "tidywork_read_minutes_template", "tidywork_read_email_template", "tidywork_read_note_contacts"
  ],
  minutes: [
    "tidywork_transcribe_meeting", "tidywork_generate_meeting_minutes"
  ]
};
const EXPECTED = [...GROUPS.nav, ...GROUPS.mail, ...GROUPS.archive, ...GROUPS.note_parse, ...GROUPS.minutes];
const DISABLED_ADDS = ["tidywork_add_todo", "tidywork_add_meeting", "tidywork_add_note"];

async function main() {
  await seedEmpty();

  const tools = [];
  const ctx = {
    webServer: { register(meta) { return () => {}; } },
    tools: { register(tool) { tools.push(tool); return () => {}; } },
    workspaceRegistry: { create: async () => ({ id: "ws-prep" }) },
    effect() { return () => {}; },
    get: () => undefined,
    on: () => {},
    llm: null
  };
  await mod.apply(ctx);

  const names = tools.map((t) => t.name);

  // 1) 总数 24，集合与冻结清单一致，无多余/缺失
  assert.equal(tools.length, 24, "启用工具应为 24 个，实际 " + tools.length);
  assert.deepEqual([...names].sort(), [...EXPECTED].sort(), "注册工具名称集合与冻结清单不一致");

  // 2) 三直写 add 未注册
  for (const n of DISABLED_ADDS) assert.ok(!names.includes(n), "停用 add 不应注册：" + n);

  // 3) 分组计数
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const [group, list] of Object.entries(GROUPS)) {
    for (const name of list) assert.ok(byName[name], `分组 ${group} 缺少工具：${name}`);
  }
  assert.equal(GROUPS.nav.length, 6);
  assert.equal(GROUPS.mail.length, 5);
  assert.equal(GROUPS.archive.length, 8);
  assert.equal(GROUPS.note_parse.length, 3);
  assert.equal(GROUPS.minutes.length, 2);
  assert.equal(6 + 5 + 8 + 3 + 2, 24);

  // 4) 分流边界描述不串用
  const emailTool = byName["tidywork_read_email_template"];
  const contactTool = byName["tidywork_read_note_contacts"];
  const minutesTool = byName["tidywork_read_minutes_template"];
  const transcribeTool = byName["tidywork_transcribe_meeting"];
  const generateTool = byName["tidywork_generate_meeting_minutes"];
  const archiveRun = byName["tidywork_archive_run"];

  assert.ok(emailTool.description.includes("邮件模板"), "邮件模板工具描述限定邮件模板");
  assert.ok(contactTool.description.includes("常用联系人"), "联系人工具描述限定常用联系人");
  assert.ok(minutesTool.description.includes("会议纪要模板"), "纪要模板工具限定纪要模板");

  // 5) 既有红线口径在描述中保留（不放宽）
  assert.ok(transcribeTool.description.includes("不生成"), "转写工具只转写、不生成纪要");
  assert.ok(/确认|confirmed/.test(generateTool.description), "生成纪要保留用户确认门槛");
  assert.ok(/confirmed/.test(archiveRun.description), "归档执行保留 confirmed 确认门槛");
  assert.ok(archiveRun.description.includes("预览") || archiveRun.description.includes("preview"), "归档执行绑定预览令牌链路");

  // 6) 两个新工具参数 schema 冻结旁证
  assert.deepEqual(Object.keys(emailTool.parameters.properties).sort(), ["template_type"], "邮件模板工具参数仅 template_type");
  assert.equal(emailTool.parameters.required.length, 0, "template_type 非必填");
  assert.deepEqual(Object.keys(contactTool.parameters.properties).sort(), [], "联系人工具无入参");
  assert.equal(contactTool.parameters.required.length, 0, "联系人工具无必填");

  // 7) 工具定义均带 execute 与只读/受控写所需的 output 渲染；不产生路由侧写注册
  for (const t of tools) {
    assert.equal(typeof t.execute, "function", `${t.name} 缺 execute`);
    assert.ok(t.output && typeof t.output.render === "function", `${t.name} 缺 output.render`);
  }

  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  console.log("M14-prep 24 工具契约静态核对通过：分组 6/5/8/3/2，三 add 停用，分流边界与红线口径在案");
}

await main();
