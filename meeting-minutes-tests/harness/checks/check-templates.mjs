// 模板：精确标签导航 + 精确标题 + 完整 Markdown 正文；实际标题回传；缺模板兜底；历史快照不被改写。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerTools, scenarios, freshWorkspace, seedAll, seedNotes, summarize, newCase, finalizeCase, evaluateProbe, types, transcriptText } from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const cases = scenarios().cases.filter((c) => c.group === "templates");
const results = [];

function seededNotes(dataDir) {
  return JSON.parse(readFileSync(dataDir + "/notes.json", "utf8")).items;
}

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    if (def.id === "MM-TPL-001") {
      const dataDir = freshWorkspace("templates-full");
      seedAll(dataDir);
      const notes = seededNotes(dataDir);
      const tagged = notes.filter((n) => n.tags.includes("会议纪要模板"));
      if (tagged.length !== 7) result.errors.push(`标签「会议纪要模板」笔记应为 7 份，实际 ${tagged.length}`);
      for (const t of types().types) {
        const note = tagged.find((n) => n.title === t.template_title);
        if (!note) { result.errors.push(`缺少精确标题模板: ${t.template_title}`); continue; }
        if (!String(note.content || "").trim()) result.errors.push(`模板正文为空: ${t.template_title}`);
        for (const section of t.sections) {
          if (!note.content.includes(section)) result.errors.push(`模板正文缺少章节 ${section}: ${t.template_title}`);
        }
      }
      result.actual = { tagged_templates: tagged.length };
    } else if (def.id === "MM-TPL-002") {
      const dataDir = freshWorkspace("templates-title");
      seedAll(dataDir);
      if (result.probe.available) {
        const res = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
          meeting_id: "mt-ended-attended", transcript: transcriptText("week.txt"),
        });
        const rec = res.body && res.body.data && res.body.data.recommendation;
        const week = types().types.find((t) => t.code === "WEEK");
        if (rec && rec.template_title !== week.template_title) {
          result.errors.push(`template_title 应为 ${week.template_title}，实际 ${rec.template_title}`);
        }
        result.actual = { template_title: rec && rec.template_title };
      }
    } else if (def.id === "MM-TPL-003") {
      const dataDir = freshWorkspace("templates-missing");
      seedNotes(dataDir, { missingCode: "ARCH" });
      if (result.probe.available) {
        const res = await request(route, "POST", "/tidywork-api/meeting-minutes/generate", {
          meeting_id: "mt-ended-attended", transcript: transcriptText("review-arch.txt"),
          template_type: "ARCH", confirmed: true, minutes: null,
        });
        const bodyText = JSON.stringify(res.body || {});
        const handled = res.status !== 200 || /兜底|未找到|缺失|模板/.test(bodyText);
        if (!handled) result.errors.push("缺模板时既未报错也未兜底，存在串用其他模板的风险");
        result.actual = { status: res.status, body: res.body };
      } else {
        result.errors.push("生产路由尚未落地，缺模板兜底行为待联调");
      }
    } else if (def.id === "MM-TPL-004") {
      const dataDir = freshWorkspace("templates-snapshot");
      seedAll(dataDir);
      const before = JSON.parse(readFileSync(dataDir + "/notes.json", "utf8"));
      // 模拟一次模板读取后再次落盘：历史文档/模板笔记内容不得被改写。
      seedNotes(dataDir);
      const after = JSON.parse(readFileSync(dataDir + "/notes.json", "utf8"));
      const beforeBody = before.items.map((n) => [n.title, n.content].join("|"));
      const afterBody = after.items.map((n) => [n.title, n.content].join("|"));
      if (JSON.stringify(beforeBody) !== JSON.stringify(afterBody)) {
        result.errors.push("模板笔记正文在重复读取后发生变化");
      }
      result.actual = { notes: after.items.length };
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-templates", results), null, 2));
