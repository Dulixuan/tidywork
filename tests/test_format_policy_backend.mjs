/**
 * M10 笔记格式策略补丁后端隔离专项（Node ESM，临时/内存数据目录，不连真实服务、不写生产库）。
 * 覆盖（冻结范围，不扩大其他笔记交互）：
 *  1) resolveNoteFormat：显式入参 > 模板来源继承 > 手工新建默认 text；非法/缺失回退 text；不硬编码归属
 *  2) PDF 有效 format：text 字面不解释；markdown 才解析；缺失/非法按纯文本缺省且不回写原笔记对象
 *  3) 纪要三工具读取链：read 回传 template_format；text/markdown/缺失格式/模板继承分别验证；
 *     读取不改原模板正文/format/versions；transcribe 不解析笔记、不写库；generate 预填/结果携带同一 format 语义
 *  4) 静态口径：POST 链路模板继承；addNote 按需；导出 resolveNoteFormat；三直写 add 停用；未新增 scan/rsvp
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "fmt-data-"));
process.env.TIDYWORK_DATA_DIR = tmpA;

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const pdfMod = await import(pathToFileURL(join(pluginDir, "lib", "note-pdf.js")).href);
const minutesMod = await import(pathToFileURL(join(pluginDir, "lib", "minutes.js")).href);
const { resolveNoteFormat, buildNotePdf, sanitizePdfBaseName } = mod;
const { createMinutesService, TYPES } = minutesMod;
const indexCode = readFileSync(join(pluginDir, "lib", "index.js"), "utf8");
const minutesCode = readFileSync(join(pluginDir, "lib", "minutes.js"), "utf8");

function extractPdfText(buffer) {
  const src = buffer.toString("latin1");
  const hexes = [...src.matchAll(/<([0-9A-Fa-f]{4,})>/g)].map((m) => m[1]);
  const dec = new TextDecoder("utf-16be");
  return hexes.map((h) => dec.decode(Buffer.from(h, "hex"))).join("");
}

async function main() {
  // ---------- 1) resolveNoteFormat ----------
  {
    // 显式入参优先
    assert.equal(resolveNoteFormat({ format: "text" }, { format: "markdown" }), "text", "显式 text 优先于模板");
    assert.equal(resolveNoteFormat({ format: "markdown" }, { format: "text" }), "markdown", "显式 markdown 优先于模板");
    // 模板来源继承
    assert.equal(resolveNoteFormat({}, { format: "text" }), "text", "继承来源模板 text");
    assert.equal(resolveNoteFormat({}, { format: "markdown" }), "markdown", "继承来源模板 markdown");
    // 无来源 / 来源缺失 format → 手工新建默认 text
    assert.equal(resolveNoteFormat({}, null), "text", "无来源默认 text");
    assert.equal(resolveNoteFormat({}, {}), "text", "来源缺失 format 按 text");
    assert.equal(resolveNoteFormat({ format: "bogus" }, null), "text", "非法显式值回退 text");
    assert.equal(resolveNoteFormat({}, { format: "bogus" }), "text", "来源非法 format 回退 text");
  }

  // ---------- 2) PDF 有效 format：缺失按纯文本，且不回写 ----------
  {
    const missing = { id: "n-old", title: "旧笔记", content: "# 井号标题形标记\n- 短横列表形标记" };
    const beforeKeys = Object.keys(missing).sort().join(",");
    const pdfMissing = buildNotePdf(missing);
    assert.equal(pdfMissing.format, "text", "缺失 format 按 text 缺省导出");
    const textMissing = extractPdfText(pdfMissing.buffer);
    assert.ok(textMissing.includes("# 井号标题形标记"), "缺失 format 井号按字面保留");
    assert.ok(Object.keys(missing).sort().join(",") === beforeKeys, "PDF 渲染不向原对象回写 format 字段");

    const plain = { id: "n-plain", title: "纯文本", format: "text", content: "**加粗形标记**\n1. 数字点形标记" };
    const pdfPlain = buildNotePdf(plain);
    assert.equal(pdfPlain.format, "text", "text 按纯文本");
    assert.ok(extractPdfText(pdfPlain.buffer).includes("**加粗形标记**"), "text 加粗形标记字面保留");

    const md = { id: "n-md", title: "Markdown", format: "markdown", content: "# 标题\n- 列表项" };
    const pdfMd = buildNotePdf(md);
    assert.equal(pdfMd.format, "markdown", "markdown 按 Markdown 解析");
    assert.ok(!extractPdfText(pdfMd.buffer).includes("- 列表项"), "markdown 短横被解释为列表");
  }

  // ---------- 3) 纪要三工具读取链 ----------
  {
    const storeMap = new Map();
    let saveCalls = 0;
    const notesPath = join(tmpA, "notes.json");
    const seeded = [
      {
        id: "t-disc", title: TYPES.DISC.title, tags: ["会议纪要模板"], minutes_template: true,
        format: "markdown", content: "# 需求讨论会模板\n- 议程\n- 决议", versions: []
      },
      {
        id: "t-req", title: TYPES.REQ.title, tags: ["会议纪要模板"], minutes_template: true,
        format: "text", content: "需求评审会模板（纯文本）\n# 字面井号\n- 字面短横", versions: []
      },
      {
        id: "t-arch", title: TYPES.ARCH.title, tags: ["会议纪要模板"], minutes_template: true,
        content: "架构评审会模板（缺省 format）", versions: []
      }
    ];
    storeMap.set(notesPath, { items: seeded });
    const deps = {
      ctx: { tools: { register: () => () => {} } },
      dataRoot: () => tmpA,
      readStore: async (p) => (storeMap.has(p) ? storeMap.get(p) : { items: [] }),
      saveStore: async (p, v) => { saveCalls += 1; storeMap.set(p, v); },
      resolvePython: () => null,
      engineDir: () => join(tmpA, "engine")
    };
    const service = createMinutesService(deps);
    const tools = service.createTools();
    const readTool = tools.find((t) => t.name === "tidywork_read_minutes_template");
    const transcribeTool = tools.find((t) => t.name === "tidywork_transcribe_meeting");
    const generateTool = tools.find((t) => t.name === "tidywork_generate_meeting_minutes");
    assert.ok(readTool && transcribeTool && generateTool, "纪要三工具齐全");

    // 3.1 markdown 模板继承原 format
    const disc = await readTool.execute({ template_type: "DISC" });
    assert.ok(disc.ok, "DISC 读取成功");
    assert.equal(disc.data.template_format, "markdown", "DISC 回传 markdown");
    assert.ok(disc.data.template_body.includes("需求讨论会模板"), "DISC 正文回传");

    // 3.2 纯文本模板继承原 format
    const req = await readTool.execute({ template_type: "REQ" });
    assert.ok(req.ok, "REQ 读取成功");
    assert.equal(req.data.template_format, "text", "REQ 回传 text");
    assert.ok(req.data.template_body.includes("字面井号"), "REQ 正文原样回传");

    // 3.3 缺失 format 旧模板：只读判定 text，不回写
    const arch = await readTool.execute({ template_type: "ARCH" });
    assert.ok(arch.ok, "ARCH 读取成功");
    assert.equal(arch.data.template_format, "text", "ARCH 缺失 format 按 text");
    const archNote = seeded.find((n) => n.id === "t-arch");
    assert.ok(!("format" in archNote), "读取未向旧模板回写 format");
    assert.equal(saveCalls, 0, "模板读取链路零写库");

    // 3.4 原模板正文/versions 未被工具改动
    const discNote = seeded.find((n) => n.id === "t-disc");
    assert.equal(discNote.content, "# 需求讨论会模板\n- 议程\n- 决议", "DISC 正文未改");
    assert.deepEqual(discNote.versions, [], "DISC versions 未改");

    // 3.5 transcribe：只转写，不解析笔记；文件不存在返回明确错误，不触发笔记写库
    const beforeSave = saveCalls;
    const missingFile = await transcribeTool.execute({ file_path: join(tmpA, "no-such.mp3") });
    assert.ok(!missingFile.ok, "缺文件返回失败");
    assert.equal(saveCalls, beforeSave, "transcribe 不写笔记库");

    // 3.6 静态口径：generate 预填/结果携带 template_format；读取链不改写原模板
    assert.ok(minutesCode.indexOf("template_format") !== -1, "generate 链路携带 template_format");
    assert.ok(minutesCode.indexOf("effectiveNoteFormat") !== -1, "统一有效 format 判定助手");
    assert.ok(minutesCode.indexOf("readTemplateNoteBody") !== -1, "既有 body 读取包装保留向后兼容");
  }

  // ---------- 4) 静态口径 ----------
  {
    assert.ok(indexCode.indexOf("resolveNoteFormat") !== -1, "后端登记 format 解析助手");
    assert.ok(indexCode.indexOf("template_id") !== -1, "POST 支持模板来源字段 template_id");
    assert.ok(indexCode.indexOf("source_note_id") !== -1, "POST 兼容 source_note_id");
    assert.ok(indexCode.indexOf("resolveNoteFormat, buildHealthReport") !== -1, "导出 resolveNoteFormat 且保持 buildHealthReport 结尾");
    assert.ok(!/tidywork-api\/scan/.test(indexCode), "未新增独立 scan 路由");
    assert.ok(!/tidywork-api\/rsvp/.test(indexCode), "未新增独立 rsvp 路由");
    const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
    const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
    const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
    assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
    assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
    assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  }

  await rm(tmpA, { recursive: true, force: true });
}

main().then(() => {
  console.log("格式策略补丁后端隔离专项：全部通过");
}).catch((e) => {
  console.error("格式策略后端专项失败：", e && e.message ? e.message : e);
  console.error(e && e.stack ? e.stack : "");
  process.exit(1);
});
