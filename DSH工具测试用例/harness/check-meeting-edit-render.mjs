// 真实加载生产 client.js，执行“会议日视图 → 点击编辑 → 弹窗完整渲染”。
// 使用轻量 React 运行时，不依赖浏览器、DSH 或网络；用于捕获静态扫描无法发现的白屏异常。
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
  "globalThis.__tidyworkTestMeetingsPage = MeetingsPage; exports.apply = apply;"
);
assert.ok(source.includes("globalThis.__tidyworkTestMeetingsPage"), "无法暴露生产 MeetingsPage 进行测试");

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
vm.runInThisContext(source, { filename: "tidywork-client.js" });
globalThis.__tidyworkFactory((name) => {
  if (name === "react") return react;
  throw new Error("未模拟的模块：" + name);
});
const MeetingsPage = globalThis.__tidyworkTestMeetingsPage;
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

const now = new Date();
const day = now.getDate();
const date = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(day).padStart(2, "0");
const meeting = {
  id: "edit-render-test", title: "编辑渲染回归", date, time: "00:00", meeting_end: "00:00",
  duration: "00:00 - 00:00", location: "408 会议室", participants: 2,
  meeting_rooms: ["408 会议室"], online_meeting_ids: ["123456789"],
  invitees: ["张三 <zhangsan@example.com>"], attend: true, origin: "manual", meeting_kind: "note",
};
// MeetingsPage 的前三个 hooks 依次为 month / byDay / dayView；预置日视图数据以出现真实“编辑”按钮。
states.set(1, { [day]: [Object.assign({}, meeting, { status: "upcoming", statusText: "未开始" })] });
states.set(2, day);

let tree = render();
let editButton = null;
visit(tree, (node) => {
  if (!editButton && node.props && typeof node.props.onClick === "function" && textOf(node) === "编辑") editButton = node;
});
assert.ok(editButton, "会议日视图未找到编辑按钮");
editButton.props.onClick();
tree = render();
const pageText = textOf(tree);
assert.ok(pageText.includes("查看会议"), "已结束会议点击编辑后未渲染只读弹窗");
assert.ok(pageText.includes("所有信息仅可查看"), "只读提示渲染失败");
assert.ok(pageText.includes("编辑渲染回归"), "编辑弹窗未回填会议标题");
assert.ok(pageText.includes("408 会议室"), "编辑弹窗未保留会议室");

// 同一天视图切换到未来会议，覆盖可编辑分支，确保只读修复没有影响正常编辑。
const futureMeeting = Object.assign({}, meeting, {
  id: "future-edit-render-test", title: "未来会议编辑回归", date: "2099-01-02", time: "09:00", meeting_end: "11:00",
});
states.clear();
refs.clear();
states.set(1, { [day]: [Object.assign({}, futureMeeting, { status: "upcoming", statusText: "未开始" })] });
states.set(2, day);
tree = render();
editButton = null;
visit(tree, (node) => {
  if (!editButton && node.props && typeof node.props.onClick === "function" && textOf(node) === "编辑") editButton = node;
});
assert.ok(editButton, "未来会议日视图未找到编辑按钮");
editButton.props.onClick();
tree = render();
const futureText = textOf(tree);
assert.ok(futureText.includes("编辑会议"), "未来会议未渲染可编辑弹窗");
assert.ok(futureText.includes("未来会议编辑回归"), "可编辑弹窗未回填会议标题");
assert.ok(!futureText.includes("所有信息仅可查看"), "未来会议被错误锁定");

console.log(JSON.stringify({ status: "passed", checks: [
  "生产 MeetingsPage 可完整渲染",
  "点击编辑实际执行 openEdit",
  "编辑弹窗回填并渲染真实会议数据",
  "联系人参会人数据不会导致编辑白屏",
  "已开始或结束会议的只读提示可正常渲染",
  "未来会议仍可正常打开可编辑弹窗",
] }, null, 2));
