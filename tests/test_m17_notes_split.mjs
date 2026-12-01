/**
 * M17 笔记正文拆文件专项（4.8.55 基线 + 3.42 口径移植）
 *
 * 断言：
 *  F1 老格式（notes.json 内联 content/versions）首次读取即迁移：索引只留元数据 + contentHash，
 *     正文与版本落 notes/<id>.json，读回内容与迁移前完全一致。
 *  F2 增量保存只重写变化的正文文件（指纹不变不重写），并把新笔记正文按 id 落盘。
 *  F3 删除笔记顺带清理孤儿正文文件；回收站恢复后正文回来。
 *  F4 导出包仍按「完整笔记」口径（正文/版本齐全），不因拆文件丢字段。
 */
import assert from "node:assert";
import { mkdtemp, mkdir, readFile, writeFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pluginDir = join(here, "..", "dsh-plugin", "plugin");
const tmp = await mkdtemp(join(tmpdir(), "m17-split-"));
process.env.TIDYWORK_DATA_DIR = tmp;
process.env.TIDYWORK_ENGINE_DIR = join(tmp, "engine");

const notesIndex = join(tmp, "notes.json");
const bodyOf = (id) => join(tmp, "notes", id + ".json");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

const legacy = [
  {
    id: "n1", title: "老笔记", content: "# 标题\n\n正文一", format: "markdown", tags: ["甲"], pinned: false,
    rev: 2, createdAt: "2026-11-01T09:00:00", updatedAt: "2026-11-02T09:00:00",
    versions: [{ rev: 2, title: "老笔记", savedAt: "2026-11-02T09:00:00", content: "# 标题\n\n正文一" }]
  },
  { id: "n2", title: "纯文本", content: "第二篇正文", format: "text", tags: [], pinned: true, rev: 1, updatedAt: "2026-11-03T09:00:00", versions: [] }
];
await writeFile(notesIndex, JSON.stringify({ version: 1, items: legacy }, null, 2), "utf8");

const mod = await import(pathToFileURL(join(pluginDir, "lib", "index.js")).href);
const { buildExport, recycleItem, restoreTrashEntry } = mod;

// F1 迁移口径
{
  const pkg = await buildExport();
  const exported = pkg.notes;
  assert.equal(exported.length, 2, "导出仍是 2 篇");
  assert.equal(exported[0].content, "# 标题\n\n正文一", "正文读回一致");
  assert.equal(exported[0].versions.length, 1, "版本读回一致");

  const idx = await readJson(notesIndex);
  assert.equal(idx.schema, 2, "索引升到 schema 2");
  for (const item of idx.items) {
    assert.ok(!("content" in item), "索引不再带正文：" + item.id);
    assert.ok(!("versions" in item), "索引不再带版本：" + item.id);
    assert.ok(item.contentHash && item.contentHash.length === 16, "索引带 16 位正文指纹：" + item.id);
  }
  const body1 = await readJson(bodyOf("n1"));
  assert.equal(body1.content, "# 标题\n\n正文一", "正文落到 notes/n1.json");
  assert.equal(body1.versions.length, 1, "版本随正文落盘");
  assert.ok(existsSync(bodyOf("n2")), "第二篇也拆出独立文件");
}

// F2 增量保存：未变化的正文文件不动，新笔记按 id 落盘
{
  const before = await stat(bodyOf("n1"));
  await new Promise((r) => setTimeout(r, 1100));
  await writeFile(notesIndex, JSON.stringify(Object.assign(await readJson(notesIndex), {
    items: (await readJson(notesIndex)).items.map((n) => (n.id === "n2" ? Object.assign({}, n, { title: "改名不换正文" }) : n))
  }), null, 2), "utf8");
  const pkg = await buildExport();
  assert.equal(pkg.notes[1].title, "改名不换正文", "改标题生效");
  const after = await stat(bodyOf("n1"));
  assert.equal(after.mtimeMs, before.mtimeMs, "未变化正文不重写");
}

// F3 软删除 → 恢复：正文文件随之清理与回灌
{
  const del = await recycleItem("note", "n1");
  assert.ok(!existsSync(bodyOf("n1")), "软删除后正文文件已清理");
  const idx = await readJson(notesIndex);
  assert.ok(!idx.items.some((n) => n.id === "n1"), "索引中已移除");
  await restoreTrashEntry(del.data.trashId);
  assert.ok(existsSync(bodyOf("n1")), "恢复后正文文件回灌");
  const restored = await readJson(bodyOf("n1"));
  assert.equal(restored.content, "# 标题\n\n正文一", "恢复的正文与删除前一致");
  assert.equal(restored.versions.length, 1, "恢复的版本完整");
}

// F4 notes 目录只该有 json 文件，且 id 与索引一一对应
{
  const files = (await readdir(join(tmp, "notes"))).filter((f) => f.endsWith(".json"));
  const idx = await readJson(notesIndex);
  assert.deepEqual(files.sort(), idx.items.map((n) => n.id + ".json").sort(), "正文文件与索引一一对应");
}

console.log("M17 笔记正文拆文件专项：全部通过");
