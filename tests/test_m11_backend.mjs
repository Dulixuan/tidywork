/**
 * M11 健康诊断后端隔离专项（Node ESM，临时数据/引擎目录，不连真实服务/生产数据）。
 * 覆盖：
 *  - 空态降级：数据目录/引擎/配置/端点/留痕缺失均返回安全空值，不抛 500、不写示例文件
 *  - 响应字段齐全：版本、dataRoot、引擎汇总、配置完整性、端点就绪、启动留痕、检查项
 *  - secret 卫生：配置掩码视图进入汇总，响应序列化不含明文授权码
 *  - 引擎汇总复用既有原语：计数与引擎 todo.json 一致；不触发扫描
 *  - 错误留痕两态：存在 ws-error.log 时启动留痕检查如实报未通过，不伪装正常
 *  - 网络项默认跳过：network_checked=false、network.skipped=true，不发起 socket/HTTP 外联
 *  - 静态口径：/health GET-only 路由登记并导出 buildHealthReport；未新增 scan/rsvp 路由；
 *    三直写 add 仍注释停用；未注册新 Agent 工具
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync, existsSync } from "node:fs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "m11-data-"));
const tmpB = await mkdtemp(join(tmpdir(), "m11-engine-"));

process.env.TIDYWORK_DATA_DIR = tmpA;
process.env.TIDYWORK_ENGINE_DIR = join(tmpB, "engine");
const CONFIG = join(tmpA, "config.ini");
process.env.QQMAIL_CONFIG = CONFIG;
delete process.env.TIDYWORK_SMTP_MOCK;

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const { buildHealthReport } = mod;

const ENGINE_TODO = join(tmpB, "todo.json");
const PLAIN_CODE = "example-auth-code";

const VALID_INI = `# TidyWorky 邮箱配置（测试隔离副本）
[account]
email = test@example.com
auth_code = ${PLAIN_CODE}
display_name =

[imap]
host = imap.qq.com
port = 993
ssl = true

[smtp]
host = smtp.qq.com
port = 465
ssl = true

[caldav]
enabled = true
url = https://dav.qq.com/

[carddav]
enabled = false
url = https://dav.qq.com/

[storage]
download_dir =
contact_cache =
archive_root = ${tmpA.replace(/\\/g, "/")}/archive
`;

async function main() {
  // 1) 空态降级：各段安全空值，不抛错、不写示例文件
  const empty = await buildHealthReport();
  assert.ok(empty.plugin.version, "版本字段非空（取自 package.json）");
  assert.equal(empty.data_root, tmpA, "数据根解析到隔离目录");
  assert.equal(empty.engine.run_py_exists, false, "隔离副本无 run.py，如实报缺");
  assert.equal(empty.engine.counts.total, 0, "空引擎清单计数为 0");
  assert.equal(empty.config.exists, false, "配置不存在降级 exists:false");
  assert.equal(empty.endpoint.exists, false, "端点文件缺失如实报 false");
  assert.equal(empty.checks.length, 7, "本地检查项共 7 条");
  assert.equal(empty.network_checked, false, "不执行网络连通检查");
  assert.equal(empty.network.skipped, true, "网络项默认跳过");
  assert.ok(!existsSync(CONFIG), "配置不存在时不创建文件");

  // 2) 已配置：掩码进入汇总；响应不含明文授权码
  await writeFile(CONFIG, VALID_INI, "utf8");
  await writeFile(join(tmpA, "api-endpoint.txt"), "http://127.0.0.1:0", "utf8");
  const seeded = await buildHealthReport();
  assert.equal(seeded.config.account.auth_code, "masked", "授权码掩码");
  assert.equal(seeded.config.completeness.status, "configured", "配置完整");
  assert.equal(seeded.endpoint.exists, true, "端点文件存在报 true");
  const body = JSON.stringify(seeded);
  assert.ok(!body.includes(PLAIN_CODE), "健康响应不回显明文授权码");
  const cfgCheck = seeded.checks.find((c) => c.key === "mail_config");
  assert.equal(cfgCheck.ok, true, "配置检查项通过");
  const epCheck = seeded.checks.find((c) => c.key === "endpoint_file");
  assert.equal(epCheck.ok, true, "端点检查项通过");

  // 3) 引擎汇总复用既有原语：计数与引擎 todo.json 一致；不触发扫描
  await mkdir(join(tmpB, "engine"), { recursive: true });
  await writeFile(ENGINE_TODO, JSON.stringify({
    version: 1, updated_at: "2026-11-30T09:00:00+08:00",
    items: [
      { key: "mail:inbox:1", tag: "会议", status: "pending" },
      { key: "mail:inbox:2", tag: "待办", status: "pending" }
    ],
    declined_keys: ["mail:inbox:1"]
  }), "utf8");
  const eng = await buildHealthReport();
  assert.equal(eng.engine.counts.total, 2, "引擎条目计数沿用既有状态");
  assert.equal(eng.engine.counts.declined, 1, "declined 计数沿用既有状态");

  // 4) 错误留痕：写入 ws-error.log 后启动留痕检查如实报未通过；不伪装正常
  await writeFile(join(tmpA, "ws-error.log"), "workspace create failed: boom", "utf8");
  const withErr = await buildHealthReport();
  const bootCheck = withErr.checks.find((c) => c.key === "bootstrap_errors");
  assert.equal(bootCheck.ok, false, "存在错误留痕时检查项未通过");
  assert.ok(bootCheck.detail.includes("ws-error.log"), "错误留痕文件名进入 detail");
  assert.equal(withErr.bootstrap.workspace_error.exists, true, "留痕段登记 ws-error.log");
  // 留痕文件内容不进入健康响应 body（避免错误细节/路径外泄）
  assert.ok(!JSON.stringify(withErr).includes("boom"), "错误留痕正文不回显");

  // 5) 静态口径：路由/导出/门控/工具不变
  const src = readFileSync(join(pluginDir, "lib", "index.js"), "utf8");
  assert.ok(src.indexOf('segs[1] === "health"') !== -1, "登记 /health 分支");
  assert.ok(src.indexOf('req.method !== "GET"') !== -1, "health 为 GET-only（非 GET 405）");
  assert.ok(src.indexOf("buildHealthReport") !== -1, "后端引用 buildHealthReport");
  assert.ok(src.indexOf("buildHealthReport }") !== -1, "导出 buildHealthReport 供测试直调");
  assert.ok(!/tidywork-api\/scan/.test(src), "未新增独立 scan 路由");
  assert.ok(!/tidywork-api\/rsvp/.test(src), "未新增独立 rsvp 路由");
  const todoAdd = src.indexOf("register(TODO_ADD_TOOL)");
  const meetingAdd = src.indexOf("register(MEETING_ADD_TOOL)");
  const noteAdd = src.indexOf("register(NOTE_ADD_TOOL)");
  assert.ok(todoAdd > -1 && /^\s*\/\//m.test(src.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
  assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(src.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
  assert.ok(noteAdd > -1 && /^\s*\/\//m.test(src.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");

  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  console.log("M11 健康诊断后端隔离专项：全部通过");
}

await main();
