/**
 * M12 飞书条件能力后端隔离专项（Node ESM，临时数据目录；不连真实飞书、不建 WS、不发起 open-apis）。
 * 覆盖：
 *  F1 未启用/未配置状态：status disabled/degraded，不装载 SDK、不建桥接
 *  F2 配置校验纯函数：appId/secret/白名单/时段/免打扰窗口字段级错误；合法值通过
 *  F3 配置读写与掩码：回读视图 secret 掩码；响应序列化不含明文 secret
 *  F4 SDK 缺失降级：missing-sdk，不抛未捕获异常、不阻断插件启动
 *  F5 会话服务缺失降级：缺 sessionController / 缺方法 → blocked:session-contract，不引用未定义符号
 *  F6 消息意图归类纯函数：help/daily/todo/question/unknown
 *  F8 提醒规则纯函数：到期判定、免打扰静音、同分钟去重；不注册真实定时器
 *  F9 卡片降级与长消息拆分
 *  F10 路由门控：未启用/缺服务返回 feature-disabled/409 口径；无写库副作用
 *  F12 静态口径：未新增第 23 个 DSH 工具；三直写 add 仍注释；无真实 open-apis 外联常量；lark-sdk 未列入打包
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync, existsSync } from "node:fs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "m12-data-"));
process.env.TIDYWORK_DATA_DIR = tmpA;

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const feishu = await import(pathToFileURL(join(pluginDir, "lib", "feishu.js")).href);
const {
  validateFeishuConfig, maskFeishuConfig, classifyFeishuIntent, deriveFeishuStatus,
  summarizeSessionController, computeReminderJobs
} = mod;
const { createFeishuService, splitLongMessage, composeFallbackText } = feishu;

function fakeRes() {
  return { statusCode: 0, body: "", writeHead(s, h) { this.statusCode = s; }, end(b) { this.body = String(b); } };
}
function fakeReq(method, body) {
  return { method, on() {}, body: body || "" };
}

async function main() {
  // F1 未启用空态
  const empty = deriveFeishuStatus({ config: null, sdkAvailable: false, sessionController: summarizeSessionController({}) });
  assert.equal(empty.enabled, false, "缺省未启用");
  assert.equal(empty.configured, false, "未配置");
  assert.ok(empty.degraded.includes("feature-disabled"), "降级含 disabled");
  assert.ok(empty.degraded.includes("sdk-unverified"), "降级含 missing-sdk");
  assert.ok(empty.degraded.includes("blocked:session-contract"), "降级含会话契约缺失");
  assert.equal(empty.network, "not-connected", "不标记已联网");

  // F2 字段级校验
  const bad = validateFeishuConfig({ enabled: true, appId: "cli_abc", appSecret: "", whitelist: [], dailyAt: "25:99" });
  assert.equal(bad.ok, false, "非法配置不通过");
  assert.ok(bad.errors.appId, "appId 格式错误登记");
  assert.ok(bad.errors.appSecret, "secret 空登记");
  assert.ok(bad.errors.whitelist, "白名单空登记");
  assert.ok(bad.errors.dailyAt, "时段非法登记");

  const good = validateFeishuConfig({
    enabled: true, appId: "cli_" + "a".repeat(16), appSecret: "topsecret-123",
    whitelist: ["ou_123"], dailyAt: "08:30", todoAt: "18:00", meetingLeadMinutes: 15,
    quietStart: "22:00", quietEnd: "07:30"
  });
  assert.equal(good.ok, true, "合法配置通过");
  assert.deepEqual(good.value.whitelist, ["ou_123"]);

  const off = validateFeishuConfig({ enabled: false });
  assert.equal(off.ok, true, "关闭态字段可选");

  // F3 掩码：视图不含明文 secret
  const view = maskFeishuConfig(good.value);
  assert.ok(!view.appSecret.includes("topsecret-123"), "视图不回显明文 secret");
  assert.ok(view.appSecret.startsWith("••••"), "secret 掩码前缀");
  assert.ok(!JSON.stringify(empty).includes("topsecret"), "状态序列化不含测试明文");

  // F4 SDK 缺失降级不抛错
  const noSdk = deriveFeishuStatus({ config: good.value, sdkAvailable: false, sessionController: summarizeSessionController({}) });
  assert.ok(noSdk.degraded.includes("sdk-unverified"), "缺 SDK 降级");

  // F5 会话契约核查
  const noCtrl = summarizeSessionController({});
  assert.equal(noCtrl.present, false, "无 sessionController");
  assert.deepEqual(noCtrl.missing_methods, ["create", "state", "prompt", "wait", "rename"]);
  const partial = summarizeSessionController({ sessionController: { create() {}, state() {} } });
  assert.equal(partial.present, false, "方法不齐视为缺失");
  assert.deepEqual(partial.missing_methods, ["prompt", "wait", "rename"]);
  const full = summarizeSessionController({ sessionController: { create() {}, state() {}, prompt() {}, wait() {}, rename() {} } });
  assert.equal(full.present, true, "方法齐备");

  // F5b 宿主 ctx 代理未注入属性时 getter 抛错：必须捕获并按缺失降级，不得冒泡成 500
  const throwingProxy = new Proxy({}, {
    get(t, p) {
      if (p === "sessionController") throw new Error('cannot get property "sessionController" without inject');
      return undefined;
    }
  });
  let threw = false;
  let proxySummary;
  try { proxySummary = summarizeSessionController(throwingProxy); } catch { threw = true; }
  assert.equal(threw, false, "getter 抛错不向路由层冒泡");
  assert.equal(proxySummary.present, false, "抛错按会话契约缺失降级");
  assert.deepEqual(proxySummary.missing_methods, ["create", "state", "prompt", "wait", "rename"]);

  // F6 意图归类
  assert.equal(classifyFeishuIntent("帮助"), "help");
  assert.equal(classifyFeishuIntent("今天日报"), "daily");
  assert.equal(classifyFeishuIntent("提醒我开会"), "todo");
  assert.equal(classifyFeishuIntent("这个为什么不行？"), "question");
  assert.equal(classifyFeishuIntent("随便聊聊"), "unknown");

  // F8 提醒规则
  const cfg = good.value;
  const due = computeReminderJobs({ config: cfg, now: "08:30", state: {} });
  assert.ok(due.some((j) => j.kind === "daily"), "到达日报时点触发");
  const quiet = computeReminderJobs({ config: Object.assign({}, cfg, { quietStart: "08:00", quietEnd: "09:00" }), now: "08:30", state: {} });
  assert.equal(quiet.length, 0, "免打扰窗口内不触发");
  const dedup = computeReminderJobs({ config: cfg, now: "08:30", state: { lastDailyAt: "08:30" } });
  assert.ok(!dedup.some((j) => j.kind === "daily"), "同分钟去重");

  // F9 降级与拆分
  assert.equal(composeFallbackText({ title: "T", text: "hello" }), "T\nhello", "卡片降级保留可读正文");
  const parts = splitLongMessage("abcdefgh", 3);
  assert.deepEqual(parts, ["abc", "def", "gh"], "长消息按上限拆分不丢内容");

  // F10 路由门控（隔离临时目录，无真实服务）
  const service = createFeishuService({ ctx: {}, dataRoot: () => tmpA, saveStore: async (f, d) => { await mkdir(join(tmpA, "feishu"), { recursive: true }); await writeFile(f, JSON.stringify(d, null, 2), "utf8"); }, readStore: readFile });
  const helpers = { readBody: async (r) => r.body, sendJson: (res, s, p) => { res.statusCode = s; res.body = JSON.stringify(p); }, serverError: (res, e) => { res.statusCode = 500; res.body = String(e.message || e); } };

  const statusRes = fakeRes();
  await service.handleApi(fakeReq("GET"), statusRes, { pathname: "/tidywork-api/feishu/status" }, helpers);
  assert.equal(statusRes.statusCode, 200, "status 本地只读 200");

  // 宿主代理 getter 抛错时，status 路由仍返回 200 禁用降级，不产生 500
  const proxyService = createFeishuService({ ctx: throwingProxy, dataRoot: () => tmpA, saveStore: async () => {}, readStore: readFile });
  const proxyStatus = fakeRes();
  await proxyService.handleApi(fakeReq("GET"), proxyStatus, { pathname: "/tidywork-api/feishu/status" }, helpers);
  assert.equal(proxyStatus.statusCode, 200, "代理抛错 status 仍 200 降级");
  const proxyBody = JSON.parse(proxyStatus.body);
  assert.equal(proxyBody.data.enabled, false, "代理抛错状态保持禁用");
  assert.ok(proxyBody.data.degraded.includes("blocked:session-contract"), "登记会话契约降级");

  const askRes = fakeRes();
  await service.handleApi(fakeReq("POST", "{}"), askRes, { pathname: "/tidywork-api/feishu/ask" }, helpers);
  assert.equal(askRes.statusCode, 409, "缺会话服务 409");
  const askBody = JSON.parse(askRes.body);
  assert.equal(askBody.error_code, "blocked:session-contract", "ask 阻断原因码");

  const testRes = fakeRes();
  await service.handleApi(fakeReq("POST", "{}"), testRes, { pathname: "/tidywork-api/feishu/test" }, helpers);
  assert.equal(testRes.statusCode, 409, "test 未满足条件 409");
  const testBody = JSON.parse(testRes.body);
  assert.notEqual(testBody.network, "connected", "不标记已联网");

  const cfgRes = fakeRes();
  await service.handleApi(fakeReq("POST", JSON.stringify({ enabled: true, appId: "bad" })), cfgRes, { pathname: "/tidywork-api/feishu/config" }, helpers);
  assert.equal(cfgRes.statusCode, 422, "非法配置 422");

  // F12 静态口径
  const src = readFileSync(join(pluginDir, "lib", "index.js"), "utf8");
  const feishuSrc = readFileSync(join(pluginDir, "lib", "feishu.js"), "utf8");
  assert.ok(src.indexOf("feishuService.handleApi") !== -1, "后端登记 /feishu 委派");
  assert.ok(!/tidywork_feishu/.test(src), "未新增飞书 DSH 工具");
  assert.ok(!/https?:\/\//.test(feishuSrc), "模块内无外联 URL 常量");
  assert.ok(!/\bfetch\(/.test(feishuSrc), "模块内无 fetch 外联调用");
  assert.ok(!/new WebSocket/.test(feishuSrc), "模块内不建立 WebSocket");
  const todoAdd = src.indexOf("register(TODO_ADD_TOOL)");
  const meetingAdd = src.indexOf("register(MEETING_ADD_TOOL)");
  const noteAdd = src.indexOf("register(NOTE_ADD_TOOL)");
  assert.ok(todoAdd > -1 && /^\s*\/\//m.test(src.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
  assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(src.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
  assert.ok(noteAdd > -1 && /^\s*\/\//m.test(src.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  const pkg = JSON.parse(readFileSync(join(pluginDir, "package.json"), "utf8"));
  assert.ok(!pkg.files.some((f) => /lark/.test(f)), "lark-sdk 未列入打包 files");

  await rm(tmpA, { recursive: true, force: true });
  console.log("M12 飞书条件能力后端隔离专项：全部通过");
}

await main();
