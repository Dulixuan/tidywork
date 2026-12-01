/**
 * M10 笔记 PDF 导出后端隔离专项（Node ESM，纯函数直测 + 静态口径；不连真实服务、不写生产库）。
 * 覆盖：
 *  - 真实有效 PDF：%PDF- 头、%%EOF 尾、xref/trailer、页面对象、Type0 CID 字体与 ToUnicode 齐全
 *  - 内容保真：标题/正文/中文可从内容流 UTF-16BE 还原；标题、段落、列表、引用、代码、表格、待办行排版入块
 *  - 长文自动分页：多段长文 pages >= 2
 *  - 空态：纯空白正文抛 EMPTY_CONTENT（路由映射 422）；文件名安全化
 *  - 静态口径：index.js 登记 /notes/<id>/pdf 路由并导出 buildNotePdf；未新增 scan/rsvp 路由；三直写 add 仍停用
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");
const mod = await import(pathToFileURL(join(pluginDir, "lib", "note-pdf.js")).href);
const { buildNotePdf, sanitizePdfBaseName, parseNoteMarkdownBlocks, parsePlainTextBlocks } = mod;
const indexCode = readFileSync(join(pluginDir, "lib", "index.js"), "utf8");

function extractPdfText(buffer) {
  const src = buffer.toString("latin1");
  const hexes = [...src.matchAll(/<([0-9A-Fa-f]{4,})>/g)].map((m) => m[1]);
  const dec = new TextDecoder("utf-16be");
  return hexes.map((h) => dec.decode(Buffer.from(h, "hex"))).join("");
}

function countPages(buffer) {
  const src = buffer.toString("latin1");
  const m = src.match(/\/Count\s+(\d+)/);
  return m ? Number(m[1]) : 0;
}

const SAMPLE = {
  id: "n-m10",
  title: "季度总结与计划",
  format: "markdown",
  content: [
    "# 季度总结与计划",
    "## 一、本季度进展",
    "正文段落：完成了笔记 PDF 导出专项，中文与长文都应能正确落到页面上。",
    "- [ ] 评审导出样例",
    "- 普通事项 对齐排版口径",
    "1. 有序条目 逐条复核",
    "> 引用段落：只读导出，不回写原笔记。",
    "```",
    "代码块：const ok = true;",
    "```",
    "| 模块 | 状态 |",
    "| --- | --- |",
    "| PDF 导出 | 已完成 |",
    "结尾句：以上内容用于校验中文保真与排版块识别。"
  ].join("\n")
};

// 纯文本兼容样例：自然语言中混入 Markdown 形似标记；format=text 时必须按字面保留。
const PLAIN_BODY = [
  "# 开头带井号的自然语言，不是标题",
  "- 开头带短横的一行，不是列表",
  "1. 开头带数字点的一行，不是有序列表",
  "> 开头带尖括号的一行，不是引用",
  "| 列 | 形 | 像 | 表 | 格 |",
  "**双星号**与*单星号*按字面保留，不做加粗解释",
  "    行首四个空格的缩进也要保留",
  "同一行内   连续空白   原样存在",
  "",
  "空行之后的第二段中文自然语言。"
].join("\n");
const PLAIN_SAMPLE = { id: "n-plain", title: "纯文本备忘", format: "text", content: PLAIN_BODY };

async function main() {
  // 1) 真实有效 PDF + 中文/标题/正文可提取
  {
    const pdf = buildNotePdf(SAMPLE);
    const buf = pdf.buffer;
    assert.ok(Buffer.isBuffer(buf), "返回 Buffer");
    assert.ok(buf.toString("latin1").startsWith("%PDF-"), "PDF 头 %PDF-");
    assert.ok(buf.toString("latin1").includes("%%EOF"), "PDF 尾 %%EOF");
    const latin = buf.toString("latin1");
    assert.ok(latin.includes("/Type /Page"), "含页面对象");
    assert.ok(latin.includes("/UniGB-UCS2-H"), "含 UniGB-UCS2-H 编码");
    assert.ok(latin.includes("/STSong-Light"), "含 STSong-Light 基础字体");
    assert.ok(latin.includes("/ToUnicode"), "含 ToUnicode CMap");
    assert.ok(latin.includes("startxref"), "含 xref 起始");
    assert.ok(countPages(buf) >= 1, "页面计数 >= 1");
    const text = extractPdfText(buf);
    assert.ok(text.includes("季度总结与计划"), "标题可提取");
    assert.ok(text.includes("完成了笔记 PDF 导出专项"), "正文中文可提取");
    assert.ok(text.includes("只读导出，不回写原笔记"), "引用段落可提取");
    assert.ok(text.includes("代码块"), "代码块文本可提取");
    assert.ok(text.includes("PDF 导出"), "表格文本可提取");
    assert.equal(pdf.baseName, "季度总结与计划", "文件名取标题");
  }

  // 2) 排版块识别：标题/列表/引用/代码/表格/待办行
  {
    const blocks = parseNoteMarkdownBlocks(SAMPLE.content);
    const types = blocks.map((b) => b.type);
    assert.ok(types.includes("heading"), "识别标题块");
    assert.ok(types.includes("bullet"), "识别列表块");
    assert.ok(types.includes("quote"), "识别引用块");
    assert.ok(types.includes("code"), "识别代码块");
    assert.ok(types.includes("table"), "识别表格块");
    assert.ok(blocks.some((b) => b.text && b.text.startsWith("[ ] ")), "待办行保留未勾选口径");
  }

  // 3) 长文自动分页：40 段长文必须超过一页
  {
    const longBody = Array.from({ length: 40 }, (_, i) =>
      `第 ${i + 1} 段：这是一段用于压测分页的中文长文，包含若干标点与术语（TidyWork、PDF 导出、笔记），换行后应继续排到下一页。`
    ).join("\n");
    const pdf = buildNotePdf({ title: "长文分页测试", content: longBody });
    assert.ok(pdf.pages >= 2, "长文分页 pages >= 1，实际 " + pdf.pages);
    assert.ok(countPages(pdf.buffer) === pdf.pages, "Count 与实际页数一致");
    const text = extractPdfText(pdf.buffer);
    assert.ok(text.includes("长文分页测试"), "长文标题在 PDF 中");
    assert.ok(text.includes("第 40 段"), "长文末段在 PDF 中");
  }

  // 4) 空态：纯空白正文抛 EMPTY_CONTENT；文件名安全化
  {
    assert.throws(() => buildNotePdf({ title: "空笔记", content: "   \n\t " }), (e) => e.code === "EMPTY_CONTENT", "空正文抛 EMPTY_CONTENT");
    assert.throws(() => buildNotePdf({ title: "", content: "" }), (e) => e.code === "EMPTY_CONTENT", "空标题+空正文抛 EMPTY_CONTENT");
    assert.equal(sanitizePdfBaseName('a/b\\c:d*e?f"g<h>i|j'), "abcdefghij", "非法文件名字符剔除");
    assert.equal(sanitizePdfBaseName("   "), "未命名笔记", "空文件名回退未命名笔记");
  }

  // 5) 纯文本兼容（format=text）：Markdown 形似标记按字面保留，不解释标题/列表/引用/表格/加粗
  {
    const blocks = parsePlainTextBlocks(PLAIN_SAMPLE.content);
    const types = blocks.map((b) => b.type);
    assert.ok(!types.includes("heading"), "纯文本不生成标题块");
    assert.ok(!types.includes("bullet"), "纯文本不生成列表块");
    assert.ok(!types.includes("quote"), "纯文本不生成引用块");
    assert.ok(!types.includes("table"), "纯文本不生成表格块");
    assert.ok(!types.includes("code"), "纯文本不生成代码块");
    assert.ok(blocks.some((b) => b.type === "blank"), "空行保留为 blank 块");

    const pdf = buildNotePdf(PLAIN_SAMPLE);
    assert.equal(pdf.format, "text", "返回 format=text");
    const buf = pdf.buffer;
    assert.ok(buf.toString("latin1").startsWith("%PDF-"), "纯文本 PDF 头 %PDF-");
    const text = extractPdfText(buf);
    assert.ok(text.includes("# 开头带井号"), "井号标题形标记字面保留");
    assert.ok(text.includes("- 开头带短横"), "短横列表形标记字面保留");
    assert.ok(text.includes("1. 开头带数字点"), "数字点有序列表形标记字面保留");
    assert.ok(text.includes("> 开头带尖括号"), "尖括号引用形标记字面保留");
    assert.ok(text.includes("| 列 | 形 | 像 | 表 | 格 |"), "竖线表格形标记字面保留");
    assert.ok(text.includes("**双星号**"), "双星号加粗形标记字面保留");
    assert.ok(text.includes("行首四个空格的缩进也要保留"), "行首缩进保留");
    assert.ok(text.includes("同一行内"), "连续空白行首段保留");
    assert.ok(text.includes("空行之后的第二段中文自然语言"), "空行后段落保留");
  }

  // 6) 同输入 text 与 markdown 差异：markdown 会解释标记，text 不解释
  {
    const mdPdf = buildNotePdf({ title: "同输入对照", format: "markdown", content: PLAIN_BODY });
    const mdText = extractPdfText(mdPdf.buffer);
    assert.ok(!mdText.includes("- 开头带短横的一行，不是列表"), "markdown 短横被解释为列表，原文短横行不保留");
    assert.ok(!mdText.includes("> 开头带尖括号的一行，不是引用"), "markdown 尖括号被解释为引用，原文引用行不保留");
    const mdBlocks = parseNoteMarkdownBlocks(PLAIN_BODY);
    assert.ok(mdBlocks.some((b) => b.type === "heading"), "markdown 识别井号标题");
    assert.ok(mdBlocks.some((b) => b.type === "bullet"), "markdown 识别短横/数字列表");
    assert.ok(mdBlocks.some((b) => b.type === "quote"), "markdown 识别尖括号引用");
  }

  // 7) 纯文本长文分页：多段纯文本超过一页，且末段可提取
  {
    const longPlain = Array.from({ length: 40 }, (_, i) =>
      `纯文本第 ${i + 1} 段：这是一段不参与 Markdown 解析的中文自然语言，# 号与 - 号都只是普通字符，换行后应继续排到下一页。`
    ).join("\n");
    const pdf = buildNotePdf({ title: "纯文本长文", format: "text", content: longPlain });
    assert.ok(pdf.pages >= 2, "纯文本长文分页 pages >= 1，实际 " + pdf.pages);
    assert.ok(countPages(pdf.buffer) === pdf.pages, "Count 与实际页数一致");
    const text = extractPdfText(pdf.buffer);
    assert.ok(text.includes("纯文本第 40 段"), "纯文本长文末段在 PDF 中");
    assert.ok(text.includes("# 号与 - 号都只是普通字符"), "长文内形似标记字面保留");
  }

  // 8) 静态口径：路由把整篇笔记（含 format）传入 buildNotePdf；未新增扫描/RSVP；三直写 add 停用
  {
    assert.ok(indexCode.indexOf('segs[3] === "pdf"') !== -1, "登记 /notes/<id>/pdf 分支");
    assert.ok(indexCode.indexOf("buildNotePdf") !== -1, "后端引用 buildNotePdf");
    assert.ok(indexCode.indexOf("buildNotePdf, sanitizePdfBaseName") !== -1, "导出 buildNotePdf/sanitizePdfBaseName");
    assert.ok(indexCode.indexOf("buildNotePdf(n)") !== -1, "路由将整篇笔记（含 format 字段）传入 PDF 生成");
    assert.ok(!/tidywork-api\/scan/.test(indexCode), "未新增独立 scan 路由");
    assert.ok(!/tidywork-api\/rsvp/.test(indexCode), "未新增独立 rsvp 路由");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }
}

main().then(() => {
  console.log("M10 笔记 PDF 导出后端隔离专项：全部通过");
}).catch((e) => {
  console.error("M10 后端专项失败：", e && e.message ? e.message : e);
  process.exit(1);
});
