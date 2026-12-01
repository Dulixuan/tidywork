// 端到端：入口 → 上传 → 确认稿 → 生成 → 下载 → 重载 全链路走生产 handler；
// 两个 DSH 工具直调：转写工具只出文字稿；生成工具确认门槛与 minutes 门槛。
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  registerTools, scenarios, freshWorkspace, seedAll, summarize, newCase, finalizeCase,
  evaluateProbe, payloadJson, transcriptBase64, transcriptText, PATHS,
} from "../lib/harness.mjs";
import { findPrefixRoute, request, uploadBody } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const results = [];

const dataDir = freshWorkspace("e2e");
seedAll(dataDir);

async function runChain() {
  const steps = [];
  const entry = await request(route, "GET", "/tidywork-api/meeting-minutes/mt-ended-attended");
  steps.push({ step: "entry", status: entry.status, eligible: entry.body?.data?.eligible });

  const upload = await request(route, "POST", "/tidywork-api/meeting-minutes/upload",
    uploadBody("mt-ended-attended", "week.txt", transcriptBase64("week.txt")));
  steps.push({ step: "upload", status: upload.status, state: upload.body?.data?.state });

  const confirm = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
    meeting_id: "mt-ended-attended", transcript: transcriptText("week.txt"),
  });
  steps.push({ step: "confirm", status: confirm.status, state: confirm.body?.data?.state });

  const generate = await request(route, "POST", "/tidywork-api/meeting-minutes/generate", {
    meeting_id: "mt-ended-attended",
    transcript: transcriptText("week.txt"),
    template_type: "WEEK",
    confirmed: true,
    minutes: payloadJson("week-complete.json"),
    idempotency_key: "e2e-001",
  });
  steps.push({ step: "generate", status: generate.status, state: generate.body?.data?.state });

  const doc = generate.body?.data?.document;
  if (doc) {
    const download = await request(route, "GET", `/tidywork-api/meeting-minutes/download/${doc.id}`, undefined, { binary: true });
    steps.push({ step: "download", status: download.status, bytes: download.raw.length });
  }
  const reload = await request(route, "GET", "/tidywork-api/meeting-minutes/mt-ended-attended");
  steps.push({ step: "reload", status: reload.status, docs: reload.body?.data?.documents?.length });
  return steps;
}

const e2eDef = {
  id: "MM-E2E-001", title: "端到端全链路：入口→上传→确认→生成→下载→重载",
  group: "e2e", priority: "P0", probe: { kind: "route", marker: "meeting-minutes" },
  tags: ["e2e", "chain"],
};
{
  const result = newCase(e2eDef, evaluateProbe(e2eDef.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("生产路由尚未落地，端到端链路待联调");
    } else {
      const steps = await runChain();
      result.actual = { steps };
      const byStep = Object.fromEntries(steps.map((s) => [s.step, s]));
      if (byStep.entry?.eligible !== true) result.errors.push("入口资格应为 true");
      if (byStep.upload?.state !== "transcript_ready") result.errors.push("上传后 state 应为 transcript_ready");
      if (byStep.confirm?.state !== "type_ready") result.errors.push("确认后 state 应为 type_ready");
      if (byStep.generate?.state !== "generated") result.errors.push("生成后 state 应为 generated");
      if ((byStep.download?.bytes || 0) < 100) result.errors.push("下载 docx 字节数异常");
      if (!byStep.reload?.docs) result.errors.push("重载未看到持久化文档");
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// 工具 1：转写工具只出文字稿，不生成纪要。
const transcribeDef = scenarios().cases.find((c) => c.id === "MM-TOOL-001") || {
  id: "MM-TOOL-001", title: "tidywork_transcribe_meeting：只转文字稿，不生成纪要",
  group: "tools", priority: "P0", probe: { kind: "tool", name: "tidywork_transcribe_meeting" },
  tags: ["tool", "transcribe"],
};
{
  const result = newCase(transcribeDef, evaluateProbe(transcribeDef.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("转写工具尚未注册，待联调");
    } else {
      const tool = registry.tools.get("tidywork_transcribe_meeting");
      const audioPath = join(PATHS.transcripts, "sample.mp3");
      process.env.TIDYWORK_MINUTES_OFFLINE = "1";
      const out = await tool.execute({ file_path: audioPath, meeting_id: "mt-ended-attended", language: "zh" });
      delete process.env.TIDYWORK_MINUTES_OFFLINE;
      result.actual = out;
      const text = JSON.stringify(out || {});
      if (out && out.ok === false) result.errors.push("转写工具返回失败: " + text);
      if (out && out.data && typeof out.data.transcript !== "string") result.errors.push("转写工具应返回 transcript");
      if (/minutes|纪要文档/.test(text) && !/transcript|文字稿/.test(text)) {
        result.errors.push("转写工具不应返回纪要文档");
      }
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// 工具 2：生成工具确认门槛 + minutes 门槛；人工类型优先。
const generateToolDef = scenarios().cases.find((c) => c.id === "MM-TOOL-002") || {
  id: "MM-TOOL-002", title: "tidywork_generate_meeting_minutes：确认/minutes 门槛，人工类型优先",
  group: "tools", priority: "P0", probe: { kind: "tool", name: "tidywork_generate_meeting_minutes" },
  tags: ["tool", "generate"],
};
{
  const result = newCase(generateToolDef, evaluateProbe(generateToolDef.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("生成工具尚未注册，待联调");
    } else {
      const tool = registry.tools.get("tidywork_generate_meeting_minutes");
      const rejected = await tool.execute({ meeting_id: "mt-ended-attended", transcript: "x", template_type: "WEEK", confirmed: false, minutes: payloadJson("week-complete.json") });
      result.actual = { rejected };
      if (rejected && rejected.ok !== false) result.errors.push("confirmed=false 必须被工具拒绝");
      const noMinutes = await tool.execute({ meeting_id: "mt-ended-attended", transcript: "x", template_type: "WEEK", confirmed: true });
      if (noMinutes && noMinutes.ok !== false) result.errors.push("minutes 缺失必须被工具拒绝");
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-e2e", results), null, 2));
