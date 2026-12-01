// TidyWork · M12 飞书条件能力（隔离实现，默认 off）
// 职责：在不接入真实飞书租户的前提下，落地可离线验证的配置校验、凭据掩码、降级分流、
// 会话服务契约核查、消息意图归类、提醒规则纯函数、卡片降级/长消息拆分与生命周期清理。
//
// 硬边界：
//  - 不打包 3.42 vendor lark-sdk；不建立 WebSocket；不发起任何 open-apis 请求；不发真实消息。
//  - 不新增 DSH Agent 工具；不复活三直写 add；不回写笔记/模板/联系人正文/format/versions。
//  - 未启用 / 缺 SDK / 缺会话服务 / 出口未审批时，相关端点返回明确 feature-disabled 口径，
//    不引用未定义符号导致运行期崩溃；隔离桩通过不等于企业联调通过。
//  - secret 只在内存与 0600 配置文件中存在；视图、响应、日志、导出清单一律掩码。
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ID_RE = /^cli_[0-9a-f]{16}$/i;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** 3.42 会话桥接依赖的宿主服务方法契约（R1 核查口径）。 */
export const SESSION_METHODS = ["create", "state", "prompt", "wait", "rename"];

const REASON = {
  DISABLED: "feature-disabled",
  NO_CREDENTIALS: "no-enterprise-credentials",
  MISSING_SDK: "sdk-unverified",
  SESSION_CONTRACT: "blocked:session-contract",
  WHITELIST_UNSET: "whitelist-unset",
  EGRESS: "egress-not-approved",
};

const DEFAULTS = {
  enabled: false,
  appId: "",
  appSecret: "",
  whitelist: [],
  dailyAt: null,
  todoAt: null,
  meetingLeadMinutes: 15,
  quietStart: null,
  quietEnd: null
};

function isBlank(v) {
  return v == null || String(v).trim() === "";
}

function validHhmm(v) {
  return typeof v === "string" && HHMM_RE.test(v);
}

/**
 * 配置校验纯函数。返回 { ok, errors: {field: msg}, value: 规范化后的值 }。
 * enabled=false 时字段可选；enabled=true 时 appId/appSecret/whitelist 必填且格式合法。
 */
export function validateFeishuConfig(input) {
  const src = input && typeof input === "object" ? input : {};
  const errors = {};
  const value = {
    enabled: Boolean(src.enabled),
    appId: String(src.appId || "").trim(),
    appSecret: String(src.appSecret || ""),
    whitelist: Array.isArray(src.whitelist) ? src.whitelist.map((x) => String(x).trim()).filter(Boolean) : [],
    dailyAt: src.dailyAt ? String(src.dailyAt) : null,
    todoAt: src.todoAt ? String(src.todoAt) : null,
    meetingLeadMinutes: Number(src.meetingLeadMinutes == null ? 15 : src.meetingLeadMinutes),
    quietStart: src.quietStart ? String(src.quietStart) : null,
    quietEnd: src.quietEnd ? String(src.quietEnd) : null
  };

  if (value.dailyAt && !validHhmm(value.dailyAt)) errors.dailyAt = "dailyAt 须为 HH:mm";
  if (value.todoAt && !validHhmm(value.todoAt)) errors.todoAt = "todoAt 须为 HH:mm";
  if (!Number.isFinite(value.meetingLeadMinutes) || value.meetingLeadMinutes < 0 || value.meetingLeadMinutes > 480) {
    errors.meetingLeadMinutes = "会前提醒分钟数须在 0–480";
  }
  if (value.quietStart && !validHhmm(value.quietStart)) errors.quietStart = "免打扰开始须为 HH:mm";
  if (value.quietEnd && !validHhmm(value.quietEnd)) errors.quietEnd = "免打扰结束须为 HH:mm";
  if ((value.quietStart && !value.quietEnd) || (!value.quietStart && value.quietEnd)) {
    errors.quietWindow = "免打扰窗口须同时设置开始与结束";
  }

  if (value.enabled) {
    if (!APP_ID_RE.test(value.appId)) errors.appId = "appId 须为 cli_ 前缀 + 16 位十六进制";
    if (isBlank(value.appSecret)) errors.appSecret = "启用时 appSecret 必填";
    if (value.whitelist.length === 0) errors.whitelist = "启用时白名单不得为空";
  }

  return { ok: Object.keys(errors).length === 0, errors, value };
}

/** 配置掩码视图：appSecret 不回显；白名单保留原文（非凭据），其余字段透传。 */
export function maskFeishuConfig(config) {
  const c = config || DEFAULTS;
  return {
    enabled: Boolean(c.enabled),
    appId: c.appId || "",
    appSecret: isBlank(c.appSecret) ? "" : "••••" + String(c.appSecret).slice(-2),
    whitelist: Array.isArray(c.whitelist) ? c.whitelist : [],
    dailyAt: c.dailyAt || null,
    todoAt: c.todoAt || null,
    meetingLeadMinutes: c.meetingLeadMinutes,
    quietStart: c.quietStart || null,
    quietEnd: c.quietEnd || null
  };
}

/** 消息意图归类纯函数：help / daily / todo / question / unknown；不产生真实发送。 */
export function classifyFeishuIntent(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return "unknown";
  if (/帮助|help|怎么用|使用说明/.test(t)) return "help";
  if (/早报|日报|daily|新闻汇总/.test(t)) return "daily";
  if (/待办|todo|提醒|任务/.test(t)) return "todo";
  if (/问答|请问|为什么|怎么|吗|呢|？|\?/.test(t)) return "question";
  return "unknown";
}

/** 长消息按字符上限拆分；不丢内容，不带凭据。 */
export function splitLongMessage(text, limit) {
  const max = Number(limit) > 0 ? Number(limit) : 2000;
  const src = String(text || "");
  if (src.length <= max) return [src];
  const parts = [];
  for (let i = 0; i < src.length; i += max) parts.push(src.slice(i, i + max));
  return parts;
}

/** 卡片发送失败时的纯文本降级：去掉卡片结构，保留可读正文。 */
export function composeFallbackText(cardBody) {
  if (typeof cardBody === "string") return cardBody;
  if (cardBody && typeof cardBody === "object") {
    return [cardBody.title, cardBody.text, cardBody.content].filter((x) => typeof x === "string" && x).join("\n");
  }
  return "";
}

/**
 * 会话服务契约核查（R1）：只读检查宿主是否注入 sessionController，以及
 * create/state/prompt/wait/rename 方法是否齐备；不调用这些方法。
 */
export function summarizeSessionController(ctx) {
  let controller = null;
  try {
    // 宿主 ctx 代理在未注入对应属性时 getter 会抛错；必须捕获并按缺失降级，不能让异常冒泡成 500。
    controller = ctx && ctx.sessionController;
  } catch {
    controller = null;
  }
  if (!controller || typeof controller !== "object") {
    return { present: false, service: "sessionController", missing_methods: SESSION_METHODS.slice() };
  }
  const missing = SESSION_METHODS.filter((m) => typeof controller[m] !== "function");
  return { present: missing.length === 0, service: "sessionController", missing_methods: missing };
}

/** 本地状态派生：不联网、不探测真实租户。返回降级原因码与掩码后状态。 */
export function deriveFeishuStatus({ config, sdkAvailable, sessionController }) {
  const validation = validateFeishuConfig(config);
  const degraded = [];
  if (!config || !config.enabled) degraded.push(REASON.DISABLED);
  if (config && config.enabled && !validation.ok) degraded.push(REASON.NO_CREDENTIALS);
  if (!sdkAvailable) degraded.push(REASON.MISSING_SDK);
  if (!sessionController.present) degraded.push(REASON.SESSION_CONTRACT);
  const configured = Boolean(config && config.enabled && validation.ok && sessionController.present && sdkAvailable);
  return {
    enabled: Boolean(config && config.enabled),
    configured,
    degraded,
    session_contract: sessionController,
    sdk: sdkAvailable ? "bundled" : "missing-sdk",
    network: "not-connected",
    reason_codes: degraded,
    config: maskFeishuConfig(config)
  };
}

/** 免打扰窗口判定：now 为 HH:mm；窗口为空视为不静音。 */
function inQuietWindow(hhmm, quietStart, quietEnd) {
  if (!validHhmm(quietStart) || !validHhmm(quietEnd)) return false;
  return hhmm >= quietStart && hhmm < quietEnd;
}

/**
 * 提醒规则纯函数：按 dailyAt/todoAt 计算到期任务；免打扰窗口内不触发。
 * state 记录上次发送时点，避免同分钟重复触发；不注册真实定时器。
 */
export function computeReminderJobs({ config, now, state }) {
  const c = config || DEFAULTS;
  if (!c.enabled) return [];
  const hhmm = now && typeof now === "string" ? now.slice(0, 5) : null;
  const last = state || {};
  const jobs = [];
  if (c.dailyAt && hhmm === c.dailyAt && !inQuietWindow(hhmm, c.quietStart, c.quietEnd) && last.lastDailyAt !== c.dailyAt) {
    jobs.push({ kind: "daily", at: c.dailyAt });
  }
  if (c.todoAt && hhmm === c.todoAt && !inQuietWindow(hhmm, c.quietStart, c.quietEnd) && last.lastTodoAt !== c.todoAt) {
    jobs.push({ kind: "todo", at: c.todoAt });
  }
  return jobs;
}

/**
 * 工厂：装配隔离飞书服务。注入 dataRoot 与持久化原语；不注册任何 DSH 工具。
 * @param {object} deps { ctx, dataRoot, saveStore, readStore }
 */
export function createFeishuService(deps) {
  const ctx = (deps && deps.ctx) || {};
  const dataRoot = (deps && deps.dataRoot) || (() => "");
  const saveStore = deps && deps.saveStore;
  const readStore = deps && deps.readStore;
  const timers = [];

  const feishuDir = () => join(typeof dataRoot === "function" ? dataRoot() : dataRoot, "feishu");
  const configFile = () => join(feishuDir(), "config.json");
  const stateFile = () => join(feishuDir(), "state.json");

  async function readJson(file, fallback) {
    try {
      const raw = await readFile(file, "utf8");
      return JSON.parse(raw);
    } catch (error) {
      return fallback;
    }
  }

  async function persistJson(file, data) {
    if (saveStore) return saveStore(file, data);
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

  function sdkAvailable() {
    // 隔离口径：本包不打包 lark-sdk；vendor 内不存在 SDK 即降级 missing-sdk。
    try {
      const libDir = dirname(fileURLToPath(import.meta.url));
      return existsSync(join(libDir, "vendor", "lark", "lark-sdk.cjs"));
    } catch (error) {
      return false;
    }
  }

  async function loadConfig() {
    const stored = await readJson(configFile(), null);
    return Object.assign({}, DEFAULTS, stored || {});
  }

  function currentStatus() {
    const controller = summarizeSessionController(ctx);
    return deriveFeishuStatus({ config: cachedConfig, sdkAvailable: sdkAvailable(), sessionController: controller });
  }

  let cachedConfig = DEFAULTS;

  async function refreshConfig() {
    cachedConfig = await loadConfig();
    return cachedConfig;
  }

  /** 门控判定：返回 { allowed, reason }。所有判定均为本地静态条件，不联网。 */
  function gate() {
    const status = currentStatus();
    if (!status.enabled) return { allowed: false, reason: REASON.DISABLED };
    if (status.degraded.includes(REASON.NO_CREDENTIALS)) return { allowed: false, reason: REASON.NO_CREDENTIALS };
    if (status.degraded.includes(REASON.MISSING_SDK)) return { allowed: false, reason: REASON.MISSING_SDK };
    if (status.degraded.includes(REASON.SESSION_CONTRACT)) return { allowed: false, reason: REASON.SESSION_CONTRACT };
    // R3 网络出口审批尚未取得：真实联通测试在隔离期一律不允许发起。
    return { allowed: false, reason: REASON.EGRESS };
  }

  async function handleApi(req, res, url, helpers) {
    const { readBody: readBodyFn, sendJson: sendJsonFn, serverError: serverErrorFn } = helpers || {};
    const segs = url.pathname.split("/").filter(Boolean);
    if (segs[0] !== "tidywork-api" || segs[1] !== "feishu") return false;
    const action = segs[2];

    try {
      await refreshConfig();

      if (req.method === "GET" && action === "status") {
        sendJsonFn(res, 200, { ok: true, data: currentStatus() });
        return true;
      }

      if (req.method === "POST" && action === "config") {
        const body = JSON.parse(await readBodyFn(req) || "{}");
        const result = validateFeishuConfig(body);
        if (!result.ok) {
          sendJsonFn(res, 422, { ok: false, error: "配置校验未通过", error_code: "invalid-config", errors: result.errors });
          return true;
        }
        await persistJson(configFile(), result.value);
        cachedConfig = result.value;
        sendJsonFn(res, 200, { ok: true, data: maskFeishuConfig(result.value) });
        return true;
      }

      if (req.method === "POST" && action === "test") {
        const g = gate();
        if (!g.allowed) {
          sendJsonFn(res, 409, { ok: false, error: "飞书能力当前未满足启用条件", error_code: g.reason, network: "not-connected" });
          return true;
        }
        // 隔离期不可达：保留分支口径，不发起 open-apis 请求。
        sendJsonFn(res, 409, { ok: false, error: "真实联调条件未满足", error_code: REASON.EGRESS, network: "not-connected" });
        return true;
      }

      if (req.method === "POST" && action === "ask") {
        const controller = summarizeSessionController(ctx);
        if (!controller.present) {
          sendJsonFn(res, 409, { ok: false, error: "当前运行环境未提供桥接会话服务", error_code: REASON.SESSION_CONTRACT, missing_methods: controller.missing_methods });
          return true;
        }
        const g = gate();
        if (!g.allowed) {
          sendJsonFn(res, 409, { ok: false, error: "飞书能力当前未满足启用条件", error_code: g.reason });
          return true;
        }
        // 会话契约未核查通过前，不引用 controller.* 未定义符号，也不用 llm.stream 顶替会话契约。
        sendJsonFn(res, 409, { ok: false, error: "真实联调条件未满足", error_code: REASON.EGRESS });
        return true;
      }

      sendJsonFn(res, 404, { ok: false, error: "feishu route not found" });
      return true;
    } catch (error) {
      if (serverErrorFn) serverErrorFn(res, error);
      else sendJsonFn(res, 500, { ok: false, error: String(error && error.message || error) });
      return true;
    }
  }

  function dispose() {
    for (const t of timers) {
      try { clearInterval(t); clearTimeout(t); } catch (e) {}
    }
    timers.length = 0;
  }

  return {
    handleApi,
    dispose,
    getStatus: currentStatus,
    computeReminderJobs: (now, state) => computeReminderJobs({ config: cachedConfig, now, state }),
    summarizeSessionController: () => summarizeSessionController(ctx)
  };
}
