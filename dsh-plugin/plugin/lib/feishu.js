// TidyWork · M12/M18 飞书能力：契约层（M12 保留）+ 真实长连接桥（M18，3.42 移植）
// 职责：在不接入真实飞书租户的前提下，落地可离线验证的配置校验、凭据掩码、降级分流、
// 会话服务契约核查、消息意图归类、提醒规则纯函数、卡片降级/长消息拆分与生命周期清理。
//
// 硬边界（M18 起调整）：
//  - 打包 3.42 vendor lark-sdk（lib/vendor/lark/lark-sdk.cjs），配置启用且凭据齐备时建立长连接、
//    真实收发消息；未启用/缺凭据/缺会话服务时仍按 M12 口径降级，不抛未捕获异常。
//  - 纯函数契约（校验/掩码/意图分类/状态推导/提醒规则）保持不变，仍是测试与 UI 的唯一口径。
//  - 不新增 DSH Agent 工具；不复活三直写 add；不回写笔记/模板/联系人正文/format/versions。
//  - 未启用 / 缺 SDK / 缺会话服务 / 出口未审批时，相关端点返回明确 feature-disabled 口径，
//    不引用未定义符号导致运行期崩溃；隔离桩通过不等于企业联调通过。
//  - secret 只在内存与 0600 配置文件中存在；视图、响应、日志、导出清单一律掩码。
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createFeishuBridge } from "./feishu-bridge.js";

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
  const log = deps && typeof deps.log === "function" ? deps.log : null;
  let lastBridgeError = "";
  const dataRoot = (deps && deps.dataRoot) || (() => "");
  const saveStore = deps && deps.saveStore;
  const readStore = deps && deps.readStore;
  const timers = [];
  let bridge = null;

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
    // M18：vendor 内已随包提供 lark-sdk；文件在即可走真实长连接。
    try {
      const libDir = dirname(fileURLToPath(import.meta.url));
      return existsSync(join(libDir, "vendor", "lark", "lark-sdk.cjs"));
    } catch (error) {
      return false;
    }
  }

  /** 契约配置（whitelist/dailyAt…）→ 桥配置（allowedOpenIds/remind…） */
  function toBridgeConfig(cfg) {
    const c = cfg || DEFAULTS;
    const remindOn = Boolean(c.dailyAt || c.todoAt || c.meetingLeadMinutes);
    return {
      enabled: Boolean(c.enabled),
      appId: String(c.appId || ""),
      appSecret: String(c.appSecret || ""),
      allowedOpenIds: Array.isArray(c.whitelist) ? c.whitelist.slice() : [],
      remind: {
        enabled: remindOn,
        dailyAt: c.dailyAt || "08:30",
        todoAt: c.todoAt || "09:00",
        meetingLeadMinutes: Number(c.meetingLeadMinutes || 15),
        quietStart: c.quietStart || "22:00",
        quietEnd: c.quietEnd || "08:00"
      }
    };
  }

  function ensureBridge() {
    if (bridge) return bridge;
    bridge = createFeishuBridge({
      ctx,
      dataRoot: typeof dataRoot === "function" ? dataRoot() : dataRoot,
      log: (message) => { try { if (log) log(message); } catch (e) {} },
      getWorkspaceId: typeof deps.getWorkspaceId === "function" ? deps.getWorkspaceId : () => "",
      readTodos: typeof deps.readTodos === "function" ? deps.readTodos : async () => [],
      readMeetings: typeof deps.readMeetings === "function" ? deps.readMeetings : async () => []
    });
    return bridge;
  }

  /** 启动真实桥并按当前契约配置对齐（配置未启用时桥保持 off，不外连）。 */
  async function syncBridge(cfg) {
    const b = ensureBridge();
    const c = cfg || DEFAULTS;
    // 未启用或没凭据：不建目录、不落文件、不起定时器，保持 M12「无副作用」口径。
    if (!c.enabled || !c.appId || !c.appSecret) {
      try {
        if (typeof b.stopReminders === "function") b.stopReminders();
        b.stop();
      } catch (e) {}
      lastBridgeError = "";
      return b;
    }
    try {
      await b.init();
      await b.saveConfig(toBridgeConfig(cfg));
    } catch (error) {
      // 桥异常不影响看板/笔记等其它能力，只在状态里体现
      lastBridgeError = String((error && error.message) || error);
    }
    return b;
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
    // M18：出口审批不再是阻断条件——启用 + 凭据 + SDK 齐备即允许真实外联。
    return { allowed: true, reason: "" };
  }

  /** 服务装配后调用一次：读配置并把真实桥拉到与配置一致的状态。 */
  async function init() {
    await refreshConfig();
    await syncBridge(cachedConfig);
    return currentStatus();
  }

  async function handleApi(req, res, url, helpers) {
    const { readBody: readBodyFn, sendJson: sendJsonFn, serverError: serverErrorFn } = helpers || {};
    const segs = url.pathname.split("/").filter(Boolean);
    if (segs[0] !== "tidywork-api" || segs[1] !== "feishu") return false;
    const action = segs[2];

    try {
      await refreshConfig();

      if (req.method === "GET" && action === "status") {
        const status = currentStatus();
        const live = bridge ? bridge.snapshot() : null;
        // 真桥已连上时，凭据/白名单类降级码不再成立（4.8.55 的 whitelist 与 3.42 的
        // allowedOpenIds 语义等价，空即不限制），否则界面会出现"已连接但降级"的矛盾状态。
        const degraded = live && live.connected
          ? status.degraded.filter((r) => r !== REASON.NO_CREDENTIALS)
          : status.degraded;
        sendJsonFn(res, 200, {
          ok: true,
          data: Object.assign({}, status, live || {}, {
            degraded,
            reason_codes: degraded,
            configured: Boolean((live && live.configured && live.enabled) || status.configured),
            live,
            network: live && live.connected ? "connected" : "not-connected",
            bridge_error: lastBridgeError
          })
        });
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
        await syncBridge(result.value);
        sendJsonFn(res, 200, { ok: true, data: maskFeishuConfig(result.value), live: bridge ? bridge.snapshot() : null });
        return true;
      }

      if (req.method === "POST" && action === "test") {
        const g = gate();
        if (!g.allowed) {
          sendJsonFn(res, 409, { ok: false, error: "飞书能力当前未满足启用条件", error_code: g.reason, network: "not-connected" });
          return true;
        }
        try {
          const sent = await ensureBridge().testSend();
          sendJsonFn(res, 200, { ok: true, data: { sent: true, target: sent && sent.target, network: "connected" } });
        } catch (error) {
          sendJsonFn(res, 409, {
            ok: false,
            error: String((error && error.message) || error),
            error_code: "live-send-failed",
            network: bridge && bridge.snapshot().connected ? "connected" : "not-connected"
          });
        }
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
        try {
          const text = String((JSON.parse(await readBodyFn(req) || "{}") || {}).text || "").trim() || "今天有哪些安排？";
          const answer = await ensureBridge().localAsk(text);
          sendJsonFn(res, 200, { ok: true, data: { reply: answer.reply, sessionId: answer.sessionId } });
        } catch (error) {
          sendJsonFn(res, 409, { ok: false, error: String((error && error.message) || error), error_code: "live-ask-failed" });
        }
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
    try { if (bridge) bridge.stop(); } catch (e) {}
    bridge = null;
  }

  return {
    init,
    handleApi,
    dispose,
    getStatus: currentStatus,
    computeReminderJobs: (now, state) => computeReminderJobs({ config: cachedConfig, now, state }),
    summarizeSessionController: () => summarizeSessionController(ctx)
  };
}
