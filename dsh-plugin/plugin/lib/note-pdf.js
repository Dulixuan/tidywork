// M10-D1：笔记导出实体 PDF（零第三方依赖，Node 标准库手写 PDF 1.4）。
//
// 设计边界：
//  - 纯只读：读 notes.json 内存对象生成 PDF 字节，不写库、不发信、不建会、不调后台引擎。
//  - 不嵌字体：使用 PDF 预设 CJK CID 字体 STSong-Light / UniGB-UCS2-H（Adobe-GB1），
//    由阅读器内置 CJK 回退字形；附 ToUnicode CMap（BMP 恒等映射）保证文本可提取检索。
//  - 文本编码：正文以 UTF-16BE 十六进制串写入内容流；Markdown 仅做排版去标记，不改笔记原数据。
//  - 覆盖排版：标题、多级标题、段落、无序列表 / 待办行、有序列表、引用、代码块、表格、分隔线；
//    按 A4 页面自动分页。图片链接取 alt 文本（不抓取远程/附件二进制）。

const PAGE_W = 595.27;
const PAGE_H = 841.89;
const MARGIN_L = 56;
const MARGIN_R = 56;
const MARGIN_T = 64;
const MARGIN_B = 56;
const BODY_SIZE = 10.5;
const BODY_LEAD = 16;
const HEAD_SIZE = 15;
const HEAD_LEAD = 21;
const TITLE_SIZE = 19;
const TITLE_LEAD = 26;
const LINE_CAP = 40; // 正文行容量（全角字宽单位，半角按 0.55 计）

/** 去掉 Markdown 行内标记，保留纯文本；链接/图片保留可见文本。 */
function stripInline(md) {
  return String(md == null ? "" : md)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // 图片 → alt
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 链接 → 文本
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]*)\*\*/g, "$1")
    .replace(/\*([^*]*)\*/g, "$1")
    .replace(/~~([^~]*)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** 显示宽度：CJK / 全角 / 全角标点记 1，其余记 0.55。 */
function widthUnits(s) {
  let w = 0;
  for (const ch of String(s)) {
    w += /[⺀-鿿　-〿＀-￯]/.test(ch) ? 1 : 0.55;
  }
  return w;
}

/** 按宽度把一段文本折行；CJK 逐字断，西文按词断。 */
function wrapText(text, cap) {
  const out = [];
  for (const para of String(text).split(/\n/)) {
    if (!para.trim()) { out.push(""); continue; }
    const tokens = para.match(/[A-Za-z0-9_.,:;!?%#'"/()\-+@&=]+|\s+|./g) || [];
    let cur = "";
    let curW = 0;
    for (const tok of tokens) {
      const tw = widthUnits(tok);
      if (cur && curW + tw > cap) {
        out.push(cur.replace(/\s+$/, ""));
        cur = tok.replace(/^\s+/, "");
        curW = widthUnits(cur);
      } else {
        cur += tok;
        curW += tw;
      }
    }
    if (cur.trim()) out.push(cur.replace(/\s+$/, ""));
  }
  return out;
}

/** Markdown → 排版块。 */
export function parseNoteMarkdownBlocks(src) {  const lines = String(src || "").split(/\r?\n/);
  const blocks = [];
  let codeBuf = [];
  let inCode = false;
  let tableBuf = [];

  const flushTable = () => {
    if (!tableBuf.length) return;
    const rows = tableBuf
      .filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r))
      .map((r) => r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => stripInline(c)));
    if (rows.length) blocks.push({ type: "table", rows });
    tableBuf = [];
  };

  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      flushTable();
      if (inCode) {
        blocks.push({ type: "code", lines: codeBuf });
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) { codeBuf.push(raw); continue; }
    if (/^\s*\|.*\|\s*$/.test(raw)) { tableBuf.push(raw); continue; }
    flushTable();

    let m;
    if ((m = raw.match(/^\s*#{1,6}\s+(.*)$/))) {
      const level = raw.match(/^\s*#+/)[0].length;
      blocks.push({ type: "heading", level, text: stripInline(m[1]) });
    } else if ((m = raw.match(/^\s*[-*+]\s+\[[ xX]\]\s+(.*)$/))) {
      const done = /\[[xX]\]/.test(raw);
      blocks.push({ type: "bullet", text: (done ? "[x] " : "[ ] ") + stripInline(m[1]) });
    } else if ((m = raw.match(/^\s*[-*+]\s+(.*)$/))) {
      blocks.push({ type: "bullet", text: "· " + stripInline(m[1]) });
    } else if ((m = raw.match(/^\s*\d+[.)]\s+(.*)$/))) {
      blocks.push({ type: "bullet", text: stripInline(raw.trim()) });
    } else if ((m = raw.match(/^\s*>\s?(.*)$/))) {
      blocks.push({ type: "quote", text: stripInline(m[1]) });
    } else if (/^\s*---+\s*$/.test(raw)) {
      blocks.push({ type: "rule" });
    } else if (raw.trim()) {
      blocks.push({ type: "paragraph", text: stripInline(raw) });
    }
  }
  flushTable();
  if (inCode && codeBuf.length) blocks.push({ type: "code", lines: codeBuf });
  return blocks;
}

/**
 * 纯文本（format === "text"）→ 排版块：按字面行处理，不解释任何 Markdown 标记。
 * 保留行内原样字符（#、-、|、*、数字.、>、** 等）、行首/行内空白与空行；
 * 行内标记不做 stripInline，列表/标题/引用/代码块/表格等规则均不触发。
 */
export function parsePlainTextBlocks(src) {
  const lines = String(src || "").split(/\r?\n/);
  const blocks = [];
  for (const raw of lines) {
    if (!raw.trim()) {
      blocks.push({ type: "blank" });
    } else {
      blocks.push({ type: "paragraph", text: raw, literal: true });
    }
  }
  return blocks;
}

/** 布局：把块排成每页的行序列 {text, size, lead, indent, y}；y 为该行基线在页面上的绝对坐标。 */
function layoutPages(blocks, title) {
  const pages = [];
  let lines = [];
  let y = PAGE_H - MARGIN_T;

  const push = (text, size, lead, indent) => {
    if (y - lead < MARGIN_B) {
      pages.push({ lines });
      lines = [];
      y = PAGE_H - MARGIN_T;
    }
    y -= lead;
    lines.push({ text: String(text == null ? "" : text), size, lead, indent: indent || 0, y });
  };

  if (title) push(title, TITLE_SIZE, TITLE_LEAD, 0);

  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        push(b.text, HEAD_SIZE, HEAD_LEAD, 0);
        break;
      case "quote":
        wrapText(b.text, LINE_CAP - 4).forEach((l) => push("    " + l, BODY_SIZE, BODY_LEAD, 12));
        break;
      case "bullet":
        wrapText(b.text, LINE_CAP - 3).forEach((l, i) => push((i === 0 ? "  " : "    ") + l, BODY_SIZE, BODY_LEAD, 12));
        break;
      case "code":
        b.lines.forEach((l) => push("  " + (l || " "), BODY_SIZE, BODY_LEAD, 12));
        break;
      case "rule":
        push("----------------------------------------", BODY_SIZE, BODY_LEAD, 0);
        break;
      case "blank":
        push("", BODY_SIZE, BODY_LEAD, 0);
        break;
      case "table":
        b.rows.forEach((cells) => {
          wrapText(cells.join("  |  "), LINE_CAP - 2).forEach((l, i) => push((i === 0 ? "  " : "    ") + l, BODY_SIZE, BODY_LEAD, 12));
        });
        break;
      default:
        wrapText(b.text, LINE_CAP).forEach((l) => push(l, BODY_SIZE, BODY_LEAD, 0));
    }
    y -= 4; // 块间距
  }
  if (lines.length || !pages.length) pages.push({ lines });
  return pages;
}

/** 文本 → UTF-16BE 十六进制（PDF 十六进制字符串；含 BMP 外字符代理对）。 */
function hexUtf16(text) {
  const out = [];
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0) || 0;
    if (cp > 0xffff) {
      const hi = 0xd800 + ((cp - 0x10000) >> 10);
      const lo = 0xdc00 + ((cp - 0x10000) & 0x3ff);
      out.push(hi.toString(16).padStart(4, "0"), lo.toString(16).padStart(4, "0"));
    } else {
      out.push(cp.toString(16).padStart(4, "0"));
    }
  }
  return out.join("");
}

const TO_UNICODE_CMAP = [
  "/CIDInit /ProcSet findresource begin",
  "12 dict begin",
  "begincmap",
  "/CIDSystemInfo 3 dict dup begin",
  "/Registry (Adobe) /Ordering (GB1) /Supplement 4 end def",
  "/CMapName /Adobe-GB1-UCS2-H def",
  "/CMapType 2 def",
  "1 begincodespacerange <0000> <FFFF> endcodespacerange",
  "1 beginbfrange <0000> <FFFF> <0000> endbfrange",
  "endcmap",
  "CMapName currentdict /CMap defineresource pop",
  "end",
  "end"
].join("\n");

/** 组装 PDF 字节；对象编号顺序：1 Catalog / 2 Pages / 3 Type0 / 4 CIDFont / 5 FontDescriptor / 6 ToUnicode，其后页面与内容流。 */
function assemblePdf(pages) {
  const chunks = [];
  const offsets = [];
  let objNo = 0;
  const kids = [];

  const write = (buf) => { chunks.push(Buffer.from(buf)); };

  const contentObjects = pages.map((page) => {
    const content = page.lines.map((ln) => {
      const x = MARGIN_L + ln.indent;
      const hex = hexUtf16(ln.text);
      return [
        "BT",
        `/F1 ${ln.size} Tf`,
        `1 0 0 1 ${x} ${ln.y} Tm`,
        `<${hex}> Tj`,
        "ET"
      ].join("\n");
    }).join("\n");
    return Buffer.from(content, "utf8");
  });

  // 先占编号
  const catalogNo = ++objNo;
  const pagesNo = ++objNo;
  const fontNo = ++objNo;
  const cidNo = ++objNo;
  const descNo = ++objNo;
  const uniNo = ++objNo;

  const pageNos = [];
  const contentNos = [];
  for (let i = 0; i < pages.length; i++) {
    pageNos.push(++objNo);
    contentNos.push(++objNo);
  }

  const trailerSize = objNo + 1;

  // 头部
  write("%PDF-1.4\n");
  write("%\xE2\xE3\xCF\xD3\n");

  const emit = (no, body) => {
    offsets[no] = chunks.reduce((a, c) => a + c.length, 0);
    write(`${no} 0 obj\n${body}\nendobj\n`);
  };

  emit(catalogNo, `<< /Type /Catalog /Pages ${pagesNo} 0 R >>`);
  emit(pagesNo, `<< /Type /Pages /Kids [${pageNos.map((n) => n + " 0 R").join(" ")}] /Count ${pages.length} >>`);
  emit(fontNo, `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${cidNo} 0 R] /ToUnicode ${uniNo} 0 R >>`);
  emit(cidNo, `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor ${descNo} 0 R >>`);
  emit(descNo, `<< /Type /FontDescriptor /FontName /STSong-Light /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>`);

  const uniBuf = Buffer.from(TO_UNICODE_CMAP, "utf8");
  emit(uniNo, `<< /Length ${uniBuf.length} >>\nstream\n`);
  write(uniBuf);
  write("\nendstream");

  for (let i = 0; i < pages.length; i++) {
    kids.push(pageNos[i]);
    const cBuf = contentObjects[i];
    emit(contentNos[i], `<< /Length ${cBuf.length} >>\nstream\n`);
    write(cBuf);
    write("\nendstream");
    emit(pageNos[i], `<< /Type /Page /Parent ${pagesNo} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontNo} 0 R >> >> /Contents ${contentNos[i]} 0 R >>`);
  }

  // xref
  const xrefOffset = chunks.reduce((a, c) => a + c.length, 0);
  const xref = ["xref", `0 ${trailerSize}`];
  xref.push("0000000000 65535 f ");
  for (let n = 1; n < trailerSize; n++) {
    xref.push(String(offsets[n]).padStart(10, "0") + " 00000 n ");
  }
  write(xref.join("\n") + "\n");
  write(`trailer\n<< /Size ${trailerSize} /Root ${catalogNo} 0 R >>\n`);
  write(`startxref\n${xrefOffset}\n%%EOF\n`);

  return Buffer.concat(chunks);
}

/** 文件名安全化：去掉文件系统非法字符，截断 60 字。 */
export function sanitizePdfBaseName(title) {  const base = String(title || "未命名笔记")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "")
    .trim()
    .slice(0, 60);
  return base || "未命名笔记";
}

/**
 * 由笔记对象生成 PDF。
 * @param {{title?:string, content?:string}} note
 * @returns {{buffer:Buffer, pages:number, baseName:string}}
 * @throws {Error & {code:"EMPTY_CONTENT"}} 正文为空时抛 EMPTY_CONTENT。
 */
export function buildNotePdf(note) {
  const title = String((note && note.title) || "未命名笔记").trim() || "未命名笔记";
  const src = String((note && note.content) || "");
  if (!src.replace(/\s+/g, "")) {
    const error = new Error("笔记内容为空，无法导出 PDF");
    error.code = "EMPTY_CONTENT";
    throw error;
  }
  // format === "markdown" 才解析 Markdown；text / 缺失 / 非法值均按纯文本字面导出。
  // 缺省纯文本仅用于本次渲染判定，不回写笔记数据。
  const eff = note && note.format;
  const isPlain = eff !== "markdown";
  const blocks = isPlain ? parsePlainTextBlocks(src) : parseNoteMarkdownBlocks(src);
  const pages = layoutPages(blocks, title);
  const buffer = assemblePdf(pages);
  return { buffer, pages: pages.length, baseName: sanitizePdfBaseName(title), format: isPlain ? "text" : "markdown" };
}
