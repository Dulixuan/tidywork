// 真实加载生产 client.js，操作腾讯建会子表单：联系人添加、邮箱校验、重复提醒及零人参会。
// 使用轻量 React 运行时和模拟 fetch，不依赖浏览器、DSH、真实联系人或真实腾讯建会。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { pathToFileURL } from "node:url";

const pluginUrl = process.env.TIDYWORK_PLUGIN_ENTRY
  ? pathToFileURL(process.env.TIDYWORK_PLUGIN_ENTRY).href
  : new URL("../../dsh-plugin/plugin/lib/index.js", import.meta.url).href;
const clientUrl = new URL("./client.js", pluginUrl);
let source = readFileSync(clientUrl, "utf8");
source = source.replace(
  "exports.apply = apply;",
  "globalThis.__tidyworkTestMeetingsPage = MeetingsPage; globalThis.__tidyworkTestInviteeHelpers = { meetingEmail, isMeetingEmail, duplicateMeetingEmail }; exports.apply = apply;"
);
source = source.replace(
  "function toast(msg, opts) {",
  "function toast(msg, opts) { globalThis.__tidyworkTestToasts.push(String(msg)); return;"
);
assert.ok(source.includes("globalThis.__tidyworkTestMeetingsPage"), "无法暴露生产 MeetingsPage 进行测试");
assert.ok(source.includes("globalThis.__tidyworkTestInviteeHelpers"), "无法暴露生产邮箱校验函数进行测试");

const states = new Map();
const refs = new Map();
let cursor = 0;
const react = {
  useState(initial) {
    const index = cursor++;
    if (!states.has(index)) states.set(index, typeof initial === "function" ? initial() : initial);
    const set = (next) => states.set(index, typeof next === "function" ? next(states.get(index)) : next);
    return [states.get(index), set];
  },
  useRef(initial) {
    const index = cursor++;
    if (!refs.has(index)) refs.set(index, { current: initial });
    return refs.get(index);
  },
  useEffect() { cursor++; },
  useCallback(fn) { cursor++; return fn; },
  useMemo(fn) { cursor++; return fn(); },
  createElement(type, props, ...children) {
    return { type, props: Object.assign({}, props || {}, { children: children.flat(Infinity) }) };
  },
};

globalThis.window = { __ModuleLoader__: { load(definition) { globalThis.__tidyworkFactory = definition.factory; } } };
globalThis.__tidyworkTestToasts = [];
const contacts = [
  { name: "联系人甲", email: "a@example.com" },
  { name: "联系人乙", email: "b@example.com" },
];
const scheduleRequests = [];
let contactRequests = 0;
globalThis.fetch = async (path, init) => {
  if (String(path).startsWith("/tidywork-api/note-contacts")) {
    contactRequests += 1;
    return { status: 200, json: async () => ({ ok: true, data: { contacts, warnings: [] } }) };
  }
  if (String(path) === "/tidywork-api/tencent-meeting/schedule") {
    const body = JSON.parse(init.body);
    scheduleRequests.push(body);
    return { status: 200, json: async () => ({ ok: true, data: { meeting_id: "mock-id", meeting_code: "987654321", join_url: "https://example.invalid/join", invitees: [] } }) };
  }
  throw new Error("未模拟的请求：" + path);
};

vm.runInThisContext(source, { filename: "tidywork-client-invitees.js" });
globalThis.__tidyworkFactory((name) => {
  if (name === "react") return react;
  throw new Error("未模拟的模块：" + name);
});
const MeetingsPage = globalThis.__tidyworkTestMeetingsPage;
const helpers = globalThis.__tidyworkTestInviteeHelpers;
assert.equal(typeof MeetingsPage, "function");

function resolve(node) {
  if (node == null || node === false || typeof node === "string" || typeof node === "number") return node;
  if (Array.isArray(node)) return node.map(resolve).filter((item) => item != null && item !== false);
  if (typeof node.type === "function") return resolve(node.type(node.props));
  return { type: node.type, props: Object.assign({}, node.props, { children: resolve(node.props.children || []) }) };
}
function render() {
  cursor = 0;
  return resolve(MeetingsPage());
}
function visit(node, fn) {
  if (node == null || typeof node !== "object") return;
  if (Array.isArray(node)) { node.forEach((child) => visit(child, fn)); return; }
  fn(node);
  visit(node.props && node.props.children, fn);
}
function textOf(node) {
  if (node == null || node === false) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props && node.props.children);
}
function findButton(tree, label) {
  let found = null;
  visit(tree, (node) => {
    if (!found && node.props && typeof node.props.onClick === "function" && textOf(node) === label) found = node;
  });
  assert.ok(found, "未找到按钮：" + label);
  return found;
}
function contactSelect(tree) {
  let found = null;
  visit(tree, (node) => {
    if (found || node.type !== "select") return;
    const options = (node.props.children || []).filter((child) => child && child.type === "option");
    if (options.some((option) => option.props.value === "a@example.com")) found = node;
  });
  assert.ok(found, "未找到常用联系人下拉框");
  return found;
}
function emailInputs(tree) {
  const found = [];
  visit(tree, (node) => { if (node.type === "input" && node.props.type === "email") found.push(node); });
  return found;
}
function removeButtons(tree) {
  const found = [];
  visit(tree, (node) => {
    const children = node.props && Array.isArray(node.props.children) ? node.props.children : [];
    if (children.some((child) => child && child.type === "input" && child.props.type === "email")) {
      const button = children.find((child) => child && child.props && child.props.title === "删除此条");
      if (button) found.push(button);
    }
  });
  return found;
}
async function flush() {
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
}

assert.equal(helpers.isMeetingEmail("a@example.com"), true);
assert.equal(helpers.isMeetingEmail("联系人 <a@example.com>"), false);
assert.equal(helpers.isMeetingEmail("not-an-email"), false);
assert.equal(helpers.duplicateMeetingEmail(["A@example.com", "a@example.com"]), "a@example.com");
assert.equal(helpers.duplicateMeetingEmail(["甲 <a@example.com>", "a@example.com"]), "a@example.com");
assert.equal(helpers.duplicateMeetingEmail(["a@example.com", "b@example.com"]), "");

const now = new Date();
const day = now.getDate();
const futureMeeting = {
  id: "invitee-render-test", title: "参会人交互回归", date: "2099-01-02", time: "09:00", meeting_end: "11:00",
  duration: "09:00 - 11:00", participants: 1, meeting_rooms: [], online_meeting_ids: ["123456789"], invitees: ["旧参会人 <old@example.com>"],
  attend: true, origin: "manual", meeting_kind: "note", status: "upcoming", statusText: "未开始",
};
// 手动新建主表单必须默认本地今天，即使当前 UTC 日期仍是昨天也不能回退。
const localToday = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
let tree = render();
findButton(tree, "+ 新建").props.onClick();
assert.equal(states.get(5).date, localToday);
states.clear();
refs.clear();

// 主题为空时不得打开子表单，也不得读取联系人或调用建会。
const missingTitleMeeting = Object.assign({}, futureMeeting, { id: "missing-title", title: "   " });
states.set(1, { [day]: [missingTitleMeeting] });
states.set(2, day);
tree = render();
findButton(tree, "编辑").props.onClick();
tree = render();
findButton(tree, "新建腾讯会议").props.onClick();
assert.equal(states.get(7), false);
assert.equal(contactRequests, 0);
assert.equal(scheduleRequests.length, 0);
assert.ok(globalThis.__tidyworkTestToasts.includes("请输入会议主题"));

// 主题已填但时间未确认时，同样不能打开子表单。
states.clear();
refs.clear();
globalThis.__tidyworkTestToasts.length = 0;
const missingTimeMeeting = Object.assign({}, futureMeeting, { id: "missing-time", date: "", meeting_end: "" });
states.set(1, { [day]: [missingTimeMeeting] });
states.set(2, day);
tree = render();
findButton(tree, "编辑").props.onClick();
tree = render();
findButton(tree, "新建腾讯会议").props.onClick();
assert.equal(states.get(7), false);
assert.equal(contactRequests, 0);
assert.equal(scheduleRequests.length, 0);
assert.ok(globalThis.__tidyworkTestToasts.includes("请优先确认会议时间"));

states.clear();
refs.clear();
globalThis.__tidyworkTestToasts.length = 0;
states.set(1, { [day]: [futureMeeting] });
states.set(2, day);
tree = render();
findButton(tree, "编辑").props.onClick();
tree = render();
findButton(tree, "新建腾讯会议").props.onClick();
await flush();
tree = render();
let select = contactSelect(tree);
let options = select.props.children.filter((child) => child && child.type === "option");
assert.equal(options.length, 3);
assert.equal(options[0].props.value, "");
assert.equal(textOf(options[0]), "");
assert.equal(options[1].props.value, "a@example.com");
assert.ok(options.every((option) => !/请选择联系人|选择参会人/.test(textOf(option))));
assert.equal(select.props.value, "");
assert.equal(findButton(tree, "添加").props.disabled, true);
assert.equal(select.props.style.maxWidth, "64%");
assert.equal(emailInputs(tree)[0].props.placeholder, "从上方选择，或输入邮箱");
assert.equal(emailInputs(tree).length, 1);
assert.equal(emailInputs(tree)[0].props.value, "");
assert.ok(!textOf(tree).includes("旧参会人"));

// 用户主动选择第一位联系人后才能添加；添加后该选项禁用，下拉恢复空白。
select.props.onChange({ target: { value: "a@example.com" } });
tree = render();
findButton(tree, "添加").props.onClick();
tree = render();
select = contactSelect(tree);
options = select.props.children.filter((child) => child && child.type === "option");
assert.equal(options.find((option) => option.props.value === "a@example.com").props.disabled, true);
assert.equal(select.props.value, "");
assert.equal(emailInputs(tree)[0].props.value, "联系人甲 <a@example.com>");

// 手工再输入同一邮箱：立即显示重复提醒，确认建会时拦截且不请求腾讯接口。
findButton(tree, "+ 增加参会人").props.onClick();
tree = render();
emailInputs(tree)[1].props.onChange({ target: { value: "a@example.com" } });
tree = render();
assert.ok(textOf(tree).includes("邮箱重复：a@example.com"));
findButton(tree, "确认新建").props.onClick();
assert.equal(scheduleRequests.length, 0);
assert.ok(globalThis.__tidyworkTestToasts.some((message) => message.includes("参会人邮箱重复：a@example.com")));

// 其他参会人只接受纯邮箱，姓名 <邮箱> 以外的非邮箱文本也不能提交。
emailInputs(tree)[1].props.onChange({ target: { value: "not-an-email" } });
tree = render();
findButton(tree, "确认新建").props.onClick();
assert.equal(scheduleRequests.length, 0);
assert.ok(globalThis.__tidyworkTestToasts.includes("其他参会人只能填写有效邮箱"));

// 删除所有联系人与手工条目，空参会人仍真实调用模拟建会接口。
tree = render();
removeButtons(tree)[0].props.onClick();
tree = render();
removeButtons(tree)[0].props.onClick();
tree = render();
assert.equal(emailInputs(tree).length, 1);
assert.equal(emailInputs(tree)[0].props.value, "");
findButton(tree, "确认新建").props.onClick();
await flush();
assert.equal(scheduleRequests.length, 1);
assert.equal(Object.hasOwn(scheduleRequests[0], "invitees"), false);
assert.equal(states.get(5).title, "参会人交互回归");
assert.equal(states.get(5).date, "2099-01-02");
assert.equal(states.get(5).time, "09:00");
assert.equal(states.get(5).meeting_end, "11:00");
assert.equal(states.get(5).meeting_code, "987654321");
assert.equal(states.get(5).tencent_meeting_id, "mock-id");
assert.equal(states.get(5).join_url, "https://example.invalid/join");
assert.deepEqual(states.get(5).online_meeting_ids, ["123456789", "987654321"]);

// 再打开子表单，选择两个常用联系人并增加一个其他邮箱，合并后一次传递。
tree = render();
findButton(tree, "新建腾讯会议").props.onClick();
await flush();
tree = render();
contactSelect(tree).props.onChange({ target: { value: "a@example.com" } });
tree = render();
findButton(tree, "添加").props.onClick();
tree = render();
contactSelect(tree).props.onChange({ target: { value: "b@example.com" } });
tree = render();
findButton(tree, "添加").props.onClick();
tree = render();
findButton(tree, "+ 增加参会人").props.onClick();
tree = render();
const inputs = emailInputs(tree);
inputs[inputs.length - 1].props.onChange({ target: { value: "c@example.com" } });
tree = render();
findButton(tree, "确认新建").props.onClick();
await flush();
assert.equal(scheduleRequests.length, 2);
assert.equal(Object.hasOwn(scheduleRequests[1], "invitees"), false);
assert.equal(states.get(5).invitees, "联系人甲 <a@example.com>, 联系人乙 <b@example.com>, c@example.com");
assert.deepEqual(states.get(5).online_meeting_ids, ["123456789", "987654321"]);

console.log(JSON.stringify({ status: "passed", checks: [
  "手动新建会议默认使用本地当天日期",
  "已有参会人不会带入腾讯建会子表单",
  "会议主题为空时不能打开腾讯建会子表单",
  "会议时间未确认时不能打开腾讯建会子表单",
  "联系人下拉默认空白且只显示真实联系人选项",
  "常用联系人选择区紧凑，其他参会人区域为主体",
  "已添加联系人选项禁用且下拉恢复空白",
  "重复邮箱即时提醒且提交拦截",
  "其他参会人非邮箱文本提交拦截",
  "零参会人可建会且主题时间显式回填主表单",
  "腾讯会议号正确读取并追加到已有线上会议号",
  "建会请求不携带邀请列表且参会人仍保留主表单",
] }, null, 2));
