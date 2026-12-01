// 文字稿编辑确认：保存确认稿 → type_ready，返回 transcript/recommendation/types，不生成 Word；
// 空稿与未参加会议被拒绝。
import assert from "node:assert/strict";
import { registerTools, scenarios, freshWorkspace, seedAll, summarize, newCase, finalizeCase, evaluateProbe, subsetErrors, missingKeys, transcriptText } from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const cases = scenarios().cases.filter((c) => c.group === "confirm");
const results = [];

const dataDir = freshWorkspace("confirm");
seedAll(dataDir);

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("生产路由尚未落地，保留预期断言待联调");
    } else {
    assert.ok(route, "未注册 /tidywork-api 前缀路由");
    const transcript = def.precondition.transcript ? transcriptText(def.precondition.transcript) : "";
    let res = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
      meeting_id: def.precondition.meeting, transcript,
    });
    // 二次确认：首次确认后再提交人工编辑稿，状态保持 type_ready，编辑稿回写，不产生文档。
    if (def.precondition.second_transcript) {
      const edited = transcriptText(def.precondition.second_transcript);
      res = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
        meeting_id: def.precondition.meeting, transcript: edited,
      });
    }
    result.actual = { status: res.status, body: res.body };
    const expect = def.expect;
    const data = res.body && res.body.data;

    if ("status" in expect && res.status !== expect.status) result.errors.push(`HTTP 状态期望 ${expect.status}，实际 ${res.status}`);
    if (expect.status_not !== undefined && res.status === expect.status_not) result.errors.push(`HTTP 状态不应为 ${expect.status_not}`);
    if (data && expect.data_subset) result.errors.push(...subsetErrors(data, expect.data_subset, "data"));
    if (data && expect.data_keys) result.errors.push(...missingKeys(data, expect.data_keys, "data"));
    if (expect.transcript_edited && data) {
      if (!String(data.transcript || "").includes(expect.transcript_edited)) {
        result.errors.push("二次确认后返回的文字稿未包含人工编辑内容");
      }
    }
    if (expect.no_documents && data) {
      const docs = Array.isArray(data.documents) ? data.documents : [];
      if (docs.length) result.errors.push("确认稿阶段不应生成 Word 文档");
    }
    if (res.status >= 500) result.errors.push("服务端异常: " + res.raw);
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-confirm", results), null, 2));
