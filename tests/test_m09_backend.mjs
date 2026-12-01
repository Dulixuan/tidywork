/**
 * M09 邮箱配置 / 状态 / 自检后端隔离专项（Node ESM，临时目录 + 临时引擎目录，不连真实服务/生产数据）。
 * 覆盖：
 *  - 未配置 / 已配置 / 错误配置三种状态；secret 写后不回显，状态仅 configured/masked/unconfigured
 *  - 保存字段与既有 config.ini 结构一致；授权码留空不改动；非法邮箱/端口/授权码/URL 400 且文件不变
 *  - 引擎/扫描状态汇总（条目数、declined、最近扫描时间）；自检本地检查优先
 *  - 自检网络分支仅隔离 mock：成功 / 认证失败 / 超时离线 三种结果由桩替换 runEngine，不真实发信、不联网
 *  - 保存与状态读取不触发扫描、不重复 scan/rsvp 路由；不起第二引擎
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "m09-cfg-"));
const tmpB = await mkdtemp(join(tmpdir(), "m09-engine-"));

process.env.TIDYWORK_DATA_DIR = tmpA;
process.env.TIDYWORK_ENGINE_DIR = join(tmpB, "engine");
const CONFIG = join(tmpA, "config.ini");
process.env.QQMAIL_CONFIG = CONFIG;
delete process.env.TIDYWORK_SMTP_MOCK;

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const {
  readMailConfigView, evaluateMailConfig, normalizeMailConfigInput,
  updateMailIni, saveMailConfig, runMailSelfCheck, engineScanStatus
} = mod;

const ENGINE = join(tmpB, "todo.json");
async function seedEngine(state) {
  await mkdir(tmpB, { recursive: true });
  await writeFile(ENGINE, JSON.stringify(state), "utf8");
}

const VALID_INI = `# TidyWorky 邮箱配置（测试隔离副本）
[account]
email = test@example.com
auth_code = example-auth-code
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
  // 1) 未配置：文件不存在 → exists=false、授权码 unconfigured、完整性 incomplete
  const missing = readMailConfigView();
  assert.equal(missing.exists, false, "配置不存在");
  assert.equal(missing.account.auth_code, "unconfigured");
  const missingComp = evaluateMailConfig(missing);
  assert.equal(missingComp.status, "incomplete");
  assert.ok(missingComp.missing.some((m) => m.includes("邮箱地址")));
  assert.ok(missingComp.missing.some((m) => m.includes("授权码")));

  // 2) 已配置：写入隔离 ini；视图掩码，原始授权码不出现在任何视图字段
  await writeFile(CONFIG, VALID_INI, "utf8");
  const view = readMailConfigView();
  assert.equal(view.exists, true);
  assert.equal(view.account.email, "test@example.com");
  assert.equal(view.account.auth_code, "masked");
  assert.equal(view.imap.port, 993);
  assert.equal(view.smtp.port, 465);
  assert.equal(view.caldav.enabled, true);
  assert.equal(view.carddav.enabled, false);
  const comp = evaluateMailConfig(view);
  assert.equal(comp.status, "configured");
  assert.equal(comp.missing.length, 0);
  // 视图序列化不得携带明文授权码
  const viewJson = JSON.stringify(view);
  assert.ok(!viewJson.includes("example-auth-code"), "视图不回显明文授权码");
  const onDisk = await readFile(CONFIG, "utf8");
  assert.ok(onDisk.includes("example-auth-code"), "文件内保留授权码原值");

  // 3) 错误配置输入：坏邮箱 / 坏端口 / 坏授权码 / 坏 URL 逐条报错；保存 400 且磁盘内容不变
  const bad = normalizeMailConfigInput({
    email: "not-an-email", imap_port: "99999", smtp_port: "abc",
    auth_code: "short", caldav_url: "dav.qq.com"
  });
  assert.ok(bad.errors.some((e) => e.field === "email"));
  assert.ok(bad.errors.some((e) => e.field === "imap_port"));
  assert.ok(bad.errors.some((e) => e.field === "smtp_port"));
  assert.ok(bad.errors.some((e) => e.field === "auth_code"));
  assert.ok(bad.errors.some((e) => e.field === "caldav_url"));
  const beforeBad = await readFile(CONFIG, "utf8");
  const badSave = await saveMailConfig({
    email: "not-an-email", imap_port: "99999", auth_code: "short"
  });
  assert.equal(badSave.ok, false);
  assert.equal(badSave.status, 400);
  assert.ok(badSave.errors.length >= 1);
  const afterBad = await readFile(CONFIG, "utf8");
  assert.equal(afterBad, beforeBad, "非法输入不改动配置文件");

  // 4) 合法保存：字段落盘且回读一致；授权码留空时保留既有值
  const saveResult = await saveMailConfig({
    email: "test@example.com", display_name: "小助手",
    imap_host: "imap.qq.com", imap_port: "993", imap_ssl: true,
    smtp_host: "smtp.qq.com", smtp_port: "465", smtp_ssl: true,
    caldav_enabled: true, caldav_url: "https://dav.qq.com/",
    carddav_enabled: false, carddav_url: "https://dav.qq.com/",
    archive_root: tmpA.replace(/\\/g, "/") + "/archive", auth_code: ""
  });
  assert.equal(saveResult.ok, true);
  assert.equal(saveResult.data.config.account.display_name, "小助手");
  assert.equal(saveResult.data.config.account.auth_code, "masked");
  const saved = readMailConfigView();
  assert.equal(saved.account.email, "test@example.com");
  assert.equal(saved.account.display_name, "小助手");
  assert.equal(saved.imap.host, "imap.qq.com");
  assert.equal(saved.smtp.ssl, true);
  const savedDisk = await readFile(CONFIG, "utf8");
  assert.ok(savedDisk.includes("example-auth-code"), "授权码留空时保留既有值");
  assert.ok(savedDisk.includes("display_name = 小助手"));
  // 保存响应同样不回显明文
  assert.ok(!JSON.stringify(saveResult).includes("example-auth-code"));

  // 5) 引擎/扫描状态：条目、declined、最近扫描时间汇总；不读外部第二引擎状态
  await seedEngine({
    version: 1, updated_at: "2026-11-30T09:00:00+08:00",
    items: [
      { key: "mail:inbox:1", tag: "会议", status: "pending" },
      { key: "mail:inbox:2", tag: "待办", status: "pending" }
    ],
    declined_keys: ["mail:inbox:1"]
  });
  const eng = await engineScanStatus();
  assert.equal(eng.counts.total, 2);
  assert.equal(eng.counts.declined, 1);
  assert.equal(eng.counts.by_tag["会议"], 1);
  assert.equal(eng.updated_at, "2026-11-30T09:00:00+08:00");
  assert.equal(eng.run_py_exists, false, "隔离副本无 run.py，本地检查如实报缺");

  // 6) 本地自检：非 mock 环境网络项跳过；本地配置项按实际判定
  process.env.TIDYWORK_SMTP_MOCK = "";
  const local = await runMailSelfCheck();
  assert.equal(local.network_checked, false);
  const netCheck = local.checks.find((c) => c.key === "network");
  assert.equal(netCheck.skipped, true);
  assert.ok(local.checks.some((c) => c.key === "config_file" && c.ok === true));
  assert.ok(local.checks.some((c) => c.key === "email" && c.ok === true));
  // 本地自检不依赖桩 runEngine；生产路径不发起网络调用

  // 7) 隔离 mock 网络自检：成功 / 认证失败 / 超时离线，三种结果由桩替换引擎 self-check
  process.env.TIDYWORK_SMTP_MOCK = "1";
  const stubEngine = (payload) => async (args) => {
    assert.deepEqual(args, ["self-check", "--format", "json"], "复用既有引擎 self-check 子命令，不起第二引擎");
    return { ok: payload.ok, text: payload.text || JSON.stringify(payload.body || {}) };
  };
  const success = await runMailSelfCheck({ runEngine: stubEngine({ ok: true, body: { imap: { ok: true, host: "imap.qq.com" }, smtp: { ok: true, host: "smtp.qq.com" } } }) });
  assert.equal(success.network_checked, true);
  assert.equal(success.network.ok, true);
  assert.equal(success.checks.find((c) => c.key === "network").skipped, false);

  const authFail = await runMailSelfCheck({ runEngine: stubEngine({ ok: true, body: { imap: { ok: false, error: "认证失败" }, smtp: { ok: false, error: "认证失败" } } }) });
  assert.equal(authFail.network.ok, false);
  assert.equal(authFail.ok, false);

  const offline = await runMailSelfCheck({ runEngine: stubEngine({ ok: false, body: {}, text: "ETIMEDOUT 超时" }) });
  assert.equal(offline.network.ok, false);
  assert.match(offline.network.detail, /超时|失败/);
  delete process.env.TIDYWORK_SMTP_MOCK;

  // 8) INI 行级更新：保留注释与未触碰键；新增缺失段键
  const base = "[account]\nemail = a@qq.com\n# 注释保留\nauth_code = abcdefghijklmnop\n";
  const updated = updateMailIni(base, { account: { display_name: "x" }, imap: { host: "imap.qq.com", port: "993", ssl: true } });
  assert.ok(updated.includes("# 注释保留"), "注释保留");
  assert.ok(updated.includes("display_name = x"));
  assert.ok(updated.includes("auth_code = abcdefghijklmnop"), "未触碰的授权码保留");
  assert.ok(updated.includes("[imap]"));
  assert.ok(updated.includes("host = imap.qq.com"));

  // 9) 静态口径：插件导出未新增 scan/rsvp 执行入口；保存配置不触发引擎扫描
  const src = await readFile(join(pluginDir, "lib", "index.js"), "utf8");
  assert.ok(src.includes('"mail-config"'), "M09 配置路由");
  assert.ok(src.includes('"mail-selfcheck"'), "M09 自检路由");
  assert.ok(!/tidywork-api\/scan/.test(src), "未新增独立 scan 路由");
  assert.ok(!/tidywork-api\/rsvp/.test(src), "未新增独立 rsvp 路由");

  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  console.log("M09 邮箱配置/状态/自检后端隔离专项：全部通过");
}

await main();
