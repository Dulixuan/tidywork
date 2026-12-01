/**
 * M08 全字段导出 / 导入后端隔离专项（Node ESM，临时数据目录 + 临时引擎目录，不连真实服务/生产数据）。
 * 覆盖：
 *  - 空数据导出：schema/source 版本/时间/计数/sha256 校验和齐备
 *  - 全字段 roundtrip：todo（origin/mail_key/feedback 字段/deadline 字段）、meeting（RSVP/participants/
 *    To-Cc/meeting_end/rooms/online ids/attend/kind）、note（rev/versions/tags/pinned/format/
 *    纪要/邮件模板标记）及未知扩展字段逐字段深比较保真
 *  - 3.42 拆分类型（纪要模板/邮件模板/联系人）映射回当前 notes 单库，标记与正文保留
 *  - 同包两次导入幂等：不重复、不改 rev；id / mail_key 碰撞逐条报告且不覆盖
 *  - 非法行跳过、部分成功计数；邮件来源 todo 回灌引擎条目；declined_keys 保持导入前状态
 *  - 附件 base64/sha256 随包、回写内容一致；已存在不覆盖；恶意路径/非法扩展名/缺内容/超限登记 skipped
 *  - 坏校验和仅告警；非对象包 400；回收站条目不混入活动数据导出
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");

const tmpA = await mkdtemp(join(tmpdir(), "m08-src-"));
const tmpB = await mkdtemp(join(tmpdir(), "m08-dst-"));
const tmpC = await mkdtemp(join(tmpdir(), "m08-att-"));

function setDirs(root) {
  process.env.TIDYWORK_DATA_DIR = root;
  process.env.TIDYWORK_ENGINE_DIR = join(root, "engine");
}
setDirs(tmpA);

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const { buildExport, analyzeImport, applyImport } = mod;

const boardFile = (root, kind) => join(root, `${kind}.json`);
async function seedBoard(root, kind, items) {
  await writeFile(boardFile(root, kind), JSON.stringify({ version: 1, items }), "utf8");
}
/** 4.8.55-M17：笔记拆文件后按「索引 + notes/<id>.json」合成完整笔记再断言。 */
async function readBoard(root, kind) {
  const store = JSON.parse(await readFile(boardFile(root, kind), "utf8"));
  if (kind !== "notes") return store;
  const items = [];
  for (const entry of store.items || []) {
    const note = Object.assign({}, entry);
    delete note.contentHash;
    try {
      const body = JSON.parse(await readFile(join(root, "notes", `${entry.id}.json`), "utf8"));
      note.content = body.content;
      note.versions = body.versions;
    } catch (error) {}
    items.push(note);
  }
  return Object.assign({}, store, { items });
}
const engineFile = (root) => join(root, "todo.json");
async function seedEngine(root, state) {
  await writeFile(engineFile(root), JSON.stringify(state), "utf8");
}
async function readEngine(root) {
  return JSON.parse(await readFile(engineFile(root), "utf8"));
}

const TODO_MANUAL = {
  id: "t-manual", title: "手工待办", kind: "todo", priority: "high", category: "工作",
  due: "today", done: false, origin: "manual", mail_key: "", custom_extra: { x: 1 }
};
const TODO_MAIL = {
  id: "t-mail", title: "邮件待办", kind: "feedback", priority: "normal", category: "邮箱",
  due: "today", done: false, mail_key: "mail:inbox:301", short_id: "s301",
  feedback_to: ["a@example.com"], feedback_names: ["张三"], deadline_time: "18:00",
  deadline_text: "今天下班前", deadline_limiter: "hard", source: "qqmail", origin: "mail",
  custom_extra: { y: 2 }
};
const MEETING = {
  id: "m1", title: "方案评审", date: "2026-11-30", time: "14:00", meeting_end: "15:00",
  duration: 60, location: "线上", participants: ["张三", "李四"], rsvp_status: "accepted",
  meeting_role: "主组织者", source: "qqmail", mail_key: "mail:inbox:302", short_id: "s302",
  online_meeting_ids: ["w1"], attend: "accepted", origin: "mail", meeting_kind: "online",
  meeting_rooms: ["RoomA"], cc: ["cc@example.com"], custom_extra: { z: 3 }
};
const NOTE_PLAIN = {
  id: "n1", title: "随手记", content: "正文", format: "markdown", tags: ["随手"], pinned: false,
  rev: 4, createdAt: "2026-11-30T08:00:00", updatedAt: "2026-11-30T08:30:00",
  versions: [{ rev: 4, title: "随手记", savedAt: "2026-11-30T08:30:00", content: "正文" }],
  custom_extra: { w: 4 }
};
const NOTE_MINUTES = {
  id: "n2", title: "纪要模板", content: "# 议题\n- 事项", format: "markdown", tags: ["会议纪要模板"],
  pinned: true, rev: 2, createdAt: "2026-11-29T10:00:00", updatedAt: "2026-11-29T10:30:00",
  minutes_template: true, minutes_type: "DISC",
  versions: [{ rev: 2, title: "纪要模板", savedAt: "2026-11-29T10:30:00", content: "# 议题\n- 事项" }]
};
const NOTE_EMAIL_TPL = {
  id: "n3", title: "邮件模板", content: "Hi {name}", format: "text", tags: [], pinned: false,
  rev: 1, createdAt: "2026-11-29T11:00:00", updatedAt: "2026-11-29T11:00:00",
  email_template: true, email_template_type: "reply", versions: []
};
const NOTE_CONTACT = {
  id: "n4", title: "联系人", content: "张三 zhang@example.com", format: "markdown",
  tags: ["常用联系人"], pinned: false, rev: 5, createdAt: "2026-11-28T09:00:00",
  updatedAt: "2026-11-28T09:00:00", versions: []
};

async function main() {
  // 1) 空数据导出：元数据与校验和齐备，计数为 0
  setDirs(tmpB);
  const empty = await buildExport();
  assert.equal(empty.schema, "tidywork-export", "导出包 schema 标记");
  assert.equal(empty.schemaVersion, 1, "schema 版本");
  assert.ok(empty.source, "source 来源标记");
  assert.ok(empty.exportedAt, "导出时间");
  assert.deepEqual(empty.counts, { todos: 0, meetings: 0, notes: 0, attachments: 0, attachmentsSkipped: 0 });
  assert.equal(empty.checksum.algorithm, "sha256", "校验和算法");
  assert.ok(/^[0-9a-f]{64}$/.test(empty.checksum.data), "sha256 十六进制");
  assert.deepEqual(empty.attachments, []);

  // 2) 源库播种：三类全字段 + 引擎 + declined_keys + 一条回收站条目（证明不混入导出）
  setDirs(tmpA);
  await seedBoard(tmpA, "todos", [TODO_MANUAL, TODO_MAIL]);
  await seedBoard(tmpA, "meetings", [MEETING]);
  await seedBoard(tmpA, "notes", [NOTE_PLAIN, NOTE_MINUTES, NOTE_EMAIL_TPL, NOTE_CONTACT]);
  await seedEngine(tmpA, {
    version: 1, updated_at: "", items: [{ key: "mail:inbox:301", title: "邮件待办" }],
    declined_keys: ["mail:inbox:997"]
  });
  await writeFile(join(tmpA, "trash.json"), JSON.stringify({
    version: 1, items: [{ trashId: "tr-1", type: "note", origId: "n-old", snapshot: { title: "回收站旧条目" } }]
  }), "utf8");

  const pkg = await buildExport();
  assert.equal(pkg.counts.todos, 2, "导出自板待办计数");
  assert.equal(pkg.counts.meetings, 1, "导出自板会议计数");
  assert.equal(pkg.counts.notes, 4, "导出自板笔记计数");
  assert.equal(pkg.todos.some((t) => t.title === "回收站旧条目"), false, "回收站条目不混入活动导出");
  assert.ok(pkg.appVersion !== undefined, "导出携带 appVersion");

  // 3) 预览：无碰撞、无非法行；候选计数正确
  setDirs(tmpB);
  const preview = await analyzeImport(pkg);
  assert.equal(preview.ok, true, "合法包预览通过");
  assert.deepEqual(preview.candidates, { todos: 2, meetings: 1, notes: 4 });
  assert.deepEqual(preview.collisions, []);
  assert.deepEqual(preview.invalid, []);
  assert.equal(preview.checksumOk, true, "本包校验和一致");

  // 4) 显式导入到隔离目标库：全字段深比较保真（含未知扩展字段与模板/联系人标记）
  // 导入前目标库已有 declined_keys 成员：导入不得新增/移除，邮件待办补齐引擎条目。
  await seedEngine(tmpB, { version: 1, updated_at: "", items: [], declined_keys: ["mail:inbox:997"] });
  const applied = await applyImport(pkg);
  assert.equal(applied.ok, true, "导入成功");
  assert.deepEqual(applied.data.counts.imported, { todos: 2, meetings: 1, notes: 4 });

  const dstTodos = await readBoard(tmpB, "todos");
  const dstMeetings = await readBoard(tmpB, "meetings");
  const dstNotes = await readBoard(tmpB, "notes");

  assert.deepEqual(dstTodos.items[0], TODO_MANUAL, "手工待办全字段保真");
  assert.deepEqual(dstTodos.items[1], TODO_MAIL, "邮件待办全字段保真（origin/mail_key/feedback/deadline/扩展字段）");
  assert.deepEqual(dstMeetings.items[0], MEETING, "会议全字段保真（RSVP/participants/cc/rooms/online ids/attend/kind/扩展字段）");
  assert.deepEqual(dstNotes.items[0], NOTE_PLAIN, "普通笔记全字段保真（rev/versions/tags/pinned/format/扩展字段）");
  assert.deepEqual(dstNotes.items[1], NOTE_MINUTES, "纪要模板映射回 notes 单库：标记与正文保留");
  assert.deepEqual(dstNotes.items[2], NOTE_EMAIL_TPL, "邮件模板映射回 notes 单库：标记与正文保留");
  assert.deepEqual(dstNotes.items[3], NOTE_CONTACT, "联系人笔记正文与标签保真");

  // 5) 邮件来源 todo 回灌引擎条目；declined_keys 保持目标库导入前状态（不新增、不移除）
  const engB = await readEngine(tmpB);
  assert.ok(engB.items.some((x) => x.key === "mail:inbox:301"), "引擎补齐邮件待办条目防复活");
  assert.deepEqual(engB.declined_keys, ["mail:inbox:997"], "declined_keys 保持导入前成员身份");

  // 6) 同包第二次导入幂等：不新增、不重复、不改 rev
  const again = await applyImport(pkg);
  assert.deepEqual(again.data.counts.imported, { todos: 0, meetings: 0, notes: 0 });
  assert.deepEqual(again.data.counts.skipped, { todos: 2, meetings: 1, notes: 4 });
  const dstNotes2 = await readBoard(tmpB, "notes");
  assert.equal(dstNotes2.items.filter((n) => n.id === "n1").length, 1, "笔记未重复插入");
  assert.equal(dstNotes2.items.find((n) => n.id === "n1").rev, 4, "重复导入未改变 rev");
  const dstTodos2 = await readBoard(tmpB, "todos");
  assert.equal(dstTodos2.items.filter((t) => t.mail_key === "mail:inbox:301").length, 1, "mail_key 条目未重复");

  // 7) mail_key 碰撞：不同 id 但同 mail_key → 报告碰撞且不覆盖既有标题
  const mailKeyCollision = {
    todos: [{ id: "t-other", title: "后来者", origin: "mail", mail_key: "mail:inbox:301" }]
  };
  const prev7 = await analyzeImport(mailKeyCollision);
  assert.equal(prev7.collisions.length, 1, "mail_key 碰撞登记");
  assert.equal(prev7.collisions[0].reason, "mail_key 已存在");
  const app7 = await applyImport(mailKeyCollision);
  assert.equal(app7.data.counts.skipped.todos, 1);
  assert.equal((await readBoard(tmpB, "todos")).items.find((t) => t.id === "t-mail").title, "邮件待办", "既有邮件待办未被覆盖");

  // 8) 非法行：坏 id / 缺标题 / content 类型非法 → 预览登记，导入跳过，合法行照常写入
  const badPkg = {
    todos: [
      { id: "t-ok", title: "合法待办", origin: "manual" },
      { id: "bad id!!", title: "非法 id" },
      { id: "t-notitle" }
    ],
    meetings: [{ id: "m-bad", participants: "不是数组也行", title: "会议（非法扩展类型不拦截）" }],
    notes: [
      { id: "n-bad", title: "坏正文", content: 12345 },
      { id: "n-ok", title: "合法笔记", content: "x", format: "markdown", tags: [], rev: 1, versions: [] }
    ]
  };
  const prev8 = await analyzeImport(badPkg);
  assert.equal(prev8.invalid.some((x) => x.id === "bad id!!"), true, "非法 id 登记");
  assert.equal(prev8.invalid.some((x) => x.reason === "缺少标题"), true, "缺标题登记");
  assert.equal(prev8.invalid.some((x) => x.id === "n-bad"), true, "content 类型非法登记");
  const app8 = await applyImport(badPkg);
  assert.equal(app8.data.counts.imported.todos, 1, "合法待办导入");
  assert.equal(app8.data.counts.imported.notes, 1, "合法笔记导入");
  assert.equal(app8.data.counts.skipped.todos, 0);
  const todos8 = await readBoard(tmpB, "todos");
  assert.ok(todos8.items.some((t) => t.id === "t-ok"), "合法待办落库");
  const notes8 = await readBoard(tmpB, "notes");
  assert.ok(notes8.items.some((n) => n.id === "n-ok"), "合法笔记落库");
  assert.ok(!todos8.items.some((t) => t.id === "bad id!!"), "非法 id 待办未落库");

  // 9) 附件：源库落盘一个小图；导出携带 base64/sha256；导入干净目录后内容一致；已存在不覆盖
  setDirs(tmpA);
  await mkdir(join(tmpA, "attachments"), { recursive: true });
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await writeFile(join(tmpA, "attachments", "logo.png"), pngBytes);
  const pkgAtt = await buildExport();
  const att = pkgAtt.attachments.find((a) => a.name === "logo.png");
  assert.ok(att, "附件随包导出");
  assert.equal(att.bytes, pngBytes.length);
  assert.ok(att.dataBase64, "附件 base64 内容");
  assert.ok(att.sha256, "附件 sha256");

  setDirs(tmpC);
  const appAtt = await applyImport(pkgAtt);
  assert.equal(appAtt.data.attachments.restored, 1, "附件回写");
  const restored = await readFile(join(tmpC, "attachments", "logo.png"));
  assert.equal(restored.length, pngBytes.length, "附件字节一致");
  assert.deepEqual(restored, pngBytes, "附件内容一致");
  const againAtt = await applyImport(pkgAtt);
  assert.equal(againAtt.data.attachments.existing, 1, "已存在附件跳过不覆盖");
  assert.equal(againAtt.data.attachments.restored, 0);

  // 10) 恶意/非法/超限附件条目登记 skipped，不写入磁盘
  const maliciousPkg = {
    todos: [], meetings: [], notes: [],
    attachments: [
      { name: "../evil.png", dataBase64: pngBytes.toString("base64") },
      { name: "evil.exe", dataBase64: pngBytes.toString("base64") },
      { name: "no-content.png" },
      { name: "big.png", dataBase64: Buffer.alloc(7 * 1024 * 1024, 0).toString("base64") }
    ]
  };
  const prev10 = await analyzeImport(maliciousPkg);
  assert.equal(prev10.attachments.skipped.length, 4, "四类非法附件全部登记跳过");
  assert.ok(prev10.attachments.skipped.some((x) => x.reason === "文件名非法"), "路径/扩展名非法跳过");
  assert.ok(prev10.attachments.skipped.some((x) => x.reason === "缺少 dataBase64"), "缺内容跳过");
  assert.ok(prev10.attachments.skipped.some((x) => x.reason === "超过 6MB"), "超限跳过");
  const app10 = await applyImport(maliciousPkg);
  assert.equal(app10.data.attachments.restored, 0, "恶意附件未落盘");
  const dir10 = join(tmpC, "attachments");
  const dirEntries = await (async () => { try { return (await import("node:fs")).readdirSync(dir10); } catch { return []; } })();
  assert.ok(!dirEntries.includes("../evil.png") && !dirEntries.includes("evil.exe"), "无越权文件名");

  // 11) 坏校验和：checksumOk=false 仅告警；非对象包直接 400
  const tampered = JSON.parse(JSON.stringify(pkg));
  tampered.checksum.data = "0".repeat(64);
  const prev11 = await analyzeImport(tampered);
  assert.equal(prev11.checksumOk, false, "坏校验和识别");
  assert.ok(prev11.errors.some((e) => e.field === "checksum"), "校验和错误登记");

  const badBody = await applyImport(null);
  assert.equal(badBody.status, 400, "非对象包 400");

  // 11b) 结构/行数边界：非数组段登记错误；超过单类 1000 行上限登记错误并拒绝落库
  const nonArray = { todos: "not-an-array", meetings: [], notes: [] };
  const prev11b = await analyzeImport(nonArray);
  assert.ok(prev11b.errors.some((e) => e.field === "todos" && e.reason === "应为数组"), "非数组段登记");

  const overLimit = {
    todos: [], meetings: [],
    notes: Array.from({ length: 1001 }, (_, i) => ({ id: "n-bound-" + i, title: "边界行" }))
  };
  const prev11c = await analyzeImport(overLimit);
  assert.ok(prev11c.errors.some((e) => e.field === "notes" && e.reason.includes("1000")), "超 1000 行上限登记");
  const app11c = await applyImport(overLimit);
  assert.equal(app11c.ok, false, "结构致命错误拒绝执行");
  assert.equal(app11c.status, 400, "超限包回 400 不落库");

  // 12) 静态口径：后端三直写 add 仍停用；导出/导入路由登记
  const indexCode = await readFile(join(pluginDir, "lib", "index.js"), "utf8");
  const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
  const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
  const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
  assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
  assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
  assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");
  assert.ok(indexCode.indexOf("/tidywork-api/export") !== -1, "导出路由登记");
  assert.ok(indexCode.indexOf("/tidywork-api/import/preview") !== -1, "预览路由登记");
  assert.ok(indexCode.indexOf("/tidywork-api/import") !== -1, "导入路由登记");

  await rm(tmpA, { recursive: true, force: true });
  await rm(tmpB, { recursive: true, force: true });
  await rm(tmpC, { recursive: true, force: true });
  console.log("M08 导入导出后端隔离专项：全部通过");
}

main().catch((e) => {
  console.error("M08 后端专项失败：", e && e.stack ? e.stack : e);
  process.exit(1);
});
