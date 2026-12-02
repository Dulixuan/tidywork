// TidyWork 工作区插件 · 服务端半
// 职责：注册 /tidywork-api 前缀 HTTP 路由，提供工作区数据读写：
//   - /tidywork-api/todos[/:id]          （待办：智能视图/分类筛选、增、改、删）
//   - /tidywork-api/meetings[/:id]       （会议：按月筛选、增、删）
//   - /tidywork-api/notes[/:id]          （笔记：列表（可按 q/tag 过滤）/详情/增/改/删/版本回滚）
//   - /tidywork-api/attachments[/:file]  （笔记图片：base64 上传落盘 + 原样回读）
// v3.7：删除 /tidywork-api/data?kind=board 通道（工作看板功能下线）。
// v4.0：笔记升级为 Markdown 富文本——content 仍是纯文本，新增 format / tags / pinned / rev /
//       versions；preview 与字数改按「去 Markdown 后的纯文本」算；PUT 支持 rev 冲突检测（409）；
//       图片走 attachments 路由，正文只存 URL，notes.json 不被二进制撑大。
// 数据以 JSON 文件落在 DSH profile 数据目录（$DSH_HOME/profiles/<profile>/tidywork/），
// 跨容器重建与跨会话存活。首次无文件时写入示例数据。不触碰 DSH 任何原生功能。
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createArchiveTools, handleArchiveApi } from "./archive.js";
import { parseNoteContacts } from "./contacts.js";
import { createMinutesService } from "./minutes.js";
import { createNoteTools } from "./note-tools.js";
import { buildNotePdf, sanitizePdfBaseName } from "./note-pdf.js";
import { createFeishuService, validateFeishuConfig, maskFeishuConfig, classifyFeishuIntent, deriveFeishuStatus, summarizeSessionController, computeReminderJobs } from "./feishu.js";

/** Cordis 插件名（loader 诊断用）。 */
const name = "tidywork";
/**
 * 依赖宿主服务：
 *  - webServer 提供 HTTP 路由注册；
 *  - tools 提供 Agent 工具注册（会话中自然语言新增待办）；
 *  - workspaceRegistry 提供“独属于 TidyWork 的工作区”注册；
 *  - systemPrompt 提供会话系统提示注册（告诉每个会话"这里是 TidyWork 工作区"）；
 *  - llm 提供真实模型流式调用（会议纪要语义抽取，DeepSeek Flash / high 档位）。
 *    服务名与 dsh-acp、dsh-llm 源码一致：宿主把 `llm` 服务注入本上下文。
 *  - sessionController 提供会话生命周期（create/state/prompt/wait/rename）：
 *    M18 飞书问答要把消息转成一条真实 TidyWork 会话并取回结论，缺它则问答降级为明确报错。
 */
const inject = ["webServer", "tools", "workspaceRegistry", "systemPrompt", "llm", "sessionController"];

// M06：Vditor 并行可选编辑器的本地静态资源目录（随包分发，离线可用，不走公网 CDN）。
// 仅放行白名单扩展名与 dist/ 下清单内文件；路径出现 .. 一律拒绝。
const VENDOR_DIR = fileURLToPath(new URL("./vendor/vditor/", import.meta.url));
const VENDOR_MIME = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  gif: "image/gif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf"
};

/** 本地时间戳 YYYY-MM-DDTHH:mm:ss（不带时区，前端按本地解析，避免 UTC 偏移）。 */
function localStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

/** 本地日期 YYYY-MM-DD（用于新会话标题，对齐 localStamp 的本地时区口径）。 */
function dateKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/** 明天本地日期 YYYY-MM-DD（与 dateKey 同一本地时区口径；固定会议直达链路用）。 */
function tomorrowKey() {
  const d = new Date(Date.now() + 86400000);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/** 下一个自然周周五（周一起算）本地 YYYY-MM-DD；不补具体时刻。 */
function nextFridayKey() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const friday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 11);
  const p = (n) => String(n).padStart(2, "0");
  return friday.getFullYear() + "-" + p(friday.getMonth() + 1) + "-" + p(friday.getDate());
}

/**
 * 从插件自身安装路径推导 profile 目录（…/profiles/<profile>/node_modules/@tidywork/dsh-plugin/lib/index.js）。
 * Desktop 启动 Host 时不会设置 DSH_PROFILE，仅靠环境变量会误落到 web profile，
 * 因此优先用真实安装位置；匹配不到（如单文件调试）时返回 null。
 */
function profileDirFromModule() {
  const parts = fileURLToPath(import.meta.url).split(sep);
  const at = parts.lastIndexOf("profiles");
  if (at < 0 || at + 1 >= parts.length) return null;
  return parts.slice(0, at + 2).join(sep);
}

/**
 * 计算 profile 数据目录：<profile>/tidywork
 * 优先按插件安装位置推导；否则 $DSH_HOME/profiles/<DSH_PROFILE|web>。
 */
function dataRoot() {
  // 自动化测试显式隔离入口：即使插件位于真实 profiles/... 下，也绝不能写真实用户数据。
  if (process.env.TIDYWORK_DATA_DIR) return process.env.TIDYWORK_DATA_DIR;
  const derived = profileDirFromModule();
  if (derived) return join(derived, "tidywork");
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const profile = process.env.DSH_PROFILE || "web";
  return join(home, "profiles", profile, "tidywork");
}

/**
 * TidyWork 工作区根目录：表单草稿等临时文件放在这里。
 * DSH 的 workspace-write 文件沙箱只放行 workspace 根内的写操作，草稿放这里可避免写草稿被判定越权而每次弹审批。
 */
function workspaceDir() {
  return join(dataRoot(), "workspace");
}

/** 插件安装根目录：lib/index.js 的上一级；用于定位随包分发的本地组件。 */
function pluginRootDir() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

/** 引擎目录默认位置：优先随插件分发，其次源码根目录；生产可用环境变量覆盖。 */
function defaultEngineDir() {
  const candidates = [
    join(pluginRootDir(), "engine"),
    join(dirname(dirname(pluginRootDir())), "engine"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "run.py"))) return dir;
  }
  return candidates[0];
}

/** 邮箱引擎目录：Python 抽取引擎所在位置，可用环境变量 TIDYWORK_ENGINE_DIR 覆盖。 */
function engineDir() {
  return process.env.TIDYWORK_ENGINE_DIR || defaultEngineDir();
}

/** 文件候选是否可用：存在且非 0 字节（0 字节多为商店占位 stub，spawn 必 ENOENT）。 */
function usableFile(p) {
  try {
    return existsSync(p) && statSync(p).size > 0;
  } catch (_) { return false; }
}

/**
 * 解析可用的 Python 解释器候选列表（4.8.54 重构）：
 * 1. 环境变量 TIDYWORK_PYTHON 显式指定；
 * 2. 项目隔离虚拟环境 .venv（先按当前引擎目录推导，再按源码默认目录推导；确定性本机解释器）；
 * 3. 常见本机安装目录（C:\\Python3xx、LOCALAPPDATA\\Programs\\Python\\Python3xx）；
 * 4. 宿主/沙箱运行时内已落盘的 Python（仅作候选：该目录是可被重挂/清理的运行时缓存，
 *    其绝对路径不作为硬编码首选）；
 * 5. PATH 上的 python / python3 / py（交给 shell 在 spawn 时解析）。
 */
function pythonCandidates() {
  const list = [];
  const push = (p) => { if (p && !list.includes(p)) list.push(p); };
  const env = process.env.TIDYWORK_PYTHON;
  if (env && usableFile(env)) push(env);
  const venvCandidates = [];
  for (const root of [dirname(engineDir()), dirname(defaultEngineDir())]) {
    venvCandidates.push(join(root, ".venv", "Scripts", "python.exe"));
    venvCandidates.push(join(root, ".venv", "bin", "python"));
  }
  for (const exe of venvCandidates) {
    if (usableFile(exe)) push(exe);
  }
  const localAppData = process.env.LOCALAPPDATA || "";
  for (const v of ["313", "312", "311", "310"]) {
    const systemExes = [join("C:\\", "Python" + v, "python.exe")];
    if (localAppData) systemExes.push(join(localAppData, "Programs", "Python", "Python" + v, "python.exe"));
    for (const exe of systemExes) if (usableFile(exe)) push(exe);
  }
  const bases = join(homedir(), "AppData", "Roaming", "LarkShell", "sandbox_runtime", "bases");
  try {
    if (existsSync(bases)) {
      for (const sub of readdirSync(bases)) {
        const exe = join(bases, sub, "python", "python.exe");
        if (usableFile(exe)) push(exe);
      }
    }
  } catch (_) { /* 探测错误忽略，交由后续 PATH 候选 */ }
  push("python");
  push("python3");
  push("py");
  return list;
}

/** 首个 Python 候选（保留既有同步调用签名；可启动性判定见 resolveWorkingPython）。 */
function resolvePython() {
  return pythonCandidates()[0] || "python";
}

/** 缓存首个可实际启动（--version）的解释器；探测失败则回退候选顺序，不在此抛错。 */
let cachedWorkingPython = null;
async function resolveWorkingPython() {
  if (cachedWorkingPython) return cachedWorkingPython;
  for (const python of pythonCandidates()) {
    try {
      await execFileAsync(python, ["--version"], { timeout: 5000, windowsHide: true });
      cachedWorkingPython = python;
      return python;
    } catch (_) { /* 该候选无法启动，尝试下一个 */ }
  }
  return pythonCandidates()[0] || "python";
}

/**
 * 会议纪要引擎专用 Python 解析器（不影响邮箱/腾讯会议/归档引擎的既有选择）：
 * 1. 环境变量 TIDYWORK_MINUTES_PYTHON 显式指定；
 * 2. 主项目隔离虚拟环境 .venv（Windows: Scripts/python.exe；POSIX: bin/python）；
 * 3. 回退既有 resolvePython()（TIDYWORK_PYTHON / .venv / 沙箱 Python / PATH python）。
 */
function resolveMinutesPython() {
  const env = process.env.TIDYWORK_MINUTES_PYTHON;
  if (env && existsSync(env)) return env;
  const projectRoot = dirname(engineDir());
  const venvCandidates = [
    join(projectRoot, ".venv", "Scripts", "python.exe"),
    join(projectRoot, ".venv", "bin", "python"),
  ];
  for (const exe of venvCandidates) {
    if (existsSync(exe)) return exe;
  }
  return resolvePython();
}

const execFileAsync = promisify(execFile);

/**
 * 用候选 Python 列表跑脚本；仅在「可执行文件缺失/无法启动」(ENOENT) 时回退下一候选。
 * 子进程一旦启动，非零退出、超时、脚本报错都不重试——避免重复副作用（如重复建会、重复发信）。
 */
async function runPythonScript(scriptArgs, options, label) {
  const candidates = pythonCandidates();
  const tried = [];
  let lastError = null;
  for (const python of candidates) {
    tried.push(python);
    try {
      const { stdout } = await execFileAsync(python, scriptArgs, {
        cwd: options.cwd,
        timeout: options.timeout,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      });
      return { ok: true, text: String(stdout || "").trim(), python };
    } catch (error) {
      lastError = error;
      if (!(error && error.code === "ENOENT")) break;
    }
  }
  const detail = lastError
    ? String(lastError && lastError.stdout ? lastError.stdout : "").trim() ||
      String(lastError && lastError.stderr ? lastError.stderr : "").trim() ||
      String(lastError && lastError.message ? lastError.message : lastError)
    : "无可用解释器";
  return { ok: false, text: label + "执行失败：" + detail + "；已尝试：" + tried.join("、"), python: tried[tried.length - 1] };
}

/**
 * 跑一次邮箱引擎子命令（engine/run.py），返回 { ok, text }。
 * 引擎是「脑子」：只做确定性抽取，输出纯文本/Markdown；本函数不解析、不加工。
 * 子命令即 todo-scan / todo-list / todo-accept / todo-decline / todo-done / todo-add。
 */
async function runEngine(args, options = {}) {
  const dir = engineDir();
  const r = await runPythonScript([join(dir, "run.py"), ...args], {
    cwd: dir,
    timeout: Number(options.timeout) > 0 ? Number(options.timeout) : 180000
  }, "邮箱引擎");
  return r.ok ? { ok: true, text: r.text } : { ok: false, text: r.text };
}

/** 腾讯会议工具目录：优先随包分发的插件本地组件，其次引擎同级目录，最后源码态兜底。 */
function tencentMeetingDir() {
  if (process.env.TIDYWORK_TENCENT_DIR && existsSync(join(process.env.TIDYWORK_TENCENT_DIR, "tencent_meeting.py"))) {
    return process.env.TIDYWORK_TENCENT_DIR;
  }
  const candidates = [
    join(pluginRootDir(), "tencent-meeting"),
    join(dirname(engineDir()), "tencent-meeting"),
    join(dirname(defaultEngineDir()), "tencent-meeting"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "tencent_meeting.py"))) return dir;
  }
  // 未找到脚本时仍回退首选候选，由路由/health 给出可见错误，不在此静默落到别处。
  return candidates[0];
}

/** 腾讯组件是否随包就位（脚本与本地客户端模块存在）。 */
function tencentComponentReady() {
  const dir = tencentMeetingDir();
  return existsSync(join(dir, "tencent_meeting.py")) && existsSync(join(dir, "mcp_client.py"));
}

/** 跑一次腾讯会议工具子命令（tencent_meeting.py），返回 { ok, text }。 */
async function runTencentMeeting(args) {
  const dir = tencentMeetingDir();
  return runPythonScript([join(dir, "tencent_meeting.py"), ...args], {
    cwd: dir,
    timeout: 60000
  }, "腾讯会议工具");
}

/** 通用 render：把引擎返回的文本原样展示给用户（清单是 Markdown 表格，直接展示不加工）。 */
function renderEngineText(args, value) {
  const text = value && value.text ? value.text : "（邮箱引擎无输出）";
  return [{ type: "text", text }];
}

/** 邮箱引擎状态文件 todo.json：位于引擎目录的上一级（项目根目录）。 */
function engineTodoPath() {
  return join(dirname(engineDir()), "todo.json");
}

/** 把逗号/顿号/空白分隔的字符串或数组归一成去空去重的字符串数组。 */
function splitList(v) {
  const list = Array.isArray(v) ? v : String(v == null ? "" : v).split(/[,，、\s]+/);
  return list.map((x) => String(x).trim()).filter(Boolean);
}

/** 会议室/线上会议号：保留条目内空格，去空去重并限制数量和长度。 */
function meetingItemList(v) {
  const list = Array.isArray(v) ? v : String(v == null ? "" : v).split(/[\n,，、]+/);
  return Array.from(new Set(list.map((x) => String(x == null ? "" : x).trim()).filter(Boolean))).slice(0, 50).map((x) => x.slice(0, 100));
}

/** 通知邮箱：接受纯邮箱或“姓名 <邮箱>”，保留非法项供前端/后端校验。 */
function notificationEmailEntries(value) {
  const entries = meetingItemList(value);
  const seen = new Set();
  const emails = [];
  const invalid = [];
  for (const entry of entries) {
    const match = entry.match(/[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    const email = match ? match[0] : "";
    if (!email) { invalid.push(entry); continue; }
    const key = email.toLowerCase();
    if (!seen.has(key)) { seen.add(key); emails.push(email); }
  }
  return { entries, emails, invalid };
}

const MEETING_INVITE_TEMPLATE_TITLE = "邮件模板－会议邀请";
const MEETING_INVITE_TEMPLATE_TYPE = "meeting_invite";
const DEFAULT_MEETING_INVITE_TEMPLATE = [
  "{{recipient_name}}，您好！",
  "",
  "现计划于{{short_date}}（{{weekday_short}}）{{day_period}}开展{{meeting_title}}，请各位领导、同事拨冗参加。会议信息如下：",
  "",
  "一、会议主题",
  "{{meeting_title}}",
  "",
  "二、会议时间",
  "{{full_date}}（{{weekday_full}}），{{start_time}}-{{end_time}}。",
  "",
  "三、会议地点",
  "{{meeting_location}}",
  "{{meeting_code_line}}",
  "{{join_url_line}}"
].join("\n");

/** 幂等初始化一篇会议邀请模板；同标题用户笔记或已有正文一律不覆盖。 */
async function initMeetingInviteTemplateNote() {
  const file = join(dataRoot(), "notes.json");
  const store = await readStore(file, "notes");
  store.items = store.items || [];
  const exact = (n) => n.title === MEETING_INVITE_TEMPLATE_TITLE && Array.isArray(n.tags) && n.tags.includes("邮件模板") && n.email_template === true && n.email_template_type === MEETING_INVITE_TEMPLATE_TYPE;
  if (store.items.some(exact)) return { created: false, preserved: true };
  if (store.items.some((n) => n.title === MEETING_INVITE_TEMPLATE_TITLE)) return { created: false, collision: true };
  const stamp = new Date().toISOString();
  store.items.push({
    id: rid("n"), title: MEETING_INVITE_TEMPLATE_TITLE, content: DEFAULT_MEETING_INVITE_TEMPLATE,
    tags: ["邮件模板"], email_template: true, email_template_type: MEETING_INVITE_TEMPLATE_TYPE,
    pinned: false, preview: DEFAULT_MEETING_INVITE_TEMPLATE.slice(0, 120), rev: 1,
    createdAt: stamp, updatedAt: stamp, versions: []
  });
  await saveStore(file, store);
  return { created: true };
}

/** 运行时只读当前顶层正文；不读 versions，不用硬编码正文回退。
 *  委托可扩展邮件模板注册表（note-tools.js）定位 meeting_invite 笔记；既有创会通知发送链沿用此读取入口。 */
async function readMeetingInviteTemplate() {
  if (!noteTools) {
    const error = new Error("邮件模板服务未就绪。");
    error.code = "EMAIL_TEMPLATE_MISSING";
    throw error;
  }
  const { note } = await noteTools.readEmailTemplateNote(MEETING_INVITE_TEMPLATE_TYPE);
  return note;
}

/** 以主表单最终保存数据填充截图结构的模板占位符。 */
function renderMeetingInviteTemplate(templateBody, item) {
  const date = String(item.date || "");
  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(year, (month || 1) - 1, day || 1, 12, 0, 0);
  const weekdaysFull = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  const hour = Number(String(item.time || "09:00").split(":")[0]);
  const period = hour < 12 ? "上午" : hour < 14 ? "中午" : hour < 18 ? "下午" : "晚上";
  const firstTo = meetingItemList(item.invitees)[0] || "";
  const recipient = firstTo.includes("<") ? firstTo.split("<")[0].trim() : "各位领导、同事";
  const code = String(item.meeting_code || "");
  const location = String(item.location || meetingItemList(item.meeting_rooms).concat(meetingItemList(item.online_meeting_ids)).join("、") || "待定");
  const values = {
    recipient_name: recipient,
    short_date: `${month}.${day}`,
    weekday_short: weekdaysFull[parsed.getDay()].replace("星期", "周"),
    weekday_full: weekdaysFull[parsed.getDay()],
    day_period: period,
    meeting_title: String(item.title || "会议"),
    full_date: `${year}年${month}月${day}日`,
    start_time: String(item.time || "09:00"),
    end_time: String(item.meeting_end || String(item.duration || "").split(" - ")[1] || ""),
    meeting_location: location,
    meeting_code_line: code && !location.includes(code) ? "腾讯会议号：" + code : "",
    join_url_line: item.join_url ? "加入链接：" + item.join_url : ""
  };
  let body = String(templateBody);
  for (const [key, value] of Object.entries(values)) body = body.replaceAll(`{{${key}}}`, value);
  const unresolved = body.match(/\{\{\s*[^{}]+\s*\}\}/);
  if (unresolved) {
    const error = new Error("会议邀请模板包含未知占位符：" + unresolved[0] + "，未发送通知。");
    error.code = "EMAIL_TEMPLATE_PLACEHOLDER";
    throw error;
  }
  return { subject: "【会议通知】" + item.title, body: body.replace(/\n{3,}/g, "\n\n").trim() };
}

/** 后端发送通知；测试模式仅落隔离 JSON，绝不连接 SMTP。 */
async function sendMeetingNotification(item, to, cc) {
  const template = await readMeetingInviteTemplate();
  const content = renderMeetingInviteTemplate(template.content, item);
  if (process.env.TIDYWORK_SMTP_MOCK === "1") {
    const dir = process.env.TIDYWORK_SMTP_MOCK_DIR || join(dataRoot(), "smtp-mock");
    await mkdir(dir, { recursive: true });
    const record = { meeting_id: item.id, template_note_id: template.id, template_title: template.title, to, cc, subject: content.subject, body: content.body };
    await writeFile(join(dir, item.id + ".json"), JSON.stringify(record, null, 2), "utf8");
    return { ok: true, mock: true };
  }
  const args = ["send", "--to", to.join(","), "--subject", content.subject, "--body", content.body];
  if (cc.length) args.push("--cc", cc.join(","));
  const result = await runEngine(args);
  return { ok: !!(result && result.ok), error: result && result.ok ? "" : String(result && result.text || "通知发送失败") };
}

const MEETING_INFO_FIELDS = ["title", "date", "time", "meeting_end", "duration", "location", "meeting_rooms", "online_meeting_ids", "participants", "meeting_kind", "tencent_meeting_id", "join_url", "meeting_code", "notify", "invitees", "cc", "origin"];

/** 已开始/结束的会议禁止修改业务信息；attend/rsvp_status 等参会反馈仍允许。 */
function meetingEditExpired(meeting, reqBody) {
  if (!MEETING_INFO_FIELDS.some((key) => key in reqBody)) return false;
  const start = new Date(String(meeting.date || "") + "T" + (meeting.time || "09:00") + ":00").getTime();
  return Number.isFinite(start) && start <= Date.now();
}

/** 腾讯建会必须先在主表单确认有效日期和起止时间。 */
function meetingTimeValid(date, time, end) {
  const match = String(date || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const parsed = new Date(y, m - 1, d);
  if (parsed.getFullYear() !== y || parsed.getMonth() !== m - 1 || parsed.getDate() !== d) return false;
  const pattern = /^([01]\d|2[0-3]):[0-5]\d$/;
  return pattern.test(String(time || "")) && pattern.test(String(end || "")) && String(end) > String(time);
}

/** 会议参加状态：复刻引擎 _attend_status 三值口径（declined 的会在前面被过滤掉）。 */
function attendStatus(item) {
  const role = String(item.meeting_role || "");
  if (role.startsWith("我发起") || role === "手动添加") return "确认参加（本人发起）";
  if (item.needs_decision && String(item.status || "pending") === "pending") return "待确认";
  if (item.status === "accepted") return "已确认参加";
  return "确认参加";
}

/** 待反馈截止：deadline 是 YYYY-MM-DD，缺省映射为 none。 */
function feedbackDue(item) {
  const d = String(item.deadline || "").trim();
  return d ? d : "none";
}

/** 会议时长：起止都有 "HH:mm" 时拼 "HH:mm - HH:mm"，否则回退默认。 */
function meetingDuration(item) {
  const s = String(item.meeting_start || "");
  const e = String(item.meeting_end || "");
  if (s.slice(11, 16) && e.slice(11, 16)) return s.slice(11, 16) + " - " + e.slice(11, 16);
  return "";
}

/** todo.json 里的一条「待反馈」→ todos.json 条目（kind=feedback，不带 id，由调用方补）。 */
function mapFeedback(item) {
  return {
    title: String(item.title || item.summary || "待反馈"),
    kind: "feedback",
    category: "工作",
    priority: String(item.urgency) === "high" ? "urgent" : "normal",
    due: feedbackDue(item),
    done: String(item.status) === "done",
    mail_key: String(item.key || ""),
    short_id: String(item.short_id || ""),
    feedback_to: Array.isArray(item.feedback_to) ? item.feedback_to : [],
    feedback_names: Array.isArray(item.feedback_names) ? item.feedback_names : [],
    deadline_time: String(item.deadline_time || ""),
    deadline_text: String(item.deadline_text || ""),
    deadline_limiter: String(item.deadline_limiter || ""),
    source: item.source || null,
    origin: "mail"
  };
}

/** todo.json 里的一条「一般待办」→ todos.json 条目（kind=todo，不带 id，由调用方补）。 */
function mapTodo(item) {
  return {
    title: String(item.title || item.summary || "待办"),
    kind: "todo",
    category: "工作",
    priority: String(item.urgency) === "high" ? "urgent" : "normal",
    due: feedbackDue(item),
    deadline_time: String(item.deadline_time || ""),
    deadline_text: String(item.deadline_text || ""),
    deadline_limiter: String(item.deadline_limiter || ""),
    done: String(item.status) === "done",
    mail_key: String(item.key || ""),
    short_id: String(item.short_id || ""),
    source: item.source || null,
    origin: "mail"
  };
}

/** 复刻 engine/qqmail_agenda.py::_normalize_location 的地点归一化，保持看板与引擎清单口径一致。 */
function normalizeLocation(loc) {
  if (!loc) return "";
  const s = String(loc);
  const low = s.toLowerCase();
  if (s.includes("腾讯会议") || low.includes("meeting.tencent") || low.includes("tencentmeeting") || low.includes("voovmeeting")) {
    const m = s.match(/(\d{9,12})/);
    const num = m ? m[1] : "128282037307";
    return "腾讯会议 " + num;
  }
  const known = [
    ["闹市口", "闹市口/总部 807"],
    ["总部", "闹市口/总部 807"],
    ["东环", "东环 707"],
    ["ploymeet", "Ploymeet 2233"]
  ];
  for (const [kw, name] of known) {
    if (low.includes(kw)) return name;
  }
  return "外部会议";
}

/** todo.json 里的一条「会议」→ meetings.json 条目（不带 id，由调用方补）。 */
function mapMeeting(item) {
  const start = String(item.meeting_start || "");
  const rsvp = attendStatus(item);
  const location = normalizeLocation(item.location) || "-";
  const online = /腾讯会议|meeting\.tencent|voovmeeting/i.test(location);
  return {
    date: start.slice(0, 10),
    time: start.slice(11, 16) || "09:00",
    title: String(item.title || "会议"),
    duration: meetingDuration(item) || "09:00 - 10:00",
    meeting_end: String(item.meeting_end || "").slice(11, 16) || "",
    location,
    meeting_rooms: online ? [] : [location],
    online_meeting_ids: online ? [location] : [],
    participants: (Array.isArray(item.attendees) ? item.attendees.length : 0) || 1,
    rsvp_status: rsvp,
    meeting_role: String(item.meeting_role || ""),
    source: item.source || null,
    mail_key: String(item.key || ""),
    short_id: String(item.short_id || ""),
    attend: rsvp !== "待确认",
    origin: "mail",
    meeting_kind: "note",
    invitees: splitList(item.attendees),
    // 分类元数据透传：描述/议程/原始邮件正文，缺省为空串（纪要分类按 主题 > 描述/议程 > 文字稿 取值）。
    description: String(item.description || item.excerpt || ""),
    agenda: String(item.agenda || item.agenda_text || ""),
    raw: String(item.raw_text || item.body_text || item.preview || "")
  };
}

/** 邮件再次同步时尊重人工编辑；旧数据里补充的会议室/会议号也做并集保护。 */
function applyMailMeetingEntry(existing, entry) {
  const overrides = new Set(Array.isArray(existing.manual_overrides) ? existing.manual_overrides : []);
  const oldRooms = meetingItemList(existing.meeting_rooms);
  const oldOnline = meetingItemList(existing.online_meeting_ids);
  const oldInvitees = splitList(existing.invitees);
  const oldKind = existing.meeting_kind;
  for (const [key, value] of Object.entries(entry)) {
    if (!overrides.has(key)) existing[key] = value;
  }
  if (!overrides.has("meeting_rooms")) existing.meeting_rooms = meetingItemList([...meetingItemList(entry.meeting_rooms), ...oldRooms]);
  if (!overrides.has("online_meeting_ids")) existing.online_meeting_ids = meetingItemList([...meetingItemList(entry.online_meeting_ids), ...oldOnline]);
  if (!overrides.has("invitees")) existing.invitees = splitList([...splitList(entry.invitees), ...oldInvitees]);
  if (!overrides.has("location") && (oldRooms.length || oldOnline.length)) {
    existing.location = meetingItemList(existing.meeting_rooms).concat(meetingItemList(existing.online_meeting_ids)).join("、") || entry.location;
  }
  if (!overrides.has("meeting_kind") && oldKind === "tencent") existing.meeting_kind = "tencent";
  existing.id = existing.id || rid("m");
}

/**
 *  - 「待反馈」→ todos.json（kind=feedback），done 状态随引擎映射；
 *  - 「一般待办」→ todos.json（kind=todo），done 状态随引擎映射；
 *  - 「会议」→ meetings.json（带 rsvp_status / source），declined 不进看板。
 * 以 mail_key 做 upsert；看板里旧的邮箱条目若不在本次投影集合里则移除，保证与引擎一致。
 */
async function syncMailToBoard(options = {}) {
  const preserveHistory = options && options.preserveHistory === true;
  let state = null;
  try {
    state = JSON.parse(await readFile(engineTodoPath(), "utf8"));
  } catch (error) {
    return; // 引擎还没跑过 / 文件不存在，跳过
  }
  const items = Array.isArray(state.items) ? state.items : [];
  const fbKeys = new Set(items.filter((it) => it.tag === "待反馈" || it.tag === "一般待办").map((it) => it.key));
  const mtKeys = new Set(items.filter((it) => it.tag === "会议" && String(it.status) !== "declined").map((it) => it.key));

  // 待办（一般待办 + 待反馈）→ todos.json
  await withQueue("todos", async () => {
    const file = join(dataRoot(), "todos.json");
    const store = await readStore(file, "todos");
    if (!preserveHistory) {
      store.items = (store.items || []).filter((it) => !it.mail_key || fbKeys.has(it.mail_key));
    }
    for (const item of items) {
      let entry = null;
      if (item.tag === "待反馈") entry = mapFeedback(item);
      else if (item.tag === "一般待办") entry = mapTodo(item);
      else continue;
      const existing = store.items.find((it) => it.mail_key === item.key);
      if (existing) {
        Object.assign(existing, entry);
        existing.id = existing.id || rid("t");
      } else {
        store.items.push(Object.assign({ id: rid("t") }, entry));
      }
    }
    await saveStore(file, store);
  });

  // 会议 → meetings.json
  await withQueue("meetings", async () => {
    const file = join(dataRoot(), "meetings.json");
    const store = await readStore(file, "meetings");
    if (!preserveHistory) {
      store.items = (store.items || []).filter((it) => !it.mail_key || mtKeys.has(it.mail_key));
    }
    for (const item of items) {
      if (item.tag !== "会议" || String(item.status) === "declined") continue;
      const entry = mapMeeting(item);
      const existing = store.items.find((it) => it.mail_key === item.key);
      if (existing) {
        applyMailMeetingEntry(existing, entry);
      } else {
        store.items.push(Object.assign({ id: rid("m") }, entry));
      }
    }
    await saveStore(file, store);
  });
}

/** 短 id：前缀 + 8 位随机 hex。 */
function rid(prefix) {
  return prefix + randomBytes(4).toString("hex");
}

/**
 * 本实例接口地址的发现文件。
 *
 * 为什么需要它：插件是「跟着哪个 DSH 实例跑，接口就在哪个实例上」——
 *   · 桌面端（DeepSeek Harness App）：宿主 webServer 绑的是 127.0.0.1 上的随机端口；
 *   · 容器部署（tidywork-assistant）：容器内固定 3080。
 * 以前系统提示把地址写死成 `:3080`，桌面端的 Agent 用 bash 发请求时就会打到本机 3080 上的
 * 另一个实例（容器），数据写进那边的 profile，桌面端面板自然读不到。
 * 现在由插件把 ctx.webServer.getOrigin() 写成 api-endpoint.txt + 一个 tw 小脚本，Agent 先读地址再写。
 */
const ENDPOINT_NAME = "api-endpoint.txt";
const CLI_NAME = "tw";

/** Agent 用的小封装：读 api-endpoint.txt，再 curl 同一实例的 /tidywork-api。 */
const API_CLI = `#!/bin/sh
# TidyWork 工作区接口（插件生成，勿手改）：sh tw <METHOD> <PATH> [JSON_BODY]
# 例：sh tw GET /meetings
#     sh tw POST /meetings '{"title":"周会","date":"2026-11-20","time":"14:00"}'
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BASE=$(cat "$DIR/${ENDPOINT_NAME}" 2>/dev/null)
if [ -z "$BASE" ]; then
  echo '{"ok":false,"error":"api-endpoint.txt 还没生成（宿主端口未就绪），请稍后重试"}'
  exit 1
fi
METHOD=$1
RES=$2
BODY=$3
if [ -n "$BODY" ]; then
  curl -s -X "$METHOD" "$BASE/tidywork-api$RES" -H 'content-type: application/json' -d "$BODY"
else
  curl -s -X "$METHOD" "$BASE/tidywork-api$RES"
fi
`;

/** 已发布过的地址（避免每个请求都重写文件）。 */
let publishedOrigin = "";

/** 读取本实例 webServer 的原始地址；端口尚未绑定 / 无 URL 形式时返回空串。 */
function readOrigin(server) {
  try {
    const origin = String(server.getOrigin() || "");
    return origin ? origin.replace(/\/+$/, "") : "";
  } catch (error) {
    return "";
  }
}

/** 把接口地址与 tw 脚本落到数据目录；成功返回 true。 */
async function publishEndpoint(server) {
  const origin = readOrigin(server);
  if (!origin) return false;
  if (origin === publishedOrigin) return true;
  const dir = dataRoot();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ENDPOINT_NAME), origin + "\n", "utf8");
  const cli = join(dir, CLI_NAME);
  try {
    await writeFile(cli, API_CLI, { encoding: "utf8", mode: 0o755 });
  } catch (error) {
    await writeFile(cli, API_CLI, "utf8");
  }
  publishedOrigin = origin;
  return true;
}

/** 首次无文件时的默认数据：空白起步，不写入任何示例条目。 */
const SEEDS = {
  todos: { version: 1, items: [] },
  meetings: { version: 1, items: [] },
  notes: { version: 1, items: [] }
};

/** 读取请求体（JSON）；默认 1MB 上限，图片附件路由传更大的 limit。 */
function readBody(req, limit) {
  const max = limit || 1024 * 1024;
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

/**
 * 读取数据文件；缺失时写入种子数据（seedsKey 提供）并返回。
 */
async function readStoreFile(file, seedsKey) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && seedsKey) {
      const data = JSON.parse(JSON.stringify(SEEDS[seedsKey]));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(data, null, 2), "utf8");
      return data;
    }
    throw error;
  }
}

/** 统一日志：一条请求一行，错误带堆栈。全部走 stdout，docker logs 可见。 */
function logInfo(msg) {
  console.log("[tidywork] INFO  " + msg);
}
function logError(msg) {
  console.error("[tidywork] ERROR " + msg);
}

/** 500 统一出口：先记错误（带请求上下文与堆栈），再回包（不把堆栈吐给前端）。 */
function serverError(res, error) {
  const ctx = res && res._twReq ? res._twReq : "";
  logError((ctx ? ctx + " " : "") + (error && error.stack ? error.stack : String(error)));
  const msg = error && error.message ? error.message : String(error);
  sendJson(res, 500, { ok: false, error: "服务器内部错误：" + msg });
}

/** 写队列：同一资源的写请求串行执行，避免读-改-写竞态互相覆盖。 */
const writeQueues = new Map();
function withQueue(key, fn) {
  const prev = writeQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  writeQueues.set(key, next.then(() => {}, () => {}));
  return next;
}

/** 原子落盘：先写临时文件再 rename，进程中途退出也不会留下半个 JSON。 */
async function saveStoreFile(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await rename(tmp, file);
  } catch (error) {
    try { await unlink(tmp); } catch (e) {}
    throw error;
  }
}

// ===== 笔记正文拆文件：notes.json 只存索引，正文与版本落 notes/<id>.json =====
// 3.42 口径：索引项只留元数据 + contentHash；正文按 id 单独落盘，避免整库读写被长文拖慢。
// 对上层保持透明：readStore/saveStore 识别 notes.json 后自动走这里，调用点不需要改。
const NOTES_STORE_SCHEMA = 2;
const noteBodyCache = new Map();

function isNotesStoreFile(file) {
  return basename(String(file)) === "notes.json";
}
function notesDirPath() {
  return join(dataRoot(), "notes");
}
function noteBodyPath(id) {
  return join(notesDirPath(), String(id) + ".json");
}
/** 正文指纹：正文 + 版本一起算，任一变化即触发正文落盘。 */
function noteBodyHash(note) {
  return createHash("sha256")
    .update(JSON.stringify({ c: note.content == null ? "" : String(note.content), v: Array.isArray(note.versions) ? note.versions : [] }))
    .digest("hex")
    .slice(0, 16);
}
/** 指纹挂在不可枚举属性上：不影响导出 checksum 与既有返回结构。 */
function attachNoteBodyHash(note, hash) {
  Object.defineProperty(note, "__bodyHash", { value: hash, enumerable: false, configurable: true, writable: true });
  return note;
}
async function readNoteBodyFile(id) {
  try {
    return JSON.parse(await readFile(noteBodyPath(id), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function writeNoteBodyFile(note) {
  const file = noteBodyPath(note.id);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({
    id: note.id,
    content: note.content == null ? "" : String(note.content),
    versions: Array.isArray(note.versions) ? note.versions : []
  }, null, 2), "utf8");
}
/** 读索引 + 按需回灌正文；老格式（索引里带 content）就地迁移成本地文件。 */
async function readNotesStore(file, seedsKey) {
  const store = await readStoreFile(file, seedsKey);
  const items = Array.isArray(store.items) ? store.items : [];
  const out = [];
  let migrated = false;
  for (const item of items) {
    if (!item || typeof item !== "object") { out.push(item); continue; }
    const id = String(item.id || "");
    let body = null;
    if (id) {
      const cached = noteBodyCache.get(id);
      if (cached && item.contentHash && cached.hash === item.contentHash) {
        body = cached;
      } else {
        const raw = await readNoteBodyFile(id);
        if (raw) {
          body = { hash: noteBodyHash(raw), content: raw.content, versions: raw.versions };
          noteBodyCache.set(id, body);
        }
      }
    }
    const note = Object.assign({}, item);
    if (body) {
      note.content = body.content == null ? "" : body.content;
      if (Array.isArray(body.versions)) note.versions = body.versions;
    } else if ("content" in note) {
      if (id) await writeNoteBodyFile(note);
      migrated = true;
    }
    if ("content" in item || "versions" in item) migrated = true;
    out.push(attachNoteBodyHash(note, noteBodyHash(note)));
  }
  store.items = out;
  if (migrated) await saveNotesStore(file, store);
  return store;
}
/** 写正文（仅变化的）+ 重写索引；顺带清掉已删除笔记的正文文件。 */
async function saveNotesStore(file, store) {
  const items = Array.isArray(store.items) ? store.items : [];
  const keep = new Set();
  const index = [];
  for (const note of items) {
    if (!note || typeof note !== "object") continue;
    const id = String(note.id || "");
    if (!id) continue;
    keep.add(id);
    const hash = noteBodyHash(note);
    if (note.__bodyHash !== hash) {
      await writeNoteBodyFile(note);
      noteBodyCache.set(id, { hash, content: note.content == null ? "" : String(note.content), versions: Array.isArray(note.versions) ? note.versions : [] });
      attachNoteBodyHash(note, hash);
    }
    const entry = Object.assign({}, note);
    delete entry.content;
    delete entry.versions;
    entry.contentHash = hash;
    index.push(entry);
  }
  await saveStoreFile(file, Object.assign({}, store, { schema: NOTES_STORE_SCHEMA, items: index }));
  try {
    const dir = notesDirPath();
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -5);
        if (!keep.has(id)) {
          noteBodyCache.delete(id);
          await unlink(join(dir, name)).catch(() => {});
        }
      }
    }
  } catch (e) {}
}

async function readStore(file, seedsKey) {
  if (isNotesStoreFile(file)) return readNotesStore(file, seedsKey);
  return readStoreFile(file, seedsKey);
}

async function saveStore(file, data) {
  if (isNotesStoreFile(file)) return saveNotesStore(file, data);
  return saveStoreFile(file, data);
}

function escStr(v, max) {
  return String(v == null ? "" : v).slice(0, max == null ? 40 : max);
}

/** 单篇笔记正文上限（Markdown 源码）、版本快照保留数、单张图片上限。 */
const NOTE_MAX = 200 * 1024;
const NOTE_VERSIONS = 20;
const ATTACH_MAX = 6 * 1024 * 1024;

// ===== M07：三类统一回收站（todo / meeting / note） =====
// 7 天 TTL；全局 500 条上限；软删除在现有 DELETE 处理器内仅由显式 recycle=1 触发，
// 同事务先快照再移除；不先 POST 快照再 DELETE，避免孤儿。恢复走既有内部原语，原 id/版本/来源回灌，
// 碰撞不覆盖；邮件来源回滚看板 + 引擎 todo.json 双库与 declined_keys，只回滚本次删除造成的防复活变化。
const TRASH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TRASH_MAX = 500;
const TRASH_BOARD_FILES = { todo: "todos.json", meeting: "meetings.json", note: "notes.json" };
const TRASH_SEEDS = { todo: "todos", meeting: "meetings", note: "notes" };

function trashFile() {
  return join(dataRoot(), "trash.json");
}

/** 读回收站；缺失返回空结构但不落盘（空回收站懒初始化，GET 不创建/改写业务文件）。 */
async function readTrashStore() {
  try {
    return JSON.parse(await readFile(trashFile(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, items: [] };
    throw error;
  }
}

async function saveTrashStore(store) {
  await saveStore(trashFile(), store);
}

/** 读引擎 todo.json（看板 + 引擎双库的引擎侧）；缺失返回空结构，不写示例。 */
async function readEngineState() {
  try {
    return JSON.parse(await readFile(engineTodoPath(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, updated_at: "", items: [], declined_keys: [] };
    throw error;
  }
}

async function saveEngineState(state) {
  await saveStore(engineTodoPath(), state);
}

function cloneDeep(v) {
  return JSON.parse(JSON.stringify(v));
}

/** 回收站活跃条目：未恢复且未过期。 */
function trashActive(entry, now) {
  return !entry.restored && Date.parse(entry.expireAt) > now;
}

/** 软删除：同事务快照 → 移出看板（邮件来源同步移出引擎清单防扫描复活）→ 入回收站。失败补偿回滚。 */
async function recycleItem(type, id) {
  const file = join(dataRoot(), TRASH_BOARD_FILES[type]);
  const store = await readStore(file, TRASH_SEEDS[type]);
  const items = store.items || [];
  const idx = items.findIndex((x) => x.id === id);
  if (idx < 0) {
    const error = new Error("资源不存在");
    error.code = "NOT_FOUND";
    throw error;
  }
  const snapshot = cloneDeep(items[idx]);
  const mailKey = String(snapshot.mail_key || "");
  const source = snapshot.origin || (mailKey ? "mail" : "manual");

  // 引擎双库快照（仅邮件来源）：记录引擎条目与删除前是否已在 declined_keys。
  let engineState = null;
  let engineRemoved = false;
  const engineSnap = { item: null, inDeclined: false };
  if (source === "mail" && mailKey) {
    engineState = await readEngineState();
    const eidx = (engineState.items || []).findIndex((x) => x.key === mailKey);
    if (eidx >= 0) engineSnap.item = cloneDeep(engineState.items[eidx]);
    engineSnap.inDeclined = Array.isArray(engineState.declined_keys) && engineState.declined_keys.includes(mailKey);
  }

  const now = Date.now();
  const entry = {
    trashId: rid("tr"),
    type,
    origId: id,
    snapshot,
    source,
    mail_key: mailKey,
    deletedAt: new Date(now).toISOString(),
    expireAt: new Date(now + TRASH_TTL_MS).toISOString(),
    restored: false,
    engine: engineSnap
  };

  const removed = items.splice(idx, 1)[0];
  if (engineState) {
    const eidx = (engineState.items || []).findIndex((x) => x.key === mailKey);
    if (eidx >= 0) {
      engineState.items.splice(eidx, 1);
      engineRemoved = true;
    }
  }

  const trash = await readTrashStore();
  trash.items = trash.items || [];
  const active = trash.items.filter((x) => trashActive(x, now));
  active.push(entry);
  active.sort((a, b) => String(a.deletedAt).localeCompare(String(b.deletedAt)));
  // 超上限：按删除时间最旧先出列（永久清除，不提供手工入口），保留最新 TRASH_MAX 条。
  if (active.length > TRASH_MAX) active.splice(0, active.length - TRASH_MAX);
  trash.items = active;

  try {
    await saveStore(file, store);
    if (engineState) await saveEngineState(engineState);
    await saveTrashStore(trash);
  } catch (err) {
    // 补偿：把刚移除的看板条目放回原位；引擎条目按快照放回。
    items.splice(idx, 0, removed);
    await saveStore(file, store).catch(() => {});
    if (engineState && engineRemoved && engineSnap.item) {
      if (!engineState.items.some((x) => x.key === mailKey)) engineState.items.push(engineSnap.item);
      await saveEngineState(engineState).catch(() => {});
    }
    throw err;
  }
  return { ok: true, data: { trashId: entry.trashId, type, origId: id } };
}

/** 恢复：原 id/版本/来源回灌看板；邮件来源回滚引擎双库与 declined_keys；碰撞拒绝，重复恢复幂等。 */
async function restoreTrashEntry(trashId) {
  const now = Date.now();
  const trash = await readTrashStore();
  const entry = (trash.items || []).find((x) => x.trashId === trashId);
  if (!entry) {
    const error = new Error("回收站条目不存在或已清除");
    error.code = "NOT_FOUND";
    throw error;
  }
  if (entry.restored) return { ok: true, data: { id: entry.origId, type: entry.type, idempotent: true } };
  if (Date.parse(entry.expireAt) <= now) {
    const error = new Error("该条目已过 7 天保留期，无法恢复");
    error.code = "EXPIRED";
    throw error;
  }
  const file = join(dataRoot(), TRASH_BOARD_FILES[entry.type]);
  const store = await readStore(file, TRASH_SEEDS[entry.type]);
  const items = store.items || [];
  const collision = items.find((x) => x.id === entry.origId || (entry.mail_key && x.mail_key === entry.mail_key));
  if (collision) {
    const error = new Error("原条目已存在，为避免覆盖未恢复");
    error.code = "COLLISION";
    throw error;
  }
  const restored = cloneDeep(entry.snapshot);
  items.push(restored);

  let engineState = null;
  let engineAdded = false;
  if (entry.source === "mail" && entry.mail_key && entry.engine && entry.engine.item) {
    engineState = await readEngineState();
    if (!engineState.items.some((x) => x.key === entry.mail_key)) {
      engineState.items.push(cloneDeep(entry.engine.item));
      engineAdded = true;
    }
    let keys = Array.isArray(engineState.declined_keys) ? engineState.declined_keys : [];
    const has = keys.includes(entry.mail_key);
    if (entry.engine.inDeclined && !has) keys.push(entry.mail_key);
    if (!entry.engine.inDeclined && has) keys = keys.filter((k) => k !== entry.mail_key);
    engineState.declined_keys = keys;
  }

  entry.restored = true;
  try {
    await saveStore(file, store);
    if (engineState) await saveEngineState(engineState);
    await saveTrashStore(trash);
  } catch (err) {
    const bi = items.findIndex((x) => x.id === restored.id);
    if (bi >= 0) items.splice(bi, 1);
    await saveStore(file, store).catch(() => {});
    if (engineState && engineAdded) {
      const ei = engineState.items.findIndex((x) => x.key === entry.mail_key);
      if (ei >= 0) engineState.items.splice(ei, 1);
      await saveEngineState(engineState).catch(() => {});
    }
    throw err;
  }
  return { ok: true, data: { id: restored.id, type: entry.type } };
}

/** 回收站列表摘要（GET 只读；过期条目仅在响应中过滤，不落盘清除）。 */
async function listTrash() {
  const now = Date.now();
  const trash = await readTrashStore();
  const data = (trash.items || [])
    .filter((x) => trashActive(x, now))
    .map((x) => ({
      trashId: x.trashId,
      type: x.type,
      origId: x.origId,
      source: x.source,
      mail_key: x.mail_key || "",
      title: (x.snapshot && (x.snapshot.title || x.snapshot.preview)) || "（无标题）",
      deletedAt: x.deletedAt,
      expireAt: x.expireAt
    }));
  return { ok: true, data };
}

// ===== M08：全字段导出 / 导入（notes / todos / meetings；附件随包） =====
// 导出深拷贝整记录，保留原 id/rev/versions、tags/pinned/format、模板/联系人标记、
// todo feedback/origin/mail_key、meeting RSVP/participants/To-Cc 及一切未知扩展字段，不用白名单丢字段。
// 导入默认不覆盖既有记录：id / mail_key 碰撞逐条报告并跳过；同包重复导入幂等，不新增、不改 rev。
const EXPORT_SCHEMA = "tidywork-export";
const EXPORT_SCHEMA_VERSION = 1;
const IMPORT_MAX_BYTES = 32 * 1024 * 1024;
const IMPORT_MAX_ROWS = 1000;
const ATTACH_NAME_RE = /^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/;
const IMPORT_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function pkgVersion() {
  try {
    const p = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
    return String(p.version || "");
  } catch (_) { return ""; }
}

function sha256Hex(buf) { return createHash("sha256").update(buf).digest("hex"); }

/** 键排序的规范化 JSON，用于跨实现稳定校验和。 */
function canonicalStringify(v) {
  if (v == null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalStringify).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalStringify(v[k])).join(",") + "}";
}

function attachDir() { return join(dataRoot(), "attachments"); }

/** 扫描本地附件目录；随包携带 base64 内容，超限/不可读条目登记 skipped，不默默丢弃。 */
async function listAttachments() {
  const dir = attachDir();
  let names = [];
  try { names = readdirSync(dir); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    if (!ATTACH_NAME_RE.test(name)) continue;
    try {
      const buf = await readFile(join(dir, name));
      if (buf.length > ATTACH_MAX) {
        out.push({ name, url: "/tidywork-api/attachments/" + name, skipped: "oversize", bytes: buf.length });
        continue;
      }
      out.push({
        name, url: "/tidywork-api/attachments/" + name,
        ext: name.split(".").pop().toLowerCase(), bytes: buf.length,
        sha256: sha256Hex(buf), dataBase64: buf.toString("base64")
      });
    } catch (_) {
      out.push({ name, skipped: "read_error" });
    }
  }
  return out;
}

/** 构建整库导出包（只读，不写业务文件）。 */
async function buildExport() {
  const todos = await readStore(join(dataRoot(), "todos.json"), "todos");
  const meetings = await readStore(join(dataRoot(), "meetings.json"), "meetings");
  const notes = await readStore(join(dataRoot(), "notes.json"), "notes");
  const todoItems = cloneDeep(todos.items || []);
  const meetItems = cloneDeep(meetings.items || []);
  const noteItems = cloneDeep(notes.items || []);
  const checksumData = canonicalStringify({ todos: todoItems, meetings: meetItems, notes: noteItems });
  const attachments = await listAttachments();
  const attIncluded = attachments.filter((a) => !a.skipped).length;
  return {
    schema: EXPORT_SCHEMA,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    source: "tidywork-dsh-plugin",
    appVersion: pkgVersion(),
    exportedAt: localStamp(),
    counts: {
      todos: todoItems.length,
      meetings: meetItems.length,
      notes: noteItems.length,
      attachments: attIncluded,
      attachmentsSkipped: attachments.length - attIncluded
    },
    checksum: { algorithm: "sha256", data: sha256Hex(Buffer.from(checksumData, "utf8")) },
    todos: todoItems,
    meetings: meetItems,
    notes: noteItems,
    attachments
  };
}

function asArray(v, label, errors, out) {
  if (v == null) return;
  if (!Array.isArray(v)) { errors.push({ field: label, reason: "应为数组" }); return; }
  if (v.length > IMPORT_MAX_ROWS) { errors.push({ field: label, reason: "超过单次 " + IMPORT_MAX_ROWS + " 条上限" }); return; }
  out.push(...v);
}

function existingIndex(items) {
  const byId = new Map();
  const byKey = new Map();
  for (const it of items) {
    if (it && it.id != null) byId.set(String(it.id), it);
    const mk = it && it.mail_key != null ? String(it.mail_key) : "";
    if (mk) byKey.set(mk, it);
  }
  return { byId, byKey };
}

/** 导入预览：只做结构/碰撞/附件/校验和分析，不写任何存储。 */
async function analyzeImport(body) {
  const errors = [];
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: [{ field: "package", reason: "导入包必须是 JSON 对象" }] };
  }
  const todoRows = [], meetRows = [], noteRows = [];
  asArray(body.todos, "todos", errors, todoRows);
  asArray(body.meetings, "meetings", errors, meetRows);
  asArray(body.notes, "notes", errors, noteRows);

  const todoStore = await readStore(join(dataRoot(), "todos.json"), "todos");
  const meetStore = await readStore(join(dataRoot(), "meetings.json"), "meetings");
  const noteStore = await readStore(join(dataRoot(), "notes.json"), "notes");
  const ti = existingIndex(todoStore.items || []);
  const mi = existingIndex(meetStore.items || []);
  const ni = existingIndex(noteStore.items || []);

  const collisions = [];
  const invalid = [];

  const validateRow = (type, row, idx, idxMap) => {
    if (row == null || typeof row !== "object") { invalid.push({ type, index: idx, reason: "条目不是对象" }); return null; }
    const id = row.id == null ? "" : String(row.id);
    if (id && !IMPORT_ID_RE.test(id)) { invalid.push({ type, index: idx, id, reason: "id 非法" }); return null; }
    const title = String(row.title == null ? "" : row.title).trim();
    if (type !== "note" && !title) { invalid.push({ type, index: idx, reason: "缺少标题" }); return null; }
    const mk = row.mail_key == null ? "" : String(row.mail_key);
    if (id && idxMap.byId.has(id)) { collisions.push({ type, id, mail_key: mk, title, reason: "id 已存在" }); return null; }
    if (mk && idxMap.byKey.has(mk)) { collisions.push({ type, id, mail_key: mk, title, reason: "mail_key 已存在" }); return null; }
    return row;
  };

  const valid = { todos: [], meetings: [], notes: [] };
  todoRows.forEach((r, i) => { const v = validateRow("todo", r, i, ti); if (v) valid.todos.push(v); });
  meetRows.forEach((r, i) => { const v = validateRow("meeting", r, i, mi); if (v) valid.meetings.push(v); });
  noteRows.forEach((r, i) => {
    if (r == null || typeof r !== "object") { invalid.push({ type: "note", index: i, reason: "条目不是对象" }); return; }
    const id = r.id == null ? "" : String(r.id);
    if (id && !IMPORT_ID_RE.test(id)) { invalid.push({ type: "note", index: i, id, reason: "id 非法" }); return; }
    if (r.content != null && typeof r.content !== "string") { invalid.push({ type: "note", index: i, id, reason: "content 类型非法" }); return; }
    if (id && ni.byId.has(id)) { collisions.push({ type: "note", id, title: String(r.title || ""), reason: "id 已存在" }); return; }
    valid.notes.push(r);
  });

  const attReport = { included: 0, existing: 0, skipped: [] };
  const attRows = Array.isArray(body.attachments) ? body.attachments : [];
  const existingAtt = new Set();
  try { readdirSync(attachDir()).forEach((n) => { if (ATTACH_NAME_RE.test(n)) existingAtt.add(n); }); } catch (_) {}
  for (const a of attRows) {
    if (!a || typeof a !== "object") { attReport.skipped.push({ reason: "条目不是对象" }); continue; }
    const name = String(a.name || "");
    if (!ATTACH_NAME_RE.test(name) || name.indexOf("..") >= 0) { attReport.skipped.push({ name, reason: "文件名非法" }); continue; }
    if (existingAtt.has(name)) { attReport.existing++; continue; }
    if (!a.dataBase64) { attReport.skipped.push({ name, reason: "缺少 dataBase64" }); continue; }
    let buf;
    try { buf = Buffer.from(String(a.dataBase64), "base64"); } catch (_) { attReport.skipped.push({ name, reason: "base64 解码失败" }); continue; }
    if (buf.length > ATTACH_MAX) { attReport.skipped.push({ name, reason: "超过 6MB" }); continue; }
    attReport.included++;
  }

  let checksumOk = null;
  if (body.checksum && body.checksum.data) {
    const recomputed = sha256Hex(Buffer.from(canonicalStringify({ todos: todoRows, meetings: meetRows, notes: noteRows }), "utf8"));
    checksumOk = recomputed === String(body.checksum.data);
    if (!checksumOk) errors.push({ field: "checksum", reason: "校验和不一致" });
  }

  return {
    ok: errors.length === 0,
    errors,
    candidates: { todos: valid.todos.length, meetings: valid.meetings.length, notes: valid.notes.length },
    collisions, invalid, attachments: attReport, checksumOk,
    _valid: valid, _attRows: attRows
  };
}

/** 执行导入：逐类写既有存储原语；碰撞/无效跳过；邮件来源补齐引擎条目；附件回写。 */
async function applyImport(body) {
  const report = await analyzeImport(body);
  const fatal = report.errors.filter((e) => e.field !== "checksum");
  if (fatal.length > 0) return { ok: false, status: 400, error: report.errors, report: publicReport(report) };

  const valid = report._valid;
  const counts = { imported: { todos: 0, meetings: 0, notes: 0 }, skipped: { todos: 0, meetings: 0, notes: 0 } };
  // 预览阶段已按当前库过滤出的碰撞条目，计入跳过（重复导入幂等口径）。
  report.collisions.forEach((c) => {
    if (c.type === "todo") counts.skipped.todos++;
    else if (c.type === "meeting") counts.skipped.meetings++;
    else if (c.type === "note") counts.skipped.notes++;
  });
  const written = { todos: false, meetings: false, notes: false, engine: false };

  const todoFile = join(dataRoot(), "todos.json");
  const meetFile = join(dataRoot(), "meetings.json");
  const noteFile = join(dataRoot(), "notes.json");
  const todoStore = await readStore(todoFile, "todos");
  const meetStore = await readStore(meetFile, "meetings");
  const noteStore = await readStore(noteFile, "notes");
  todoStore.items = todoStore.items || [];
  meetStore.items = meetStore.items || [];
  noteStore.items = noteStore.items || [];
  const ti = existingIndex(todoStore.items);
  const mi = existingIndex(meetStore.items);
  const ni = existingIndex(noteStore.items);

  const engineState = await readEngineState();
  engineState.items = Array.isArray(engineState.items) ? engineState.items : [];
  engineState.declined_keys = Array.isArray(engineState.declined_keys) ? engineState.declined_keys : [];

  for (const row of valid.todos) {
    const id = row.id ? String(row.id) : rid("t");
    const mk = row.mail_key == null ? "" : String(row.mail_key);
    if (ti.byId.has(id) || (mk && ti.byKey.has(mk))) { counts.skipped.todos++; continue; }
    const item = cloneDeep(row);
    item.id = id;
    todoStore.items.push(item);
    ti.byId.set(id, item);
    if (mk) ti.byKey.set(mk, item);
    counts.imported.todos++;
    const engineItem = engineState.items.find((x) => x.key === mk);
    if (String(item.origin || "") === "mail" && mk && !engineItem) {
      engineState.items.push({
        key: mk, short_id: String(item.short_id || ""), title: String(item.title || ""),
        summary: String(item.title || ""), status: item.done ? "done" : "pending",
        urgency: String(item.priority || "") === "urgent" ? "high" : "normal",
        tag: item.kind === "feedback" ? "待反馈" : "一般待办",
        feedback_to: Array.isArray(item.feedback_to) ? item.feedback_to : [],
        source: item.source || null, imported_from: "tidywork-import"
      });
      written.engine = true;
    }
  }

  for (const row of valid.meetings) {
    const id = row.id ? String(row.id) : rid("m");
    const mk = row.mail_key == null ? "" : String(row.mail_key);
    if (mi.byId.has(id) || (mk && mi.byKey.has(mk))) { counts.skipped.meetings++; continue; }
    const item = cloneDeep(row);
    item.id = id;
    meetStore.items.push(item);
    mi.byId.set(id, item);
    if (mk) mi.byKey.set(mk, item);
    counts.imported.meetings++;
  }

  for (const row of valid.notes) {
    const id = row.id ? String(row.id) : rid("n");
    if (ni.byId.has(id)) { counts.skipped.notes++; continue; }
    const item = cloneDeep(row);
    item.id = id;
    normalizeNote(item);
    noteStore.items.push(item);
    ni.byId.set(id, item);
    counts.imported.notes++;
  }

  try {
    if (counts.imported.todos) { await saveStore(todoFile, todoStore); written.todos = true; }
    if (counts.imported.meetings) { await saveStore(meetFile, meetStore); written.meetings = true; }
    if (counts.imported.notes) { await saveStore(noteFile, noteStore); written.notes = true; }
    if (written.engine) { await saveEngineState(engineState); }
  } catch (error) {
    return { ok: false, status: 500, error: "写入失败，部分条目未持久化：" + error.message, counts, written };
  }

  const attResult = { restored: 0, existing: report.attachments.existing, skipped: report.attachments.skipped.slice() };
  for (const a of report._attRows) {
    if (!a || typeof a !== "object") continue;
    const name = String(a.name || "");
    if (!ATTACH_NAME_RE.test(name) || name.indexOf("..") >= 0) continue;
    const target = join(attachDir(), name);
    if (existsSync(target)) { continue; }
    let buf;
    try { buf = Buffer.from(String(a.dataBase64 || ""), "base64"); } catch (_) { continue; }
    if (!buf.length || buf.length > ATTACH_MAX) continue;
    await mkdir(attachDir(), { recursive: true });
    await writeFile(target, buf);
    attResult.restored++;
  }

  return {
    ok: true,
    data: {
      counts,
      collisions: report.collisions,
      invalid: report.invalid,
      attachments: attResult,
      checksumOk: report.checksumOk
    }
  };
}

function publicReport(report) {
  const { _valid, _attRows, ...pub } = report;
  return pub;
}

// ===== M09：邮箱配置 / 运行状态 / 本地自检 =====
// 复用外置 Python 引擎与既有 scan/rsvp 工具路由；这里只做配置读取/保存、状态汇总与本地检查，
// 不起第二引擎、不重复 scan/rsvp 路由、不改后台数据结构。授权码等 secret 只写不回显，
// 状态仅返回 configured/masked；日志与导出不携带明文 secret。

function mailConfigPath() {
  return process.env.QQMAIL_CONFIG || join(dirname(engineDir()), "config.ini");
}

function parseMailIni(text) {
  const sections = {};
  let section = "";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) { section = sec[1].trim(); sections[section] = sections[section] || {}; continue; }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    sections[section] = sections[section] || {};
    sections[section][key] = line.slice(eq + 1).trim();
  }
  return sections;
}

function iniBool(v, dflt) {
  if (v == null || String(v).trim() === "") return dflt;
  return ["1", "true", "yes", "on", "y"].includes(String(v).trim().toLowerCase());
}

function iniInt(v, dflt) {
  const n = Number(String(v || "").trim());
  return Number.isInteger(n) && n > 0 ? n : dflt;
}

function readMailConfigView() {
  const path = mailConfigPath();
  let exists = false;
  let ini = {};
  try { ini = parseMailIni(readFileSync(path, "utf8")); exists = true; } catch (_) { exists = false; }
  const acc = ini.account || {}, imap = ini.imap || {}, smtp = ini.smtp || {},
    cal = ini.caldav || {}, card = ini.carddav || {}, sto = ini.storage || {};
  const authCode = String(acc.auth_code || "").trim();
  return {
    path,
    exists,
    account: {
      email: String(acc.email || "").trim(),
      display_name: String(acc.display_name || "").trim(),
      auth_code: authCode ? "masked" : "unconfigured"
    },
    imap: { host: String(imap.host || "imap.qq.com").trim() || "imap.qq.com", port: iniInt(imap.port, 993), ssl: iniBool(imap.ssl, true) },
    smtp: { host: String(smtp.host || "smtp.qq.com").trim() || "smtp.qq.com", port: iniInt(smtp.port, 465), ssl: iniBool(smtp.ssl, true) },
    caldav: { enabled: iniBool(cal.enabled, false), url: String(cal.url || "https://dav.qq.com/").trim() || "https://dav.qq.com/" },
    carddav: { enabled: iniBool(card.enabled, false), url: String(card.url || "https://dav.qq.com/").trim() || "https://dav.qq.com/" },
    storage: {
      download_dir: String(sto.download_dir || "").trim(),
      contact_cache: String(sto.contact_cache || "").trim(),
      archive_root: String(sto.archive_root || "").trim()
    }
  };
}

function evaluateMailConfig(view) {
  const emailOk = !!view.account.email && view.account.email.includes("@");
  const codeOk = view.account.auth_code !== "unconfigured";
  const imapOk = !!view.imap.host && view.imap.port >= 1 && view.imap.port <= 65535;
  const smtpOk = !!view.smtp.host && view.smtp.port >= 1 && view.smtp.port <= 65535;
  const checks = [
    { key: "email", label: "邮箱地址", ok: emailOk },
    { key: "auth_code", label: "授权码", ok: codeOk },
    { key: "imap", label: "IMAP 主机/端口", ok: imapOk },
    { key: "smtp", label: "SMTP 主机/端口", ok: smtpOk }
  ];
  const missing = [];
  if (!emailOk) missing.push("邮箱地址 email");
  if (!codeOk) missing.push("16 位授权码 auth_code");
  return { status: missing.length ? "incomplete" : "configured", missing, checks };
}

async function engineScanStatus() {
  const state = await readEngineState();
  const items = Array.isArray(state.items) ? state.items : [];
  const declined = Array.isArray(state.declined_keys) ? state.declined_keys : [];
  const byTag = {};
  for (const it of items) { const t = String((it && it.tag) || "待办"); byTag[t] = (byTag[t] || 0) + 1; }
  return {
    engine_dir: engineDir(),
    run_py_exists: existsSync(join(engineDir(), "run.py")),
    updated_at: String(state.updated_at || ""),
    counts: { total: items.length, declined: declined.length, by_tag: byTag }
  };
}

// ---- M11-D1：跨模块只读健康汇总（本地检查；不联网、不写业务库、不回显 secret） ----
// 复用既有数据/引擎/配置/端点原语，不新起状态采集进程；网络连通性在生产一律跳过。
async function buildHealthReport() {
  const version = pkgVersion();
  const root = dataRoot();
  const engine = await engineScanStatus();
  const configView = readMailConfigView();
  const completeness = evaluateMailConfig(configView);
  const endpointPath = join(root, ENDPOINT_NAME);
  const endpointExists = existsSync(endpointPath);

  const marker = (name) => {
    const p = join(root, name);
    return { file: name, exists: existsSync(p) };
  };
  const bootstrap = {
    apply_ran: marker("apply-ran.txt"),
    workspace_error: marker("ws-error.log"),
    minutes_template_error: marker("minutes-templates-error.log"),
    email_template_error: marker("email-template-error.log")
  };
  const errorMarkers = [bootstrap.workspace_error, bootstrap.minutes_template_error, bootstrap.email_template_error];

  const pyCandidates = pythonCandidates();
  const python = await resolveWorkingPython();
  const pythonResolved = pyCandidates.some((p) => ["python", "python3", "py"].includes(p) || usableFile(p));
  const minutesPython = resolveMinutesPython();

  const checks = [
    { key: "plugin_version", label: "插件版本", ok: !!version, detail: version || "版本号缺失" },
    { key: "data_root", label: "数据目录", ok: existsSync(root), detail: root },
    { key: "engine_entry", label: "引擎入口", ok: engine.run_py_exists, detail: engine.engine_dir },
    { key: "tencent_component", label: "腾讯会议组件", ok: tencentComponentReady(),
      detail: tencentComponentReady() ? tencentMeetingDir() : "未就位：" + tencentMeetingDir() },
    { key: "python_runtime", label: "Python 解释器", ok: pythonResolved,
      detail: pythonResolved ? python : "未找到可用 Python；候选：" + pyCandidates.join("、") },
    { key: "mail_config", label: "邮箱配置", ok: completeness.status === "configured",
      detail: completeness.missing.length ? "缺少：" + completeness.missing.join("、") : "配置完整" },
    { key: "endpoint_file", label: "接口端点文件", ok: endpointExists,
      detail: endpointExists ? ENDPOINT_NAME + " 已发布" : "端点文件尚未就绪" },
    { key: "bootstrap_errors", label: "启动留痕", ok: !errorMarkers.some((m) => m.exists),
      detail: errorMarkers.some((m) => m.exists)
        ? "存在错误留痕：" + errorMarkers.filter((m) => m.exists).map((m) => m.file).join("、")
        : "无错误留痕" }
  ];

  return {
    ok: checks.every((c) => c.ok),
    plugin: { name: "tidywork-dsh-plugin", version },
    data_root: root,
    engine,
    python: { runtime: python, minutes_runtime: minutesPython },
    config: {
      exists: configView.exists,
      account: { email: configView.account.email, auth_code: configView.account.auth_code },
      completeness
    },
    endpoint: { file: ENDPOINT_NAME, exists: endpointExists },
    bootstrap,
    checks,
    network_checked: false,
    network: { skipped: true, detail: "生产环境：IMAP/SMTP/日历连通性诊断禁用；仅执行本地配置、引擎入口、解释器与启动留痕检查，不联网、不发信、不删信" }
  };
}

const MAIL_EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function normalizeMailConfigInput(body) {
  const errors = [];
  const out = { account: {}, imap: {}, smtp: {}, caldav: {}, carddav: {}, storage: {} };
  const str = (v) => String(v == null ? "" : v).trim();

  const email = str(body.email);
  if (email && !MAIL_EMAIL_RE.test(email)) errors.push({ field: "email", reason: "邮箱地址格式不正确" });
  if (email) out.account.email = email;
  const display = str(body.display_name);
  if (display) out.account.display_name = display.slice(0, 100);
  const auth = str(body.auth_code);
  if (auth) {
    const code = auth.replace(/\s+/g, "");
    if (code.length !== 16 || !/^[A-Za-z]+$/.test(code)) errors.push({ field: "auth_code", reason: "授权码应为 16 位字母" });
    else out.account.auth_code = code;
  }

  const imapHost = str(body.imap_host);
  if (imapHost) out.imap.host = imapHost.slice(0, 200);
  if (body.imap_port != null && body.imap_port !== "") {
    const p = Number(body.imap_port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) errors.push({ field: "imap_port", reason: "IMAP 端口须为 1-65535 整数" });
    else out.imap.port = p;
  }
  if (body.imap_ssl != null) out.imap.ssl = !!body.imap_ssl;

  const smtpHost = str(body.smtp_host);
  if (smtpHost) out.smtp.host = smtpHost.slice(0, 200);
  if (body.smtp_port != null && body.smtp_port !== "") {
    const p = Number(body.smtp_port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) errors.push({ field: "smtp_port", reason: "SMTP 端口须为 1-65535 整数" });
    else out.smtp.port = p;
  }
  if (body.smtp_ssl != null) out.smtp.ssl = !!body.smtp_ssl;

  if (body.caldav_enabled != null) out.caldav.enabled = !!body.caldav_enabled;
  const calUrl = str(body.caldav_url);
  if (calUrl) {
    if (!/^https?:\/\//.test(calUrl)) errors.push({ field: "caldav_url", reason: "CalDAV 地址须以 http(s):// 开头" });
    else out.caldav.url = calUrl.slice(0, 300);
  }
  if (body.carddav_enabled != null) out.carddav.enabled = !!body.carddav_enabled;
  const cardUrl = str(body.carddav_url);
  if (cardUrl) {
    if (!/^https?:\/\//.test(cardUrl)) errors.push({ field: "carddav_url", reason: "CardDAV 地址须以 http(s):// 开头" });
    else out.carddav.url = cardUrl.slice(0, 300);
  }

  const archiveRoot = str(body.archive_root);
  if (archiveRoot) out.storage.archive_root = archiveRoot.slice(0, 500);
  const downloadDir = str(body.download_dir);
  if (downloadDir) out.storage.download_dir = downloadDir.slice(0, 500);
  const contactCache = str(body.contact_cache);
  if (contactCache) out.storage.contact_cache = contactCache.slice(0, 500);

  return { errors, out };
}

const MAIL_INI_KEYS = {
  account: ["email", "display_name", "auth_code"],
  imap: ["host", "port", "ssl"],
  smtp: ["host", "port", "ssl"],
  caldav: ["enabled", "url"],
  carddav: ["enabled", "url"],
  storage: ["download_dir", "contact_cache", "archive_root"]
};

function iniValue(section, key, val) {
  if (key === "port") return String(val);
  if (key === "ssl" || key === "enabled") return val ? "true" : "false";
  return String(val);
}

/** 行级更新 config.ini：保留既有注释/布局，仅替换目标键；auth_code 留空表示不改动既有授权码。 */
function updateMailIni(raw, updates) {
  const lines = String(raw || "").split(/\r?\n/);
  let section = "";
  const replaced = new Set();
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const sec = trimmed.match(/^\[(.+)\]$/);
    if (sec) { section = sec[1].trim(); continue; }
    if (!MAIL_INI_KEYS[section]) continue;
    const eq = lines[i].indexOf("=");
    if (eq === -1) continue;
    const key = lines[i].slice(0, eq).trim();
    if (updates[section] && key in updates[section]) {
      lines[i] = `${key} = ${iniValue(section, key, updates[section][key])}`;
      replaced.add(section + ":" + key);
    }
  }
  const existing = parseMailIni(lines.join("\n"));
  for (const sec of Object.keys(MAIL_INI_KEYS)) {
    if (!updates[sec]) continue;
    if (!existing[sec]) lines.push(`[${sec}]`);
    for (const key of MAIL_INI_KEYS[sec]) {
      if (key in updates[sec] && !replaced.has(sec + ":" + key)) {
        lines.push(`${key} = ${iniValue(sec, key, updates[sec][key])}`);
      }
    }
  }
  return lines.join("\n");
}

async function saveMailConfig(body) {
  const { errors, out } = normalizeMailConfigInput(body);
  if (errors.length) return { ok: false, status: 400, errors };
  const path = mailConfigPath();
  let raw = "";
  try { raw = await readFile(path, "utf8"); } catch (_) { raw = ""; }
  const next = updateMailIni(raw, out);
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  await writeFile(tmp, next, "utf8");
  await rename(tmp, path);
  const view = readMailConfigView();
  return { ok: true, data: { config: view, completeness: evaluateMailConfig(view) } };
}

async function runMailSelfCheck(options = {}) {
  const view = readMailConfigView();
  const completeness = evaluateMailConfig(view);
  const engine = await engineScanStatus();
  const checks = [
    { key: "config_file", label: "配置文件", ok: view.exists, detail: view.exists ? "已读取 config.ini" : "config.ini 不存在" },
    ...completeness.checks.map((c) => ({ key: c.key, label: c.label, ok: c.ok, detail: "" })),
    { key: "engine_entry", label: "引擎入口", ok: engine.run_py_exists, detail: engine.engine_dir },
    { key: "scan_state", label: "已扫描清单", ok: true, detail: engine.updated_at ? "最近扫描 " + engine.updated_at : "尚未扫描（自检不触发自动扫描）" }
  ];

  const networkAllowed = process.env.TIDYWORK_SMTP_MOCK === "1";
  let network = { ok: null, skipped: true, detail: "生产环境：IMAP/SMTP 网络自检禁用，仅执行本地配置/依赖检查" };
  if (networkAllowed) {
    // 复用既有外置引擎 self-check 子命令；仅隔离 mock 下允许，不发信、不建会、不删信。
    const net = await (options.runEngine || runEngine)(["self-check", "--format", "json"]);
    let parsed = null;
    try { parsed = JSON.parse(net.text); } catch (_) { parsed = null; }
    if (net.ok && parsed) {
      const imapOk = !!(parsed.imap && parsed.imap.ok);
      const smtpOk = !!(parsed.smtp && parsed.smtp.ok);
      network = {
        ok: imapOk && smtpOk,
        skipped: false,
        detail: `IMAP ${imapOk ? "正常" : "失败"} / SMTP ${smtpOk ? "正常" : "失败"}`,
        host: { imap: parsed.imap && parsed.imap.host, smtp: parsed.smtp && parsed.smtp.host }
      };
    } else {
      network = { ok: false, skipped: false, detail: String(net.text || "网络自检失败").slice(0, 200) };
    }
  }
  checks.push({ key: "network", label: "IMAP/SMTP 连通性", ok: network.ok, skipped: network.skipped, detail: network.detail });

  const ok = checks.every((c) => c.ok !== false);
  return { ok, config: view, completeness, engine, checks, network_checked: networkAllowed, network };
}

/**
 * 去 Markdown 标记后的纯文本：列表副标题、字数、搜索都用它，
 * 否则侧栏会出现「## 会议纪要 - 参会…」这种源码标记。
 */
function mdPlain(src) {
  return String(src == null ? "" : src)
    .replace(/\r\n?/g, "\n")
    .replace(/```[\w+#.-]*\n([\s\S]*?)```/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^ {0,3}#{1,6}\s+/gm, "")
    .replace(/^ {0,3}> ?/gm, "")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, "")
    .replace(/\|/g, " ")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/\[[ xX]\]\s*/g, "")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 列表副标题：纯文本截断（老数据里 preview 是源码硬截断，这里统一口径）。 */
function mdPreview(src) {
  const t = mdPlain(src);
  return (t.slice(0, 40) + (t.length > 40 ? "…" : "")) || "新笔记";
}

/** 老数据补齐：format / tags / pinned / rev / versions / createdAt 缺省值。 */
function normalizeNote(n) {
  if (!n.format) n.format = "text";
  if (!Array.isArray(n.tags)) n.tags = [];
  n.pinned = Boolean(n.pinned);
  if (!Number.isFinite(Number(n.rev))) n.rev = 0;
  if (!Array.isArray(n.versions)) n.versions = [];
  if (!n.createdAt) n.createdAt = n.updatedAt || localStamp();
  return n;
}

/**
 * 新建笔记 format 解析（格式策略补丁）：
 * 优先级 显式入参 format > 模板来源笔记当前 format 继承 > 手工新建默认 text。
 * 不硬编码模板归属；仅读取源笔记 format，不改写源笔记。
 */
function resolveNoteFormat(reqBody, sourceNote) {
  const explicit = reqBody && reqBody.format;
  if (explicit === "text" || explicit === "markdown") return explicit;
  if (sourceNote && (sourceNote.format === "text" || sourceNote.format === "markdown")) return sourceNote.format;
  return "text";
}

/** 列表返回的精简形状：不带正文与版本，避免一次拉整个库。 */
function noteSummary(n) {
  return {
    id: n.id,
    title: n.title,
    preview: n.preview,
    updatedAt: n.updatedAt,
    createdAt: n.createdAt,
    tags: n.tags,
    pinned: n.pinned,
    format: n.format,
    rev: n.rev
  };
}

/** 标签规范化：中英文逗号都认，去空去重，最多 8 个、每个 12 字。 */
function normTags(v) {
  const list = Array.isArray(v) ? v : String(v == null ? "" : v).split(/[,，]/);
  const out = [];
  for (const raw of list) {
    const t = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim().slice(0, 12);
    if (t && out.indexOf(t) < 0) out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

/** 待办 GET 筛选：智能视图/分类/完成状态。 */
function filterTodos(items, view, category) {
  view = view || "all";
  category = (category || "").trim();
  let out = items.slice();
  if (category) {
    out = out.filter((it) => it.category === category);
  } else if (view === "today") {
    out = out.filter((it) => it.due === "today");
  } else if (view === "week") {
    out = out.filter((it) => it.due === "today" || it.due === "tomorrow");
  } else if (view === "feedback") {
    out = out.filter((it) => it.kind === "feedback" && !it.done);
  } else if (view === "done") {
    out = out.filter((it) => it.done);
  } else if (view === "all") {
    out = out.slice();
  } else {
    out = out.filter((it) => !it.done);
  }
  return out;
}

/** 路由实现（不含排队）；对外入口见下方 handle。 */
/** 会议纪要服务实例（apply 时创建；headless/测试可单独注入）。 */
let minutesService = null;
/** 只读笔记解析工具实例（邮件模板 / 常用联系人；apply 时创建）。 */
let noteTools = null;
/** M12 飞书条件服务实例（默认 off；隔离降级，不联网、不注册工具）。 */
let feishuService = null;

async function routeCore(req, res, url) {
  const segs = url.pathname.split("/").filter(Boolean);
  // ---- 新版界面 /tidywork-api/ui/<file>（v3.26 起四页完全对齐设计稿，iframe 内嵌到面板） ----
  if (segs[0] === "tidywork-api" && segs[1] === "ui") {
    const rel = segs.slice(2).join("/") || "index.html";
    const ALLOW = new Set(["index.html", "app.css", "base.css", "tokens.css", "app.js", "archive.html", "archive.css", "archive.js"]);
    const TYPE = { css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", html: "text/html; charset=utf-8" };
    if (!ALLOW.has(rel)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    try {
      const root = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");
      const data = await readFile(join(root, rel));
      const ext = rel.split(".").pop();
      res.writeHead(200, { "content-type": TYPE[ext] || "application/octet-stream", "cache-control": "no-store" });
      res.end(data);
    } catch (error) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    }
    return;
  }
  // ---- M06：编辑器静态资源 /tidywork-api/vendor/vditor/*（GET-only，只读回读本地包内清单） ----
  if (segs[0] === "tidywork-api" && segs[1] === "vendor" && segs[2] === "vditor") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    const rest = segs.slice(3).join("/");
    if (!rest || rest.indexOf("..") >= 0 || !/^[A-Za-z0-9._/-]+$/.test(rest)) {
      sendJson(res, 400, { ok: false, error: "非法资源路径" });
      return;
    }
    const ext = rest.split(".").pop().toLowerCase();
    const mime = VENDOR_MIME[ext];
    if (!mime) {
      sendJson(res, 404, { ok: false, error: "不支持的资源类型" });
      return;
    }
    try {
      const buf = await readFile(join(VENDOR_DIR, rest));
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": buf.length,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff"
      });
      res.end(buf);
    } catch (error) {
      if (error.code === "ENOENT") {
        sendJson(res, 404, { ok: false, error: "资源不存在" });
      } else {
        serverError(res, error);
      }
    }
    return;
  }
  // ---- 本地归档 API：空间 / 预览 / 确认执行 / 任务 / 检索 / 详情 ----
  if (await handleArchiveApi(req, res, url, { runEngine, readBody, sendJson, readFile })) return;

  // ---- 会议纪要 API：上传/转写/确认分类/生成/下载 ----
  if (minutesService && await minutesService.handleApi(req, res, url, { readBody, sendJson, serverError })) return;

  // ---- M12 飞书条件能力 API：status/config/test/ask；默认 off，未满足条件返回 feature-disabled ----
  if (feishuService && await feishuService.handleApi(req, res, url, { readBody, sendJson, serverError })) return;

  // ---- M08 导入导出：GET /tidywork-api/export（只读整库）；POST /tidywork-api/import/preview（只分析不写）；POST /tidywork-api/import（合并导入，默认不覆盖） ----
  if (segs[0] === "tidywork-api" && segs[1] === "export" && segs.length === 2) {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const payload = await buildExport();
      sendJson(res, 200, { ok: true, data: payload });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }
  if (segs[0] === "tidywork-api" && segs[1] === "import") {
    if (segs.length === 3 && segs[2] === "preview" && req.method === "POST") {
      try {
        const raw = await readBody(req, IMPORT_MAX_BYTES);
        let body;
        try { body = JSON.parse(raw); } catch (_) { sendJson(res, 400, { ok: false, error: "坏 JSON" }); return; }
        const report = await analyzeImport(body);
        sendJson(res, report.ok ? 200 : 400, { ok: report.ok, data: publicReport(report) });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    if (segs.length === 2 && req.method === "POST") {
      try {
        const raw = await readBody(req, IMPORT_MAX_BYTES);
        let body;
        try { body = JSON.parse(raw); } catch (_) { sendJson(res, 400, { ok: false, error: "坏 JSON" }); return; }
        const result = await applyImport(body);
        sendJson(res, result.status || 200, result);
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }

  // ---- M09 邮箱配置 / 状态 / 自检：GET /mail-config（只读掩码视图）；POST /mail-config（显式保存）；POST /mail-selfcheck（本地检查；网络仅隔离 mock） ----
  if (segs[0] === "tidywork-api" && segs[1] === "mail-config" && segs.length === 2) {
    if (req.method === "GET") {
      try {
        const view = readMailConfigView();
        const completeness = evaluateMailConfig(view);
        const engine = await engineScanStatus();
        sendJson(res, 200, { ok: true, data: { config: view, completeness, engine } });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    if (req.method === "POST") {
      try {
        const raw = await readBody(req, 64 * 1024);
        let body;
        try { body = JSON.parse(raw); } catch (_) { sendJson(res, 400, { ok: false, error: "坏 JSON" }); return; }
        if (body == null || typeof body !== "object" || Array.isArray(body)) { sendJson(res, 400, { ok: false, error: "请求体须为对象" }); return; }
        const result = await saveMailConfig(body);
        sendJson(res, result.status || 200, result);
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }
  if (segs[0] === "tidywork-api" && segs[1] === "mail-selfcheck" && segs.length === 2) {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const result = await runMailSelfCheck();
      sendJson(res, 200, { ok: result.ok, data: result });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }

  // ---- M11-D1：GET /tidywork-api/health（跨模块只读健康汇总；非 GET 405；不联网、不写库、不回显 secret） ----
  if (segs[0] === "tidywork-api" && segs[1] === "health" && segs.length === 2) {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const report = await buildHealthReport();
      sendJson(res, 200, { ok: report.ok, data: report });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }

  // ---- M07 回收站 /tidywork-api/trash[/:id/restore]（只读列表 + 恢复；无手工永久删除入口） ----
  if (segs[0] === "tidywork-api" && segs[1] === "trash") {
    if (segs.length === 2 && req.method === "GET") {
      try {
        const result = await listTrash();
        sendJson(res, 200, result);
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    if (segs.length === 4 && segs[3] === "restore" && req.method === "POST") {
      try {
        const result = await restoreTrashEntry(segs[2]);
        sendJson(res, 200, result);
      } catch (error) {
        if (error.code === "NOT_FOUND") sendJson(res, 404, { ok: false, error: error.message });
        else if (error.code === "EXPIRED") sendJson(res, 410, { ok: false, error: error.message });
        else if (error.code === "COLLISION") sendJson(res, 409, { ok: false, error: error.message });
        else serverError(res, error);
      }
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }

  // ---- 待办 /tidywork-api/todos[/:id] ----
  if (segs[0] === "tidywork-api" && segs[1] === "todos") {
    const file = join(dataRoot(), "todos.json");
    if (segs.length === 2) {
      if (req.method === "GET") {
        try {
          const store = await readStore(file, "todos");
          const items = filterTodos(store.items || [], url.searchParams.get("view"), url.searchParams.get("category"));
          sendJson(res, 200, { ok: true, data: items });
        } catch (error) {
          serverError(res, error);
        }
        return;
      }
      if (req.method === "POST") {
        try {
          const reqBody = JSON.parse(await readBody(req));
          const title = escStr(reqBody.title, 60).trim();
          if (!title) {
            sendJson(res, 400, { ok: false, error: "标题不能为空" });
            return;
          }
          const store = await readStore(file, "todos");
          const item = {
            id: rid("t"),
            title,
            kind: reqBody.kind === "feedback" ? "feedback" : "todo",
            priority: reqBody.priority === "urgent" ? "urgent" : "normal",
            category: escStr(reqBody.category || "工作", 20),
            due: escStr(reqBody.due || "today", 20),
            done: false,
            origin: "manual"
          };
          if (item.kind === "feedback") {
            item.feedback_to = splitList(reqBody.feedback_to);
            item.feedback_names = splitList(reqBody.feedback_names);
            item.deadline_time = escStr(reqBody.deadline_time, 5);
            item.deadline_text = escStr(reqBody.deadline_text, 80);
            item.deadline_limiter = escStr(reqBody.deadline_limiter, 10);
            item.source = null;
            item.mail_key = "";
            item.short_id = "";
          }
          store.items = store.items || [];
          store.items.push(item);
          await saveStore(file, store);
          sendJson(res, 200, { ok: true, data: item });
        } catch (error) {
          serverError(res, error);
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    if (segs.length === 3) {
      const id = segs[2];
      try {
        const store = await readStore(file, "todos");
        const it = (store.items || []).find((x) => x.id === id);
        if (!it) {
          sendJson(res, 404, { ok: false, error: "待办不存在" });
          return;
        }
        if (req.method === "PATCH") {
          const reqBody = JSON.parse(await readBody(req));
          if ("done" in reqBody) {
            it.done = Boolean(reqBody.done);
            if (it.done) it.doneAt = it.doneAt || localStamp();
            else delete it.doneAt;
          }
          if ("kind" in reqBody) it.kind = reqBody.kind === "feedback" ? "feedback" : "todo";
          if ("priority" in reqBody) it.priority = reqBody.priority === "urgent" ? "urgent" : "normal";
          for (const k of ["title", "category", "due"]) {
            if (k in reqBody) it[k] = escStr(reqBody[k], 40);
          }
          if (it.kind === "feedback") {
            if ("feedback_to" in reqBody) it.feedback_to = splitList(reqBody.feedback_to);
            if ("feedback_names" in reqBody) it.feedback_names = splitList(reqBody.feedback_names);
            if ("deadline_time" in reqBody) it.deadline_time = escStr(reqBody.deadline_time, 5);
            if ("deadline_text" in reqBody) it.deadline_text = escStr(reqBody.deadline_text, 80);
            if ("deadline_limiter" in reqBody) it.deadline_limiter = escStr(reqBody.deadline_limiter, 10);
          }
          await saveStore(file, store);
          sendJson(res, 200, { ok: true, data: it });
          return;
        }
        if (req.method === "DELETE") {
          // M07：仅显式 recycle=1 走软删除进回收站；缺省保持原物理删除（off 基线口径）。
          if (url.searchParams.get("recycle") === "1") {
            try {
              const result = await recycleItem("todo", id);
              sendJson(res, 200, result);
            } catch (error) {
              if (error.code === "NOT_FOUND") sendJson(res, 404, { ok: false, error: error.message });
              else serverError(res, error);
            }
            return;
          }
          store.items = (store.items || []).filter((x) => x.id !== id);
          await saveStore(file, store);
          sendJson(res, 200, { ok: true });
          return;
        }
        sendJson(res, 405, { ok: false, error: "method not allowed" });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
  }

  // ---- 腾讯会议：真实建会 /tidywork-api/tencent-meeting/schedule ----
  if (segs[0] === "tidywork-api" && segs[1] === "tencent-meeting" && segs[2] === "schedule") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const reqBody = JSON.parse(await readBody(req));
      const subject = escStr(reqBody.subject, 60).trim();
      const date = escStr(reqBody.date, 10).trim();
      const time = escStr(reqBody.time || "", 5);
      const end = escStr(reqBody.meeting_end || "", 5);
      const invitees = splitList(reqBody.invitees).slice(0, 100);
      if (!subject) {
        sendJson(res, 400, { ok: false, error: "会议标题不能为空" });
        return;
      }
      if (!meetingTimeValid(date, time, end)) {
        sendJson(res, 400, { ok: false, error: "请优先确认会议时间" });
        return;
      }
      if (!tencentComponentReady()) {
        sendJson(res, 502, { ok: false, error: "腾讯会议组件未就位：未找到 tencent-meeting/tencent_meeting.py（目录：" + tencentMeetingDir() + "）。请重启插件后重试。" });
        return;
      }
      const startExpr = date + " " + time;
      const endExpr = date + " " + end;
      const scheduleArgs = ["schedule", subject, startExpr, endExpr];
      if (invitees.length) scheduleArgs.push("--invite", ...invitees);
      scheduleArgs.push("--json");
      const r = await runTencentMeeting(scheduleArgs);
      if (!r.ok) {
        sendJson(res, 502, { ok: false, error: r.text });
        return;
      }
      let data;
      try {
        data = JSON.parse(r.text);
      } catch (_) {
        sendJson(res, 502, { ok: false, error: "建会结果解析失败：" + r.text });
        return;
      }
      if (!data || !data.ok) {
        sendJson(res, 502, { ok: false, error: (data && data.error) || "创建腾讯会议失败" });
        return;
      }
      data.invitees = invitees;
      sendJson(res, 200, { ok: true, data });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }

  // ---- 会议 /tidywork-api/meetings[/:id] ----
  if (segs[0] === "tidywork-api" && segs[1] === "meetings") {
    const file = join(dataRoot(), "meetings.json");
    if (segs.length === 2) {
      if (req.method === "GET") {
        try {
          const store = await readStore(file, "meetings");
          let items = store.items || [];
          const month = url.searchParams.get("month") || "";
          if (month) items = items.filter((it) => String(it.date || "").startsWith(month));
          items = items.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || String(a.time || "").localeCompare(String(b.time || "")));
          sendJson(res, 200, { ok: true, data: items });
        } catch (error) {
          serverError(res, error);
        }
        return;
      }
      if (req.method === "POST") {
        try {
          const reqBody = JSON.parse(await readBody(req));
          const title = escStr(reqBody.title, 60).trim();
          const date = escStr(reqBody.date, 10).trim();
          if (!title || !date) {
            sendJson(res, 400, { ok: false, error: "标题与日期不能为空" });
            return;
          }
          const store = await readStore(file, "meetings");
    const st = escStr(reqBody.time || "09:00", 5);
    const en = escStr(reqBody.meeting_end || "", 5);
    const item = {
      id: rid("m"),
      date,
      time: st,
      title,
      duration: en ? st + " - " + en : escStr(reqBody.duration || "09:00 - 10:00", 40),
      meeting_end: en,
      location: escStr(reqBody.location || "线上会议", 200),
      meeting_rooms: meetingItemList(reqBody.meeting_rooms),
      online_meeting_ids: meetingItemList(reqBody.online_meeting_ids),
      participants: parseInt(reqBody.participants, 10) || 1,
      rsvp_status: escStr(reqBody.rsvp_status || "", 40),
      meeting_role: escStr(reqBody.meeting_role || "", 20),
      source: reqBody.source && typeof reqBody.source === "object" ? reqBody.source : null,
      mail_key: escStr(reqBody.mail_key || "", 80),
      short_id: escStr(reqBody.short_id || "", 10),
      attend: reqBody.attend === false ? false : true,
      origin: escStr(reqBody.origin || "manual", 20),
      meeting_kind: escStr(reqBody.meeting_kind || "note", 20),
      tencent_meeting_id: escStr(reqBody.tencent_meeting_id || "", 40),
      join_url: escStr(reqBody.join_url || "", 500),
      meeting_code: escStr(reqBody.meeting_code || "", 20),
      notify: reqBody.notify === true,
      invitees: meetingItemList(reqBody.invitees),
      cc: meetingItemList(reqBody.cc)
    };
          const notifyTo = notificationEmailEntries(item.invitees);
          const notifyCc = notificationEmailEntries(item.cc);
          if (item.notify && (notifyTo.invalid.length || notifyCc.invalid.length)) {
            sendJson(res, 400, { ok: false, error: "通知联系人包含无效邮箱" });
            return;
          }
          store.items = store.items || [];
          store.items.push(item);
          await saveStore(file, store);
          let notification = { ok: true, skipped: true };
          // 硬顺序：主会议落库成功后，且用户勾选通知并存在有效 To，才进入 SMTP 分支。
          if (item.notify && notifyTo.emails.length) {
            try {
              notification = await sendMeetingNotification(item, notifyTo.emails, notifyCc.emails);
            } catch (error) {
              notification = { ok: false, error: String(error && error.message || error), error_code: String(error && error.code || "EMAIL_TEMPLATE_ERROR") };
            }
          }
          sendJson(res, 200, { ok: true, data: Object.assign({}, item, { notification }) });
        } catch (error) {
          serverError(res, error);
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    if (segs.length === 3) {
      const id = segs[2];
      try {
        const store = await readStore(file, "meetings");
        const found = (store.items || []).some((x) => x.id === id);
        if (!found) {
          sendJson(res, 404, { ok: false, error: "会议不存在" });
          return;
        }
        if (req.method === "PATCH") {
          // 局部更新：只改传上来的字段，其余保留（编辑会议时间不必重填全部信息）
          const reqBody = JSON.parse(await readBody(req));
          const meet = (store.items || []).find((x) => x.id === id);
          if (meetingEditExpired(meet, reqBody)) {
            sendJson(res, 409, { ok: false, error: "会议已开始或结束，业务信息不可修改" });
            return;
          }
          if (meet.origin === "mail") {
            const changed = MEETING_INFO_FIELDS.filter((key) => key in reqBody);
            if (changed.length) meet.manual_overrides = Array.from(new Set([...(Array.isArray(meet.manual_overrides) ? meet.manual_overrides : []), ...changed]));
          }
          if ("title" in reqBody) {
            const t = escStr(reqBody.title, 60).trim();
            if (!t) {
              sendJson(res, 400, { ok: false, error: "标题不能为空" });
              return;
            }
            meet.title = t;
          }
          if ("date" in reqBody) {
            const d = escStr(reqBody.date, 10).trim();
            if (!d) {
              sendJson(res, 400, { ok: false, error: "日期不能为空" });
              return;
            }
            meet.date = d;
          }
    if ("time" in reqBody) { meet.time = escStr(reqBody.time || "09:00", 5); if (meet.meeting_end) meet.duration = meet.time + " - " + meet.meeting_end; }
    if ("meeting_end" in reqBody) { meet.meeting_end = escStr(reqBody.meeting_end || "", 5); meet.duration = meet.meeting_end ? (meet.time || "09:00") + " - " + meet.meeting_end : meet.duration; }
    if ("duration" in reqBody) meet.duration = escStr(reqBody.duration || "09:00 - 10:00", 40);
    if ("location" in reqBody) meet.location = escStr(reqBody.location || "线上会议", 200);
    if ("meeting_rooms" in reqBody) meet.meeting_rooms = meetingItemList(reqBody.meeting_rooms);
    if ("online_meeting_ids" in reqBody) meet.online_meeting_ids = meetingItemList(reqBody.online_meeting_ids);
    if ("participants" in reqBody) meet.participants = parseInt(reqBody.participants, 10) || 1;
    if ("rsvp_status" in reqBody) meet.rsvp_status = escStr(reqBody.rsvp_status || "", 40);
    if ("meeting_role" in reqBody) meet.meeting_role = escStr(reqBody.meeting_role || "", 20);
    if ("source" in reqBody) meet.source = reqBody.source && typeof reqBody.source === "object" ? reqBody.source : null;
    if ("attend" in reqBody) meet.attend = reqBody.attend === false ? false : true;
    if ("origin" in reqBody) meet.origin = escStr(reqBody.origin || "manual", 20);
    if ("meeting_kind" in reqBody) meet.meeting_kind = escStr(reqBody.meeting_kind || "note", 20);
    if ("tencent_meeting_id" in reqBody) meet.tencent_meeting_id = escStr(reqBody.tencent_meeting_id || "", 40);
    if ("join_url" in reqBody) meet.join_url = escStr(reqBody.join_url || "", 500);
    if ("meeting_code" in reqBody) meet.meeting_code = escStr(reqBody.meeting_code || "", 20);
    if ("notify" in reqBody) meet.notify = reqBody.notify === true;
    if ("invitees" in reqBody) meet.invitees = meetingItemList(reqBody.invitees);
    if ("cc" in reqBody) meet.cc = meetingItemList(reqBody.cc);
          await saveStore(file, store);
          sendJson(res, 200, { ok: true, data: meet });
          return;
        }
        if (req.method === "DELETE") {
          // M07：仅显式 recycle=1 走软删除进回收站；缺省保持原物理删除（off 基线口径）。
          if (url.searchParams.get("recycle") === "1") {
            try {
              const result = await recycleItem("meeting", id);
              sendJson(res, 200, result);
            } catch (error) {
              if (error.code === "NOT_FOUND") sendJson(res, 404, { ok: false, error: error.message });
              else serverError(res, error);
            }
            return;
          }
          store.items = (store.items || []).filter((x) => x.id !== id);
          await saveStore(file, store);
          sendJson(res, 200, { ok: true });
          return;
        }
        sendJson(res, 405, { ok: false, error: "method not allowed" });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
  }

  // ---- 附件（笔记图片）/tidywork-api/attachments[/:file] ----
  // 正文只存 URL（/tidywork-api/attachments/xxx.png），图片走这里，notes.json 不会被二进制撑大。
  if (segs[0] === "tidywork-api" && segs[1] === "attachments") {
    const dir = join(dataRoot(), "attachments");
    if (segs.length === 2) {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      try {
        const reqBody = JSON.parse(await readBody(req, ATTACH_MAX * 2));
        const m = String(reqBody.dataUrl || "").match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
        if (!m) {
          sendJson(res, 400, { ok: false, error: "只支持 png / jpeg / webp / gif 图片" });
          return;
        }
        const buf = Buffer.from(m[3], "base64");
        if (buf.length > ATTACH_MAX) {
          sendJson(res, 413, { ok: false, error: "单张图片不能超过 6MB" });
          return;
        }
        const ext = m[1] === "image/jpeg" ? "jpg" : m[1].slice("image/".length);
        const name = rid("a") + "." + ext;
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, name), buf);
        sendJson(res, 200, { ok: true, data: { url: "/tidywork-api/attachments/" + name } });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    if (segs.length === 3 && req.method === "GET") {
      try {
        if (!/^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/.test(segs[2])) {
          sendJson(res, 400, { ok: false, error: "bad attachment name" });
          return;
        }
        const buf = await readFile(join(dir, segs[2]));
        const ext = segs[2].split(".").pop().toLowerCase();
        const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" }[ext] || "application/octet-stream";
        res.writeHead(200, {
          "Content-Type": mime,
          "Content-Length": buf.length,
          "Cache-Control": "public, max-age=31536000, immutable"
        });
        res.end(buf);
      } catch (error) {
        if (error.code === "ENOENT") {
          sendJson(res, 404, { ok: false, error: "附件不存在" });
          return;
        }
        serverError(res, error);
      }
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }

  // ---- 邮箱条目状态操作 /tidywork-api/mail-action ----
  // 邮箱来源的待反馈/会议，状态权威在引擎 todo.json：done/accept/decline 都先走引擎子命令，再同步回看板，
  // 避免前端直接改看板 JSON 导致与引擎不一致（下次扫描又被覆盖回来）。
  if (segs[0] === "tidywork-api" && segs[1] === "mail-action") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const reqBody = JSON.parse(await readBody(req));
      const action = reqBody.action;
      const id = String(reqBody.short_id || "").trim();
      if (!id || ["accept", "decline", "done"].indexOf(action) < 0) {
        sendJson(res, 400, { ok: false, error: "参数不合法：需要 short_id 与 action（accept/decline/done）" });
        return;
      }
      const sub = { accept: "todo-accept", decline: "todo-decline", done: "todo-done" }[action];
      const res2 = await runEngine([sub, "--id", id]);
      if (res2 && res2.ok) await syncMailToBoard();
      sendJson(res, 200, { ok: Boolean(res2 && res2.ok), text: res2 ? res2.text : "引擎无输出" });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }

  // ---- 指定笔记联系人：每次现场读取，不缓存、不修改原笔记 ----
  if (segs[0] === "tidywork-api" && segs[1] === "note-contacts") {
    if (req.method !== "GET") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const title = String(url.searchParams.get("title") || "我的联系人").trim().slice(0, 60) || "我的联系人";
      const store = await readStore(join(dataRoot(), "notes.json"), "notes");
      const matches = (store.items || []).filter((note) => String(note.title || "").trim() === title);
      if (!matches.length) {
        sendJson(res, 404, { ok: false, error: "未找到笔记《" + title + "》" });
        return;
      }
      if (matches.length > 1) {
        sendJson(res, 409, { ok: false, error: "存在多篇同名笔记《" + title + "》，请先整理为唯一数据源" });
        return;
      }
      const note = normalizeNote(matches[0]);
      const parsed = parseNoteContacts(note.content);
      sendJson(res, 200, { ok: true, data: {
        source: { id: note.id, title: note.title, rev: note.rev, updatedAt: note.updatedAt },
        contacts: parsed.contacts,
        warnings: parsed.warnings,
        read_at: localStamp()
      } });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }

  // ---- 笔记 /tidywork-api/notes[/:id] ----
  if (segs[0] === "tidywork-api" && segs[1] === "notes") {
    const file = join(dataRoot(), "notes.json");
    if (segs.length === 2) {
      if (req.method === "GET") {
        try {
          const store = await readStore(file, "notes");
          const q = (url.searchParams.get("q") || "").trim().toLowerCase();
          const tag = (url.searchParams.get("tag") || "").trim();
          let items = (store.items || []).map(normalizeNote);
          if (q) items = items.filter((n) => (n.title + "\n" + n.content).toLowerCase().includes(q));
          if (tag) items = items.filter((n) => n.tags.indexOf(tag) >= 0);
          // 置顶优先，其余按最后编辑倒序（列表首条即默认打开的那篇）。
          items.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
          sendJson(res, 200, { ok: true, data: items.map(noteSummary) });
        } catch (error) {
          serverError(res, error);
        }
        return;
      }
      if (req.method === "POST") {
        try {
          const reqBody = JSON.parse(await readBody(req));
          const title = escStr(reqBody.title, 60).trim() || "未命名笔记";
          const content = String(reqBody.content == null ? "" : reqBody.content);
          if (content.length > NOTE_MAX) {
            sendJson(res, 413, { ok: false, error: "单篇笔记正文不能超过 200KB" });
            return;
          }
          const store = await readStore(file, "notes");
          // 模板来源继承：传入 template_id/source_note_id 时读取该模板当前笔记的 format，不硬编码、不改写源模板。
          const sourceId = reqBody.template_id || reqBody.source_note_id;
          const sourceNote = sourceId ? (store.items || []).find((x) => x.id === sourceId) : null;
          const format = resolveNoteFormat(reqBody, sourceNote);
          const stamp = localStamp();
          const note = {
            id: rid("n"),
            title,
            content,
            format,
            tags: normTags(reqBody.tags),
            pinned: Boolean(reqBody.pinned),
            preview: mdPreview(content),
            rev: 1,
            createdAt: stamp,
            updatedAt: stamp,
            versions: []
          };
          store.items = store.items || [];
          store.items.push(note);
          await saveStore(file, store);
          sendJson(res, 200, { ok: true, data: note });
        } catch (error) {
          serverError(res, error);
        }
        return;
      }
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    if (segs.length === 3) {
      const id = segs[2];
      try {
        const store = await readStore(file, "notes");
        const n = (store.items || []).find((x) => x.id === id);
        if (!n) {
          sendJson(res, 404, { ok: false, error: "笔记不存在" });
          return;
        }
        normalizeNote(n);
        if (req.method === "GET") {
          const withVersions = url.searchParams.get("versions") === "1";
          sendJson(res, 200, { ok: true, data: withVersions ? n : Object.assign({}, n, { versions: undefined }) });
          return;
        }
        if (req.method === "PUT") {
          const reqBody = JSON.parse(await readBody(req));
          // rev 冲突：客户端带着读到的版本号来写，说明它拿着一份旧内容（例如 AI 刚写过这篇）。
          // 没带 rev 的调用（curl / Agent）保持原来的"整条覆盖"语义，不拦。
          if ("rev" in reqBody && !reqBody.force && Number(reqBody.rev) !== Number(n.rev)) {
            sendJson(res, 409, {
              ok: false,
              error: "该笔记已在别处更新",
              data: { id: n.id, title: n.title, content: n.content, rev: n.rev, updatedAt: n.updatedAt }
            });
            return;
          }
          const prev = { rev: n.rev, title: n.title, content: n.content, savedAt: n.updatedAt };
          let changed = false;
          if ("title" in reqBody) {
            const t = escStr(reqBody.title, 60).trim() || "未命名笔记";
            if (t !== n.title) { n.title = t; changed = true; }
          }
          if ("content" in reqBody) {
            const content = String(reqBody.content == null ? "" : reqBody.content);
            if (content.length > NOTE_MAX) {
              sendJson(res, 413, { ok: false, error: "单篇笔记正文不能超过 200KB" });
              return;
            }
            if (content !== n.content) {
              n.content = content;
              n.preview = mdPreview(content);
              changed = true;
            }
          }
          if ("format" in reqBody) n.format = reqBody.format === "text" ? "text" : "markdown";
          if ("tags" in reqBody) n.tags = normTags(reqBody.tags);
          if ("pinned" in reqBody) n.pinned = Boolean(reqBody.pinned);
          // 内容真的变了才留快照，避免自动保存把版本历史刷成一片空白。
          if (changed) {
            n.versions = (n.versions || []).concat([prev]).slice(-NOTE_VERSIONS);
          }
          n.rev = Number(n.rev || 0) + 1;
          n.updatedAt = localStamp();
          if (!n.createdAt) n.createdAt = n.updatedAt;
          await saveStore(file, store);
          sendJson(res, 200, { ok: true, data: n });
          return;
        }
        if (req.method === "DELETE") {
          // M07：仅显式 recycle=1 走软删除进回收站（快照含完整 versions）；缺省保持原物理删除。
          if (url.searchParams.get("recycle") === "1") {
            try {
              const result = await recycleItem("note", id);
              sendJson(res, 200, result);
            } catch (error) {
              if (error.code === "NOT_FOUND") sendJson(res, 404, { ok: false, error: error.message });
              else serverError(res, error);
            }
            return;
          }
          store.items = (store.items || []).filter((x) => x.id !== id);
          await saveStore(file, store);
          sendJson(res, 200, { ok: true });
          return;
        }
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return;
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    // M10-D1：GET /tidywork-api/notes/<id>/pdf —— 后端生成实体 PDF（只读，不写库/不发信/不调引擎）。
    if (segs.length === 4 && segs[3] === "pdf") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      try {
        const id = segs[2];
        const store = await readStore(file, "notes");
        const n = (store.items || []).find((x) => x.id === id);
        if (!n) {
          sendJson(res, 404, { ok: false, error: "笔记不存在" });
          return;
        }
        normalizeNote(n);
        let pdf;
        try {
          pdf = buildNotePdf(n);
        } catch (error) {
          if (error.code === "EMPTY_CONTENT") {
            sendJson(res, 422, { ok: false, error: error.message });
            return;
          }
          throw error;
        }
        const base = sanitizePdfBaseName(n.title);
        const asciiName = base.replace(/[^\x20-\x7e]/g, "_") + ".pdf";
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Length": pdf.buffer.length,
          "Content-Disposition": 'attachment; filename="' + asciiName + '"; filename*=UTF-8\'\'' + encodeURIComponent(base + ".pdf"),
          "Cache-Control": "no-store"
        });
        res.end(pdf.buffer);
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    // 版本回滚：POST /tidywork-api/notes/<id>/restore { rev }
    if (segs.length === 4 && segs[3] === "restore") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return;
      }
      try {
        const id = segs[2];
        const store = await readStore(file, "notes");
        const n = (store.items || []).find((x) => x.id === id);
        if (!n) {
          sendJson(res, 404, { ok: false, error: "笔记不存在" });
          return;
        }
        normalizeNote(n);
        const reqBody = JSON.parse(await readBody(req));
        const target = (n.versions || []).find((v) => Number(v.rev) === Number(reqBody.rev));
        if (!target) {
          sendJson(res, 404, { ok: false, error: "该版本不存在或已过期" });
          return;
        }
        n.versions = (n.versions || []).concat([{ rev: n.rev, title: n.title, content: n.content, savedAt: n.updatedAt }]).slice(-NOTE_VERSIONS);
        n.title = target.title;
        n.content = target.content;
        n.preview = mdPreview(target.content);
        n.rev = Number(n.rev || 0) + 1;
        n.updatedAt = localStamp();
        await saveStore(file, store);
        sendJson(res, 200, { ok: true, data: n });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
  }
  // ---- 本地引擎识别 /tidywork-api/parse（表单识别框：自然语言 → 字段） ----
  if (segs[0] === "tidywork-api" && segs[1] === "parse") {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    try {
      const reqBody = JSON.parse(await readBody(req));
      const text = String(reqBody.text || "").trim();
      if (!text) {
        sendJson(res, 400, { ok: false, error: "识别文本不能为空" });
        return;
      }
      const parsed = await parseText(text);
      if (!parsed.ok) {
        sendJson(res, 500, { ok: false, error: parsed.error });
        return;
      }
      sendJson(res, 200, { ok: true, data: parsed.data });
    } catch (error) {
      serverError(res, error);
    }
    return;
  }

  // ---- 表单草稿 /tidywork-api/draft（导航工具写，前端轮询读后消费） ----
  if (segs[0] === "tidywork-api" && segs[1] === "draft") {
    if (req.method === "GET") {
      try {
        const draft = await readDraft();
        sendJson(res, 200, { ok: true, data: draft });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    if (req.method === "DELETE") {
      try {
        await consumeDraft();
        sendJson(res, 200, { ok: true });
      } catch (error) {
        serverError(res, error);
      }
      return;
    }
    sendJson(res, 405, { ok: false, error: "method not allowed" });
    return;
  }

  sendJson(res, 404, { ok: false, error: "not found" });
}

/** 处理 /tidywork-api/*：GET 直读（原子写保证文件完整），写请求按资源排队。 */
async function handle(req, res, url) {
  const t0 = Date.now();
  res._twReq = req.method + " " + url.pathname + (url.search || "");
  // 请求结束统一记一行：状态码 >=500 走 ERROR，其余 INFO
  res.on("finish", () => {
    const ms = Date.now() - t0;
    const line = res._twReq + " -> " + res.statusCode + " " + ms + "ms";
    if (res.statusCode >= 500) logError(line);
    else logInfo(line);
  });
  if (req.method === "GET") return routeCore(req, res, url);
  const segs = url.pathname.split("/").filter(Boolean);
  const key = segs[0] === "tidywork-api" ? (segs[1] || "root") : "root";
  return withQueue(key, () => routeCore(req, res, url));
}

/** 通过 Agent 工具新增一条待办（与 POST /tidywork-api/todos 同一存储）。 */
async function addTodo(args) {
  const file = join(dataRoot(), "todos.json");
  const title = escStr(args.title, 60).trim();
  if (!title) return { ok: false, error: "标题不能为空" };
  const item = {
    id: rid("t"),
    title,
    kind: args.kind === "feedback" ? "feedback" : "todo",
    priority: args.priority === "urgent" ? "urgent" : "normal",
    category: escStr(args.category || "工作", 20),
    due: escStr(args.due || "today", 20),
    done: false,
    origin: "manual"
  };
  if (item.kind === "feedback") {
    item.feedback_to = splitList(args.feedback_to);
    item.feedback_names = splitList(args.feedback_names);
    item.deadline_time = escStr(args.deadline_time, 5);
    item.deadline_text = escStr(args.deadline_text, 80);
    item.deadline_limiter = escStr(args.deadline_limiter, 10);
    item.source = null;
    item.mail_key = "";
    item.short_id = "";
  }
  return withQueue("todos", async () => {
    const store = await readStore(file, "todos");
    store.items = store.items || [];
    store.items.push(item);
    await saveStore(file, store);
    return { ok: true, data: item };
  });
}

/** 把当前看板待办渲染成纯文本（只读，供查待办工具返回）。 */
function renderTodoList(items) {
  if (!items.length) return "当前待办看板没有匹配的待办。";
  const lines = [`共 ${items.length} 条：`];
  for (const it of items) {
    const badge = it.kind === "feedback" ? "待反馈" : "待办";
    const done = it.done ? "（已完成）" : "";
    const parts = [`${badge}${done}`, String(it.title || "无标题")];
    if (it.priority) parts.push("优先级:" + it.priority);
    if (it.category) parts.push("分类:" + it.category);
    if (it.due) parts.push("截止:" + it.due);
    if (it.kind === "feedback" && Array.isArray(it.feedback_to) && it.feedback_to.length) {
      parts.push("反馈对象:" + it.feedback_to.join("、"));
    }
    lines.push("- " + parts.join("｜"));
  }
  return lines.join("\n");
}

/** 只读查询当前本地待办看板（todos.json）；不扫邮箱、不连日历、不写库。 */
async function listTodos(args) {
  const file = join(dataRoot(), "todos.json");
  const store = await readStore(file, "todos");
  const items = filterTodos(store.items || [], args && args.view, args && args.category);
  return { ok: true, data: items, text: renderTodoList(items) };
}

/** 当前会议看板参加状态：空状态按既有 attendStatus 口径视为确认参加。 */
function meetingRsvpGroup(item) {
  const value = String(item.rsvp_status || item.status || "").trim().toLowerCase();
  if (["declined", "已拒绝", "不参加", "拒绝参加"].includes(value)) return "declined";
  if (["pending", "待确认", "needs_decision"].includes(value) || item.needs_decision) return "pending";
  return "confirmed";
}

function meetingStatusLabel(group) {
  return group === "declined" ? "已拒绝" : group === "pending" ? "待确认" : "确认参加";
}

/** 只读查询当前 meetings.json，默认完整返回确认参加、已拒绝、待确认三组。 */
async function listMeetings(args) {
  const file = join(dataRoot(), "meetings.json");
  const store = await readStore(file, "meetings");
  const all = Array.isArray(store.items) ? store.items : [];
  const view = args && args.view ? String(args.view) : "all";
  const groups = { confirmed: [], declined: [], pending: [] };
  for (const item of all) {
    const group = meetingRsvpGroup(item);
    if (view === "all" || view === group) groups[group].push(item);
  }
  const labels = { confirmed: "确认参加", declined: "已拒绝", pending: "待确认" };
  const lines = [`当前会议共 ${all.length} 场：确认参加 ${all.filter((it) => meetingRsvpGroup(it) === "confirmed").length} 场｜已拒绝 ${all.filter((it) => meetingRsvpGroup(it) === "declined").length} 场｜待确认 ${all.filter((it) => meetingRsvpGroup(it) === "pending").length} 场。`];
  for (const group of ["confirmed", "declined", "pending"]) {
    const items = groups[group];
    if (!items.length) continue;
    lines.push(`\n【${labels[group]}】${items.length} 场`);
    for (const it of items) {
      const parts = [String(it.title || "无标题"), [it.date, it.time].filter(Boolean).join(" ") || "时间未定"];
      if (it.location) parts.push("地点:" + it.location);
      parts.push("状态:" + meetingStatusLabel(group));
      lines.push("- " + parts.join("｜"));
    }
  }
  const items = [...groups.confirmed, ...groups.declined, ...groups.pending];
  return { ok: true, data: { items, groups, counts: {
    confirmed: groups.confirmed.length,
    declined: groups.declined.length,
    pending: groups.pending.length,
    total: items.length
  } }, text: lines.join("\n") };
}

/** 通过 Agent 工具新增一场会议（与 POST /tidywork-api/meetings 同一存储）。 */
async function addMeeting(args) {
  const file = join(dataRoot(), "meetings.json");
  const title = escStr(args.title, 60).trim();
  const date = escStr(args.date, 10).trim();
  if (!title || !date) return { ok: false, error: "标题与日期不能为空" };
  const item = {
    id: rid("m"),
    date,
    time: escStr(args.time || "09:00", 5),
    title,
    duration: escStr(args.duration || "09:00 - 10:00", 40),
    location: escStr(args.location || "线上会议", 40),
    participants: parseInt(args.participants, 10) || 1,
    origin: "manual"
  };
  return withQueue("meetings", async () => {
    const store = await readStore(file, "meetings");
    store.items = store.items || [];
    store.items.push(item);
    await saveStore(file, store);
    return { ok: true, data: item };
  });
}

/**
 * 表单草稿通道：导航工具只写草稿（原文 + Flash 结构化字段），不写业务数据。
 * 前端轮询发现新 nonce 后打开目标表单并优先使用 fields 预填，再 consume 草稿。
 * 草稿必须走文件：DSH 工具 execute 与 HTTP 轮询 handler 运行在不同沙箱上下文。
 */
const DRAFT_NAME = "form-draft.json";
const DRAFT_FIELD_LIMITS = {
  todo: { title: 60, kind: 20, priority: 20, category: 20, due: 20, feedback_to: 80, deadline_text: 80, deadline_time: 40, deadline_limiter: 40 },
  meeting: { title: 60, date: 10, time: 5, meeting_end: 5, location: 40, participants: 4, meeting_kind: 20, notify: 1, invitees: 500, cc: 500, attend: 10 },
  // 归档导航草稿：字段与归档面板表单一一对应；只预填，不执行归档。
  archive: { space: 40, space_mode: 8, source: 10, days: 10, keyword: 80, keyword_aliases: 40, after: 10, before: 10, sender: 80, has_attachment: 10 }
};

/** 只接收表单白名单字段；丢弃空值、非法枚举和错误日期/时间，避免模型额外字段进入业务表单。 */
function sanitizeDraftFields(kind, args) {
  const limits = DRAFT_FIELD_LIMITS[kind] || {};
  const source = args && typeof args === "object" ? args : {};
  const fields = {};
  Object.keys(limits).forEach((key) => {
    let value = source[key];
    if (value === undefined || value === null || value === "") return;
    if (key === "participants") {
      const n = Number(value);
      if (Number.isInteger(n) && n >= 1 && n <= 1000) fields[key] = String(n);
      return;
    }
    if (key === "days") {
      const n = Number(value);
      if (Number.isInteger(n) && n >= 0 && n <= 3650) fields[key] = String(n);
      return;
    }
    if (key === "source") {
      const first = Array.isArray(value) ? value[0] : value;
      const v = String(first || "").trim();
      if (["inbox", "sentitems", "all"].includes(v)) fields[key] = v;
      return;
    }
    if (key === "has_attachment") {
      const v = String(value).trim();
      if (["true", "false"].includes(v)) fields[key] = v;
      return;
    }
    if (key === "space_mode") {
      const v = String(value).trim().toLowerCase();
      if (["new", "existing"].includes(v)) fields[key] = v;
      return;
    }
    if (key === "notify") {
      fields[key] = value === true || String(value).toLowerCase() === "true";
      return;
    }
    if ((key === "invitees" || key === "cc") && Array.isArray(value)) {
      const items = meetingItemList(value);
      if (items.length) fields[key] = items.join(", ");
      return;
    }
    value = String(value).trim().slice(0, limits[key]);
    if (!value) return;
    if (key === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    if ((key === "time" || key === "meeting_end") && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    if (key === "due" && value !== "today" && value !== "none" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    if ((key === "after" || key === "before") && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    if (key === "kind" && !["todo", "feedback"].includes(value)) return;
    if (key === "priority" && !["urgent", "normal"].includes(value)) return;
    if (key === "meeting_kind" && !["note", "tencent"].includes(value)) return;
    if (key === "attend" && !["yes", "no"].includes(value)) return;
    fields[key] = value;
  });
  if (kind === "meeting") {
    ["meeting_rooms", "online_meeting_ids"].forEach((key) => {
      const items = meetingItemList(source[key]);
      if (items.length) fields[key] = items;
    });
  }
  // 所有新建会议先进入统一主表单；是否创建腾讯会议由用户点击按钮决定。
  if (kind === "meeting") fields.meeting_kind = "note";
  return fields;
}

async function writeDraft(kind, rawText, fields) {
  const draft = { kind, raw_text: String(rawText || ""), fields: fields || {}, nonce: rid("d"), at: localStamp() };
  const dir = workspaceDir();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, DRAFT_NAME), JSON.stringify(draft), "utf8");
  return draft;
}

async function readDraft() {
  try {
    const raw = await readFile(join(workspaceDir(), DRAFT_NAME), "utf8");
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function consumeDraft() {
  try {
    await unlink(join(workspaceDir(), DRAFT_NAME));
  } catch (_) {
    // 文件不存在则忽略
  }
}

/** 导航工具统一执行：导航优先，fields 可选；绝不直接写业务数据。 */
async function openForm(kind, args) {
  const source = args && typeof args === "object" ? args : {};
  const fields = sanitizeDraftFields(kind, source);
  // 归档直达追加关键词/发件人时，未显式传入的 space/space_mode 保留上一份草稿现状，
  // 不得重置用户当前选择的目标空间。
  if (kind === "archive") {
    let prior = null;
    try { prior = await readDraft(); } catch (_) { prior = null; }
    if (prior && prior.kind === "archive" && prior.fields) {
      for (const keep of ["space", "space_mode"]) {
        if (fields[keep] === undefined && prior.fields[keep]) fields[keep] = prior.fields[keep];
      }
    }
  }
  const draft = await writeDraft(kind, source.raw_text, fields);
  const hasPrefill = Object.keys(fields).some((key) => !(kind === "meeting" && key === "meeting_kind"));
  const hint = hasPrefill ? "已预填可识别字段" : "没有可预填字段，请手动填写";
  const text = kind === "note"
    ? "已切换到「笔记」面板"
    : kind === "todo"
      ? "已打开「新建待办」表单，" + hint + "，请确认后提交"
      : kind === "archive"
        ? "已打开「邮件归档」面板，" + hint + "；归档仍需在面板内先生成预览、核对样本并勾选确认后执行"
        : "已打开「加入会议列表」统一主表单，" + hint + "；如需腾讯会议，请先确认会议时间，再点击“新建腾讯会议”";
  return { ok: true, data: { kind, nonce: draft.nonce, fields }, text };
}

/** 导航工具统一 render：把 execute 返回的 text 展示给对话。 */
function renderNavText(args, value) {
  const text = value && value.text ? value.text : (value && value.ok ? "已打开表单" : "打开表单失败");
  return [{ type: "text", text }];
}

/** 本地引擎识别：自然语言 → 待办/会议字段（供表单识别框调用）。 */
async function parseText(text) {
  const res = await runEngine(["todo-parse", "--text", String(text || "")]);
  if (!res || !res.ok) return { ok: false, error: res ? res.text : "引擎无输出" };
  try {
    const parsed = JSON.parse(res.text);
    return { ok: true, data: parsed };
  } catch (error) {
    return { ok: false, error: "识别结果不是合法 JSON：" + String(error && error.message ? error.message : error) };
  }
}

/**
 * 会话级系统提示：让每个会话都知道自己跑在 TidyWork 工作区里。
 * 只描述"有什么能力、怎么写"，不改变其他话题的回答方式；order 取 800（在第一方指引之后）。
 */
const WORKSPACE_PROMPT = {
  name: "tidywork:workspace",
  order: 800,
  text: [
    "## TidyWork 工作区",
    "本会话运行在 TidyWork 插件工作区（DSH 侧边栏有「工作台/待办/会议/笔记/邮件归档」面板）。",
    "## 交互原则（重要）：导航第一，预填可选，禁止直接写库",
    "- 第一优先级始终是立即导航并打开目标看板/表单。解析字段是可选增强：能确定就随工具传入，没有可确定字段就只传 raw_text 或空调用；禁止因字段缺失、解析不确定或预填失败而推迟、放弃或重复导航。",
    "- 新建待办 → 必须调 tidywork_open_todo_form；raw_text 原样传完整用户原话，同时把能确定的 title/kind/priority/category/due/feedback 等字段作为工具参数传入。",
    "- 安排会议或创建腾讯会议 → 都必须调 tidywork_open_meeting_form，并统一只打开会议主表单；raw_text 原样传完整用户原话，同时解析 title/date/time/meeting_end/location/participants/notify/invitees/cc 等字段。通知只预填主表单通知选择、To 和 Cc，不发送邮件。中文时间区间必须拆成起止两个字段，例如 9-11点、9点到11点、9:00-11:00 均为 time=09:00、meeting_end=11:00，不得漏掉结束时间。多个会议室填 meeting_rooms 数组，已有线上会议号填 online_meeting_ids 数组。新建导航固定 meeting_kind=note；不要自动打开建会子窗口，也不要代替用户创建腾讯会议。用户如需腾讯会议，在主表单确认时间后自行点击“新建腾讯会议”。",
    "- 记笔记 → 必须调 tidywork_open_note，只切到笔记面板，不解析或预填笔记内容。",
    "- 想打开归档面板、或先在归档表单里整理条件 → 调 tidywork_open_archive，只导航并预填可识别条件；不直接预览、不执行归档，实际归档由面板内预览→确认链路发起。",
    "新建待办/会议/笔记时，禁止用 CLI、bash、HTTP 接口直接写入 JSON，只能调用上面的导航工具。你可以把用户原话中明确的字段随导航工具传入用于预填，但没有解析结果也必须打开看板，且不能替用户提交。只填原话明确提供或可确定换算的字段；日期时间按当前本地日期转成绝对格式，未知字段省略，不编造。识别意图后直接调用工具，不追问字段细节；只有拿不准待办还是会议时问一句。",
    "## 当前看板查询与邮箱清单（严格分流）",
    "- 日常查待办（我的待办/待办清单/当前待办）→ 直接 tidywork_todo_list，每次只读当前 todos.json；默认 active，可用 all/today/week/feedback/done。不得先扫描邮箱或日历，不得合并历史邮箱清单。",
    "- 日常查会议（我的会议/会议清单/确认参加/已拒绝/待确认）→ 直接 tidywork_meeting_list，每次只读当前 meetings.json；默认 all 并完整整理确认参加、已拒绝、待确认三组。不得用历史邮箱清单代替。",
    "- 只有用户明确要求扫描邮箱/更新邮件清单时才调 tidywork_mail_scan；只看已扫好的历史邮件清单才调 tidywork_mail_list。「<编号>参加/不参加」→ tidywork_mail_rsvp；「<编号>办完了」→ tidywork_mail_done。",
    "## 邮件本地归档（预览与确认是硬约束）",
    "- 用户自然语言提出归档诉求（含只说“归档”）→ 先调 tidywork_open_archive：只导航到归档面板并预填可识别条件；只说“归档”时空调用、raw_text/fields 均留空，有具体描述时完整原样传 raw_text，不摘要、不截断。不得自动发起预览或执行归档。",
    "- 仅当用户明确要求生成预览、或在面板内走预览→确认链路时，才调 tidywork_archive_preview；可补充 space/source/dates 等结构化条件。不要直接执行归档。",
    "- 把预览中的命中数、截断状态、目标空间、时间范围和样本展示给用户。空间缺失时只追问空间；只按日期时使用年度·YYYY，不得由日期猜测项目。",
    "- 只有用户在最新预览后明确说“确认归档/继续执行”，才能调 tidywork_archive_run，传该次 preview_token 且 confirmed=true。修改任何条件或调整空间都必须重新预览；禁止替用户确认。",
    "- tidywork_archive_run 先把 .eml 原文、索引、空间关联和全部附件保存到本地并校验；本地全部成功后才按账号/文件夹/UIDVALIDITY/UID 复核身份并永久删除服务器邮件，删除后复查不存在。任一本地失败都不会删除服务器邮件，本地归档也不会被清理。返回本地与服务器两段结果；需要进度时用 tidywork_archive_job。",
    "- 查已归档内容用 tidywork_archive_search/detail，不连接邮箱；只浏览归档面板用 tidywork_open_archive_panel，带条件打开归档表单并预填用 tidywork_open_archive，定位邮件用 tidywork_archive_open_item。",
    "- 不向用户展示原始 JSON；预览编号和任务编号可以保留，供后续工具调用。",
    "## 修改/删除已有条目（走接口，不直接改 JSON）",
    "接口端口动态：先 `cat \"" + join(dataRoot(), ENDPOINT_NAME) + "\"` 拿 http://127.0.0.1:<端口>；推荐 `sh \"" + join(dataRoot(), CLI_NAME) + "\" <METHOD> <PATH> [JSON]`。待办 PATCH/DELETE /todos/<id>；会议 PATCH/DELETE /meetings/<id>；笔记 PUT/DELETE /notes/<id>（先 GET 拿 rev，409 表示已被别处改过）。删除前先确认是哪一条，改完复述结果、别粘整段 JSON。",
    "与工作项无关的话题按平常方式回答，不必主动提起本工作区。",
  ].join("\n"),
};

/** Agent 工具：自然语言新增会议（手工构造 ToolDefinition，不依赖 @deepseek-ai/dsh-tools）。 */
const MEETING_ADD_TOOL = {
  name: "tidywork_add_meeting",
  description:
    "在 TidyWork 会议日历中添加一场新会议。参数：title 会议标题（必填）；date 会议日期（必填，YYYY-MM-DD，例如 2026-11-06）；time 开始时间（HH:mm，默认 09:00）；duration 时长描述（默认 09:00 - 10:00）；location 地点（默认 线上会议）；participants 参会人数（默认 1）。",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "会议标题" },
      date: { type: "string", description: "会议日期 YYYY-MM-DD" },
      time: { type: "string", description: "开始时间 HH:mm" },
      duration: { type: "string", description: "时长描述" },
      location: { type: "string", description: "地点" },
      participants: { type: "number", description: "参会人数" }
    },
    required: ["title", "date"]
  },
  output: {
    schema: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        error: { type: "string" },
        data: { type: "object" }
      }
    },
    render: (args, value) => {
      const ok = Boolean(value && value.ok);
      const title = args && args.title ? args.title : "";
      const error = value && value.error ? value.error : "未知错误";
      return [{ type: "text", text: ok ? `已添加会议「${title}」` : `添加会议失败：${error}` }];
    }
  },
  async execute(args) {
    return addMeeting(args);
  }
};

/** 通过 Agent 工具新增一条笔记（与 POST /tidywork-api/notes 同一存储）。 */
async function addNote(args) {
  const file = join(dataRoot(), "notes.json");
  const title = escStr(args.title, 60).trim() || "未命名笔记";
  const content = String(args.content == null ? "" : args.content);
  if (!content.trim() && title === "未命名笔记") return { ok: false, error: "标题与正文至少要有一个" };
  const stamp = localStamp();
  const item = {
    id: rid("n"),
    title,
    content,
    // 程序生成（Agent 写入）默认按 Markdown 存：模型通常用列表/标题组织内容；
    // 调用方显式 format=text 时按纯文本存，按用途/内容归属，不一刀切。
    format: args.format === "text" ? "text" : "markdown",
    tags: normTags(args.tags),
    pinned: false,
    preview: mdPreview(content),
    rev: 1,
    createdAt: stamp,
    updatedAt: stamp,
    versions: []
  };
  return withQueue("notes", async () => {
    const store = await readStore(file, "notes");
    store.items = store.items || [];
    store.items.push(item);
    await saveStore(file, store);
    return { ok: true, data: item };
  });
}


/** Agent 工具：自然语言新增笔记（手工构造 ToolDefinition，不依赖 @deepseek-ai/dsh-tools）。 */
const NOTE_ADD_TOOL = {
  name: "tidywork_add_note",
  description:
    "在 TidyWork 笔记中新增一条笔记。参数：title 笔记标题（简短概括）；content 笔记正文（用户口述原文为主，可用 Markdown 组织：标题、列表、待办 - [ ]、表格、代码块）；tags 标签数组（可选，最多 8 个）。",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "笔记标题" },
      content: { type: "string", description: "笔记正文（Markdown，尽量保留用户原话）" },
      tags: { type: "array", items: { type: "string" }, description: "标签，最多 8 个" }
    },
    required: ["content"]
  },
  output: {
    schema: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        error: { type: "string" },
        data: { type: "object" }
      }
    },
    render: (args, value) => {
      const ok = Boolean(value && value.ok);
      const title = args && args.title ? args.title : "";
      const error = value && value.error ? value.error : "未知错误";
      return [{ type: "text", text: ok ? `已新建笔记「${title || "未命名笔记"}」` : `新建笔记失败：${error}` }];
    }
  },
  async execute(args) {
    return addNote(args);
  }
};

/** Agent 工具：自然语言新增待办（手工构造 ToolDefinition，不依赖 @deepseek-ai/dsh-tools）。 */
const TODO_ADD_TOOL = {
  name: "tidywork_add_todo",
  description:
    "在 TidyWork 待办看板中添加一条新任务。参数：title 任务标题（必填，例如“周五前完成周报”）；kind 任务类型，取 todo（普通待办，默认）或 feedback（待反馈——需要等某人反馈/回复的事项）；priority 优先级，取 urgent（紧急）/normal（一般），默认 normal；category 分类，默认 工作；due 截止，取 today/tomorrow/具体日期（YYYY-MM-DD），默认 today。kind=feedback 时可用 feedback_to 填反馈对象（邮箱或姓名，可逗号分隔）、deadline_text 填截止描述。",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "任务标题" },
      kind: { type: "string", enum: ["todo", "feedback"], description: "任务类型：todo 普通待办（默认），feedback 待反馈" },
      priority: { type: "string", enum: ["urgent", "normal"], description: "优先级：urgent 紧急 / normal 一般" },
      category: { type: "string", description: "分类" },
      due: { type: "string", description: "截止：today/tomorrow/YYYY-MM-DD" },
      feedback_to: { type: "string", description: "反馈对象（邮箱或姓名，可逗号分隔，kind=feedback 时用）" },
      deadline_text: { type: "string", description: "截止描述（kind=feedback 时用，如“本周五前”）" }
    },
    required: ["title"]
  },
  output: {
    schema: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
        error: { type: "string" },
        data: { type: "object" }
      }
    },
    render: (args, value) => {
      const ok = Boolean(value && value.ok);
      const title = args && args.title ? args.title : "";
      const error = value && value.error ? value.error : "未知错误";
      return [{ type: "text", text: ok ? `已添加待办「${title}」` : `添加待办失败：${error}` }];
    }
  },
  async execute(args) {
    return addTodo(args);
  }
};

/** 邮箱清单工具：扫描（收件箱 + 已发送 + 日历 → 待反馈 + 会议）。 */
const MAIL_SCAN_TOOL = {
  name: "tidywork_mail_scan",
  description:
    "扫描 QQ 邮箱（收件箱 + 已发送 + 日历），抽取「一般待办」「待反馈」和「会议」三类清单，写入本地 todo.json 并自动同步进看板。仅在用户明确要求扫描邮箱或更新邮件清单时调用；日常查待办用 tidywork_todo_list，日常查会议用 tidywork_meeting_list，不要先扫描。",
  parameters: {
    type: "object",
    properties: {
      days: { type: "number", description: "回溯邮件天数，默认 7" },
      calendar_days: { type: "number", description: "日历向未来扫描天数，默认 14" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderEngineText
  },
  async execute(args) {
    const cmd = ["todo-scan"];
    const todayInbox = args && args.scope === "today-inbox";
    if (todayInbox) {
      // 固定提取链路：仅运行时本地今天收件箱新增邮件，不扫已发送、不连日历，写清单后同步看板。
      cmd.push("--days", "1", "--no-sent", "--no-calendar", "--today-only", "--format", "json");
    } else {
      if (args && Number(args.days) > 0) cmd.push("--days", String(args.days));
      if (args && Number(args.calendar_days) > 0) cmd.push("--calendar-days", String(args.calendar_days));
    }
    const res = await runEngine(cmd);
    if (res && res.ok) await syncMailToBoard({ preserveHistory: todayInbox });
    return res;
  }
};

/** 邮箱清单工具：读取已扫好的清单（todo.json），渲染成 🟧 待反馈 + 🟦 会议两张表。 */
const MAIL_LIST_TOOL = {
  name: "tidywork_mail_list",
  description:
    "读取已扫描的「一般待办 + 待反馈 + 会议」清单（本地 todo.json），渲染成三张表：🟩 一般待办（事件/截止时间/来源）、🟧 待反馈（事件/截止时间/反馈对象/来源）、🟦 会议（会议/会议时间/地点/参加状态/会议来源）。用户明确要查看已扫描的历史邮箱清单时调用；日常查当前待办用 tidywork_todo_list，查当前会议及参加状态用 tidywork_meeting_list。",
  parameters: {
    type: "object",
    properties: {
      tag: { type: "string", enum: ["一般待办", "待反馈", "会议"], description: "只筛某一类，可选" },
      status: { type: "string", enum: ["active", "pending", "done", "all"], description: "按状态筛选，默认 active" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderEngineText
  },
  async execute(args) {
    const cmd = ["todo-list"];
    if (args && args.tag) cmd.push("--tag", args.tag);
    if (args && args.status) cmd.push("--status", args.status);
    return runEngine(cmd);
  }
};

/** 本地看板只读查待办：读取当前 todos.json 条目/数量/状态，不触发邮箱或日历扫描。 */
const TODO_LIST_TOOL = {
  name: "tidywork_todo_list",
  description:
    "只读查询当前本地待办看板（todos.json）的当前条目、数量与状态；不扫描邮箱、不连日历、不修改任何待办。用户说“查看当前待办 / 我的待办 / 有哪些待办 / 待办清单”时调用；需要先扫描邮箱才有的邮件清单请用 tidywork_mail_list，不要用本工具。",
  parameters: {
    type: "object",
    properties: {
      view: { type: "string", enum: ["active", "all", "today", "week", "feedback", "done"], description: "视图：active 未完成（默认）/ all 全部 / today 今天 / week 近两天 / feedback 待反馈未完成 / done 已完成" },
      category: { type: "string", description: "按分类精确筛选，可选" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" }, data: { type: "object" } } },
    render: renderEngineText
  },
  async execute(args) {
    return listTodos(args);
  }
};

const MEETING_LIST_TOOL = {
  name: "tidywork_meeting_list",
  description:
    "只读查询当前本地会议看板（meetings.json），每次读取最新文件并完整整理确认参加、已拒绝、待确认三类会议；不扫描邮箱、不连日历、不读取历史邮箱清单、不修改会议。用户说“查会议 / 我的会议 / 有哪些会议 / 待确认或已拒绝的会议”时调用，不要用 tidywork_mail_list 代替。",
  parameters: {
    type: "object",
    properties: {
      view: { type: "string", enum: ["all", "confirmed", "declined", "pending"], description: "all 全部三类（默认）/ confirmed 确认参加 / declined 已拒绝 / pending 待确认" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" }, data: { type: "object" } } },
    render: renderEngineText
  },
  async execute(args) {
    return listMeetings(args);
  }
};

/** 邮箱清单工具：确认是否参加某场会议（参加=accept，不参加=decline）。 */
const MAIL_RSVP_TOOL = {
  name: "tidywork_mail_rsvp",
  description:
    "确认是否参加某场会议。用户说「<编号> 参加」时 decision 取 accept（状态变「已确认参加」）；说「<编号> 不参加」时 decision 取 decline（从清单移除）。id 是清单里每条最前面的 5 位短编号。",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "5 位短编号（清单每条最前面的编号）" },
      decision: { type: "string", enum: ["accept", "decline"], description: "accept=参加，decline=不参加" }
    },
    required: ["id", "decision"]
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderEngineText
  },
  async execute(args) {
    const decision = args.decision === "decline" ? "decline" : "accept";
    const sub = decision === "accept" ? "todo-accept" : "todo-decline";
    const res = await runEngine([sub, "--id", String(args.id)]);
    if (res && res.ok) await syncMailToBoard();
    return res;
  }
};

/** 邮箱清单工具：把一条「待反馈」标记为已完成。 */
const MAIL_DONE_TOOL = {
  name: "tidywork_mail_done",
  description:
    "把一条「待反馈」标记为已完成（办完即从 active 清单消失）。用户说「<编号> 办完了 / 这条完成了」时调用。id 是 5 位短编号。",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "5 位短编号" }
    },
    required: ["id"]
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderEngineText
  },
  async execute(args) {
    const res = await runEngine(["todo-done", "--id", String(args.id)]);
    if (res && res.ok) await syncMailToBoard();
    return res;
  }
};

/** 邮箱清单工具：手动往清单补一条（不扫邮箱）。 */
const MAIL_ADD_TOOL = {
  name: "tidywork_mail_add",
  description:
    "手动往邮箱清单（todo.json）补一条，不扫邮箱。tag 取「一般待办」「待反馈」或「会议」；title 事项标题；一般待办/待反馈可给 deadline（截止，如 2026-11-20 或 11-20 下班前）；待反馈还可给 feedback_to（反馈对象/邮箱）；会议可给 meeting_start（开始时间）与 location（地点）。",
  parameters: {
    type: "object",
    properties: {
      tag: { type: "string", enum: ["一般待办", "待反馈", "会议"], description: "类别" },
      title: { type: "string", description: "事项标题" },
      deadline: { type: "string", description: "截止时间（待办用）" },
      feedback_to: { type: "string", description: "反馈对象或邮箱（待反馈用）" },
      meeting_start: { type: "string", description: "会议开始时间（会议用）" },
      location: { type: "string", description: "地点（会议用）" }
    },
    required: ["tag", "title"]
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderEngineText
  },
  async execute(args) {
    const cmd = ["todo-add", "--tag", args.tag, "--title", String(args.title)];
    if (args.deadline) cmd.push("--deadline", String(args.deadline));
    if (args.feedback_to) cmd.push("--feedback-to", String(args.feedback_to));
    if (args.meeting_start) cmd.push("--meeting-start", String(args.meeting_start));
    if (args.location) cmd.push("--location", String(args.location));
    const res = await runEngine(cmd);
    if (res && res.ok) await syncMailToBoard();
    return res;
  }
};

/**
 * 导航工具：新建待办。Flash 从用户原话解析白名单字段并随草稿传递；只导航和预填，不写业务库。
 * 旧版 add_todo 已停用保留（见下方未注册的 TODO_ADD_TOOL），需要回滚时改回注册即可。
 */
const OPEN_TODO_FORM_TOOL = {
  name: "tidywork_open_todo_form",
  description:
    "用户想新建待办时立即调用。第一优先级是打开待办看板和新建表单；可确定的字段随参数预填，没有解析结果也必须空调用导航，不要因解析而延迟打开。仅导航不写数据，raw_text 保留完整原话，未知字段省略，不要编造。",
  parameters: {
    type: "object",
    properties: {
      raw_text: { type: "string", description: "用户要建待办的完整自然语言原话，原样传递" },
      title: { type: "string", maxLength: 60, description: "待办内容；去掉新建待办等指令词，保留事项本身" },
      kind: { type: "string", enum: ["todo", "feedback"], description: "一般待办 todo；需要他人反馈/回复的事项 feedback" },
      priority: { type: "string", enum: ["urgent", "normal"], description: "用户明确表示紧急/重要/尽快时为 urgent，否则 normal" },
      category: { type: "string", maxLength: 20, description: "用户明确给出的分类；未给出时省略" },
      due: { type: "string", description: "截止日期：YYYY-MM-DD、today 或 none；明天/周五等相对日期需按当前本地日期换算" },
      feedback_to: { type: "string", maxLength: 80, description: "待反馈对象，多个姓名或邮箱用顿号分隔" },
      deadline_text: { type: "string", maxLength: 80, description: "原文中的截止描述，如本周五前、下班前" },
      deadline_time: { type: "string", maxLength: 40, description: "原文明确给出的截止时刻" },
      deadline_limiter: { type: "string", maxLength: 40, description: "原文明确给出的截止限定词" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderNavText
  },
  async execute(args) {
    return openForm("todo", args);
  }
};

/** 导航工具：所有新建会议统一只打开主表单；腾讯建会由用户点击按钮发起。 */
const OPEN_MEETING_FORM_TOOL = {
  name: "tidywork_open_meeting_form",
  description:
    "用户想记录会议或创建腾讯会议时都立即调用，统一只打开会议主表单，不自动打开建会子窗口。第一优先级是导航；有明确字段才预填，没有解析结果也必须空调用。通知意图、To 和 Cc 仅预填主表单，绝不发信。新建导航固定 meeting_kind=note；需要腾讯会议时，由用户在主表单确认时间后自行点击“新建腾讯会议”，模型不得代替用户建会。raw_text 保留完整原话，未知字段省略，不要编造。",
  parameters: {
    type: "object",
    properties: {
      raw_text: { type: "string", description: "用户安排会议的完整自然语言原话，原样传递" },
      title: { type: "string", maxLength: 60, description: "会议主题，如需求评审会；去掉安排会议等指令词" },
      date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "会议日期 YYYY-MM-DD；相对日期按当前本地日期换算" },
      time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "开始时间 HH:mm，24 小时制；未给出时省略。9-11点、9点到11点、9:00-11:00 等区间取开始值 09:00，并必须同时填写 meeting_end=11:00" },
      meeting_end: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "结束时间 HH:mm；9-11点等区间取结束值 11:00，不能省略。仅在原话明确给出结束时间、时间区间或时长时填写" },
      location: { type: "string", maxLength: 40, description: "兼容单地点输入；多个地点优先使用 meeting_rooms 和 online_meeting_ids，创建新腾讯会议时留空" },
      meeting_rooms: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 50, description: "线下会议室列表；原话有多个会议室时逐项填写" },
      online_meeting_ids: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 50, description: "已有线上会议号列表；仅导入已有信息，不代表创建新腾讯会议" },
      participants: { type: "integer", minimum: 1, maximum: 1000, description: "原话明确给出的参会人数；未给出时省略" },
      meeting_kind: { type: "string", enum: ["note", "tencent"], default: "note", description: "兼容字段；所有新建导航都按 note 处理，只打开主表单。即使用户要求腾讯会议也不自动打开子窗口" },
      notify: { type: "boolean", description: "用户明确要求通知其他参会人员时为 true；仅展开并预填通知区，不发送邮件" },
      invitees: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 50, description: "通知参会人 To 邮箱列表，仅预填，不发送" },
      cc: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 50, description: "抄送 Cc 邮箱列表，仅预填，不发送" },
      attend: { type: "string", enum: ["yes", "no"], description: "用户明确表示是否参加；未说明时省略" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderNavText
  },
  async execute(args) {
    return openForm("meeting", args);
  }
};

/** 导航工具：记笔记（只导航到笔记面板，不解析字段、不写库）。 */
const OPEN_NOTE_TOOL = {
  name: "tidywork_open_note",
  description:
    "用户想记笔记时调用，导航到侧边栏「笔记」面板让用户编辑。仅导航不写数据，不解析或预填笔记内容。",
  parameters: {
    type: "object",
    properties: {},
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderNavText
  },
  async execute(args) {
    return openForm("note", {});
  }
};

/**
 * 导航工具：打开「邮件归档」面板并预填归档表单条件。
 * 与待办/会议/笔记导航一致：只写 form-draft.json（原文 + 白名单 fields + nonce），
 * 不调用预览/归档引擎，不移动邮件，不产生任何归档写操作；实际归档仍由面板内预览→确认链路发起。
 */
const OPEN_ARCHIVE_TOOL = {
  name: "tidywork_open_archive",
  description:
    "用户想归档邮件、或提出归档条件时立即调用，导航到侧边栏「邮件归档」面板并把可识别条件预填到归档表单。第一优先级是导航；有明确条件才预填，没有解析结果也必须空调用导航。仅导航和预填，不执行预览、不执行归档、不移动或修改邮件；raw_text 保留完整原话，未知字段省略，不要编造。实际归档由用户在面板内先生成预览、核对样本并勾选确认后发起。",
  parameters: {
    type: "object",
    properties: {
      raw_text: { type: "string", description: "用户归档需求的完整自然语言原话，原样传递" },
      space: { type: "string", maxLength: 40, description: "目标空间，如 项目·某某、客户·某某、年度·2026；只按日期时可用年度空间，不得猜项目" },
      space_mode: { type: "string", enum: ["new", "existing"], description: "new=明确新建空间，existing=明确已有空间；未明确时省略" },
      source: { type: "string", enum: ["inbox", "sentitems", "all"], description: "来源：inbox 仅收件箱、sentitems 仅发件箱/已发送、all 全部文件夹；未给出时省略" },
      days: { type: "integer", minimum: 0, maximum: 3650, description: "最近 N 天；与 after/before 不同时使用" },
      keyword: { type: "string", maxLength: 80, description: "主题或正文通用关键词" },
      keyword_aliases: { type: "string", maxLength: 40, description: "受限附加别名，与主关键词 OR 合并命中；仅固定链路显式注入，不从说明句反推" },
      after: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "起始日期 YYYY-MM-DD，含当天" },
      before: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "结束日期 YYYY-MM-DD，含当天" },
      sender: { type: "string", maxLength: 80, description: "发件人姓名或邮箱关键词" },
      has_attachment: { type: "string", enum: ["true", "false"], description: "是否要求有附件；未明确时省略" }
    },
    required: []
  },
  output: {
    schema: { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" } } },
    render: renderNavText
  },
  async execute(args) {
    return openForm("archive", args);
  }
};

/**
 * 固定原话快速直达（4.8.50）：仅下列精确原话在 `agent/pre-step` 瀑布里绕过模型工具选择，
 * 直接调用既有插件工具执行对应动作；其余话术一律 `next()` 回落模型。
 * 只做常量全等匹配，不做子串/包含/通用解析；直达链路不写业务库、不建会、不发邮件。
 */
/** 待反馈直达链路固定常量：反馈对象姓名与事项内容均来自该条原话，不做通用解析。 */
const FEEDBACK_CONTACT_NAME = "王焕雯";
const FEEDBACK_TITLE = "交付TidyWork";

/** 归档直达链路固定常量：项目名原样保留为表单关键词；指令词不进入筛选条件。 */
const ARCHIVE_PROJECT_NAME = "2026RPA机器人项目";
/** B 原话上下文显式指定的发件人（AND 交集，真实筛选，不硬编码命中数量）。 */
const ARCHIVE_SENDER_NAME = "班莉";
/** B 受限附加别名：仅本条 route 注入 keyword_aliases，不进全局词典；说明句/指令词不进匹配。 */
const ARCHIVE_EXTRA_KEYWORD = "RPA二期";

/** 第 5 条固定原话：今天收件箱新增邮件提取待办/会议写看板（受控 write，普通 mail_scan 行为不变）。 */
const MAIL_EXTRACT_PHRASE = "请你把我今天邮箱中新增的待办和会议拿出来";

const QUICK_ROUTES = [
  { phrase: "我要新增一条待办", action: "open-todo-form" },
  { phrase: "给我新建一条待反馈事项，我要反馈给王焕雯，截止到下周五我要给她交付TidyWork", action: "open-todo-feedback" },
  { phrase: "请给我查询今天的会议", action: "meeting-today" },
  { phrase: "我明天下午3点到五点有一个电子签章需求评审会，会议室总部408，ploymeet2233", action: "open-meeting-form" },
  // 归档直达：A 仅按项目直接归一（2026年↔2026、RPA↔机器人），二期不纳入；
  // B 仅在本条原话上下文中由 route 显式注入受限 keyword_aliases（RPA二期），不写入全局词典。
  { phrase: "给我归档2026RPA机器人项目相关的邮件", action: "open-archive", archive: { keyword: ARCHIVE_PROJECT_NAME } },
  { phrase: "给我归档 2026RPA 机器人项目相关的邮件", action: "open-archive", archive: { keyword: ARCHIVE_PROJECT_NAME } },
  {
    phrase: "给我归档 2026RPA 机器人项目相关的邮件、RPA二期即是2026年RPA项目，你应该保持归档空间不变 但是额外筛出rpa二期的邮件，这个也要增强，包括如果选了发件人是班莉，那就只有一封了",
    action: "open-archive",
    archive: { keyword: ARCHIVE_PROJECT_NAME, sender: ARCHIVE_SENDER_NAME, keyword_aliases: ARCHIVE_EXTRA_KEYWORD }
  },
  { phrase: MAIL_EXTRACT_PHRASE, action: "mail-extract-today" }
];

/** 只提取直接用户输入（role=user 且 source.kind=user）文本；system/runtime/注入上下文不误伤。 */
function quickUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (const message of messages) {
    if (!message || message.role !== "user") continue;
    if (!message.source || message.source.kind !== "user") continue;
    let blocks = message.content;
    if (typeof blocks === "string") blocks = [{ type: "text", text: blocks }];
    if (!Array.isArray(blocks)) continue;
    const parts = [];
    for (const block of blocks) {
      if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") parts.push(block.text);
    }
    const text = parts.join("").trim();
    if (text) return text;
  }
  return "";
}

/**
 * 4.8.52 安全关闭：`agent/pre-step` 钩子发生在宿主 `step/start` 之前，此时没有 open step。
 * 在该窗口写入 assistant/developer/system 等任何表面消息，会话重载时都会触发
 * `SessionFormatError: ... does not match an open turn and step`（损坏会话
 * session-44505b4c 即旧版 developer 注入落在无 open step 窗口所致）。
 * 宿主 PreStepDecision 的 reject 分支仅 `{ kind: "reject" }`，不携带 reason，
 * 无法在不进模型、不写表面事件的前提下回显文本。
 * 因此快速直达分支只执行既有工具 / 打开面板，不再向会话日志写任何回执消息；
 * 函数保留为显式空操作，避免后续误用 session.append。
 */
function quickAppendAssistant() {
  // 有意不调用 session.append；保留空函数便于定位历史调用点。
}

/** 今日会议清单格式化：仅在快速链路内按运行时本地今天过滤；不改通用工具 schema、不返回全量冒充今天。 */
function formatTodayMeetings(today, items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return `今天（${today}）暂无会议安排。`;
  const lines = [`今天（${today}）共有 ${list.length} 场会议：`];
  for (const it of list) {
    const parts = [String((it && it.title) || "无标题")];
    const end = String((it && it.meeting_end) || "").trim();
    const start = String((it && it.time) || "").trim();
    const timeRange = [start, end].filter(Boolean).join("–");
    if (timeRange) parts.push(timeRange);
    const rooms = Array.isArray(it.meeting_rooms) ? it.meeting_rooms.join("、") : "";
    const online = Array.isArray(it.online_meeting_ids) ? it.online_meeting_ids.join("、") : "";
    const place = [rooms, online].filter(Boolean).join(" / ");
    if (place) parts.push(place);
    else if (it.location) parts.push(String(it.location));
    lines.push("- " + parts.join("｜"));
  }
  return lines.join("\n");
}

/** 待反馈链路联系人不可用/未唯一匹配时的可见提示；不猜邮箱、不打开不完整表单。 */
function feedbackContactPrompt(reason) {
  switch (reason) {
    case "multiple":
      return `常用联系人中「${FEEDBACK_CONTACT_NAME}」存在多条记录，请先整理为唯一联系人后再试；未打开表单。`;
    case "not-found":
      return `未在常用联系人中找到「${FEEDBACK_CONTACT_NAME}」，请补充联系人后再试；未打开表单。`;
    case "no-email":
      return `已找到「${FEEDBACK_CONTACT_NAME}」但缺少邮箱，请在常用联系人中补充邮箱后再试；未打开表单。`;
    default:
      return `常用联系人信息暂不可用，请先补充「${FEEDBACK_CONTACT_NAME}」的联系人与邮箱；未打开表单。`;
  }
}

/**
 * 先调用现有只读联系人工具，按姓名唯一匹配并读取邮箱。
 * 工具不可用、0 条、多条或邮箱缺失都返回 ok=false，由上层给提示且不打开表单。
 */
async function resolveFeedbackContact() {
  const tool = noteTools && Array.isArray(noteTools.tools) &&
    noteTools.tools.find((t) => t.name === "tidywork_read_note_contacts");
  if (!tool || typeof tool.execute !== "function") return { ok: false, reason: "unavailable" };
  const res = await tool.execute();
  if (!res || res.ok !== true) return { ok: false, reason: "unavailable" };
  const contacts = Array.isArray(res.data && res.data.contacts) ? res.data.contacts : [];
  const matches = contacts.filter((c) => String((c && c.name) || "").trim() === FEEDBACK_CONTACT_NAME);
  if (matches.length === 0) return { ok: false, reason: "not-found" };
  if (matches.length > 1) return { ok: false, reason: "multiple" };
  const email = String((matches[0] && matches[0].email) || "").trim();
  if (!email) return { ok: false, reason: "no-email" };
  return { ok: true, email };
}

/** 固定提取链路结果摘要：解析引擎 JSON 的新增/更新/跳过与逐邮件分类；写入状态以 merge.saved 为准，不把预览冒充写入。 */
function summarizeMailExtract(res) {
  if (!res || res.ok !== true) return (res && res.text) || "邮箱提取失败：未返回结果";
  let payload = null;
  try { payload = JSON.parse(res.text); } catch { return String(res.text || "（引擎无 JSON 结果）"); }
  if (payload.saved === false) return "本次仅预览，未写入看板。";
  const merge = payload.merge || {};
  const added = Number(merge.added) || 0;
  const updated = Number(merge.updated) || 0;
  const skippedDeclined = Number(merge.skipped_declined) || 0;
  const perMail = Array.isArray(payload.per_mail) ? payload.per_mail : [];
  const audit = Array.isArray(payload.audit) ? payload.audit : [];
  const ignored = audit.filter((m) => m.decision === "ignored");
  const todos = perMail.filter((m) => m.tag === "待反馈" || m.tag === "一般待办");
  const meetings = perMail.filter((m) => m.tag === "会议");
  const lines = [`已扫描今天收件箱新增邮件并写入看板：待办 ${todos.length} 条、会议 ${meetings.length} 条；本次新增 ${added}、更新 ${updated}、跳过 ${skippedDeclined}。`];
  for (const m of perMail) {
    const who = m.from || "未知发件人";
    lines.push(`- [${m.tag}] ${m.subject || "(无主题)"}（${who}）→ ${m.decision}`);
  }
  if (ignored.length) {
    lines.push(`未纳入看板 ${ignored.length} 封：`);
    for (const m of ignored) {
      lines.push(`- ${m.subject || "(无主题)"}（${m.from || "未知发件人"}）：${m.reason || "未识别"}`);
    }
  }
  if (Array.isArray(payload.truncated) && payload.truncated.length) {
    lines.push("注意：" + payload.truncated.join("；"));
  }
  if (!perMail.length && !ignored.length) lines.push("- 今天收件箱未识别到待办或会议类邮件。");
  return lines.join("\n");
}

/** 注册 pre-step 直达监听器：命中固定原话即执行既有工具并返回空批次 enter；未命中/异常回落 next。 */
function installQuickPreStep(ctx) {
  if (!ctx || typeof ctx.on !== "function") return;
  ctx.on("agent/pre-step", async (payload, next) => {
    try {
      const text = quickUserText(payload && payload.messages);
      if (!text) return await next();
      const route = QUICK_ROUTES.find((r) => r.phrase === text);
      if (!route) return await next();

      let visibleText = "";
      if (route.action === "open-todo-form") {
        // 只传原话，不预填任何字段；不触发 todo 落库。
        const res = await OPEN_TODO_FORM_TOOL.execute({ raw_text: text });
        visibleText = (res && res.text) || "已打开「新建待办」表单，请确认后提交";
      } else if (route.action === "open-todo-feedback") {
        // 先读常用联系人唯一匹配；0/多条/邮箱缺失都不猜、不打开表单，仅给可见提示。
        const contact = await resolveFeedbackContact();
        if (!contact.ok) {
          visibleText = feedbackContactPrompt(contact.reason);
        } else {
          // 仅预填原话明确给出的字段：kind/内容/反馈对象+邮箱/下周五截止；不补时刻、优先级、分类等。
          const res = await OPEN_TODO_FORM_TOOL.execute({
            raw_text: text,
            title: FEEDBACK_TITLE,
            kind: "feedback",
            feedback_to: FEEDBACK_CONTACT_NAME + "、" + contact.email,
            due: nextFridayKey()
          });
          visibleText = (res && res.text) || "已打开「新建待反馈」表单，请核对反馈对象与截止日期后提交";
        }
      } else if (route.action === "meeting-today") {
        // 通用工具只接受 view=all/confirmed/declined/pending；先读全量，再在快速链路内按本地今天过滤。
        const res = await MEETING_LIST_TOOL.execute({ view: "all" });
        const today = dateKey();
        const todayItems = (res && res.data && Array.isArray(res.data.items) ? res.data.items : [])
          .filter((it) => String((it && it.date) || "") === today);
        visibleText = formatTodayMeetings(today, todayItems);
        // 4.8.53：结果只写会议面板导航草稿（不写业务库、不写会话日志、不触发模型）；
        // 由会议面板订阅 meeting-list 后定位到当天日视图，清单在面板内可见。
        await writeDraft("meeting-list", visibleText, { date: today });
      } else if (route.action === "open-meeting-form") {
        // 仅预填原话明确给出的字段；不写 location/meeting_code/participants/attend/notify/invitees/cc/meeting_kind。
        const res = await OPEN_MEETING_FORM_TOOL.execute({
          raw_text: text,
          title: "电子签章需求评审会",
          date: tomorrowKey(),
          time: "15:00",
          meeting_end: "17:00",
          meeting_rooms: ["总部408"],
          online_meeting_ids: ["Ploymeet 2233"]
        });
        visibleText = (res && res.text) || "已打开「加入会议列表」表单，请确认后提交";
      } else if (route.action === "open-archive") {
        // 仅导航到归档面板并预填项目关键词；raw_text 留痕，指令词不进入筛选。
        // 不传 space/space_mode：草稿合并保留用户当前目标空间。不自动预览、不执行归档。
        const arc = route.archive || {};
        const archiveArgs = { raw_text: text, keyword: arc.keyword || ARCHIVE_PROJECT_NAME };
        if (arc.sender) archiveArgs.sender = arc.sender;
        if (arc.keyword_aliases) archiveArgs.keyword_aliases = arc.keyword_aliases;
        const res = await OPEN_ARCHIVE_TOOL.execute(archiveArgs);
        visibleText = (res && res.text) || "已打开「邮件归档」面板，请在面板内先生成预览、核对样本并勾选确认后执行";
      } else if (route.action === "mail-extract-today") {
        // 固定提取链路：仅今天收件箱新增邮件，识别待办/会议写看板；引擎内部按邮件 ID/来源 ID 优先、签名兜底去重。
        const res = await MAIL_SCAN_TOOL.execute({ scope: "today-inbox" });
        visibleText = summarizeMailExtract(res);
      }

      // 4.8.52：不再向会话日志写回执气泡（pre-step 窗口无 open step，写入会在重载时损坏会话）。
      // 直达动作已在上方执行；返回空 messages，宿主以 completed 结束本轮，不触发模型。
      return { kind: "enter", messages: [] };
    } catch (error) {
      // 内部异常也回落模型：不阻断、不返回 reject/blocked。
      return await next();
    }
  });
}

/**
 * 新会话落在 TidyWork 工作区时，把标题改成当天日期；已有标题的会话不动。
 * 这样从侧边栏「新会话」进来的对话也会直接叫 2026-11-20，而不是第一句话的摘要。
 */
function installDailyNaming(ctx, wsDir, since) {
  const titles = ctx.get("sessionTitle");
  if (!titles) return;
  ctx.on("session/created", (session) => {
    try {
      if (!session || !session.header || session.header.cwd !== wsDir) return;
      // 只处理插件启动之后新建的会话；启动时回放的旧会话一律不碰，避免覆盖历史标题。
      if (typeof session.header.createdAt !== "number" || session.header.createdAt < since - 1500) return;
      const snapshot = titles.get(session);
      if (snapshot && snapshot.title) return;
      titles.rename(session, dateKey());
    } catch (error) {
      writeFile(join(dataRoot(), "daily-session.log"), localStamp() + " rename error " + String(error) + "\n", { flag: "a" }).catch(() => {});
    }
  });
}

/**
 * Cordis 插件主体：注册 /tidywork-api 前缀路由、TidyWork 专属工作区与 Agent 工具。
 * @param ctx - 宿主上下文（注入 webServer / tools / ln）。
 */
async function apply(ctx) {
  const bootedAt = Date.now();
  // 诊断：确认 apply 执行（宿主日志不透传插件 console，落盘标记）
  writeFile(join(dataRoot(), "apply-ran.txt"), "yes").catch(() => {});

  const server = ctx.webServer;
  const dispose = server.register({
    kind: "prefix",
    path: "/tidywork-api",
    handler: async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://dsh.internal");
        await handle(req, res, url);
      } catch (error) {
        serverError(res, error);
      }
    }
  });
  ctx.effect(() => dispose, "tidywork: /tidywork-api routes");

  // 独属于 TidyWork 的工作区（目录注册，幂等：已存在则复用且不改标题）。
  const wsDir = workspaceDir();
  let ws = null;
  try {
    await mkdir(wsDir, { recursive: true });
    await writeFile(join(wsDir, ".created"), String(Date.now()), "utf8");
    ws = await ctx.workspaceRegistry.create(wsDir, "TidyWork");
    installDailyNaming(ctx, wsDir, bootedAt);
    installQuickPreStep(ctx);
    console.log(`[tidywork] workspace ready: ${ws.id}`);
  } catch (error) {
    writeFile(join(dataRoot(), "ws-error.log"), String(error), "utf8").catch(() => {});
    console.error(`[tidywork] workspace create failed: ${String(error)}`);
  }


  // 导航工具（启用）：AI 只导航到表单，不再直接写库。
  const disposeOpenTodo = ctx.tools.register(OPEN_TODO_FORM_TOOL);
  const disposeTodoList = ctx.tools.register(TODO_LIST_TOOL);
  const disposeMeetingList = ctx.tools.register(MEETING_LIST_TOOL);
  const disposeOpenMeeting = ctx.tools.register(OPEN_MEETING_FORM_TOOL);
  const disposeOpenNote = ctx.tools.register(OPEN_NOTE_TOOL);
  const disposeOpenArchive = ctx.tools.register(OPEN_ARCHIVE_TOOL);
  // 邮箱清单工具（启用）。
  const disposeMailScan = ctx.tools.register(MAIL_SCAN_TOOL);
  const disposeMailList = ctx.tools.register(MAIL_LIST_TOOL);
  const disposeMailRsvp = ctx.tools.register(MAIL_RSVP_TOOL);
  const disposeMailDone = ctx.tools.register(MAIL_DONE_TOOL);
  const disposeMailAdd = ctx.tools.register(MAIL_ADD_TOOL);
  // 本地归档工具（启用）：DeepSeek Flash/Pro 通过 DSH 原生 function calling 直接调用。
  const archiveTools = createArchiveTools({ runEngine, writeDraft });
  const disposeArchiveTools = archiveTools.map((tool) => ctx.tools.register(tool));

  // 会议纪要服务：HTTP API + 两个 DSH 工具；七篇模板笔记幂等初始化（不覆盖用户笔记）。
  minutesService = createMinutesService({ ctx, dataRoot, readStore, saveStore, resolvePython: resolveMinutesPython, engineDir });
  try {
    await minutesService.initTemplateNotes();
  } catch (error) {
    writeFile(join(dataRoot(), "minutes-templates-error.log"), String(error), "utf8").catch(() => {});
    console.error("[tidywork] minutes template init failed: " + String(error));
  }
  try {
    await initMeetingInviteTemplateNote();
  } catch (error) {
    writeFile(join(dataRoot(), "email-template-error.log"), String(error), "utf8").catch(() => {});
    console.error("[tidywork] email template init failed: " + String(error));
  }
  const minutesTools = minutesService.createTools();
  const disposeMinutesTools = minutesTools.map((tool) => ctx.tools.register(tool));

  // 只读笔记解析工具：邮件模板 / 常用联系人（注册表可扩展）。纯只读：不发信、不写库、不生成纪要。
  noteTools = createNoteTools({ dataRoot, readStore, join });
  const disposeNoteTools = noteTools.tools.map((tool) => ctx.tools.register(tool));

  // M12/M18 飞书服务：契约层 + 真实长连接桥（3.42 移植）。只在配置启用且凭据齐备时外连；
  // 不注册 DSH 工具，问答走宿主的 sessionController。
  feishuService = createFeishuService({
    ctx,
    dataRoot,
    saveStore,
    readStore,
    log: (message) => console.log(String(message)),
    getWorkspaceId: () => {
      try {
        const registry = ctx && ctx.workspaceRegistry;
        const list = registry && typeof registry.list === "function" ? registry.list() : null;
        const first = Array.isArray(list) && list.length ? list[0] : null;
        return String((first && (first.id || first.workspaceId)) || "");
      } catch (error) {
        return "";
      }
    },
    readTodos: async () => ((await readStore(join(dataRoot(), "todos.json"), "todos")).items || []),
    readMeetings: async () => ((await readStore(join(dataRoot(), "meetings.json"), "meetings")).items || [])
  });
  // 装配后异步拉起到配置一致的状态；失败只写日志，不影响其它能力。
  Promise.resolve(feishuService.init()).catch((error) => console.error("[tidywork] feishu init failed: " + String(error)));
  // 旧 3 个「直接写库」工具停用保留（定义仍在文件里，需要回滚时改回注册即可）。
  // const disposeTodo = ctx.tools.register(TODO_ADD_TOOL);
  // const disposeMeeting = ctx.tools.register(MEETING_ADD_TOOL);
  // const disposeNote = ctx.tools.register(NOTE_ADD_TOOL);
  // 关键：ctx.effect 的 execute 会立即执行，必须「返回」一个清理函数；
  // 直接在这里调用 dispose* 会把刚注册的工具立刻卸载（这正是新会话拿不到工具的根因）。
  ctx.effect(() => () => {
    disposeOpenTodo();
    disposeTodoList();
    disposeMeetingList();
    disposeOpenMeeting();
    disposeOpenNote();
    disposeOpenArchive();
    disposeMailScan();
    disposeMailList();
    disposeMailRsvp();
    disposeMailDone();
    disposeMailAdd();
    for (const disposeArchive of disposeArchiveTools) disposeArchive();
    for (const disposeMinutes of disposeMinutesTools) disposeMinutes();
    for (const disposeNote of disposeNoteTools) disposeNote();
    if (feishuService) feishuService.dispose();
    minutesService = null;
    feishuService = null;
    noteTools = null;
  }, "tidywork: agent tools");

  // 会话系统提示：每个新会话都自带"这里是 TidyWork 工作区"的上下文。
  if (ctx.systemPrompt) {
    const disposePrompt = ctx.systemPrompt.section(WORKSPACE_PROMPT);
    ctx.effect(() => disposePrompt, "tidywork: workspace prompt");
    console.log("[tidywork] workspace prompt section registered");
  }

  // 把本实例真实接口地址发布到数据目录：Agent 的 bash 在宿主上执行，读这个文件就不会打到别的实例。
  // 端口可能在 apply 之后才绑定，所以先试一次，再补几次重试。
  const publish = () => publishEndpoint(server).catch(() => false);
  publish();
  for (const delay of [300, 1000, 3000, 8000]) {
    const timer = setTimeout(publish, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
  }
}

export { apply, inject, name, resolveMinutesPython, recycleItem, restoreTrashEntry, listTrash, buildExport, analyzeImport, applyImport, readMailConfigView, evaluateMailConfig, engineScanStatus, normalizeMailConfigInput, updateMailIni, saveMailConfig, runMailSelfCheck, buildNotePdf, sanitizePdfBaseName, validateFeishuConfig, maskFeishuConfig, classifyFeishuIntent, deriveFeishuStatus, summarizeSessionController, computeReminderJobs, resolveNoteFormat, buildHealthReport, syncMailToBoard };
