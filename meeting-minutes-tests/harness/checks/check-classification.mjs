// 分类识别：七类关键词映射、MTG 兜底低置信、主题正文冲突、recommendation 结构；
// 人工改选优先在生成环节复核（见 check-generation.mjs）。
import assert from "node:assert/strict";
import { registerTools, scenarios, freshWorkspace, seedAll, summarize, newCase, finalizeCase, evaluateProbe, subsetErrors, missingKeys, transcriptText, payloadJson } from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const cases = scenarios().cases.filter((c) => c.group === "classification");
const results = [];

const dataDir = freshWorkspace("classification");
seedAll(dataDir);

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("生产路由尚未落地，保留预期断言待联调");
    } else {
      assert.ok(route, "未注册 /tidywork-api 前缀路由");
      const meetingId = def.precondition.meeting || "mt-ended-attended";
      const transcript = transcriptText(def.precondition.transcript);
      const res = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
        meeting_id: meetingId, transcript,
      });
      result.actual = { status: res.status, body: res.body };
      const expect = def.expect;
      const data = res.body && res.body.data;
      const rec = data && data.recommendation;

      if (res.status !== 200) {
        result.errors.push(`确认稿接口状态 ${res.status}: ${res.raw}`);
      } else if (!rec) {
        result.errors.push("响应缺少 recommendation");
      } else {
        if (expect.recommendation_subset) result.errors.push(...subsetErrors(rec, expect.recommendation_subset, "recommendation"));
        if (expect.recommendation_keys) result.errors.push(...missingKeys(rec, expect.recommendation_keys, "recommendation"));
        if (expect.conflict_message_present && !String(rec.conflict_message || "").trim()) {
          result.errors.push("冲突时 conflict_message 必须明确提示");
        }
        if (expect.recommendation_subset && expect.recommendation_subset.conflict === true && rec.conflict !== true) {
          result.errors.push("主题与正文冲突时 conflict 应为 true");
        }
        if (expect.manual_override_wins && def.precondition.manual_type) {
          // 人工改选在生成环节优先：即使推荐为 WEEK，template_type=REQ 也必须落到 REQ 文档。
          const gen = await request(route, "POST", "/tidywork-api/meeting-minutes/generate", {
            meeting_id: meetingId, transcript, template_type: def.precondition.manual_type,
            confirmed: true, minutes: payloadJson("week-complete.json"),
          });
          const doc = gen.body && gen.body.data && gen.body.data.document;
          result.actual.manual_override = { status: gen.status, template_type: doc && doc.template_type };
          if (!doc || doc.template_type !== def.precondition.manual_type) {
            result.errors.push(`人工改选 ${def.precondition.manual_type} 未生效，实际 ${doc && doc.template_type}`);
          }
        }
      }
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-classification", results), null, 2));
