// 直接执行 client.js 中的日期过滤源码，并校验备用 UI 的今天口径。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pluginEntry = process.env.TIDYWORK_PLUGIN_ENTRY
  ? resolve(process.env.TIDYWORK_PLUGIN_ENTRY)
  : fileURLToPath(new URL("../../dsh-plugin/plugin/lib/index.js", import.meta.url));
const libDir = dirname(pluginEntry);
const client = readFileSync(join(libDir, "client.js"), "utf8");
const server = readFileSync(pluginEntry, "utf8");
const staticUi = readFileSync(join(libDir, "..", "ui", "app.js"), "utf8");

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = end ? source.indexOf(end, from) : source.length;
  assert.ok(from >= 0 && to > from, `无法提取生产代码片段: ${start}`);
  return source.slice(from, to);
}

const helpers = section(client, "const dueDate =", "// —— 排序");
const viewFilter = section(client, "let baseItems = allItems;", "// —— 搜索");
const counters = section(client, "const statScope =", "const curStat =");
const sidebarCounts = section(client, "const cntAll =", "return h(");
const runView = new Function("allItems", "view", "showAll", `
${helpers}
${viewFilter}
${counters}
${sidebarCounts}
return { baseItems, statScope, cntAll, cntToday, cntWeek, cntOverdue, cntDone };
`);
const meetingHelpers = section(client, "function cleanMeetingItems(value)", "// 动态条目编辑器");
const meeting = new Function(`${meetingHelpers}
return { cleanMeetingItems, splitMeetingLocation, meetingFormFromDraft, meetingFormFromExisting, appendOnlineMeetingId, composeMeetingLocation, isMeetingEditLocked, meetingTimeConfirmed };
`)();
const navBusSource = section(client, "const twNav =", "// ===== 页面样式注入");
const makeNavBus = new Function(`${navBusSource}
return twNav;
`);

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shift = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return ymd(d); };
const today = shift(0);
const yesterday = shift(-1);
const tomorrow = shift(1);
const items = [
  { id: "overdue-open", due: yesterday, done: false },
  { id: "today-open", due: today, done: false },
  { id: "today-alias", due: "today", done: false },
  { id: "tomorrow-open", due: tomorrow, done: false },
  { id: "none-open", due: "none", done: false },
  { id: "overdue-done", due: yesterday, done: true },
  { id: "today-done", due: today, done: true },
];
const ids = (list) => list.map((item) => item.id).sort();
const checks = [];
function check(name, fn) { fn(); checks.push(name); }

check("今天仅包含今天到期的未完成事项", () => {
  const result = runView(items, "today", false);
  assert.deepEqual(ids(result.baseItems), ["today-alias", "today-open"]);
  assert.equal(result.cntToday, 2);
});
check("今天统计包含今天已完成，但不包含任何逾期", () => {
  const result = runView(items, "today", true);
  assert.deepEqual(ids(result.statScope), ["today-alias", "today-done", "today-open"]);
  assert.deepEqual(ids(result.baseItems), ["today-alias", "today-done", "today-open"]);
});
check("全部待办保留逾期未完成", () => {
  const result = runView(items, "all", false);
  assert.equal(result.cntAll, 5);
  assert.ok(ids(result.baseItems).includes("overdue-open"));
});
check("逾期视图仅包含逾期未完成", () => {
  const result = runView(items, "overdue", true);
  assert.deepEqual(ids(result.baseItems), ["overdue-open"]);
  assert.equal(result.cntOverdue, 1);
});
check("截图等价数据应为全部4、今天3、逾期1", () => {
  const fixture = [
    { id: "late", due: yesterday, done: false },
    { id: "t1", due: today, done: false },
    { id: "t2", due: today, done: false },
    { id: "t3", due: "today", done: false },
  ];
  const all = runView(fixture, "all", false);
  const todayView = runView(fixture, "today", false);
  assert.equal(all.cntAll, 4);
  assert.equal(all.cntToday, 3);
  assert.equal(all.cntOverdue, 1);
  assert.equal(todayView.baseItems.length, 3);
  assert.ok(!ids(todayView.baseItems).includes("late"));
});
check("本周视图既有口径未被本次修改", () => {
  const result = runView(items, "week", false);
  assert.ok(ids(result.baseItems).includes("overdue-open"));
});
check("备用 UI 的今天列表、导航计数和统计均不含逾期", () => {
  assert.ok(staticUi.includes("if (S.ui.filter === 'today') list = list.filter((t) => !t.done && t.due === todayKey());"));
  assert.ok(staticUi.includes("{ key: 'today', label: '今天', count: openTodos().filter((x) => x.due === t).length }"));
  assert.ok(staticUi.includes("const todayN = openDueToday().length;"));
  assert.ok(staticUi.includes('<span class="stat-label">今天到期</span>'));
  assert.ok(!staticUi.includes("openDueByToday"));
  assert.ok(!staticUi.includes("今天到期，含逾期"));
});
check("主面板不存在今天合并逾期的旧表达式", () => {
  assert.ok(!client.includes("isOverdue(t) || inToday(t)"));
});
check("待办和会议表单优先使用可选结构化字段", () => {
  assert.ok(client.includes('Object.assign({ title: "", kind: "todo"'));
  assert.ok(client.includes("const nextForm = meetingFormFromDraft(d, prefill);"));
  assert.ok(client.includes("const base = Object.assign(newMeetingForm(prefill), fields || {});"));
});
check("AI 导航不自动识别原文且识别框保持为空", () => {
  assert.ok(client.includes('}, fields || {}, { raw: "" }'));
  assert.ok(client.includes('nextForm.raw = "";'));
  assert.ok(!client.includes("if (d.raw_text && !fields) recognize(d.raw_text);"));
});
check("没有 fields 时仍先导航，完整草稿随后投递", () => {
  const select = client.indexOf("try { ctx.layout.selectPanel(target); } catch (e) { return; }");
  const emit = client.indexOf("twNav.emit(Object.assign({}, d, { kind: kind }));", select);
  assert.ok(select >= 0 && emit > select);
  assert.ok(client.includes("if (draftNavigationStarted) return;"));
});
check("其他面板已订阅也不会吞掉目标导航草稿", () => {
  const bus = makeNavBus();
  const todoCalls = [];
  const meetingCalls = [];
  bus.subscribe("todo", (d) => todoCalls.push(d));
  const draft = { kind: "meeting", nonce: "n1", fields: { title: "评审会" } };
  assert.equal(bus.emit(draft), false);
  assert.equal(todoCalls.length, 0);
  assert.equal(bus.pending.meeting, draft);
  bus.subscribe("meeting", (d) => meetingCalls.push(d));
  assert.equal(meetingCalls.length, 1);
  assert.equal(meetingCalls[0].fields.title, "评审会");
  assert.equal(bus.pending.meeting, undefined);
});
check("无解析字段的导航事件仍能直接投递空白表单", () => {
  const bus = makeNavBus();
  const received = [];
  bus.subscribe("todo", (d) => received.push(d));
  assert.equal(bus.emit({ kind: "todo", nonce: "n2", fields: null }), true);
  assert.equal(received.length, 1);
  assert.equal(received[0].fields, null);
});
check("统一主表单不显示其他参会人，腾讯建会使用子窗口", () => {
  assert.ok(client.includes('title: editId ? (editLocked ? "查看会议" : "编辑会议") : "新建会议"'));
  assert.ok(client.includes('"新建腾讯会议"'));
  assert.ok(client.includes('label: "其他参会人（非必填）"'));
  assert.ok(client.includes('"确认新建"'));
  assert.ok(!client.includes("const switchKind"));
});
check("新建腾讯会议入口使用品牌蓝色主按钮", () => {
  assert.ok(client.includes("primary: true, onClick: openTencent"));
  assert.ok(client.includes("minWidth: 136"));
  assert.ok(client.includes("boxShadow: \"0 2px 8px rgba(51,112,255,.18)\""));
});
check("所有新建会议只打开主表单，不自动打开腾讯子窗口", () => {
  const subscribe = client.indexOf('twNav.subscribe("meeting"');
  const mainOpen = client.indexOf("setModal(true);", subscribe);
  const prefill = client.indexOf("setForm(nextForm);", mainOpen);
  assert.ok(subscribe >= 0 && mainOpen > subscribe && prefill > mainOpen);
  assert.ok(!client.includes("tencentTimer"));
  assert.ok(!client.includes("setTimeout(() => { tencentTimer = null; setTencentOpen(true); }, 50)"));
});
check("点击腾讯建会按钮前必须确认会议主题和完整有效时间", () => {
  const open = client.indexOf("const openTencent = () => {");
  const titleValidate = client.indexOf('if (!form.title.trim()) { toast("请输入会议主题"); return; }', open);
  const validate = client.indexOf('if (!meetingTimeConfirmed(form)) { toast("请优先确认会议时间"); return; }', titleValidate);
  const childOpen = client.indexOf("setTencentOpen(true);", validate);
  assert.ok(open >= 0 && titleValidate > open && validate > titleValidate && childOpen > validate);
  assert.equal(meeting.meetingTimeConfirmed({ date: "2026-12-31", time: "09:00", meeting_end: "" }), false);
  assert.equal(meeting.meetingTimeConfirmed({ date: "", time: "09:00", meeting_end: "11:00" }), false);
  assert.equal(meeting.meetingTimeConfirmed({ date: "2026-02-31", time: "09:00", meeting_end: "11:00" }), false);
  assert.equal(meeting.meetingTimeConfirmed({ date: "2026-12-31", time: "11:00", meeting_end: "09:00" }), false);
  assert.equal(meeting.meetingTimeConfirmed({ date: "2026-12-31", time: "09:00", meeting_end: "11:00" }), true);
});
check("会议室和线上会议号均使用动态条目列表", () => {
  assert.ok(client.includes('label: "会议室"'));
  assert.ok(client.includes('label: "线上会议号"'));
  assert.ok(client.includes('addLabel: "增加会议室"'));
  assert.ok(client.includes('addLabel: "增加会议号"'));
  assert.ok(client.includes('addLabel: "增加参会人"'));
});
check("结构化草稿预填多个会议室和已有会议号", () => {
  const form = meeting.meetingFormFromDraft({ raw_text: "原话", fields: { title: "评审", meeting_kind: "note", meeting_rooms: ["408", "409"], online_meeting_ids: ["123456789"] } }, "2026-12-31");
  assert.equal(form.raw, "");
  assert.deepEqual(form.meeting_rooms, ["408", "409"]);
  assert.deepEqual(form.online_meeting_ids, ["123456789"]);
});
check("旧的单地点数据自动归入会议室或线上会议号", () => {
  assert.deepEqual(meeting.splitMeetingLocation({ location: "408 会议室" }).meeting_rooms, ["408 会议室"]);
  assert.deepEqual(meeting.splitMeetingLocation({ location: "腾讯会议 123456789" }).online_meeting_ids, ["腾讯会议 123456789"]);
  assert.deepEqual(meeting.splitMeetingLocation({ location: "旧地点", meeting_code: "123456789" }).online_meeting_ids, ["123456789"]);
});
check("新建腾讯会议号只追加且不覆盖、不重复", () => {
  assert.deepEqual(meeting.appendOnlineMeetingId(["123456789"], "987654321"), ["123456789", "987654321"]);
  assert.deepEqual(meeting.appendOnlineMeetingId(["123456789"], "123456789"), ["123456789"]);
  assert.deepEqual(meeting.appendOnlineMeetingId([""], "987654321"), ["987654321"]);
});
check("会议地点兼容字符串由两个列表组合", () => {
  assert.equal(meeting.composeMeetingLocation(["408", "409"], ["123", "456"]), "408、409、123、456");
  assert.equal(meeting.composeMeetingLocation([""], [""]), "线上会议");
});
check("会议开始前可编辑，开始和结束后锁定", () => {
  const item = { date: "2026-11-26", time: "09:00" };
  const before = new Date("2026-11-26T08:59:00").getTime();
  const started = new Date("2026-11-26T09:00:00").getTime();
  const ended = new Date("2026-11-26T12:00:00").getTime();
  assert.equal(meeting.isMeetingEditLocked(item, before), false);
  assert.equal(meeting.isMeetingEditLocked(item, started), true);
  assert.equal(meeting.isMeetingEditLocked(item, ended), true);
});
check("已有会议编辑回填列表、邀请人和参会状态", () => {
  const form = meeting.meetingFormFromExisting({ title: "周会", meeting_rooms: ["408"], online_meeting_ids: ["123"], invitees: ["a@example.com"], attend: false });
  assert.deepEqual(form.meeting_rooms, ["408"]);
  assert.deepEqual(form.online_meeting_ids, ["123"]);
  assert.equal(form.invitees, "a@example.com");
  assert.equal(form.attend, "no");
});
check("建会成功关闭子窗口并显式回填主题、时间和会议号", () => {
  assert.ok(client.includes("const d = r || {};"));
  assert.ok(client.includes("online_meeting_ids: appendOnlineMeetingId(f.online_meeting_ids, code)"));
  assert.ok(client.includes("setTencentOpen(false);"));
  assert.ok(client.includes("meeting_kind: \"tencent\""));
  assert.ok(client.includes('title: form.title.trim(), date: form.date, time: form.time || "09:00", meeting_end: form.meeting_end || ""'));
});
check("邮件会议只导入现有信息且默认不创建腾讯会议", () => {
  assert.ok(server.includes('origin: "mail"'));
  assert.ok(server.includes('meeting_kind: "note"'));
  assert.ok(server.includes("meeting_rooms: online ? [] : [location]"));
  assert.ok(server.includes("online_meeting_ids: online ? [location] : []"));
  assert.ok(server.includes("applyMailMeetingEntry(existing, entry)"));
  assert.ok(server.includes("meet.manual_overrides"));
});
check("腾讯建会请求暂不携带邀请列表以避免发送邮件", () => {
  const schedule = client.indexOf("const scheduleTencent = () => {");
  const bodyStart = client.indexOf("body: JSON.stringify({", schedule);
  const bodyEnd = client.indexOf("})", bodyStart);
  const body = client.slice(bodyStart, bodyEnd);
  assert.ok(schedule >= 0 && bodyStart > schedule && bodyEnd > bodyStart);
  assert.ok(!body.includes("invitees"));
  assert.ok(!client.includes("invitees: attendeeEmails"));
});
check("服务端保存列表并锁定已开始会议的业务信息", () => {
  assert.ok(server.includes("meeting_rooms: meetingItemList(reqBody.meeting_rooms)"));
  assert.ok(server.includes("online_meeting_ids: meetingItemList(reqBody.online_meeting_ids)"));
  assert.ok(server.includes("if (meetingEditExpired(meet, reqBody))"));
  assert.ok(server.includes('sendJson(res, 409, { ok: false, error: "会议已开始或结束，业务信息不可修改" })'));
});

check("腾讯子表单现场加载指定笔记联系人并手动添加", () => {
  assert.ok(client.includes('/tidywork-api/note-contacts?title='));
  assert.ok(client.includes('encodeURIComponent("我的联系人")'));
  const open = client.indexOf("const openTencent = () => {");
  const liveLoad = client.indexOf("loadNoteContacts();", open);
  assert.ok(open >= 0 && liveLoad > open);
  assert.ok(client.includes("noteContacts.map((contact)"));
  assert.ok(client.includes("onClick: addNoteContact"));
  assert.ok(client.includes("contact.name + \" <\" + contact.email + \">\""));
});
check("参会人显示文本仍保留并回填主表单", () => {
  assert.ok(client.includes("invitees: attendees.join(\", \")"));
  assert.ok(!client.includes("const attendeeEmails = attendees.map"));
});
check("联系人接口只读且生产代码不硬编码现有联系人", () => {
  const start = server.indexOf('segs[1] === "note-contacts"');
  const end = server.indexOf('segs[1] === "notes"', start);
  assert.ok(start >= 0 && end > start);
  const route = server.slice(start, end);
  assert.ok(route.includes("readStore"));
  assert.ok(!route.includes("saveStore"));
  assert.ok(!client.includes("王焕雯") && !client.includes("郭思远"));
  assert.ok(!server.includes("wanghuanwen@") && !server.includes("guosiyuan@"));
});

console.log(JSON.stringify({ status: "passed", checks, plugin_entry: pluginEntry }, null, 2));
