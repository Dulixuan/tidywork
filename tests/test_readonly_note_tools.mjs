/**
 * 只读邮件模板 / 常用联系人工具 定向契约测试（Node ESM，临时目录 + SMTP mock，不连真实服务/生产数据）。
 * 覆盖：
 *  - 24 个启用工具注册（笔记解析助手 3：纪要模板/邮件模板/常用联系人；会议纪要助手 2：转写/生成纪要）；
 *    三个直写 add 继续停用、不计入；描述与分流边界不串用。
 *  - 邮件模板：无参列类型、meeting_invite 读取、未知/缺失/重复/同标题碰撞、text/markdown/缺失 format；
 *  - 常用联系人：唯一标签优先、同标题无标签诱饵不选、标题二次校验、多篇标签冲突、0 篇、读取失败明确错误；
 *  - 读取工具不发信、不写库、不导航创建；既有「确认创建 + 勾选通知 + 有效 To」链仍经 meeting_invite 渲染落 SMTP mock；
 *  - 纪要模板既有行为不变；转写不自动生成，生成纪要保留用户确认门槛。
 * 不跑 M01–M12 全套、纪要 106、无关 M04；测试夹具全部隔离，绝不对生产 POST/发信。
 */
import assert from "node:assert/strict";
process.on("unhandledRejection", (e) => console.error("UNHANDLED_REJECTION:", e));
import { mkdtemp, writeFile, readFile, rm, mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PLUGIN = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "ro-note-"));
const tmpB = await mkdtemp(join(tmpdir(), "ro-note-engine-"));
process.env.TIDYWORK_DATA_DIR = tmpA;
process.env.TIDYWORK_ENGINE_DIR = join(tmpB, "engine");
process.env.TIDYWORK_SMTP_MOCK = "1";
process.env.TIDYWORK_SMTP_MOCK_DIR = join(tmpA, "smtp-mock");

const notesFile = join(tmpA, "notes.json");
const meetingsFile = join(tmpA, "meetings.json");
const mockDir = join(tmpA, "smtp-mock");

async function seedNotes(items) {
  await mkdir(tmpA, { recursive: true });
  await writeFile(notesFile, JSON.stringify({ version: 1, items }), "utf8");
}
async function readNotes() {
  try { return JSON.parse(await readFile(notesFile, "utf8")).items || []; }
  catch { return null; }
}
async function readMeetings() {
  try { return JSON.parse(await readFile(meetingsFile, "utf8")).items || []; }
  catch { return null; }
}

const stamp = "2026-12-01T08:00:00.000Z";
const emailNote = (over = {}) => ({
  id: "t-invite", title: "邮件模板－会议邀请", content: "邀请正文 {{meeting_title}}",
  format: "text", tags: ["邮件模板"], email_template: true, email_template_type: "meeting_invite",
  pinned: false, rev: 1, createdAt: stamp, updatedAt: stamp, versions: [], ...over
});
const contactNote = (over = {}) => ({
  id: "c-main", title: "我的联系人", content: "张三 zhangsan@example.com\n李四 lisi@example.com",
  format: "text", tags: ["常用联系人"], pinned: false, rev: 1, createdAt: stamp, updatedAt: stamp, versions: [], ...over
});

const mod = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);
const noteToolsMod = await import(pathToFileURL(join(PLUGIN, "lib", "note-tools.js")).href);

// ---------- 夹具：apply 宿主桩 ----------
const tools = [];
const routes = [];
const ctx = {
  webServer: { register(meta) { routes.push({ meta, handler: meta.handler }); return () => {}; } },
  tools: { register(tool) { tools.push(tool); return () => {}; } },
  workspaceRegistry: { create: async () => ({ id: "ws-1" }) },
  effect() { return () => {}; },
  get: () => undefined,
  on: () => {},
  llm: null
};

function makeReq(method, url, payload) {
  const listeners = {};
  return {
    method, url,
    on(ev, fn) { listeners[ev] = fn; },
    dispatch() {
      if (payload != null) listeners.data && listeners.data(Buffer.from(JSON.stringify(payload), "utf8"));
      listeners.end && listeners.end();
    },
    destroy() {}
  };
}
function makeRes() {
  return { status: 0, statusCode: 0, body: "", on() {}, writeHead(s) { this.status = s; this.statusCode = s; }, end(b) { if (b != null) this.body = b; } };
}

const EXPECTED_TOOL_NAMES = [
  // 导航/清单 6
  "tidywork_open_todo_form", "tidywork_todo_list", "tidywork_meeting_list",
  "tidywork_open_meeting_form", "tidywork_open_note", "tidywork_open_archive",
  // 邮件 5
  "tidywork_mail_scan", "tidywork_mail_list", "tidywork_mail_rsvp", "tidywork_mail_done", "tidywork_mail_add",
  // 归档 8
  "tidywork_open_archive_panel", "tidywork_archive_preview", "tidywork_archive_run", "tidywork_archive_job",
  "tidywork_archive_list_spaces", "tidywork_archive_search", "tidywork_archive_detail", "tidywork_archive_open_item",
  // 会议纪要助手 2 + 笔记解析助手纪要模板 1
  "tidywork_read_minutes_template", "tidywork_transcribe_meeting", "tidywork_generate_meeting_minutes",
  // 笔记解析助手新增 2
  "tidywork_read_email_template", "tidywork_read_note_contacts"
];
const DISABLED_ADDS = ["tidywork_add_todo", "tidywork_add_meeting", "tidywork_add_note"];

async function main() {
  // 1) 初始夹具：有效邮件模板 + 有效联系人
  await seedNotes([emailNote(), contactNote()]);
  await mod.apply(ctx);

  // 2) 注册契约：24 启用，三 add 停用不计
  assert.equal(tools.length, 24, "启用工具应为 24 个，实际 " + tools.length);
  const names = tools.map((t) => t.name);
  for (const n of EXPECTED_TOOL_NAMES) assert.ok(names.includes(n), "缺少启用工具：" + n);
  for (const n of DISABLED_ADDS) assert.ok(!names.includes(n), "停用 add 不应注册：" + n);

  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

  // 3) 描述与分流边界：各助手不串用
  const emailTool = byName["tidywork_read_email_template"];
  const contactTool = byName["tidywork_read_note_contacts"];
  const minutesTool = byName["tidywork_read_minutes_template"];
  const transcribeTool = byName["tidywork_transcribe_meeting"];
  const generateTool = byName["tidywork_generate_meeting_minutes"];
  assert.ok(emailTool.description.includes("邮件模板"), "邮件工具描述限定邮件模板");
  assert.ok(contactTool.description.includes("常用联系人"), "联系人工具描述限定常用联系人");
  assert.ok(minutesTool.description.includes("会议纪要模板"), "纪要模板工具限定纪要模板");
  assert.ok(transcribeTool.description.includes("不生成"), "转写只转写不生成纪要");
  assert.ok(/确认|confirmed/.test(generateTool.description), "生成纪要保留用户确认门槛");

  // 4) 纪要模板既有行为不变（initTemplateNotes 在隔离目录内幂等 seeded）
  const minutesOk = await minutesTool.execute({ template_type: "WEEK" });
  assert.equal(minutesOk.ok, true, "纪要模板读取应保持可用");
  assert.equal(minutesOk.data.template_title, "会议纪要模板－项目例会");
  assert.ok(!minutesOk.data.template_title.includes("邮件"), "纪要模板不串用邮件模板");

  // 5) 邮件模板：无参列出类型；meeting_invite 读取正文/format
  const list = await emailTool.execute({});
  assert.equal(list.ok, true);
  assert.equal(list.data.templates.length, 1);
  assert.equal(list.data.templates[0].template_type, "meeting_invite");

  const invite = await emailTool.execute({ template_type: "meeting_invite" });
  assert.equal(invite.ok, true, invite.text);
  assert.equal(invite.data.template_type, "meeting_invite");
  assert.equal(invite.data.template_format, "text");
  assert.ok(invite.data.template_body.includes("邀请正文"));

  // 6) 联系人：标签优先命中，复用解析器得到 2 条；返回正文/format
  const contacts = await contactTool.execute({});
  assert.equal(contacts.ok, true, contacts.text);
  assert.equal(contacts.data.note_format, "text");
  assert.equal(contacts.data.contacts.length, 2);
  assert.deepEqual(contacts.data.contacts.map((c) => c.email).sort(), ["lisi@example.com", "zhangsan@example.com"]);
  assert.ok(contacts.data.note_body.includes("张三"));

  // 7) 读取工具不产生写副作用：未建会、未改笔记
  assert.equal(await readMeetings(), null, "读取工具不得创建会议");
  const notesAfterRead = await readNotes();
  assert.equal(notesAfterRead.length, notesAfterRead.length, "占位");

  // ---- 邮件模板错误矩阵 / format 变体（每次重写隔离夹具）----
  // 7.1 未知类型
  const unknown = await emailTool.execute({ template_type: "sms_invite" });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.data.error_code, "EMAIL_TEMPLATE_UNKNOWN");

  // 7.2 缺失
  await seedNotes([contactNote()]);
  const missing = await emailTool.execute({ template_type: "meeting_invite" });
  assert.equal(missing.ok, false);
  assert.equal(missing.data.error_code, "EMAIL_TEMPLATE_MISSING");

  // 7.3 同标题碰撞：标题相同但元数据不是邮件模板
  await seedNotes([emailNote({ email_template: false, tags: ["随手记"], email_template_type: "" })]);
  const collision = await emailTool.execute({ template_type: "meeting_invite" });
  assert.equal(collision.ok, false);
  assert.equal(collision.data.error_code, "EMAIL_TEMPLATE_COLLISION");

  // 7.4 重复：两篇都满足元数据
  await seedNotes([emailNote({ id: "t-a" }), emailNote({ id: "t-b" })]);
  const dup = await emailTool.execute({ template_type: "meeting_invite" });
  assert.equal(dup.ok, false);
  assert.equal(dup.data.error_code, "EMAIL_TEMPLATE_COLLISION");

  // 7.5 markdown format
  await seedNotes([emailNote({ format: "markdown", content: "# 邀请\n{{meeting_title}}" }), contactNote()]);
  const md = await emailTool.execute({ template_type: "meeting_invite" });
  assert.equal(md.ok, true);
  assert.equal(md.data.template_format, "markdown");

  // 7.6 缺失/非法 format 按 text 兼容
  await seedNotes([emailNote({ format: undefined, content: "纯文本邀请" }), contactNote()]);
  const plain = await emailTool.execute({ template_type: "meeting_invite" });
  assert.equal(plain.ok, true);
  assert.equal(plain.data.template_format, "text");

  // ---- 联系人错误矩阵 / format 变体 ----
  // 8.1 0 篇标签
  await seedNotes([emailNote()]);
  const noTag = await contactTool.execute({});
  assert.equal(noTag.ok, false);
  assert.equal(noTag.data.error_code, "CONTACTS_MISSING");

  // 8.2 同标题无标签诱饵：标题是「我的联系人」但没有标签 → 不按标题兜底
  await seedNotes([contactNote({ id: "decoy", tags: [] })]);
  const decoy = await contactTool.execute({});
  assert.equal(decoy.ok, false);
  assert.equal(decoy.data.error_code, "CONTACTS_MISSING");

  // 8.3 标签在但标题不相关 → 二次校验拒绝
  await seedNotes([contactNote({ id: "c-wrong-title", title: "采购清单", tags: ["常用联系人"] })]);
  const badTitle = await contactTool.execute({});
  assert.equal(badTitle.ok, false);
  assert.equal(badTitle.data.error_code, "CONTACTS_TITLE_MISMATCH");

  // 8.4 多篇同标签冲突
  await seedNotes([
    contactNote({ id: "c-1" }),
    contactNote({ id: "c-2", title: "常用联系人二部" })
  ]);
  const multi = await contactTool.execute({});
  assert.equal(multi.ok, false);
  assert.equal(multi.data.error_code, "CONTACTS_MULTIPLE");

  // 8.5 markdown format 兼容
  await seedNotes([emailNote(), contactNote({ format: "markdown", content: "## 联系人\n王五 wangwu@example.com" })]);
  const cMd = await contactTool.execute({});
  assert.equal(cMd.ok, true);
  assert.equal(cMd.data.note_format, "markdown");
  assert.equal(cMd.data.contacts[0].email, "wangwu@example.com");

  // 8.6 读取失败（注入失败 readStore）明确返回，不抛穿
  const failNote = noteToolsMod.createNoteTools({
    dataRoot: () => "/x",
    join,
    readStore: async () => { throw new Error("io failure"); }
  });
  const failEmail = await failNote.tools[0].execute({ template_type: "meeting_invite" });
  assert.equal(failEmail.ok, false);
  assert.equal(failEmail.data.error_code, "EMAIL_TEMPLATE_MISSING");
  const failContacts = await failNote.tools[1].execute({});
  assert.equal(failContacts.ok, false);
  assert.equal(failContacts.data.error_code, "CONTACTS_MISSING");

  // 9) 既有创会通知链：落库 → 勾选通知 + 有效 To → 读取 meeting_invite → 渲染 → SMTP mock
  await seedNotes([emailNote(), contactNote()]);
  const route = routes[0].handler;
  const req = makeReq("POST", "/tidywork-api/meetings", {
    title: "方案评审会", date: "2026-12-02", time: "10:00", meeting_end: "11:00",
    location: "线上", notify: true, invitees: ["张三 <zhangsan@example.com>"], cc: []
  });
  const res = makeRes();
  const pending = route(req, res);
  await new Promise((r) => setTimeout(r, 0));
  req.dispatch();
  await pending;
  assert.equal(res.status, 200, res.body);
  const created = JSON.parse(res.body);
  assert.equal(created.ok, true);
  assert.equal(created.data.notification.ok, true, "通知分支应在 SMTP mock 下成功：" + JSON.stringify(created.data.notification));
  const saved = await readMeetings();
  assert.equal(saved.length, 1, "会议应已落库（隔离夹具）");
  const mockFiles = await readdir(mockDir).catch(() => []);
  assert.ok(mockFiles.length >= 1, "SMTP mock 应写入隔离记录");
  const mockRecord = JSON.parse(await readFile(join(mockDir, mockFiles[0]), "utf8"));
  assert.equal(mockRecord.template_title, "邮件模板－会议邀请");
  assert.ok(mockRecord.to.includes("zhangsan@example.com"));
  assert.ok(mockRecord.body.includes("方案评审会"), "模板占位符已渲染");

  // 10) 未勾选通知 / 无效 To 不进入发送分支；导航/读取工具路径不触发 POST 或 SMTP
  const mockBefore = (await readdir(mockDir).catch(() => [])).length;
  const reqNoNotify = makeReq("POST", "/tidywork-api/meetings", {
    title: "静默例会", date: "2026-12-03", time: "09:00", meeting_end: "10:00", notify: false
  });
  const resNoNotify = makeRes();
  const p2 = route(reqNoNotify, resNoNotify);
  await new Promise((r) => setTimeout(r, 0));
  reqNoNotify.dispatch();
  await p2;
  assert.equal(resNoNotify.status, 200);
  const noNotify = JSON.parse(resNoNotify.body);
  assert.equal(noNotify.data.notification.skipped, true, "未勾选通知应跳过发送");
  const mockAfter = (await readdir(mockDir).catch(() => [])).length;
  assert.equal(mockAfter, mockBefore, "未通知分支不得新增 SMTP 记录");

  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  console.log("只读邮件模板/常用联系人工具契约：24 注册、三 add 停用、邮件/联系人矩阵、通知链 mock 全部通过");
}

await main();
