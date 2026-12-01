/**
 * M07 统一回收站后端隔离专项（Node ESM，临时数据目录 + 临时引擎目录，不连真实服务/生产数据）。
 * 覆盖：
 *  - 手工 todo / mail todo / meeting / note 软删除快照 + 恢复（原 id/版本/来源/RSVP 保真）
 *  - 邮件来源看板 + 引擎 todo.json 双库回滚；declined_keys 只回滚本次删除造成的变化
 *  - id 碰撞拒绝（不覆盖）；重复恢复幂等；缺失条目 NOT_FOUND；过期 7 天边界恢复拒绝
 *  - 回收站 500 上限（500 → 再入列最旧先出列）；刷新后磁盘持久可恢复
 *  - 笔记 versions / 模板标记字段 / 联系人字段快照与回灌保真
 *  - 静态口径：off 保持原物理 DELETE；不新增手工永久删除入口；三直写 add 仍停用
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pluginDir = join(__dirname, "..", "dsh-plugin", "plugin");

const tmp = await mkdtemp(join(tmpdir(), "m07-backend-"));
process.env.TIDYWORK_DATA_DIR = tmp;
process.env.TIDYWORK_ENGINE_DIR = join(tmp, "engine");

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const { recycleItem, restoreTrashEntry, listTrash } = mod;

const boardFile = (kind) => join(tmp, `${kind}.json`);
async function seedBoard(kind, items) {
  await writeFile(boardFile(kind), JSON.stringify({ version: 1, items }), "utf8");
}
/**
 * 4.8.55-M17：笔记正文拆文件后，notes.json 只留索引，正文/版本在 notes/<id>.json。
 * 断言仍按「完整笔记」口径，这里把索引与正文合回来（其余两类看板不变）。
 */
async function readBoard(kind) {
  const store = JSON.parse(await readFile(boardFile(kind), "utf8"));
  if (kind !== "notes") return store;
  const items = [];
  for (const entry of store.items || []) {
    const note = Object.assign({}, entry);
    delete note.contentHash;
    try {
      const body = JSON.parse(await readFile(join(tmp, "notes", `${entry.id}.json`), "utf8"));
      note.content = body.content;
      note.versions = body.versions;
    } catch (error) {}
    items.push(note);
  }
  return Object.assign({}, store, { items });
}
const engineFile = join(tmp, "todo.json");
async function seedEngine(state) {
  await writeFile(engineFile, JSON.stringify(state), "utf8");
}
async function readEngine() {
  return JSON.parse(await readFile(engineFile, "utf8"));
}
async function readTrashFile() {
  return JSON.parse(await readFile(join(tmp, "trash.json"), "utf8"));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // A) 手工待办：软删除入回收站 → 恢复，原 id/标题回灌
  await seedBoard("todos", [{ id: "t1", title: "手工待办", origin: "manual", mail_key: "", done: false }]);
  const a = await recycleItem("todo", "t1");
  assert.ok(a.ok && a.data.trashId, "回收返回 trashId");
  assert.deepEqual((await readBoard("todos")).items, [], "看板条目已移出");
  let list = await listTrash();
  assert.equal(list.data.length, 1, "回收站列表 1 条");
  assert.equal(list.data[0].type, "todo");
  assert.equal(list.data[0].origId, "t1");
  assert.equal(list.data[0].source, "manual");
  await restoreTrashEntry(a.data.trashId);
  const todosA = await readBoard("todos");
  assert.equal(todosA.items.length, 1);
  assert.equal(todosA.items[0].id, "t1");
  assert.equal(todosA.items[0].title, "手工待办");

  // B) 邮件来源待办：看板 + 引擎双库移出；恢复双库回灌；declined_keys 保持
  await seedBoard("todos", [{ id: "t2", title: "邮件待办", origin: "mail", mail_key: "mail:inbox:100", done: false }]);
  await seedEngine({ version: 1, updated_at: "", items: [{ key: "mail:inbox:100", title: "邮件待办" }], declined_keys: [] });
  const b = await recycleItem("todo", "t2");
  assert.deepEqual((await readBoard("todos")).items, [], "邮件待办看板移出");
  const engB = await readEngine();
  assert.equal(engB.items.length, 0, "引擎条目同步移出，防扫描复活");
  const trashB = (await readTrashFile()).items.find((x) => x.trashId === b.data.trashId);
  assert.ok(trashB.engine.item, "快照保留引擎条目");
  assert.equal(trashB.engine.inDeclined, false, "删除前不在 declined_keys");
  await restoreTrashEntry(b.data.trashId);
  const todosB = await readBoard("todos");
  assert.equal(todosB.items[0].mail_key, "mail:inbox:100", "mail_key 回灌");
  const engB2 = await readEngine();
  assert.equal(engB2.items.length, 1, "引擎条目回灌");
  assert.deepEqual(engB2.declined_keys, [], "declined_keys 未被新增");

  // C) 删除前已在 declined_keys：恢复后保留该成员身份
  await seedBoard("todos", [{ id: "t3", title: "已拒绝邮件", origin: "mail", mail_key: "mail:inbox:101", done: false }]);
  await seedEngine({ version: 1, updated_at: "", items: [{ key: "mail:inbox:101", title: "已拒绝邮件" }], declined_keys: ["mail:inbox:101"] });
  const c = await recycleItem("todo", "t3");
  await restoreTrashEntry(c.data.trashId);
  const engC = await readEngine();
  assert.ok(engC.declined_keys.includes("mail:inbox:101"), "原有 declined 成员身份保留");
  assert.equal(engC.items.length, 1, "引擎条目回灌");

  // D) 会议：RSVP / 人数 / mail_key 恢复保真
  await seedBoard("meetings", [{ id: "m1", title: "例会", rsvp_status: "accepted", participants: 3, origin: "mail", mail_key: "mail:inbox:200" }]);
  const d = await recycleItem("meeting", "m1");
  assert.deepEqual((await readBoard("meetings")).items, [], "会议移出");
  await restoreTrashEntry(d.data.trashId);
  const mtg = (await readBoard("meetings")).items[0];
  assert.equal(mtg.rsvp_status, "accepted", "RSVP 状态回灌");
  assert.equal(mtg.participants, 3, "人数回灌");
  assert.equal(mtg.mail_key, "mail:inbox:200", "会议 mail_key 回灌");

  // E) 笔记：versions / rev / 模板标记字段快照与回灌保真
  const noteE = {
    id: "n1", title: "需求讨论会", content: "# 议题", format: "markdown", tags: ["会议纪要模板"],
    pinned: false, rev: 3, minutes_template: true, minutes_type: "DISC",
    versions: [{ rev: 3, title: "需求讨论会", savedAt: "2026-11-30T09:00:00", content: "# 议题" }]
  };
  await seedBoard("notes", [noteE]);
  const e = await recycleItem("note", "n1");
  assert.deepEqual((await readBoard("notes")).items, [], "笔记移出");
  await restoreTrashEntry(e.data.trashId);
  const noteR = (await readBoard("notes")).items[0];
  assert.equal(noteR.rev, 3, "rev 回灌");
  assert.equal(noteR.versions.length, 1, "versions 完整保留");
  assert.equal(noteR.minutes_template, true, "模板标记字段保留");
  assert.equal(noteR.minutes_type, "DISC", "minutes_type 保留");

  // F) id 碰撞：看板已存在同 id 条目时恢复拒绝，不覆盖，回收站条目不标记已恢复
  await seedBoard("notes", [{ id: "n2", title: "将被回收", content: "a", format: "markdown", tags: [], rev: 1, versions: [] }]);
  const f = await recycleItem("note", "n2");
  const storeF = await readBoard("notes");
  storeF.items.push({ id: "n2", title: "后来者", content: "b", format: "markdown", tags: [], rev: 9, versions: [] });
  await writeFile(boardFile("notes"), JSON.stringify(storeF), "utf8");
  await assert.rejects(() => restoreTrashEntry(f.data.trashId), (err) => err.code === "COLLISION", "碰撞必须拒绝");
  const noteAfter = (await readBoard("notes")).items[0];
  assert.equal(noteAfter.title, "后来者", "未覆盖既有条目");
  const trashF = (await readTrashFile()).items.find((x) => x.trashId === f.data.trashId);
  assert.equal(trashF.restored, false, "碰撞拒绝后未标记已恢复");

  // G) 过期边界：expireAt 已过 → 列表过滤，恢复拒绝 410/EXPIRED
  await seedBoard("notes", [{ id: "n3", title: "临期笔记", content: "c", format: "markdown", tags: [], rev: 1, versions: [] }]);
  const g = await recycleItem("note", "n3");
  const trashG = await readTrashFile();
  const ge = trashG.items.find((x) => x.trashId === g.data.trashId);
  ge.expireAt = new Date(Date.now() - 1000).toISOString(); // 刚好过期
  await writeFile(join(tmp, "trash.json"), JSON.stringify(trashG), "utf8");
  const listG = await listTrash();
  assert.equal(listG.data.some((x) => x.trashId === g.data.trashId), false, "过期条目不出现在列表");
  await assert.rejects(() => restoreTrashEntry(g.data.trashId), (err) => err.code === "EXPIRED", "过期恢复拒绝");

  // H) 500 上限：预置 500 条活跃，再回收 1 条 → 仍 500，最旧被挤出
  const overflow = { version: 1, items: [] };
  for (let i = 0; i < 500; i++) {
    overflow.items.push({
      trashId: `tr-old-${i}`, type: "todo", origId: `old-${i}`, snapshot: { title: `旧条目${i}` },
      source: "manual", mail_key: "", deletedAt: new Date(Date.now() - (500 - i) * 1000).toISOString(),
      expireAt: new Date(Date.now() + 7 * 86400 * 1000).toISOString(), restored: false, engine: { item: null, inDeclined: false }
    });
  }
  await writeFile(join(tmp, "trash.json"), JSON.stringify(overflow), "utf8");
  await seedBoard("todos", [{ id: "t9", title: "新回收", origin: "manual", mail_key: "", done: false }]);
  await recycleItem("todo", "t9");
  const trashH = await readTrashFile();
  assert.equal(trashH.items.length, 500, "上限 500");
  assert.equal(trashH.items.some((x) => x.origId === "t9"), true, "新条目入列");
  assert.equal(trashH.items.some((x) => x.origId === "old-0"), false, "最旧条目被挤出");

  // I) 重复恢复幂等：第二次返回 idempotent，看板不重复插入
  await seedBoard("notes", [{ id: "n4", title: "幂等笔记", content: "d", format: "markdown", tags: [], rev: 1, versions: [] }]);
  const i = await recycleItem("note", "n4");
  await restoreTrashEntry(i.data.trashId);
  const again = await restoreTrashEntry(i.data.trashId);
  assert.equal(again.data.idempotent, true, "第二次恢复幂等");
  const noteI = await readBoard("notes");
  assert.equal(noteI.items.filter((x) => x.id === "n4").length, 1, "未重复插入");

  // J) 刷新持久：回收后条目落盘，重新经磁盘读取仍在回收站可恢复
  await seedBoard("meetings", [{ id: "m2", title: "持久会议", origin: "manual", mail_key: "" }]);
  const j = await recycleItem("meeting", "m2");
  const listJ = await listTrash();
  assert.ok(listJ.data.some((x) => x.trashId === j.data.trashId), "刷新后回收站仍可读");
  await restoreTrashEntry(j.data.trashId);

  // K) 缺失条目 NOT_FOUND，不产生半删除
  const todosBeforeK = (await readBoard("todos")).items.map((x) => x.id);
  await assert.rejects(() => recycleItem("todo", "no-such"), (err) => err.code === "NOT_FOUND", "不存在条目 404");
  assert.deepEqual((await readBoard("todos")).items.map((x) => x.id), todosBeforeK, "未误删其他条目");

  // L) 联系人笔记字段保真（硬保护对象）
  const contact = {
    id: "n-contact", title: "我的联系人", content: "张三 zhang@example.com", format: "markdown",
    tags: ["常用联系人"], rev: 7, versions: [{ rev: 7, title: "我的联系人", savedAt: "2026-11-29T10:00:00", content: "张三 zhang@example.com" }]
  };
  await seedBoard("notes", [contact]);
  const l = await recycleItem("note", "n-contact");
  await restoreTrashEntry(l.data.trashId);
  const contactR = (await readBoard("notes")).items[0];
  assert.equal(contactR.title, "我的联系人");
  assert.equal(contactR.content, "张三 zhang@example.com");
  assert.deepEqual(contactR.tags, ["常用联系人"]);
  assert.equal(contactR.rev, 7);
  assert.equal(contactR.versions.length, 1);

  // 静态口径断言（源码）
  const indexCode = await readFile(join(pluginDir, "lib", "index.js"), "utf8");
  const clientCode = await readFile(join(pluginDir, "lib", "client.js"), "utf8");
  assert.ok(indexCode.indexOf("?recycle=1") === -1 || indexCode.indexOf("searchParams.get(\"recycle\")") !== -1, "后端按显式 recycle 参数分支");
  assert.ok(indexCode.indexOf("TRASH_TTL_MS") !== -1 && indexCode.indexOf("TRASH_MAX") !== -1, "TTL/上限常量登记");
  assert.ok(indexCode.indexOf("trash.json") !== -1, "独立回收存储");
  // 前端只允许 POST 恢复；不得出现对 /trash 的 DELETE 手工永久删除调用
  const trashDeleteCalls = clientCode.split("\n").filter((ln) => ln.indexOf("/trash/") !== -1 && ln.indexOf("DELETE") !== -1);
  assert.equal(trashDeleteCalls.length, 0, "前端不提供手工永久删除入口");
  assert.ok(indexCode.indexOf("禁止直接写库") !== -1, "禁止直写口径保留");
  const todoAdd = indexCode.indexOf("register(TODO_ADD_TOOL)");
  const meetingAdd = indexCode.indexOf("register(MEETING_ADD_TOOL)");
  const noteAdd = indexCode.indexOf("register(NOTE_ADD_TOOL)");
  assert.ok(todoAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, todoAdd - 40), todoAdd)), "add_todo 保持停用");
  assert.ok(meetingAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, meetingAdd - 40), meetingAdd)), "add_meeting 保持停用");
  assert.ok(noteAdd > -1 && /^\s*\/\//m.test(indexCode.slice(Math.max(0, noteAdd - 40), noteAdd)), "add_note 保持停用");

  await rm(tmp, { recursive: true, force: true });
  console.log("M07 回收站后端隔离专项：全部通过");
}

main().catch((e) => {
  console.error("M07 后端专项失败：", e && e.stack ? e.stack : e);
  process.exit(1);
});
