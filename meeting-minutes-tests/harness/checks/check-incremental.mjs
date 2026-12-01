// MM-INC-001/002/003/004/005/006：服务级增量转写链路复核。
// 通过生产 createMinutesService 注入受控 transcribeRunner（确定性分段迭代器），
// 驱动真实任务注册表、状态持久化与 HTTP 路由；断言：
//  - 中间态只含已到段、逐段追加不清空、done 后得到全文；
//  - 失败保留部分稿且服务端拒绝确认；取消阻断旧响应、迟到事件不回写；
//  - 换文件/代次隔离，旧结果不污染新稿；空稿走 ASR_EMPTY，不伪造文本；
//  - 部分稿增量落盘，关闭重开可从快照恢复。
// 不调用真实 ASR 模型、不联网；runner 替身仅替换分段来源，任务/状态/路由均为生产代码。
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  scenarios, freshWorkspace, seedAll, summarize, newCase, finalizeCase,
  evaluateProbe, PROJECT, ROOT,
} from "../lib/harness.mjs";
import { request } from "../api-client.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MINUTES_JS = join(PROJECT, "dsh-plugin", "plugin", "lib", "minutes.js");
const { createMinutesService } = await import(pathToFileURL(MINUTES_JS).href);

function readBody(req) {
  return (async () => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  })();
}
function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}
function serverError(res, error) {
  sendJson(res, 500, { ok: false, error: String(error && error.message || error) });
}

function makeRunner() {
  const ctrl = { api: null };
  const runner = (opts) => {
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    ctrl.api = {
      opts,
      emit(ev) { opts.onEvent(ev); },
      tick() { return new Promise((r) => setTimeout(r, 0)); },
      finish() { resolveDone(); }
    };
    return { child: null, done };
  };
  return { runner, ctrl };
}

// 同一服务内多任务：每次 runner 调用生成独立控制器，按调用顺序取 controllers[i]。
function makeMultiRunner() {
  const controllers = [];
  const runner = (opts) => {
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    const ctrl = {
      opts,
      emit(ev) { opts.onEvent(ev); },
      tick() { return new Promise((r) => setTimeout(r, 0)); },
      finish() { resolveDone(); }
    };
    controllers.push(ctrl);
    return { child: null, done };
  };
  return { runner, controllers };
}

// 持久化是异步落盘：轮询快照直到断言谓词成立（或用完重试次数），避免 fs I/O 时序抖动。
async function waitSnapshot(route, meetingId, predicate, tries = 40) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    last = await snapshot(route, meetingId);
    if (predicate(last.body.data)) return last;
    await new Promise((r) => setTimeout(r, 30));
  }
  return last;
}

// 部分稿落盘是异步写盘：直接重读 state.json 前先轮询等待持久化内容生效，避免与内存快照叠加产生竞态。
async function waitPersisted(stateFile, predicate, tries = 40) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      last = JSON.parse(await readFile(stateFile, "utf8"));
      if (predicate(last)) return last;
    } catch (_) { /* 文件尚未写出，继续等待 */ }
    await new Promise((r) => setTimeout(r, 30));
  }
  return last;
}

async function buildService(dataDir, runner) {
  const readStore = async (file) => {
    try { return JSON.parse(await readFile(file, "utf8")); } catch { return { items: [] }; }
  };
  const saveStore = async (file, data) => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data, null, 2), "utf8");
  };
  const service = createMinutesService({
    ctx: { get: () => null },
    dataRoot: () => dataDir,
    readStore,
    saveStore,
    resolvePython: () => "python",
    engineDir: () => join(PROJECT, "engine"),
    transcribeRunner: runner
  });
  const route = {
    kind: "prefix",
    path: "/tidywork-api",
    handler: async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      await service.handleApi(req, res, url, { readBody, sendJson, serverError });
    }
  };
  return { service, route };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const b64 = Buffer.from("placeholder-media-bytes").toString("base64");
const SEG1 = "第一段：需求评审通过。";
const SEG2 = "第二段：下周完成文档沉淀。";

const cases = scenarios().cases.filter((c) => c.group === "incremental");
const registry = { tools: new Map() };
const results = [];

const dataDir = freshWorkspace("incremental");
seedAll(dataDir);

async function upload(route, meetingId, filename) {
  return request(route, "POST", "/tidywork-api/meeting-minutes/upload", {
    meeting_id: meetingId, filename, data_base64: b64
  });
}
async function getTask(route, taskId) {
  return request(route, "GET", `/tidywork-api/meeting-minutes/transcribe-tasks/${encodeURIComponent(taskId)}`);
}
async function cancelTask(route, taskId) {
  return request(route, "POST", `/tidywork-api/meeting-minutes/transcribe-tasks/${encodeURIComponent(taskId)}/cancel`);
}
async function snapshot(route, meetingId) {
  return request(route, "GET", `/tidywork-api/meeting-minutes/${encodeURIComponent(meetingId)}`);
}

// —— MM-INC-001：逐段增量 + 最终全文 + 完成后可确认 ——
{
  const def = cases.find((c) => c.id === "MM-INC-001");
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    const { runner, ctrl } = makeRunner();
    const { route } = await buildService(dataDir, runner);
    const up = await upload(route, "mt-ended-attended", "sample.mp3");
    if (up.status !== 200) result.errors.push(`上传应返回 200，实际 ${up.status}: ${up.raw}`);
    const d = up.body && up.body.data;
    if (!d || !d.task_id) result.errors.push("上传应返回 task_id");
    if (d && d.state !== "transcribing") result.errors.push(`初始状态应为 transcribing，实际 ${d && d.state}`);
    if (d && d.transcript) result.errors.push("上传瞬间不应携带转写稿");
    const taskId = d.task_id;

    let t = await getTask(route, taskId);
    if (t.body.data.status !== "running") result.errors.push(`任务初始应为 running，实际 ${t.body.data.status}`);

    const api = ctrl.api;
    api.emit({ event: "start", provider: "faster-whisper", language: "zh", offline: true });
    api.emit({ event: "segment", start: 0, end: 2, speaker: null, text: SEG1 });
    await api.tick();

    t = await getTask(route, taskId);
    if (t.body.data.transcript !== SEG1) result.errors.push(`第一段后部分稿应为 ${SEG1}，实际 ${t.body.data.transcript}`);
    if (t.body.data.segment_count !== 1) result.errors.push("第一段后 segment_count 应为 1");
    let snap = await waitSnapshot(route, "mt-ended-attended", (d) => d.transcript === SEG1 && d.state === "transcribing");
    if (snap.body.data.transcript !== SEG1) result.errors.push("快照部分稿未随分段追加");
    if (snap.body.data.state !== "transcribing") result.errors.push(`中间态快照应为 transcribing，实际 ${snap.body.data.state}`);

    api.emit({ event: "segment", start: 2, end: 4, speaker: null, text: SEG2 });
    await api.tick();
    t = await getTask(route, taskId);
    const expectedPartial = `${SEG1}\n${SEG2}`;
    if (t.body.data.transcript !== expectedPartial) result.errors.push(`第二段后部分稿应为追加结果，实际 ${t.body.data.transcript}`);
    if (!t.body.data.transcript.includes(SEG1)) result.errors.push("追加过程中前段内容被清空");

    api.emit({ event: "done", transcript: expectedPartial, segments: [
      { start: 0, end: 2, speaker: null, text: SEG1 },
      { start: 2, end: 4, speaker: null, text: SEG2 }
    ] });
    api.finish();
    await api.tick();

    t = await getTask(route, taskId);
    if (t.body.data.status !== "done") result.errors.push(`完成后状态应为 done，实际 ${t.body.data.status}`);
    if (t.body.data.transcript !== expectedPartial) result.errors.push(`done 后全文应为 ${expectedPartial}，实际 ${t.body.data.transcript}`);
    snap = await waitSnapshot(route, "mt-ended-attended", (d) => d.state === "transcript_ready" && d.transcript === expectedPartial);
    if (snap.body.data.state !== "transcript_ready") result.errors.push(`完成后快照应为 transcript_ready，实际 ${snap.body.data.state}`);
    if (snap.body.data.transcript !== expectedPartial) result.errors.push("快照全文与最终稿不一致");

    // 确认接口读持久化 state.json（不叠加内存任务）：先等待落盘到达 transcript_ready，消除异步落盘竞态（不放松终态断言）。
    const incStateFile = join(dataDir, "meeting-minutes", "mt-ended-attended", "state.json");
    const persistedReady = await waitPersisted(incStateFile, (p) => p.state === "transcript_ready" && p.transcript === expectedPartial);
    if (!persistedReady || persistedReady.state !== "transcript_ready") result.errors.push(`确认前持久化状态应已 transcript_ready，实际 ${persistedReady && persistedReady.state}`);

    const confirm = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
      meeting_id: "mt-ended-attended", transcript: expectedPartial
    });
    if (confirm.status !== 200) result.errors.push(`完成稿应允许确认，实际 ${confirm.status}: ${confirm.raw}`);
    result.actual = { task_id: taskId, segments: 2, final_transcript: expectedPartial, confirm_status: confirm.status };
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// —— MM-INC-002：失败保留部分稿，确认被拒绝 ——
{
  const def = cases.find((c) => c.id === "MM-INC-002");
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    const { runner, ctrl } = makeRunner();
    const { route } = await buildService(dataDir, runner);
    const up = await upload(route, "mt-ended-attended", "fail-audio.mp3");
    const taskId = up.body.data.task_id;
    const api = ctrl.api;
    api.emit({ event: "segment", start: 0, end: 2, speaker: null, text: SEG1 });
    await api.tick();
    api.emit({ event: "error", error: "转写运行失败", error_code: "ASR_RUNTIME_ERROR" });
    api.finish();
    await api.tick();

    const t = await getTask(route, taskId);
    if (t.body.data.status !== "error") result.errors.push(`失败状态应为 error，实际 ${t.body.data.status}`);
    if (t.body.data.transcript !== SEG1) result.errors.push("失败后应保留已收到的部分稿");
    if (t.body.data.error_code !== "ASR_RUNTIME_ERROR") result.errors.push("失败错误码丢失");
    const snap = await waitSnapshot(route, "mt-ended-attended", (d) => d.state === "transcribe_failed" && d.transcript === SEG1);
    if (snap.body.data.state !== "transcribe_failed") result.errors.push(`快照应为 transcribe_failed，实际 ${snap.body.data.state}`);
    if (snap.body.data.transcript !== SEG1) result.errors.push("失败快照未保留部分稿");

    const confirm = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
      meeting_id: "mt-ended-attended", transcript: SEG1
    });
    if (confirm.status !== 409) result.errors.push(`失败稿确认应被 409 拒绝，实际 ${confirm.status}`);
    if (!(confirm.body && confirm.body.error_code === "TRANSCRIBE_INCOMPLETE")) result.errors.push("缺少 TRANSCRIBE_INCOMPLETE 错误码");
    result.actual = { status: t.body.data.status, partial: t.body.data.transcript, confirm_status: confirm.status };
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// —— MM-INC-003：取消阻断旧响应，迟到事件不回写，部分稿不可确认 ——
{
  const def = cases.find((c) => c.id === "MM-INC-003");
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    const { runner, ctrl } = makeRunner();
    const { route } = await buildService(dataDir, runner);
    const up = await upload(route, "mt-ended-attended", "sample.mp3");
    const taskId = up.body.data.task_id;
    const api = ctrl.api;
    api.emit({ event: "segment", start: 0, end: 2, speaker: null, text: SEG1 });
    await api.tick();

    const cancel = await cancelTask(route, taskId);
    if (cancel.body.data.status !== "cancelled") result.errors.push(`取消后状态应为 cancelled，实际 ${cancel.body.data.status}`);
    if (cancel.body.data.transcript !== SEG1) result.errors.push("取消应保留当前部分稿");

    // 迟到的第二段与 done：必须被阻断，不得回写。
    api.emit({ event: "segment", start: 2, end: 4, speaker: null, text: SEG2 });
    api.emit({ event: "done", transcript: `${SEG1}\n${SEG2}`, segments: [] });
    await api.tick();

    const t = await getTask(route, taskId);
    if (t.body.data.status !== "cancelled") result.errors.push(`迟到事件后仍应为 cancelled，实际 ${t.body.data.status}`);
    if (t.body.data.transcript !== SEG1) result.errors.push("取消后迟到分段污染了部分稿");
    const snap = await waitSnapshot(route, "mt-ended-attended", (d) => d.state === "transcribe_cancelled" && d.transcript === SEG1);
    if (snap.body.data.state !== "transcribe_cancelled") result.errors.push(`快照应为 transcribe_cancelled，实际 ${snap.body.data.state}`);

    const confirm = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
      meeting_id: "mt-ended-attended", transcript: SEG1
    });
    if (confirm.status !== 409) result.errors.push(`取消稿确认应被 409 拒绝，实际 ${confirm.status}`);
    result.actual = { status: t.body.data.status, partial: t.body.data.transcript, confirm_status: confirm.status };
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// —— MM-INC-004：换文件/代次隔离，旧结果不污染新稿 ——
{
  const def = cases.find((c) => c.id === "MM-INC-004");
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    const multi = makeMultiRunner();
    const { route } = await buildService(dataDir, multi.runner);
    const up1 = await upload(route, "mt-ended-attended", "old.mp3");
    const oldTask = up1.body.data.task_id;
    const a1 = multi.controllers[0];
    a1.emit({ event: "segment", start: 0, end: 2, speaker: null, text: "旧稿第一段" });
    await a1.tick();

    // 同一服务内换文件：第二上传取代第一任务。
    const up2 = await upload(route, "mt-ended-attended", "new.mp3");
    const newTask = up2.body.data.task_id;
    if (!newTask || newTask === oldTask) result.errors.push("换文件应生成新任务 ID");

    const oldAfter = await getTask(route, oldTask);
    if (oldAfter.body.data.status !== "superseded") result.errors.push(`旧任务应为 superseded，实际 ${oldAfter.body.data.status}`);

    // 旧任务迟到事件：不得回写。
    a1.emit({ event: "segment", start: 2, end: 4, speaker: null, text: "旧稿第二段" });
    a1.emit({ event: "done", transcript: "旧稿第一段\n旧稿第二段", segments: [] });
    await a1.tick();

    const a2 = multi.controllers[1];
    a2.emit({ event: "segment", start: 0, end: 2, speaker: null, text: "新稿第一段" });
    a2.emit({ event: "done", transcript: "新稿第一段", segments: [{ start: 0, end: 2, speaker: null, text: "新稿第一段" }] });
    a2.finish();
    await a2.tick();

    const snap = await waitSnapshot(route, "mt-ended-attended", (d) => d.transcript === "新稿第一段");
    if (snap.body.data.transcript.includes("旧稿")) result.errors.push("旧代次转写结果污染了新稿");
    if (snap.body.data.transcript !== "新稿第一段") result.errors.push(`新稿应为新稿第一段，实际 ${snap.body.data.transcript}`);
    result.actual = { old_status: oldAfter.body.data.status, new_transcript: snap.body.data.transcript };
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// —— MM-INC-005：空稿/无语音 → ASR_EMPTY，不伪造文本 ——
{
  const def = cases.find((c) => c.id === "MM-INC-005");
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    const { runner, ctrl } = makeRunner();
    const { route } = await buildService(dataDir, runner);
    const up = await upload(route, "mt-ended-attended", "silent.m4a");
    const taskId = up.body.data.task_id;
    const api = ctrl.api;
    api.emit({ event: "done", transcript: "", segments: [] });
    api.finish();
    await api.tick();

    const t = await getTask(route, taskId);
    if (t.body.data.status !== "error") result.errors.push(`空稿任务应为 error，实际 ${t.body.data.status}`);
    if (t.body.data.error_code !== "ASR_EMPTY") result.errors.push(`空稿错误码应为 ASR_EMPTY，实际 ${t.body.data.error_code}`);
    if (t.body.data.transcript) result.errors.push("空稿不得伪造文本");
    result.actual = { status: t.body.data.status, error_code: t.body.data.error_code, transcript: t.body.data.transcript };
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

// —— MM-INC-006：部分稿增量落盘，关闭重开可从快照恢复 ——
{
  const def = cases.find((c) => c.id === "MM-INC-006");
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    const { runner, ctrl } = makeRunner();
    const { route } = await buildService(dataDir, runner);
    const up = await upload(route, "mt-ended-attended", "sample.mp3");
    const taskId = up.body.data.task_id;
    const api = ctrl.api;
    api.emit({ event: "segment", start: 0, end: 2, speaker: null, text: SEG1 });
    await api.tick();

    const snap = await waitSnapshot(route, "mt-ended-attended", (d) => d.transcript === SEG1 && d.segments.length === 1);

    // 模拟关闭后重开：直接重读持久化 state.json（新会话只读快照）。
    const stateFile = join(dataDir, "meeting-minutes", "mt-ended-attended", "state.json");
    const persisted = await waitPersisted(stateFile, (p) => p.transcript === SEG1 && !!p.task_id);
    if (!persisted || persisted.transcript !== SEG1) result.errors.push("部分稿未增量落盘");
    if (!persisted.task_id) result.errors.push("落盘状态缺少 task_id");
    if (snap.body.data.transcript !== SEG1) result.errors.push("重开快照未恢复部分稿");
    if (snap.body.data.segments.length !== 1) result.errors.push("重开快照未恢复分段");
    if (snap.body.data.state !== "transcribing") result.errors.push(`重开状态应为 transcribing，实际 ${snap.body.data.state}`);
    result.actual = { restored_transcript: snap.body.data.transcript, segment_count: snap.body.data.segments.length, state: snap.body.data.state };
  } catch (error) {
    result.errors.push("执行异常: " + String(error && error.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-incremental", results), null, 2));
