/**
 * 固定原话 pre-step 直达定向契约测试（Node ESM，临时目录隔离，不连真实服务/生产数据）。
 * 覆盖五条精确命中：
 *  1) 「我要新增一条待办」→ tidywork_open_todo_form，fields={} 空白表单，不补参、不建 todo；
 *  2) 「给我新建一条待反馈事项，我要反馈给王焕雯，截止到下周五我要给她交付TidyWork」
 *     → 先 tidywork_read_note_contacts 唯一匹配王焕雯并取邮箱，再 open_todo_form，
 *       预填 kind=feedback / title=交付TidyWork / feedback_to=姓名、邮箱 / due=下周五；无时刻、无业务创建；
 *       联系人 0/多条/邮箱缺失时不猜、不打开表单，仅可见提示；
 *  3) 「请给我查询今天的会议」→ tidywork_meeting_list(view=all)，链路内按本地今天过滤；空结果明确提示；
 *  4) 「我明天下午3点到五点有一个电子签章需求评审会，会议室总部408，ploymeet2233」→
 *     tidywork_open_meeting_form，仅预填白名单字段，未指明键全部缺失，不建会、不发信；
 *  5) 「给我归档2026RPA机器人项目相关的邮件」→ tidywork_open_archive，仅预填项目关键词，
 *     指令词不进筛选，不自动预览、不执行归档。
 * 另覆盖：不调 next/LLM、合法 assistant/message 可见气泡落盘、相近/包含/系统/runtime 话术回落 next、
 * 24 启用工具与三 add 停用不变、无业务写。不跑 M01–M12 全套、纪要 106、无关 M04。
 */
import assert from "node:assert/strict";
process.on("unhandledRejection", (e) => console.error("UNHANDLED_REJECTION:", e));
import { mkdtemp, writeFile, readFile, rm, mkdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PLUGIN = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "quick-pre-step-"));
const tmpB = await mkdtemp(join(tmpdir(), "quick-pre-step-engine-"));
process.env.TIDYWORK_DATA_DIR = tmpA;
process.env.TIDYWORK_ENGINE_DIR = join(tmpB, "engine");
process.env.TIDYWORK_SMTP_MOCK = "1";
process.env.TIDYWORK_SMTP_MOCK_DIR = join(tmpA, "smtp-mock");

const workspaceDir = join(tmpA, "workspace");
const draftFile = join(workspaceDir, "form-draft.json");
const meetingsFile = join(tmpA, "meetings.json");
const todosFile = join(tmpA, "todos.json");
const notesFile = join(tmpA, "notes.json");

const TODO_PHRASE = "我要新增一条待办";
const FEEDBACK_PHRASE = "给我新建一条待反馈事项，我要反馈给王焕雯，截止到下周五我要给她交付TidyWork";
const MEETING_TODAY_PHRASE = "请给我查询今天的会议";
const MEETING_FORM_PHRASE = "我明天下午3点到五点有一个电子签章需求评审会，会议室总部408，ploymeet2233";
const ARCHIVE_PHRASE = "给我归档2026RPA机器人项目相关的邮件";
const ARCHIVE_PHRASE_A = "给我归档 2026RPA 机器人项目相关的邮件";
const ARCHIVE_PHRASE_B = "给我归档 2026RPA 机器人项目相关的邮件、RPA二期即是2026年RPA项目，你应该保持归档空间不变 但是额外筛出rpa二期的邮件，这个也要增强，包括如果选了发件人是班莉，那就只有一封了";
const ARCHIVE_PROJECT = "2026RPA机器人项目";
const ARCHIVE_SENDER = "班莉";
const ARCHIVE_ALIAS = "RPA二期";
const MAIL_EXTRACT_PHRASE = "请你把我今天邮箱中新增的待办和会议拿出来";
const FEEDBACK_NAME = "王焕雯";

function pad2(n) { return String(n).padStart(2, "0"); }
function localIso(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
const TODAY = localIso(new Date());
const TOMORROW = localIso(new Date(Date.now() + 86400000));
const YESTERDAY = localIso(new Date(Date.now() - 86400000));
// 与插件 nextFridayKey 同口径：本周一 + 11 天 = 下一自然周周五
function expectedNextFriday() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const friday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 11);
  return localIso(friday);
}
const NEXT_FRIDAY = expectedNextFriday();

async function seedNotes(notes) {
  await mkdir(tmpA, { recursive: true });
  await writeFile(notesFile, JSON.stringify({ version: 1, items: notes }), "utf8");
}
async function seedMeetings(items) {
  await mkdir(tmpA, { recursive: true });
  await writeFile(meetingsFile, JSON.stringify({ version: 1, items }), "utf8");
}
async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch { return null; }
}
async function readDraft() { return readJson(draftFile); }
async function clearDraft() { try { await unlink(draftFile); } catch {} }

const mod = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

// ---------- 夹具：宿主 ctx 桩，捕获 pre-step 监听器 ----------
const tools = [];
const listeners = {};
const appends = [];
const ctx = {
  webServer: { register() { return () => {}; } },
  tools: { register(tool) { tools.push(tool); return () => {}; } },
  workspaceRegistry: { create: async () => ({ id: "ws-1" }) },
  effect() { return () => {}; },
  get: () => undefined,
  on(event, handler) { listeners[event] = handler; },
  llm: null,
  systemPrompt: null
};

function makeMessage(text, opts = {}) {
  return {
    id: "u-" + Math.random().toString(36).slice(2),
    role: opts.role || "user",
    source: { kind: opts.sourceKind || "user" },
    content: [{ type: "text", text }]
  };
}
function makePayload(messages, overrides = {}) {
  return {
    agent: { session: { append(type, data, opts) { appends.push({ type, data, opts }); } } },
    messages,
    turn: 1,
    step: 0,
    signal: null,
    modelSelection: { provider: "test-provider", model: "test-model" },
    ...overrides
  };
}

let nextCalls = 0;
const next = async () => { nextCalls += 1; return { kind: "enter", messages: [] }; };

async function invoke(messages, overrides = {}) {
  const handler = listeners["agent/pre-step"];
  assert.ok(handler, "agent/pre-step 监听器已注册");
  return handler(makePayload(messages, overrides), next);
}

const EXPECTED_TOOL_NAMES = [
  "tidywork_open_todo_form", "tidywork_todo_list", "tidywork_meeting_list",
  "tidywork_open_meeting_form", "tidywork_open_note", "tidywork_open_archive",
  "tidywork_mail_scan", "tidywork_mail_list", "tidywork_mail_rsvp", "tidywork_mail_done", "tidywork_mail_add",
  "tidywork_open_archive_panel", "tidywork_archive_preview", "tidywork_archive_run", "tidywork_archive_job",
  "tidywork_archive_list_spaces", "tidywork_archive_search", "tidywork_archive_detail", "tidywork_archive_open_item",
  "tidywork_read_minutes_template", "tidywork_transcribe_meeting", "tidywork_generate_meeting_minutes",
  "tidywork_read_email_template", "tidywork_read_note_contacts"
];
const DISABLED_ADDS = ["tidywork_add_todo", "tidywork_add_meeting", "tidywork_add_note"];

let pass = 0;
function check(name, cond) { assert.ok(cond, name); pass++; }

async function main() {
  await mod.apply(ctx);

  // 1) 注册契约：24 启用，三 add 停用不计
  assert.equal(tools.length, 24, "启用工具应为 24 个，实际 " + tools.length);
  const names = tools.map((t) => t.name);
  for (const n of EXPECTED_TOOL_NAMES) assert.ok(names.includes(n), "缺少启用工具：" + n);
  for (const n of DISABLED_ADDS) assert.ok(!names.includes(n), "停用 add 不应注册：" + n);
  check("24 工具与三 add 停用不变", true);

  // 2) 命中①：新增待办 → 空白表单，fields={}，不补参、不建 todo
  nextCalls = 0; appends.length = 0;
  let decision = await invoke([makeMessage(TODO_PHRASE)]);
  check("① 决策 enter", decision.kind === "enter");
  check("① 空批次不进入 LLM", Array.isArray(decision.messages) && decision.messages.length === 0);
  check("① 未调 next/回落", nextCalls === 0);
  let draft = await readDraft();
  assert.ok(draft, "① 草稿已写入");
  assert.equal(draft.raw_text, TODO_PHRASE);
  assert.deepEqual(draft.fields, {}, "① todo 表单必须无任何预填字段");
  check("① 表单无预填", Object.keys(draft.fields).length === 0);
  check("① 未创建 todo", (await readJson(todosFile)) === null);
  assert.equal(appends.length, 1, "① 应有一条 assistant 可见消息");
  assert.equal(appends[0].type, "assistant/message");
  assert.equal(appends[0].data.message.role, "assistant");
  assert.equal(appends[0].data.message.source.kind, "model");
  assert.ok(appends[0].data.message.source.provider, "source.provider 非空");
  assert.ok(appends[0].data.message.source.model, "source.model 非空");
  assert.ok(Array.isArray(appends[0].data.stream), "stream 为数组");
  assert.ok(appends[0].data.message.content[0].text.trim(), "① 可见文本非空");
  assert.equal(appends[0].data.turn, 1);
  assert.equal(appends[0].data.step, 0);
  assert.equal(appends[0].opts && appends[0].opts.surfaceOp, "append");
  check("① assistant 消息可见且契约正确", true);

  // 3) 命中②成功：唯一联系人 → 先读联系人再开表单，预填精确字段，无时刻、无业务创建
  await seedNotes([{
    id: "n-contact", title: "常用联系人", tags: ["常用联系人"], format: "text",
    content: "王焕雯 wanghuanwen@example.com\n张三 zhangsan@example.com"
  }]);
  nextCalls = 0; appends.length = 0;
  decision = await invoke([makeMessage(FEEDBACK_PHRASE)]);
  check("② 决策 enter", decision.kind === "enter");
  check("② 空批次", decision.messages.length === 0);
  check("② 未调 next", nextCalls === 0);
  draft = await readDraft();
  assert.ok(draft, "② 草稿已写入");
  assert.equal(draft.raw_text, FEEDBACK_PHRASE);
  assert.equal(draft.fields.title, "交付TidyWork");
  assert.equal(draft.fields.kind, "feedback");
  assert.equal(draft.fields.feedback_to, FEEDBACK_NAME + "、wanghuanwen@example.com", "② 反馈对象含姓名与唯一匹配邮箱");
  assert.equal(draft.fields.due, NEXT_FRIDAY, "② 截止为运行时下周五：" + NEXT_FRIDAY);
  for (const forbidden of ["deadline_time", "deadline_text", "deadline_limiter", "priority", "category", "feedback_names"]) {
    assert.ok(!(forbidden in draft.fields), "② 未指明键不应存在：" + forbidden);
  }
  check("② 无截止时刻、未预填其他字段", true);
  check("② 未创建 todo", (await readJson(todosFile)) === null);
  const notesAfter = await readJson(notesFile);
  assert.equal(notesAfter.items.length, 1, "② 联系人笔记只读未改写");
  check("② assistant 消息可见", appends.length === 1 && appends[0].data.message.content[0].text.trim().length > 0);

  // 4) 命中②失败态：0 个匹配 → 不猜邮箱、不打开表单，仅可见提示
  await seedNotes([{
    id: "n-contact", title: "常用联系人", tags: ["常用联系人"], format: "text",
    content: "李四 lisi@example.com"
  }]);
  await clearDraft();
  appends.length = 0;
  decision = await invoke([makeMessage(FEEDBACK_PHRASE)]);
  check("②空 决策 enter", decision.kind === "enter");
  check("②空 未调 next", nextCalls === 0);
  check("②空 未打开表单", (await readDraft()) === null);
  check("②空 未创建 todo", (await readJson(todosFile)) === null);
  check("②空 可见提示", appends.length === 1 && appends[0].data.message.content[0].text.includes("王焕雯") && appends[0].data.message.content[0].text.includes("未打开表单"));

  // 5) 命中②失败态：多条同名 → 不猜、不打开表单
  await seedNotes([{
    id: "n-contact", title: "常用联系人", tags: ["常用联系人"], format: "text",
    content: "王焕雯 wang1@example.com\n王焕雯 wang2@example.com"
  }]);
  await clearDraft();
  appends.length = 0;
  decision = await invoke([makeMessage(FEEDBACK_PHRASE)]);
  check("②多 未打开表单", (await readDraft()) === null);
  check("②多 可见多条提示", appends.length === 1 && appends[0].data.message.content[0].text.includes("多条"));

  // 6) 命中③：今日会议 → view=all 后链路内按本地今天过滤；有结果/空结果两态
  await seedMeetings([
    { id: "m-today", title: "今日评审会", date: TODAY, time: "14:00", meeting_end: "15:00", meeting_rooms: ["总部305"], online_meeting_ids: [], rsvp_status: "已确认参加", attend: true },
    { id: "m-tomorrow", title: "明天例会", date: TOMORROW, time: "10:00", meeting_end: "11:00", rsvp_status: "待确认", attend: false },
    { id: "m-yesterday", title: "昨日复盘会", date: YESTERDAY, time: "16:00", meeting_end: "17:00", rsvp_status: "确认参加", attend: true }
  ]);
  const meetingsBefore = await readJson(meetingsFile);
  nextCalls = 0; appends.length = 0;
  decision = await invoke([makeMessage(MEETING_TODAY_PHRASE)]);
  check("③ 决策 enter", decision.kind === "enter");
  check("③ 空批次", decision.messages.length === 0);
  check("③ 未调 next", nextCalls === 0);
  const todayText = appends[0].data.message.content[0].text;
  assert.ok(todayText.includes("今日评审会"), "③ 今日会议应列出");
  assert.ok(!todayText.includes("明天例会"), "③ 明天会议不得冒充今天");
  assert.ok(!todayText.includes("昨日复盘会"), "③ 昨天会议不得冒充今天");
  check("③ 仅返回今日会议", true);
  assert.deepEqual(await readJson(meetingsFile), meetingsBefore, "③ 会议数据未被修改");

  await seedMeetings([]);
  appends.length = 0;
  decision = await invoke([makeMessage(MEETING_TODAY_PHRASE)]);
  check("③空 决策 enter", decision.kind === "enter");
  const emptyText = appends[0].data.message.content[0].text;
  assert.ok(emptyText.includes("暂无会议安排"), "③空 应明确提示无会议");
  check("③空 空结果提示明确", true);

  // 7) 命中④：新建会议表单 → 白名单字段精确映射，未指明键缺失，不建会
  nextCalls = 0; appends.length = 0;
  decision = await invoke([makeMessage(MEETING_FORM_PHRASE)]);
  check("④ 决策 enter", decision.kind === "enter");
  check("④ 空批次", decision.messages.length === 0);
  check("④ 未调 next", nextCalls === 0);
  draft = await readDraft();
  assert.ok(draft, "④ 草稿已写入");
  assert.equal(draft.raw_text, MEETING_FORM_PHRASE);
  assert.equal(draft.fields.title, "电子签章需求评审会");
  assert.equal(draft.fields.date, TOMORROW, "④ 日期为运行时本地明天");
  assert.equal(draft.fields.time, "15:00");
  assert.equal(draft.fields.meeting_end, "17:00");
  assert.deepEqual(draft.fields.meeting_rooms, ["总部408"]);
  assert.deepEqual(draft.fields.online_meeting_ids, ["Ploymeet 2233"]);
  for (const forbidden of ["location", "meeting_code", "participants", "attend", "notify", "invitees", "cc"]) {
    assert.ok(!(forbidden in draft.fields), "④ 未指明键不应存在：" + forbidden);
  }
  check("④ 白名单字段精确、未指明键缺失", true);
  assert.deepEqual((await readJson(meetingsFile)).items, [], "④ 未创建会议");
  check("④ assistant 消息可见", appends.length === 1 && appends[0].data.message.content[0].text.trim().length > 0);

  // 7b) 命中⑤：归档面板 → 仅预填项目关键词；指令词不进筛选；不预览、不执行归档
  nextCalls = 0; appends.length = 0;
  decision = await invoke([makeMessage(ARCHIVE_PHRASE)]);
  check("⑤ 决策 enter", decision.kind === "enter");
  check("⑤ 空批次", decision.messages.length === 0);
  check("⑤ 未调 next", nextCalls === 0);
  draft = await readDraft();
  assert.ok(draft, "⑤ 草稿已写入");
  assert.equal(draft.raw_text, ARCHIVE_PHRASE);
  assert.equal(draft.fields.keyword, ARCHIVE_PROJECT, "⑤ 关键词保留项目名");
  for (const forbidden of ["给我", "归档", "相关的邮件"]) {
    assert.ok(!draft.fields.keyword.includes(forbidden), "⑤ 关键词不得含指令词：" + forbidden);
  }
  check("⑤ 仅导航预填、未执行归档", true);

  // 7c) A 空格变体：项目关键词相同，无发件人、无别名，不传 space
  nextCalls = 0; appends.length = 0;
  decision = await invoke([makeMessage(ARCHIVE_PHRASE_A)]);
  check("⑤A 决策 enter", decision.kind === "enter");
  draft = await readDraft();
  assert.equal(draft.raw_text, ARCHIVE_PHRASE_A);
  assert.equal(draft.fields.keyword, ARCHIVE_PROJECT, "⑤A 关键词保留项目名");
  assert.ok(!draft.fields.sender, "⑤A 无发件人筛选");
  assert.ok(!draft.fields.keyword_aliases, "⑤A 不注入二期别名");
  assert.ok(!draft.fields.space, "⑤A 未指定空间，不传 space");

  // 7d) B 长原话：项目关键词 + 发件人班莉 AND + 受限别名 RPA二期；说明句不进筛选
  nextCalls = 0; appends.length = 0;
  decision = await invoke([makeMessage(ARCHIVE_PHRASE_B)]);
  check("⑤B 决策 enter", decision.kind === "enter");
  draft = await readDraft();
  assert.equal(draft.raw_text, ARCHIVE_PHRASE_B);
  assert.equal(draft.fields.keyword, ARCHIVE_PROJECT, "⑤B 主关键词保留项目名");
  assert.equal(draft.fields.sender, ARCHIVE_SENDER, "⑤B 发件人班莉");
  assert.equal(draft.fields.keyword_aliases, ARCHIVE_ALIAS, "⑤B 仅注入受限别名 RPA二期");
  assert.ok(!draft.fields.space, "⑤B 保持空间，不传 space");
  for (const forbidden of ["给我", "归档", "相关的邮件", "即是", "你应该保持归档空间不变", "这个也要增强", "那就只有一封了"]) {
    assert.ok(!JSON.stringify(draft.fields).includes(forbidden), "⑤B 说明句/指令词不进字段：" + forbidden);
  }

  // 8) 非精确命中：相近/包含/标点/系统/runtime/助手消息一律回落 next，不直达、不追加可见消息
  const fallbackMessages = [
    makeMessage(TODO_PHRASE + "。"),
    makeMessage("帮我新增一条待办"),
    makeMessage(TODO_PHRASE + "，提醒我买牛奶"),
    makeMessage("查询今天的会议有哪些"),
    makeMessage(MEETING_FORM_PHRASE + "，请通知大家"),
    makeMessage(FEEDBACK_PHRASE + "，优先处理"),
    makeMessage(ARCHIVE_PHRASE + "，优先今天"),
    makeMessage("系统上下文", { role: "system" }),
    makeMessage("运行时注入", { sourceKind: "runtime-context" }),
    makeMessage("助手回复", { role: "assistant" })
  ];
  const nextBefore = nextCalls;
  const appendsBefore = appends.length;
  for (const msg of fallbackMessages) {
    const d = await invoke([msg]);
    assert.equal(d.kind, "enter", "回落决策保持 enter（next 透传）");
  }
  check("非精确话术全部回落 next", nextCalls === nextBefore + fallbackMessages.length);
  check("回落链路不追加可见消息", appends.length === appendsBefore);

  // 9) 源码静态契约：meeting_list 不传不存在的 today 参数；反馈链路先联系人后表单
  const source = await readFile(join(PLUGIN, "lib", "index.js"), "utf8");
  assert.ok(source.includes('MEETING_LIST_TOOL.execute({ view: "all" })'), "③ 调用 view=all");
  assert.ok(!/MEETING_LIST_TOOL\.execute\(\{\s*today/.test(source), "③ 不得传 today 参数");
  for (const phrase of [TODO_PHRASE, FEEDBACK_PHRASE, MEETING_TODAY_PHRASE, MEETING_FORM_PHRASE, ARCHIVE_PHRASE, ARCHIVE_PHRASE_A, ARCHIVE_PHRASE_B, MAIL_EXTRACT_PHRASE]) {
    assert.ok(source.includes(phrase), "常量原话登记：" + phrase);
  }
  assert.ok(source.includes("--today-only"), "⑤ 固定提取链路透传 today-only");
  assert.ok(source.includes("preserveHistory"), "⑤ 固定提取链路保留历史看板条目");
  assert.ok(source.includes('scope: "today-inbox"'), "⑤ 受控 today-inbox 作用域");
  assert.ok(source.includes('ARCHIVE_PROJECT_NAME = "2026RPA机器人项目"'), "⑤ 项目名常量登记");
  assert.ok(source.includes('ARCHIVE_SENDER_NAME = "班莉"'), "⑤B 发件人常量登记");
  assert.ok(source.includes('ARCHIVE_EXTRA_KEYWORD = "RPA二期"'), "⑤B 别名常量登记");
  assert.ok(source.includes('meeting_rooms: ["总部408"]'), "④ 会议室数组");
  assert.ok(source.includes('online_meeting_ids: ["Ploymeet 2233"]'), "④ 线上会议数组");
  const contactIdx = source.indexOf("resolveFeedbackContact()");
  const todoIdx = source.indexOf('OPEN_TODO_FORM_TOOL.execute', contactIdx);
  assert.ok(contactIdx > 0 && todoIdx > contactIdx, "② 先读联系人再打开待办表单");
  check("源码静态契约通过", true);

  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  console.log(`\n固定原话 pre-step 直达定向测试通过：${pass} 例`);
}

await main();
