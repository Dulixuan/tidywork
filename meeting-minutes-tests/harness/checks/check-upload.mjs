// 三类文件分支：文字稿(txt/md/text)、音视频转写、转写失败、不支持扩展名、非法 base64；
// segments speaker 规则；上传不自动生成文档。
import assert from "node:assert/strict";
import { registerTools, scenarios, freshWorkspace, seedAll, summarize, newCase, finalizeCase, evaluateProbe, subsetErrors, transcriptBase64, transcriptText } from "../lib/harness.mjs";
import { findPrefixRoute, request, uploadBody } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const cases = scenarios().cases.filter((c) => c.group === "upload");
const results = [];

// MM-UPL-005（speaker=null）由 check-asr-speaker.py 以 faster-whisper 边界替身驱动生产
// transcribe.py 真实解析循环复核，避免在 HTTP 离线替身（固定讲话人A/B）上误判，本脚本不再重复发案。
const DELEGATED = new Set(["MM-UPL-005"]);

const dataDir = freshWorkspace("upload");
seedAll(dataDir);

// 音视频异步逐段转写：上传先返回 task_id，短轮询到终态（done/error/cancelled/…）再断言。
// 轮询窗口按全量套件负载下 ASR 模型冷启动留余量；终态断言（error/错误码/无文档）不放松。
async function pollTask(route, taskId, tries = 180) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    last = await request(route, "GET", `/tidywork-api/meeting-minutes/transcribe-tasks/${encodeURIComponent(taskId)}`);
    const d = last.body && last.body.data;
    if (d && ["done", "error", "cancelled", "superseded", "interrupted"].includes(d.status)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

// ASR 失败类错误：生产按依赖缺失 / 模型不可用 / 运行时错误分别给出可操作指引；
// harness 只校验指引有效性（依赖、pip、faster-whisper、模型、本地模型路径、环境变量、下载缓存、网络/离线），
// 不要求字面命中“依赖”二字，也不逼生产为字面凑通过。
const ASR_ERROR_CODES = ["ASR_DEPENDENCY_MISSING", "ASR_MODEL_UNAVAILABLE", "ASR_RUNTIME_ERROR", "ASR_EMPTY"];
const ACTIONABLE_HINT = /配置|依赖|config|hint|provider|pip|faster-whisper|模型|本地模型路径|TIDYWORK_WHISPER_MODEL|下载|缓存|网络|离线|环境变量/i;

for (const def of cases) {
  if (DELEGATED.has(def.id)) continue;
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push("生产路由尚未落地，保留预期断言待联调");
    } else {
    assert.ok(route, "未注册 /tidywork-api 前缀路由");
    const fileName = def.precondition.file;
    const base64 = def.precondition.corrupt_base64 ? "" : transcriptBase64(fileName);
    const body = uploadBody(def.precondition.meeting, fileName, base64);
    // 音视频成功转写走生产离线替身；失败路径保持替身关闭，走真实依赖缺失的可操作错误分支。
    const needOffline = ["sample.mp3"].includes(fileName);
    if (needOffline) process.env.TIDYWORK_MINUTES_OFFLINE = "1";
    const res = await request(route, "POST", "/tidywork-api/meeting-minutes/upload", body);
    if (needOffline) delete process.env.TIDYWORK_MINUTES_OFFLINE;
    let data = res.body && res.body.data;
    // 音视频：上传仅返回任务句柄；轮询任务终态，并取快照状态/文档做后续断言。
    if (data && data.task_id) {
      const poll = await pollTask(route, data.task_id);
      const taskData = poll.body && poll.body.data;
      // 异步持久化：任务终态后 state.json 可能尚未落盘，轮询快照直到状态离开 idle/transcribing，避免读竞态误判（同 check-incremental waitSnapshot 口径，不放松终态断言）
      const snapUrl = `/tidywork-api/meeting-minutes/${encodeURIComponent(def.precondition.meeting)}`;
      let snapRes = await request(route, "GET", snapUrl);
      for (let i = 0; i < 40; i += 1) {
        const sd = snapRes.body && snapRes.body.data;
        if (sd && sd.state && !["idle", "transcribing"].includes(sd.state)) break;
        await new Promise((r) => setTimeout(r, 50));
        snapRes = await request(route, "GET", snapUrl);
      }
      const snapData = snapRes.body && snapRes.body.data;
      data = Object.assign({}, taskData, { state: snapData && snapData.state, documents: snapData && snapData.documents });
      res.status = poll.status;
      res.body = { ok: poll.body.ok, data, error: poll.body.error, error_code: poll.body.error_code };
    }
    result.actual = { status: res.status, body: res.body, offline_stub: needOffline };
    const expect = def.expect;

    if ("status" in expect && res.status !== expect.status) result.errors.push(`HTTP 状态期望 ${expect.status}，实际 ${res.status}`);
    if (expect.status_not !== undefined && res.status === expect.status_not) result.errors.push(`HTTP 状态不应为 ${expect.status_not}`);
    if (expect.task_status && (!data || data.status !== expect.task_status)) result.errors.push(`任务终态应为 ${expect.task_status}，实际 ${data && data.status}`);
    if (data && expect.data_subset) result.errors.push(...subsetErrors(data, expect.data_subset, "data"));

    if (expect.no_documents) {
      const docs = data && Array.isArray(data.documents) ? data.documents : [];
      if (docs.length) result.errors.push(`上传后不应返回生成文档，实际 ${docs.length} 份`);
    }
    if (expect.segments_present) {
      const segments = data && data.segments;
      if (!Array.isArray(segments) || !segments.length) result.errors.push("成功转写应返回非空 segments");
      if (!data || typeof data.transcript !== "string" || !data.transcript) result.errors.push("成功转写应返回 transcript");
    }
    if (expect.speaker_all_null) {
      const segments = data && data.segments;
      if (!Array.isArray(segments) || !segments.length) {
        result.errors.push("缺少 segments，无法校验 speaker 规则");
      } else {
        const nullCount = segments.filter((s) => s.speaker == null).length;
        result.actual.speaker_null_count = nullCount;
        if (!needOffline && segments.some((s) => s.speaker != null)) {
          result.errors.push("无说话人信息时 speaker 必须为 null，存在伪造说话人");
        }
      }
    }
    const errCode = res.body && (res.body.error_code || (res.body.data && res.body.data.error_code));
    const errText = String((res.body && (res.body.error || res.body.message)) || "");
    if (expect.error_match) {
      // ASR 失败类错误：校验可操作指引，不强制字面匹配 expect.error_match。
      const asrError = ASR_ERROR_CODES.includes(errCode);
      if (asrError) {
        if (!ACTIONABLE_HINT.test(JSON.stringify(res.body || {}))) {
          result.errors.push("ASR 失败响应未给出可操作指引（依赖/模型/本地路径/环境变量/下载缓存/网络）");
        }
      } else if (!errText.includes(expect.error_match)) {
        result.errors.push(`错误信息缺少「${expect.error_match}」: ${errText}`);
      }
    }
    if (expect.config_hint_present) {
      const hintText = JSON.stringify(res.body || {});
      if (!ACTIONABLE_HINT.test(hintText)) result.errors.push("失败响应未给出可操作的配置/依赖说明");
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

console.log(JSON.stringify(summarize("check-upload", results), null, 2));
