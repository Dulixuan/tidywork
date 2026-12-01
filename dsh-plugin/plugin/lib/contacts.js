// 从指定的自由文本笔记中抽取联系人；不修改笔记、不写缓存、不调用模型。
// 设计原则：只返回能明确建立“姓名 ↔ 邮箱”关系的条目，歧义条目进入 warnings。

const EMAIL_SOURCE = "[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+";
const EMAIL_GLOBAL = new RegExp(EMAIL_SOURCE, "g");
const EMAIL_EXACT = new RegExp("^" + EMAIL_SOURCE + "$");

function cleanName(value) {
  let name = String(value || "")
    .replace(/[\u00a0\u3000]/g, " ")
    .replace(/[\*_~`#>\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  name = name.replace(/(?:的)?(?:常用|工作|个人|备用)?(?:电子邮箱|邮箱|邮件地址|email|e-mail)(?:地址)?\s*(?:是|为)?\s*(?:：|:)?\s*$/i, "").trim();
  name = name.replace(/[\s<（(\[【,，;；:：、|—–-]+$/g, "").trim();
  const chinese = name.match(/([\u4e00-\u9fff·]{2,10})$/);
  const latin = name.match(/([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,3})$/);
  name = chinese ? chinese[1] : latin ? latin[1] : "";
  name = name
    .replace(/^(?:常用联系人|联系人|姓名|名字)(?:是|：|:)?/, "")
    .replace(/^(?:请|可以|可|需要|记得)?(?:邮件发给|发送给|联系|通知|发给|找|咨询)/, "")
    .trim();
  if (!name || /^(?:邮箱|邮件|联系人|地址|姓名|名字)$/.test(name)) return "";
  return name.slice(0, 60);
}

function nameAfterEmail(value) {
  const text = String(value || "").replace(/^[\s>)）\]}】,，;；:：、-]+/, "");
  const match = text.match(/^(?:是|为)?\s*([\u4e00-\u9fff·]{2,10})\s*的(?:电子邮箱|邮箱|邮件地址)/);
  return match ? cleanName(match[1]) : "";
}

/**
 * @returns {{contacts: Array<{name:string,email:string,evidence:string}>, warnings:string[]}}
 */
export function parseNoteContacts(content) {
  const text = String(content == null ? "" : content).replace(/\r\n?/g, "\n");
  const contacts = [];
  const warnings = [];
  const byEmail = new Map();
  let match;
  EMAIL_GLOBAL.lastIndex = 0;
  while ((match = EMAIL_GLOBAL.exec(text))) {
    const rawEmail = match[0];
    const email = rawEmail.toLowerCase();
    if (!EMAIL_EXACT.test(rawEmail)) continue;
    const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
    const nextBreak = text.indexOf("\n", EMAIL_GLOBAL.lastIndex);
    const lineEnd = nextBreak < 0 ? text.length : nextBreak;
    const before = text.slice(lineStart, match.index);
    const after = text.slice(EMAIL_GLOBAL.lastIndex, lineEnd);
    const name = cleanName(before) || nameAfterEmail(after);
    const evidence = text.slice(lineStart, lineEnd).trim().slice(0, 200);
    if (!name) {
      warnings.push("无法确认邮箱 " + rawEmail + " 对应的姓名，已跳过");
      continue;
    }
    const key = email;
    if (byEmail.has(key)) {
      const existing = byEmail.get(key);
      if (existing.name !== name) warnings.push("邮箱 " + rawEmail + " 对应多个姓名，仅保留首次出现的“" + existing.name + "”");
      continue;
    }
    const contact = { name, email: rawEmail, evidence };
    byEmail.set(key, contact);
    contacts.push(contact);
  }
  if (text.includes("@") && !contacts.length && !warnings.length) {
    warnings.push("笔记中包含 @，但没有识别到完整有效的邮箱地址");
  }
  return { contacts, warnings: warnings.slice(0, 50) };
}

export function contactDisplayName(contact) {
  const name = String(contact && contact.name || "").trim();
  const email = String(contact && contact.email || "").trim();
  return name && email ? name + " <" + email + ">" : email;
}
