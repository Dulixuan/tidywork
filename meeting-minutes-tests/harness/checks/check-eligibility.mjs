// 入口四种状态与参会权限：未开始/进行中/已结束参加/已结束未参加/declined/accepted；
// 后端不信任前端传参；响应结构与 documents 项字段。
import assert from "node:assert/strict";
import { registerTools, scenarios, freshWorkspace, seedAll, summarize, newCase, finalizeCase, evaluateProbe, subsetErrors, missingKeys, PATHS } from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const cases = scenarios().cases.filter((c) => c.group === "eligibility");
const results = [];

const dataDir = freshWorkspace("eligibility");
seedAll(dataDir);

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("生产路由尚未落地，保留预期断言待联调");
    } else {
      assert.ok(route, "未注册 /tidywork-api 前缀路由");
      const meetingId = def.precondition.meeting === "mt-missing" ? "mt-not-exist" : def.precondition.meeting;
      const spoof = def.precondition.spoof;
      const query = spoof ? "?" + new URLSearchParams(spoof).toString() : "";
      const res = await request(route, "GET", `/tidywork-api/meeting-minutes/${meetingId}${query}`);
      result.actual = { status: res.status, body: res.body };
      const expect = def.expect;

      if ("status" in expect && res.status !== expect.status) {
        result.errors.push(`HTTP 状态期望 ${expect.status}，实际 ${res.status}`);
      }
      if (expect.status_not !== undefined && res.status === expect.status_not) {
        result.errors.push(`HTTP 状态不应为 ${expect.status_not}`);
      }
      const data = res.body && res.body.data;
      if (data && expect.data_subset) {
        result.errors.push(...subsetErrors(data, expect.data_subset, "data"));
      }
      if (data && expect.data_keys) {
        result.errors.push(...missingKeys(data, expect.data_keys, "data"));
      }
      if (data && Array.isArray(data.documents) && expect.document_item_keys && data.documents.length) {
        for (const doc of data.documents) result.errors.push(...missingKeys(doc, expect.document_item_keys, "documents[]"));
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

console.log(JSON.stringify(summarize("check-eligibility", results), null, 2));
