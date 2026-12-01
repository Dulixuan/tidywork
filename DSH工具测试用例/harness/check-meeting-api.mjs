// 隔离数据目录下执行真实会议 HTTP handler；不调用邮箱或腾讯建会外部服务。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

process.env.TIDYWORK_DATA_DIR = mkdtempSync(join(tmpdir(), "tidywork-meeting-api-"));
const tencentDir = mkdtempSync(join(tmpdir(), "tidywork-tencent-mock-"));
const capturePath = join(tencentDir, "args.json");
writeFileSync(join(tencentDir, "tencent_meeting.py"), `import json, os, sys\nwith open(os.environ["TIDYWORK_TENCENT_CAPTURE"], "w", encoding="utf-8") as f:\n    json.dump(sys.argv[1:], f)\nprint(json.dumps({"ok": True, "meeting_code": "987654321", "meeting_id": "mock-id", "join_url": "https://example.invalid/join"}))\n`, "utf8");
process.env.TIDYWORK_TENCENT_DIR = tencentDir;
process.env.TIDYWORK_TENCENT_CAPTURE = capturePath;
const { registerTools } = await import("./tools-register.mjs");
const pluginUrl = process.env.TIDYWORK_PLUGIN_ENTRY
  ? pathToFileURL(process.env.TIDYWORK_PLUGIN_ENTRY).href
  : new URL("../../dsh-plugin/plugin/lib/index.js", import.meta.url).href;
const { parseNoteContacts } = await import(new URL("./contacts.js", pluginUrl));
const { routes } = await registerTools();
const route = routes.find((item) => item.path === "/tidywork-api");
assert.ok(route, "未注册 /tidywork-api 路由");

async function request(method, path, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), "utf8")]);
  req.method = method;
  req.url = path;
  return new Promise((resolve, reject) => {
    const listeners = {};
    const res = {
      status: 0,
      statusCode: 0,
      headers: null,
      on(name, fn) { (listeners[name] ||= []).push(fn); },
      writeHead(status, headers) { this.status = status; this.statusCode = status; this.headers = headers; },
      end(text) {
        for (const fn of listeners.finish || []) fn();
        try { resolve({ status: this.status, body: text ? JSON.parse(text) : null }); }
        catch (error) { reject(error); }
      },
    };
    route.handler(req, res).catch(reject);
  });
}

const checks = [];
function check(name, fn) { fn(); checks.push(name); }

const naturalContacts = parseNoteContacts([
  "张三 zhangsan@example.com",
  "李四的邮箱是 lisi@example.com",
  "请联系王五，邮箱是：wangwu@example.com",
  "Alice Zhang <alice@example.com>",
  "zhaoliu@example.com 是赵六的邮箱",
].join("\n"));
check("自然语言姓名邮箱映射无需固定排版即可解析", () => {
  assert.deepEqual(naturalContacts.contacts.map((item) => item.name), ["张三", "李四", "王五", "Alice Zhang", "赵六"]);
  assert.equal(naturalContacts.contacts.length, 5);
});
const deduplicatedContacts = parseNoteContacts("张三 zhangsan@example.com\n张三 <Zhangsan@example.com>");
check("联系人邮箱按大小写不敏感去重", () => {
  assert.equal(deduplicatedContacts.contacts.length, 1);
  assert.equal(deduplicatedContacts.contacts[0].email, "zhangsan@example.com");
});
const ambiguousContacts = parseNoteContacts("unknown@example.com\n没有人名@example.com");
check("对应关系不清的邮箱不进入下拉选项并给出提示", () => {
  assert.equal(ambiguousContacts.contacts.length, 0);
  assert.ok(ambiguousContacts.warnings.length >= 1);
});

const noteCreate = await request("POST", "/tidywork-api/notes", {
  title: "我的联系人",
  content: "张三 zhangsan@example.com\n李四的邮箱是 lisi@example.com",
  format: "text",
});
check("只读接口现场解析指定《我的联系人》笔记", () => {
  assert.equal(noteCreate.status, 200);
});
const noteId = noteCreate.body.data.id;
const firstRead = await request("GET", "/tidywork-api/note-contacts?title=" + encodeURIComponent("我的联系人"));
check("联系人接口返回姓名邮箱和笔记版本", () => {
  assert.equal(firstRead.status, 200);
  assert.equal(firstRead.body.data.source.id, noteId);
  assert.equal(firstRead.body.data.source.rev, 1);
  assert.deepEqual(firstRead.body.data.contacts.map((item) => item.email), ["zhangsan@example.com", "lisi@example.com"]);
});
const noteUpdate = await request("PUT", `/tidywork-api/notes/${noteId}`, {
  rev: 1, content: "王五 <wangwu@example.com>",
});
const secondRead = await request("GET", "/tidywork-api/note-contacts?title=" + encodeURIComponent("我的联系人"));
check("笔记修改后下一次查询使用最新正文而非旧缓存", () => {
  assert.equal(noteUpdate.status, 200);
  assert.equal(secondRead.body.data.source.rev, 2);
  assert.deepEqual(secondRead.body.data.contacts.map((item) => item.email), ["wangwu@example.com"]);
});
const noteAfterRead = await request("GET", `/tidywork-api/notes/${noteId}`);
check("现场查询不修改原笔记内容", () => {
  assert.equal(noteAfterRead.body.data.content, "王五 <wangwu@example.com>");
  assert.equal(noteAfterRead.body.data.rev, 2);
});
const missingNote = await request("GET", "/tidywork-api/note-contacts?title=" + encodeURIComponent("不存在的联系人"));
check("指定笔记不存在时明确返回404", () => {
  assert.equal(missingNote.status, 404);
  assert.match(missingNote.body.error, /未找到笔记/);
});
await request("POST", "/tidywork-api/notes", { title: "我的联系人", content: "重复同名 <duplicate@example.com>" });
const duplicateNotes = await request("GET", "/tidywork-api/note-contacts?title=" + encodeURIComponent("我的联系人"));
check("同名目标笔记不随机选择并明确返回409", () => {
  assert.equal(duplicateNotes.status, 409);
  assert.match(duplicateNotes.body.error, /同名笔记/);
});

const future = await request("POST", "/tidywork-api/meetings", {
  title: "多地点评审", date: "2099-01-02", time: "09:00", meeting_end: "11:00",
  meeting_rooms: ["408 会议室", "409 会议室"], online_meeting_ids: ["123456789"],
  location: "408 会议室、409 会议室、123456789", participants: 3,
});
check("新建会议保存多个会议室和线上会议号", () => {
  assert.equal(future.status, 200);
  assert.deepEqual(future.body.data.meeting_rooms, ["408 会议室", "409 会议室"]);
  assert.deepEqual(future.body.data.online_meeting_ids, ["123456789"]);
});
const futureId = future.body.data.id;
const futurePatch = await request("PATCH", `/tidywork-api/meetings/${futureId}`, {
  title: "会前调整", online_meeting_ids: ["123456789", "987654321"], invitees: ["a@example.com", "b@example.com"],
});
check("会前编辑可追加腾讯会议号和参会人", () => {
  assert.equal(futurePatch.status, 200);
  assert.equal(futurePatch.body.data.title, "会前调整");
  assert.deepEqual(futurePatch.body.data.online_meeting_ids, ["123456789", "987654321"]);
  assert.deepEqual(futurePatch.body.data.invitees, ["a@example.com", "b@example.com"]);
});
const past = await request("POST", "/tidywork-api/meetings", {
  title: "已结束会议", date: "2020-01-02", time: "09:00", meeting_end: "10:00", meeting_rooms: ["408"],
});
const pastId = past.body.data.id;
const locked = await request("PATCH", `/tidywork-api/meetings/${pastId}`, { title: "不允许修改" });
check("已开始或结束的会议返回409且不允许改业务信息", () => {
  assert.equal(locked.status, 409);
  assert.match(locked.body.error, /不可修改/);
});
const rsvp = await request("PATCH", `/tidywork-api/meetings/${pastId}`, { attend: false, rsvp_status: "declined" });
check("已开始或结束的会议仍保留参会反馈能力", () => {
  assert.equal(rsvp.status, 200);
  assert.equal(rsvp.body.data.attend, false);
  assert.equal(rsvp.body.data.rsvp_status, "declined");
  assert.equal(rsvp.body.data.title, "已结束会议");
});
const mail = await request("POST", "/tidywork-api/meetings", {
  title: "邮件会议", date: "2099-01-03", time: "14:00", origin: "mail", meeting_kind: "note",
  location: "腾讯会议 123456789", online_meeting_ids: ["腾讯会议 123456789"],
});
check("邮件会议按现有信息保存且不触发腾讯建会", () => {
  assert.equal(mail.status, 200);
  assert.equal(mail.body.data.origin, "mail");
  assert.equal(mail.body.data.meeting_kind, "note");
  assert.deepEqual(mail.body.data.online_meeting_ids, ["腾讯会议 123456789"]);
});

const mailEdit = await request("PATCH", `/tidywork-api/meetings/${mail.body.data.id}`, {
  title: "邮件会议（人工补充）", online_meeting_ids: ["腾讯会议 123456789", "987654321"],
});
check("邮件会议人工编辑被标记并保留新增会议号", () => {
  assert.equal(mailEdit.status, 200);
  assert.equal(mailEdit.body.data.title, "邮件会议（人工补充）");
  assert.deepEqual(mailEdit.body.data.online_meeting_ids, ["腾讯会议 123456789", "987654321"]);
  assert.ok(mailEdit.body.data.manual_overrides.includes("title"));
  assert.ok(mailEdit.body.data.manual_overrides.includes("online_meeting_ids"));
});
const unconfirmedTime = await request("POST", "/tidywork-api/tencent-meeting/schedule", {
  subject: "未确认时间", date: "2099-01-02", time: "09:00", meeting_end: "",
});
check("会议时间未确认时建会接口返回400且不调用腾讯引擎", () => {
  assert.equal(unconfirmedTime.status, 400);
  assert.equal(unconfirmedTime.body.error, "请优先确认会议时间");
  assert.equal(existsSync(capturePath), false);
});
const scheduled = await request("POST", "/tidywork-api/tencent-meeting/schedule", {
  subject: "主子表单联调", date: "2099-01-02", time: "09:00", meeting_end: "11:00",
  invitees: ["a@example.com", "b@example.com"],
});
check("建会接口传递参会人并返回会议号（模拟腾讯引擎）", () => {
  assert.equal(scheduled.status, 200);
  assert.equal(scheduled.body.data.meeting_code, "987654321");
  assert.deepEqual(scheduled.body.data.invitees, ["a@example.com", "b@example.com"]);
  const args = JSON.parse(readFileSync(capturePath, "utf8"));
  assert.deepEqual(args, ["schedule", "主子表单联调", "2099-01-02 09:00", "2099-01-02 11:00", "--invite", "a@example.com", "b@example.com", "--json"]);
});
const zeroInviteeScheduled = await request("POST", "/tidywork-api/tencent-meeting/schedule", {
  subject: "零参会人建会", date: "2099-01-02", time: "09:00", meeting_end: "11:00", invitees: [],
});
check("参会人全部为空时仍允许建会且不传邀请参数", () => {
  assert.equal(zeroInviteeScheduled.status, 200);
  assert.deepEqual(zeroInviteeScheduled.body.data.invitees, []);
  const args = JSON.parse(readFileSync(capturePath, "utf8"));
  assert.deepEqual(args, ["schedule", "零参会人建会", "2099-01-02 09:00", "2099-01-02 11:00", "--json"]);
  assert.ok(!args.includes("--invite"));
});

console.log(JSON.stringify({ status: "passed", checks, data_dir: process.env.TIDYWORK_DATA_DIR }, null, 2));
