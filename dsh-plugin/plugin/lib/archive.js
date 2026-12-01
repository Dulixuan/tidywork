// TidyWork 本地归档：DSH 原生 Agent 工具与 HTTP API。
// 所有写库行为都通过 Python 引擎，Node 侧不直接打开 SQLite。

import { join, resolve, sep } from "node:path";

/** 附件路径必须落在归档库根目录之内，阻止路径穿越。 */
function require_attachResolve(root, rel) {
  if (!root || !rel) return null;
  const abs = resolve(root, String(rel));
  const rootAbs = resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) return null;
  return abs;
}

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { ok: { type: "boolean" }, text: { type: "string" }, data: { type: "object" } }
};

function renderArchiveText(_args, value) {
  return [{ type: "text", text: value && value.text ? value.text : "（归档引擎无输出）" }];
}

async function runArchiveJson(runEngine, cmd) {
  const res = await runEngine([...cmd, "--format", "json"], { timeout: 30 * 60 * 1000 });
  if (!res || !res.ok) return { ok: false, text: res ? res.text : "归档引擎无输出" };
  try {
    const data = JSON.parse(res.text);
    if (!data.success) return { ok: false, text: data.error || data.markdown || "归档操作失败", data };
    return { ok: true, text: data.markdown || "操作完成", data };
  } catch (error) {
    return { ok: false, text: "归档引擎返回格式不正确：" + String(error && error.message || error) };
  }
}

function put(cmd, key, value) {
  if (value === undefined || value === null || value === "") return;
  cmd.push(key, Array.isArray(value) ? value.join(",") : String(value));
}

function putBool(cmd, key, value) {
  if (typeof value === "boolean") cmd.push(key, value ? "true" : "false");
}

function previewCommand(args = {}) {
  const cmd = ["archive-preview"];
  put(cmd, "--text", args.raw_text);
  put(cmd, "--space", args.space);
  put(cmd, "--source", args.source);
  put(cmd, "--days", args.days);
  put(cmd, "--after", args.after);
  put(cmd, "--before", args.before);
  put(cmd, "--sender", args.sender);
  put(cmd, "--recipient", args.recipient);
  put(cmd, "--domain", args.domain);
  put(cmd, "--subject-kw", args.subject_kw);
  put(cmd, "--body-kw", args.body_kw);
  put(cmd, "--keyword", args.keyword);
  put(cmd, "--keyword-aliases", args.keyword_aliases);
  put(cmd, "--att-ext", args.att_ext);
  put(cmd, "--importance", args.importance);
  put(cmd, "--space-mode", args.space_mode);
  put(cmd, "--limit", args.limit);
  putBool(cmd, "--has-attachment", args.has_attachment);
  putBool(cmd, "--unread", args.unread);
  putBool(cmd, "--flagged", args.flagged);
  return cmd;
}

function searchCommand(args = {}) {
  const cmd = ["archive-search"];
  put(cmd, "--q", args.q);
  put(cmd, "--space", args.space);
  put(cmd, "--after", args.after);
  put(cmd, "--before", args.before);
  put(cmd, "--sender", args.sender);
  put(cmd, "--limit", args.limit);
  putBool(cmd, "--unread", args.unread);
  putBool(cmd, "--has-attachment", args.has_attachment);
  return cmd;
}

const PREVIEW_PROPERTIES = {
  raw_text: { type: "string", description: "用户归档需求原话，原样保留用于留痕；不作为筛选条件反推" },
  space: { type: "string", description: "目标空间，如 项目·某某、客户·某某、年度·2026；只按日期时可用年度空间，不得猜项目" },
  space_mode: { type: "string", enum: ["new", "existing"], description: "目标空间口径：new 明确新建、existing 明确已有；省略由后端按本地库判定" },
  source: { type: "array", items: { type: "string" }, description: "来源：inbox、sentitems；可两个都传；all 表示全部文件夹" },
  days: { type: "number", description: "最近 N 天；与 after/before 不同时使用" },
  after: { type: "string", description: "起始日期 YYYY-MM-DD，含当天" },
  before: { type: "string", description: "结束日期 YYYY-MM-DD，含当天" },
  sender: { type: "string", description: "发件人姓名或邮箱关键词" },
  recipient: { type: "string", description: "收件人/抄送人关键词" },
  domain: { type: "string", description: "发件人域名，如 example.com" },
  subject_kw: { type: "string", description: "主题关键词" },
  body_kw: { type: "string", description: "关键词；预览仅在主题/发件人等元数据中匹配，不下载正文全文" },
  keyword: { type: "string", description: "主题/发件人等元数据通用关键词" },
  keyword_aliases: { type: "string", description: "受限附加别名，与主关键词 OR 合并命中；仅固定链路显式注入，不反推说明句" },
  has_attachment: { type: "boolean", description: "是否要求有附件" },
  att_ext: { type: "string", description: "附件扩展名，如 pdf" },
  importance: { type: "string", enum: ["High", "Normal", "Low"], description: "重要程度" },
  unread: { type: "boolean", description: "true 仅未读，false 仅已读" },
  flagged: { type: "boolean", description: "true 仅星标/旗标邮件" },
  limit: { type: "number", description: "兼容保留；冻结批次上限为每批 100 封，超出部分以 overflow 提示" }
};

const SEARCH_PROPERTIES = {
  q: { type: "string", description: "主题、正文、发件人或收件人全文关键词；留空表示按其他条件列邮件" },
  space: { type: "string", description: "归档空间名称" },
  after: { type: "string", description: "起始日期 YYYY-MM-DD" },
  before: { type: "string", description: "结束日期 YYYY-MM-DD" },
  sender: { type: "string", description: "发件人姓名或邮箱" },
  unread: { type: "boolean", description: "true 仅未读，false 仅已读" },
  has_attachment: { type: "boolean", description: "是否含附件" },
  limit: { type: "number", description: "最多返回多少封，默认 50" }
};

export function createArchiveTools({ runEngine, writeDraft }) {
  const call = (cmd) => runArchiveJson(runEngine, cmd);
  const tools = [
    {
      name: "tidywork_open_archive_panel",
      description: "打开 DSH 侧边栏「邮件归档」面板。用户想浏览归档空间、归档面板或本地邮件列表时调用；不执行归档。",
      parameters: { type: "object", properties: {}, required: [] },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute() {
        await writeDraft("archive", "");
        return { ok: true, text: "已打开「邮件归档」面板。" };
      }
    },
    {
      name: "tidywork_archive_preview",
      description: "面板内显式发起的只读预览工具。只按结构化条件扫描邮箱；raw_text 仅原样留痕，不反推筛选条件。返回总命中、冻结本批（≤100）、溢出数量、样本和预览编号。不得把它当执行工具；条件变化后必须重新预览。",
      parameters: { type: "object", properties: PREVIEW_PROPERTIES, required: [] },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute(args) { return call(previewCommand(args)); }
    },
    {
      name: "tidywork_archive_run",
      description: "执行真归档：先把 .eml 原文、索引、空间关联和全部附件保存到本地并逐项校验；本地全部成功后才按账号/文件夹/UIDVALIDITY/UID 复核身份并永久删除服务器邮件，删除后复查不存在。任何本地失败都不会删除服务器邮件，本地归档也不会被服务器清理。只有用户在最新预览之后明确说“确认归档/继续执行”时才允许调用，confirmed 必须为 true，并传该次预览编号。space 是最终确认的归档去向（已有或新建），只二次确认目标，不触发重新预览或邮箱扫描；空间与预览不同也沿用原冻结快照；省略时沿用预览确认空间。禁止未预览、条件已变化、用户未确认时调用。",
      parameters: {
        type: "object",
        properties: {
          preview_token: { type: "string", description: "最近一次归档预览返回的预览编号" },
          confirmed: { type: "boolean", description: "仅用户明确确认后为 true" },
          space: { type: "string", description: "最终确认归档空间名称（已有或新建）；只绑定本次 job 与保存去向，不重新扫描；省略则沿用预览空间" },
          excluded: { type: "array", items: { type: "string" }, description: "本批要排除的 exclusion_key 列表；只能排除当前快照内的邮件，不删服务器或本地既有数据" }
        },
        required: ["preview_token", "confirmed"]
      },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute(args) {
        if (!args || args.confirmed !== true) return { ok: false, text: "未收到明确确认，未执行归档。请先预览并等待用户确认。" };
        const cmd = ["archive-run", "--preview-token", String(args.preview_token || "")];
        put(cmd, "--space", args && args.space);
        put(cmd, "--excluded", Array.isArray(args.excluded) ? args.excluded : []);
        return call(cmd);
      }
    },
    {
      name: "tidywork_archive_job",
      description: "查询本地归档任务的进度和最终报告。用户问“归档到哪了/结果如何”时调用；id 可省略，省略时看最近一次任务。",
      parameters: { type: "object", properties: { id: { type: "string", description: "归档任务编号" } }, required: [] },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute(args) { const cmd = ["archive-job"]; put(cmd, "--id", args && args.id); return call(cmd); }
    },
    {
      name: "tidywork_archive_list_spaces",
      description: "列出本地归档空间、邮件数量与空间占用，不连接邮箱。用户问有哪些项目/客户/年度归档空间时调用。",
      parameters: { type: "object", properties: {}, required: [] },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute() { return call(["archive-space-list"]); }
    },
    {
      name: "tidywork_archive_search",
      description: "只检索本地已归档邮件，不连接 QQ 邮箱。可按全文关键词、空间、日期、发件人、已读和附件筛选；用户查历史归档时优先用它，不要用邮箱在线扫描。",
      parameters: { type: "object", properties: SEARCH_PROPERTIES, required: [] },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute(args) { return call(searchCommand(args)); }
    },
    {
      name: "tidywork_archive_detail",
      description: "读取一封本地归档邮件的正文、收发件人、时间、附件清单和原文路径，不连接邮箱。item_id 使用归档搜索结果中的编号。",
      parameters: {
        type: "object",
        properties: {
          item_id: { type: "string", description: "本地归档编号" },
          folder: { type: "string", description: "可选来源文件夹，数字 UID 查询时用于消歧" },
          space: { type: "string", description: "可选空间名称，数字 UID 查询时用于消歧" }
        },
        required: ["item_id"]
      },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute(args) {
        const cmd = ["archive-detail", "--id", String(args.item_id)];
        put(cmd, "--folder", args.folder); put(cmd, "--space", args.space); return call(cmd);
      }
    },
    {
      name: "tidywork_archive_open_item",
      description: "在 DSH「邮件归档」面板中打开一封本地邮件。item_id 来自本地搜索；同时返回邮件详情，不修改邮件。",
      parameters: { type: "object", properties: { item_id: { type: "string", description: "本地归档编号" } }, required: ["item_id"] },
      output: { schema: OUTPUT_SCHEMA, render: renderArchiveText },
      async execute(args) {
        const result = await call(["archive-detail", "--id", String(args.item_id)]);
        if (!result.ok) return result;
        await writeDraft("archive", String(args.item_id));
        result.text = "已在「邮件归档」面板中定位该邮件。\n\n" + result.text;
        return result;
      }
    }
  ];
  return tools;
}

export async function handleArchiveApi(req, res, url, { runEngine, readBody, sendJson, readFile }) {
  const segs = url.pathname.split("/").filter(Boolean);
  if (segs[0] !== "tidywork-api" || segs[1] !== "archive") return false;
  const call = (cmd) => runArchiveJson(runEngine, cmd);
  const reply = (result) => {
    if (!result.ok) {
      sendJson(res, 422, { ok: false, error: result.text });
      return;
    }
    sendJson(res, 200, { ok: true, ...result.data });
  };
  try {
    if (segs[2] === "attachment" && req.method === "GET") {
      const item = url.searchParams.get("item") || "";
      const index = Math.max(0, Number(url.searchParams.get("index") || 0) || 0);
      if (!item) { sendJson(res, 400, { ok: false, error: "缺少归档编号" }); return true; }
      const meta = await call(["archive-attachment", "--id", item, "--index", String(index)]);
      if (!meta.ok) { sendJson(res, 404, { ok: false, error: meta.text }); return true; }
      const att = meta.data && meta.data.attachment;
      if (!att || !att.path) { sendJson(res, 404, { ok: false, error: "附件不存在或无本地文件" }); return true; }
      const root = String(att.root || "");
      const resolved = require_attachResolve(root, att.path);
      if (!resolved) { sendJson(res, 400, { ok: false, error: "附件路径越界" }); return true; }
      const buf = await readFile(resolved);
      const type = att.content_type || "application/octet-stream";
      const safeName = String(att.name || "attachment").replace(/[\\/:*?"<>|]/g, "_");
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": buf.length,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        "Cache-Control": "no-store"
      });
      res.end(buf);
      return true;
    }
    if (segs[2] === "spaces" && req.method === "GET") { reply(await call(["archive-space-list"])); return true; }
    if (segs[2] === "items" && req.method === "GET") {
      const args = Object.fromEntries(url.searchParams.entries());
      for (const key of ["unread", "has_attachment"]) if (key in args) args[key] = args[key] === "true";
      if (args.limit) args.limit = Number(args.limit);
      reply(await call(searchCommand(args))); return true;
    }
    if (segs[2] === "item" && req.method === "GET") {
      const id = url.searchParams.get("id") || "";
      if (!id) { sendJson(res, 400, { ok: false, error: "缺少归档编号" }); return true; }
      const cmd = ["archive-detail", "--id", id];
      put(cmd, "--folder", url.searchParams.get("folder")); put(cmd, "--space", url.searchParams.get("space"));
      reply(await call(cmd)); return true;
    }
    if (segs[2] === "job" && req.method === "GET") {
      const cmd = ["archive-job"]; put(cmd, "--id", url.searchParams.get("id")); reply(await call(cmd)); return true;
    }
    if (segs[2] === "preview" && segs[3] === "cancel" && req.method === "POST") {
      const body = JSON.parse(await readBody(req));
      if (!body.preview_token) { sendJson(res, 400, { ok: false, error: "缺少预览令牌" }); return true; }
      const cmd = ["archive-preview-cancel", "--preview-token", String(body.preview_token)];
      reply(await call(cmd)); return true;
    }
    if (segs[2] === "preview" && req.method === "POST") {
      const body = JSON.parse(await readBody(req));
      reply(await call(previewCommand(body))); return true;
    }
    if (segs[2] === "run" && req.method === "POST") {
      const body = JSON.parse(await readBody(req));
      if (body.confirmed !== true || !body.preview_token) {
        sendJson(res, 400, { ok: false, error: "必须先预览，并明确确认后才能归档" }); return true;
      }
      const space = String((body && body.space) || "").trim();
      if (!space) {
        sendJson(res, 400, { ok: false, error: "缺少最终归档空间；请确认归入的已有或新建空间" }); return true;
      }
      const cmd = ["archive-run", "--preview-token", String(body.preview_token)];
      put(cmd, "--space", space);
      put(cmd, "--excluded", Array.isArray(body.excluded) ? body.excluded : []);
      reply(await call(cmd)); return true;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
    return true;
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
    return true;
  }
}
