// 只读笔记解析助手工具（邮件模板 / 常用联系人）。
// 职责边界：
//   - 两个工具均为只读：不写库、不生成纪要、不发送邮件、不代替用户创建会议；
//   - 邮件模板经「可扩展类型注册表」定位并校验元数据，后续新增类型只扩注册表 + 对应笔记元数据；
//   - 常用联系人以唯一业务标签「常用联系人」为主定位条件，标题二次校验语义相关，不绑定笔记 id、不按标题兜底；
//   - 复用 contacts.js 既有联系人解析器；解析器与纪要模板读取函数不在本模块改动。
import { parseNoteContacts } from "./contacts.js";

/** 邮件模板可扩展注册表：当前仅 meeting_invite；新增类型只在此登记 + 补对应笔记元数据。 */
export const EMAIL_TEMPLATE_TYPES = {
  meeting_invite: {
    type: "meeting_invite",
    name: "会议邀请",
    title: "邮件模板－会议邀请",
    tag: "邮件模板",
    flag: "email_template",
    typeField: "email_template_type"
  }
};

/** 常用联系人唯一业务标签（主键）；不绑定笔记 id，不按标题单独兜底。 */
export const CONTACTS_TAG = "常用联系人";

class NoteToolError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "NoteToolError";
    this.code = code || "NOTE_TOOL_ERROR";
  }
}

/** 模板笔记有效 format：仅 markdown 视为 Markdown，其余（含缺失/非法）按纯文本；只读判定不回写。 */
function effectiveNoteFormat(note) {
  return note && note.format === "markdown" ? "markdown" : "text";
}

function emailMatches(note, entry) {
  return note.title === entry.title &&
    Array.isArray(note.tags) && note.tags.includes(entry.tag) &&
    note[entry.flag] === true &&
    note[entry.typeField] === entry.type;
}

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { ok: { type: "boolean" }, text: { type: "string" }, data: { type: "object" } }
};

const renderText = (_args, value) => [{ type: "text", text: value && value.text ? value.text : "（笔记工具无输出）" }];

export function createNoteTools({ dataRoot, readStore, join }) {
  async function loadNotes() {
    const store = await readStore(join(dataRoot(), "notes.json"), "notes");
    return store.items || [];
  }

  /**
   * 统一邮件模板读取链：参数→类型映射→身份校验→读取当前正文/format。
   * 缺失、同标题碰撞、重复、未知类型均明确报错；不做模型思考、不发送邮件。
   */
  async function readEmailTemplateNote(typeCode) {
    const entry = EMAIL_TEMPLATE_TYPES[typeCode];
    if (!entry) {
      throw new NoteToolError(`未知邮件模板类型：${typeCode}；可选 ${Object.keys(EMAIL_TEMPLATE_TYPES).join("/")}。`, "EMAIL_TEMPLATE_UNKNOWN");
    }
    let items;
    try {
      items = await loadNotes();
    } catch (error) {
      throw new NoteToolError("模板笔记库不可用，无法读取邮件模板「" + entry.title + "」。", "EMAIL_TEMPLATE_MISSING");
    }
    const colliding = items.find((n) => n.title === entry.title && !emailMatches(n, entry));
    if (colliding) {
      throw new NoteToolError(`同标题存在非邮件模板笔记「${entry.title}」，模板碰撞，未读取。`, "EMAIL_TEMPLATE_COLLISION");
    }
    const matches = items.filter((n) => emailMatches(n, entry));
    if (matches.length > 1) {
      throw new NoteToolError(`邮件模板「${entry.title}」重复，无法确定唯一版本。`, "EMAIL_TEMPLATE_COLLISION");
    }
    const note = matches[0];
    if (!note || !String(note.content || "").trim()) {
      throw new NoteToolError(`邮件模板「${entry.title}」缺失或正文为空。`, "EMAIL_TEMPLATE_MISSING");
    }
    return { note, body: String(note.content), format: effectiveNoteFormat(note) };
  }

  /** 邮件模板只读工具：无参数列类型；指定类型读取当前正文与 format。 */
  async function readEmailTemplateTool(args) {
    const code = String((args && args.template_type) || "").trim();
    if (!code) {
      const templates = Object.entries(EMAIL_TEMPLATE_TYPES).map(([type, entry]) => ({
        template_type: type, type_name: entry.name, template_title: entry.title
      }));
      return {
        ok: true,
        data: { templates },
        text: "可用邮件模板：\n" + templates.map((t) => `- ${t.template_type}｜${t.type_name}｜${t.template_title}`).join("\n")
      };
    }
    if (!EMAIL_TEMPLATE_TYPES[code]) {
      return {
        ok: false,
        text: `未知邮件模板类型：${code}；可选 ${Object.keys(EMAIL_TEMPLATE_TYPES).join("/")}。`,
        data: { error_code: "EMAIL_TEMPLATE_UNKNOWN", template_type: code }
      };
    }
    try {
      const tpl = await readEmailTemplateNote(code);
      const entry = EMAIL_TEMPLATE_TYPES[code];
      return {
        ok: true,
        data: {
          template_type: code,
          type_name: entry.name,
          template_title: entry.title,
          template_body: tpl.body,
          template_format: tpl.format
        },
        text: `邮件模板：${entry.title}\n类型：${code}（${entry.name}，格式：${tpl.format}）\n\n${tpl.body}`
      };
    } catch (error) {
      return {
        ok: false,
        text: String(error && error.message || error),
        data: { error_code: error.code || "EMAIL_TEMPLATE_MISSING", template_type: code }
      };
    }
  }

  /** 常用联系人只读工具：标签优先定位 → 标题语义二次校验 → 复用解析器；不绑 id、不标题兜底。 */
  async function readNoteContactsTool() {
    let items;
    try {
      items = await loadNotes();
    } catch (error) {
      return { ok: false, text: "联系人笔记库不可用。", data: { error_code: "CONTACTS_MISSING" } };
    }
    const tagged = items.filter((n) => Array.isArray(n.tags) && n.tags.includes(CONTACTS_TAG));
    if (tagged.length === 0) {
      return { ok: false, text: `未找到带「${CONTACTS_TAG}」标签的笔记。`, data: { error_code: "CONTACTS_MISSING" } };
    }
    if (tagged.length > 1) {
      return {
        ok: false,
        text: `存在 ${tagged.length} 篇带「${CONTACTS_TAG}」标签的笔记，标签冲突，请先整理为唯一数据源。`,
        data: { error_code: "CONTACTS_MULTIPLE" }
      };
    }
    const note = tagged[0];
    if (!String(note.title || "").includes("联系人")) {
      return {
        ok: false,
        text: `标签笔记「${note.title}」标题与联系人语义不相关，未采用。`,
        data: { error_code: "CONTACTS_TITLE_MISMATCH" }
      };
    }
    if (!String(note.content || "").trim()) {
      return { ok: false, text: `联系人笔记「${note.title}」正文为空。`, data: { error_code: "CONTACTS_MISSING" } };
    }
    const parsed = parseNoteContacts(note.content);
    const format = effectiveNoteFormat(note);
    const data = {
      note: { id: note.id, title: note.title, format, rev: note.rev, updatedAt: note.updatedAt },
      note_format: format,
      note_body: String(note.content),
      contacts: parsed.contacts,
      warnings: parsed.warnings
    };
    const summary = `常用联系人（${note.title}）：${parsed.contacts.length} 条` +
      (parsed.warnings.length ? "；" + parsed.warnings.join("；") : "");
    return { ok: true, data, text: summary };
  }

  const tools = [
    {
      name: "tidywork_read_email_template",
      description:
        "只读读取邮件模板。无 template_type 时列出可用邮件模板类型；指定类型时经可扩展注册表定位并校验元数据，读取当前正文与 format。不做模型思考、不发送邮件、不修改笔记；缺失、同标题碰撞、重复或未知类型明确报错。仅处理邮件模板问题，不读取会议纪要模板。",
      parameters: {
        type: "object",
        properties: {
          template_type: { type: "string", description: "邮件模板类型；当前可选 meeting_invite（会议邀请）。省略时列出全部可用类型" }
        },
        required: []
      },
      output: { schema: OUTPUT_SCHEMA, render: renderText },
      async execute(args) { return readEmailTemplateTool(args || {}); }
    },
    {
      name: "tidywork_read_note_contacts",
      description:
        "只读读取常用联系人笔记。以业务标签「常用联系人」为主定位条件，再校验标题与联系人语义相关；复用联系人解析器返回当前正文/format 与联系人信息。不绑定笔记 id、不按标题单独兜底、不修改笔记；0 篇、标签缺失、标题不相关、多篇或重复标签冲突均明确报错。仅处理常用联系人问题。",
      parameters: { type: "object", properties: {}, required: [] },
      output: { schema: OUTPUT_SCHEMA, render: renderText },
      async execute() { return readNoteContactsTool(); }
    }
  ];

  return { tools, readEmailTemplateNote, EMAIL_TEMPLATE_TYPES, CONTACTS_TAG };
}
