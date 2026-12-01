// 周条标题动态化 定向隔离测试（不跑全量回归）。
// 规则：周条覆盖今天所在自然周（周一至周日）→ “本周安排”；否则 → “当周安排”。
// 仅断言标题派生纯函数；不改周条日期、选中日期、筛选、统计或布局。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJ = join(HERE, "..");
const CLIENT = join(PROJ, "dsh-plugin", "plugin", "lib", "client.js");

const source = readFileSync(CLIENT, "utf8");
const anchor = "exports.apply = apply;";
assert.ok(source.includes(anchor), "client.js 暴露锚点缺失");
const exposed = source.replace(
  anchor,
  "globalThis.__tidyworkMeetingUi = { stripTitleForWeek, weekMondayOf };\n\t\t" + anchor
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
const ui = sandbox.__tidyworkMeetingUi;
assert.ok(ui, "周条标题函数未暴露");

const TODAY = new Date(2026, 10, 30); // 2026-11-30 周一
const cases = [
  // [base 日期, 期望标题, 说明]
  [new Date(2026, 10, 28), "当周安排", "截图场景：周条 11/23–29，今天 11/30，非本周"],
  [new Date(2026, 10, 25), "当周安排", "上周三 11/25"],
  [new Date(2026, 10, 30), "本周安排", "今天周一 11/30"],
  [new Date(2026, 11, 2), "本周安排", "本周三 12/02（跨月同周）"],
  [new Date(2026, 11, 1), "本周安排", "本周二 12/01（跨月同周）"],
  [new Date(2026, 10, 23), "当周安排", "上周一 11/23"],
];

let pass = 0;
for (const [base, want, note] of cases) {
  const got = ui.stripTitleForWeek(base, TODAY);
  assert.strictEqual(got, want, `${note}: ${base.toDateString()} 期望 ${want}，实际 ${got}`);
  pass++;
}

// weekMondayOf 归一到周一：周六 11/28 → 周一 11/23；周一 11/30 → 周一 11/30
const monSat = ui.weekMondayOf(new Date(2026, 10, 28));
assert.strictEqual(monSat.getDate(), 23);
const monToday = ui.weekMondayOf(TODAY);
assert.strictEqual(monToday.getDate(), 30);
pass += 2;

console.log(`\n周条标题定向测试通过：${pass} 例`);
