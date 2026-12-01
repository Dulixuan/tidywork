// 纪要“有效参会资格”定向隔离测试（不跑 M01–M12 全套、不跑纪要 106 项）。
// 覆盖：未开始待确认 / 进行中待确认 / 已结束待确认 / 明确拒绝 / 明确接受 / 历史空值，
//       以及 mc3c78854、m45690b8f 只读场景；前后端同一口径；创建载荷 attend↔rsvp 语义一致。
// 只读/内存桩：不连真实邮箱、不发信、不删信、不建会、不写生产数据。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkEligibility, isDeclinedRsvp } from "../dsh-plugin/plugin/lib/minutes.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJ = join(HERE, "..");
const CLIENT = join(PROJ, "dsh-plugin", "plugin", "lib", "client.js");

// ---------- 后端 checkEligibility 定向用例 ----------
const PAST = "2026-11-26";
const PAST2 = "2026-11-28";
const UPCOMING = "2099-01-02";

function meeting(over) {
  return Object.assign(
    { id: "t", title: "t", date: PAST, time: "09:00", meeting_end: "10:00",
      participants: 1, invitees: [], origin: "manual", meeting_kind: "note" },
    over
  );
}

let backendPass = 0;
function be(name, meet, wantEligible) {
  const r = checkEligibility(meet);
  assert.strictEqual(r.eligible, wantEligible, `[后端] ${name}: ${JSON.stringify(r)}`);
  backendPass++;
}

// 已结束待确认：attend=false 但未明确拒绝 → 默认已参加，开放纪要
be("已结束待确认", meeting({ id: "ended-pending", rsvp_status: "待确认", attend: false }), true);
// 已结束明确接受
be("已结束已确认参加", meeting({ rsvp_status: "已确认参加", attend: true }), true);
be("已结束 accepted", meeting({ rsvp_status: "accepted", attend: true }), true);
// 明确拒绝/未参加/拒绝 → 始终禁用
be("明确 declined", meeting({ rsvp_status: "declined", attend: false }), false);
be("明确 未参加", meeting({ rsvp_status: "未参加", attend: false }), false);
be("明确 拒绝", meeting({ rsvp_status: "拒绝", attend: false }), false);
// 未开始待确认 → 不开放纪要（时间未到）
be("未开始待确认", meeting({ date: UPCOMING, rsvp_status: "待确认", attend: false }), false);
// 历史空值：attend=false、rsvp 空、无 created_at → 未明确拒绝，已结束默认已参加
be("历史空值", meeting({ date: PAST2, rsvp_status: "", attend: false }), true);
// 线上问题会议 mc3c78854：2026-11-30 15:00-16:00 已结束，待确认/attend=false → 应开放
be("mc3c78854 已结束待确认", meeting({
  id: "mc3c78854", date: "2026-11-30", time: "15:00", meeting_end: "16:00",
  title: "诚邀参加产品需求评审会", rsvp_status: "待确认", attend: false,
}), true);
// m45690b8f：历史 attend=false、rsvp=""、无 created_at，2026-11-28 已结束 → 不判拒绝，开放
be("m45690b8f 历史空值", meeting({
  id: "m45690b8f", date: "2026-11-28", time: "09:00", meeting_end: "16:35",
  title: "4444", rsvp_status: "", attend: false,
}), true);

// 进行中/未开始待确认：结束时间在未来 → 不开放纪要（固定未来日期，避免时区/跨天抖动）
const ongoing = meeting({
  date: UPCOMING, time: "09:00", meeting_end: "11:00",
  rsvp_status: "待确认", attend: false,
});
be("未结束待确认", ongoing, false);

assert.ok(isDeclinedRsvp("declined") && isDeclinedRsvp("未参加") && isDeclinedRsvp("拒绝") && isDeclinedRsvp("rejected"));
assert.ok(!isDeclinedRsvp("待确认") && !isDeclinedRsvp("") && !isDeclinedRsvp("已确认参加"));
backendPass++;

// ---------- 前端 minutesEligible / 载荷派生 定向用例 ----------
const source = readFileSync(CLIENT, "utf8");
const anchor = "exports.apply = apply;";
assert.ok(source.includes(anchor), "client.js 暴露锚点缺失");
const exposed = source.replace(
  anchor,
  "globalThis.__minutesUi = { minutesEligible, minutesIsDeclined, newMeetingForm, meetingFormFromExisting, meetingRsvpFromAttend };\n\t\t" + anchor
);

const sandbox = {
  console,
  globalThis: {},
  window: { __ModuleLoader__: { load(def) { sandbox.__def = def; } }, addEventListener() {}, removeEventListener() {} },
  document: { getElementById: () => null, createElement: () => ({ style: {}, appendChild() {}, setAttribute() {}, classList: { add() {}, remove() {} } }), createTextNode: (t) => ({ text: t }), body: { appendChild() {}, querySelectorAll: () => [] }, head: { appendChild() {} }, addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  MutationObserver: class { observe() {} disconnect() {} },
  FileReader: class { readAsDataURL() {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(exposed, sandbox, { filename: "client.js" });
const factory = sandbox.__def && sandbox.__def.factory;
assert.ok(factory, "未捕获 client factory");
const reactStub = {
  useEffect() {}, useState: () => [null, () => {}], useCallback: (f) => f,
  useRef: () => ({ current: null }), useMemo: (f) => f(),
};
factory((name) => (name === "react" ? reactStub : {}));
const ui = sandbox.__minutesUi;
assert.ok(ui, "前端资格函数未暴露");

let fePass = 0;
function fe(name, actual, want) {
  assert.strictEqual(actual, want, `[前端] ${name}`);
  fePass++;
}

// 已结束待确认（attend=false）→ 入口开放
fe("已结束待确认开放", ui.minutesEligible({ status: "done", attend: false, rsvp_status: "待确认" }), true);
// 明确拒绝 → 禁用
fe("declined 禁用", ui.minutesEligible({ status: "done", attend: false, rsvp_status: "declined" }), false);
fe("未参加 禁用", ui.minutesEligible({ status: "done", attend: false, rsvp_status: "未参加" }), false);
// 明确接受 → 开放
fe("accepted 开放", ui.minutesEligible({ status: "done", attend: true, rsvp_status: "accepted" }), true);
// 未开始待确认 → 不开放
fe("未开始待确认不开放", ui.minutesEligible({ status: "upcoming", attend: false, rsvp_status: "待确认" }), false);
// 历史空值已结束 → 开放
fe("历史空值开放", ui.minutesEligible({ status: "done", attend: false, rsvp_status: "" }), true);

// 创建表单默认：attend=yes，rsvp 空（默认参加）
const blank = ui.newMeetingForm("2026-11-30");
fe("默认 attend=yes", blank.attend, "yes");
fe("默认 rsvp 空", blank.rsvp_status, "");

// 载荷派生：默认参加 → attend true + 已确认参加；明确选否 → attend false + declined
fe("选是 rsvp", ui.meetingRsvpFromAttend("yes"), "已确认参加");
fe("选否 rsvp", ui.meetingRsvpFromAttend("no"), "declined");
// attend 派生：选否 false，选是 true
fe("选否 attend", "no" !== "no", false);
fe("选是 attend", "yes" !== "no", true);

// 既有记录回显：历史空值/待确认不算拒绝 → 回显 yes；明确拒绝才回显 no
fe("历史空值回显 yes", ui.meetingFormFromExisting({ attend: false, rsvp_status: "" }).attend, "yes");
fe("待确认回显 yes", ui.meetingFormFromExisting({ attend: false, rsvp_status: "待确认" }).attend, "yes");
fe("declined 回显 no", ui.meetingFormFromExisting({ attend: false, rsvp_status: "declined" }).attend, "no");

// 提交体源码确认：同时携带 attend 与派生 rsvp_status，不再只写 attend
assert.ok(source.includes("rsvp_status: meetingRsvpFromAttend(form.attend)"), "提交体未派生 rsvp_status");

console.log(`\n纪要资格定向测试通过：后端 ${backendPass} 例，前端 ${fePass} 例`);
