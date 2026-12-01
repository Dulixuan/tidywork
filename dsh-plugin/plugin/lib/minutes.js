// 会议纪要第一阶段：HTTP API + 两个 DSH 工具 + 模板笔记幂等初始化。
// 存储：<TIDYWORK_DATA_DIR>/meeting-minutes/<meeting_id>/（state.json + documents/）。
// 资格校验以服务端 meetings.json 为准，不信任前端传入；生成链路走真实模型 + Python 统一 JSON 校验/渲染。

import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, basename, extname, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { extractMinutesFromModel, MinutesError, MINUTES_MODEL, offlineEnabled } from "./minutes-model.js";

const execFileAsync = promisify(execFile);

const TEXT_EXTS = [".txt", ".md", ".text"];
const MEDIA_EXTS = [".mp3", ".wav", ".m4a", ".mp4", ".mov", ".avi", ".mkv", ".flac", ".aac", ".ogg", ".webm"];
const TEMPLATE_TAG = "会议纪要模板";

// 上传路由承载音视频 base64：源文件上限约 200MB，base64 膨胀后 JSON body 放宽到 300MB；
// 文字稿确认与生成接口只走小 JSON，保留 1MB 上限。
const UPLOAD_BODY_LIMIT = 300 * 1024 * 1024;
const JSON_BODY_LIMIT = 1 * 1024 * 1024;

// 与契约类型表一一对应（code -> { name, title, prefix, file }）。
const TYPES = {
  DISC: { name: "需求讨论会", title: "会议纪要模板－需求讨论会", prefix: "DISC", file: "需求讨论会.md" },
  REQ:  { name: "需求评审会", title: "会议纪要模板－需求评审会", prefix: "REQ",  file: "需求评审会.md" },
  ARCH: { name: "架构评审会", title: "会议纪要模板－架构评审会", prefix: "ARCH", file: "架构评审会.md" },
  // WEEK 为内部兼容标识（minutes_type / 人工模板码保留）；用户可见名称、模板标题、文件名前缀均为“项目例会 / REG”。
  WEEK: { name: "项目例会",   title: "会议纪要模板－项目例会",   prefix: "REG",  file: "项目例会.md" },
  TECH: { name: "技术方案讨论", title: "会议纪要模板－技术方案讨论", prefix: "TECH", file: "技术方案讨论.md" },
  RPT:  { name: "汇报版",     title: "会议纪要模板－汇报版",     prefix: "RPT",  file: "汇报版.md" },
  MTG:  { name: "通用会议",   title: "会议纪要模板－通用会议",   prefix: "MTG",  file: "通用会议.md" }
};

const ILLEGAL_FILE_CHARS = /[\\/:*?"<>|\r\n\t]+/g;

function rid(prefix) {
  return prefix + randomBytes(4).toString("hex");
}

function sanitizeTopic(text) {
  const clean = String(text || "").replace(ILLEGAL_FILE_CHARS, "").replace(/\s+/g, "").trim();
  return clean.slice(0, 40) || "未命名议题";
}

function todayDate() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function pad2(n) { return String(Number.isNaN(n) ? 0 : n).padStart(2, "0"); }

function parseMeetingEnd(meet) {
  const date = String(meet.date || "");
  const time = String(meet.time || "09:00");
  const endTime = String(meet.meeting_end || "");
  if (!endTime) {
    // 无结束时间：默认开始后 1 小时。
    const [sh, sm] = time.split(":").map((x) => parseInt(x, 10));
    const start = new Date(`${date}T${pad2(Number.isNaN(sh) ? 9 : sh)}:${pad2(Number.isNaN(sm) ? 0 : sm)}:00`);
    start.setHours(start.getHours() + 1);
    return start;
  }
  const [eh, em] = endTime.split(":").map((x) => parseInt(x, 10));
  return new Date(`${date}T${pad2(Number.isNaN(eh) ? 9 : eh)}:${pad2(Number.isNaN(em) ? 0 : em)}:00`);
}

/** 明确拒绝/未参加口径：仅这些 rsvp 视为不算参加；待确认/待定/空/未表态不在此列。 */
const DECLINED_RSVP = new Set(["declined", "decline", "rejected", "未参加", "拒绝", "no"]);
function isDeclinedRsvp(rsvp) {
  return DECLINED_RSVP.has(String(rsvp || "").trim().toLowerCase());
}

/**
 * 参会资格（前后端统一口径）：
 *  - 明确 declined/拒绝/未参加：始终不算参加，禁用纪要；
 *  - 未到结束时间（未开始/进行中）：不开放纪要，保留确认操作；
 *  - 已结束且未明确拒绝：待确认/未表态默认按已参加处理，开放纪要。
 * attend=false 只是“尚未确认”的历史标记，不作为拒绝判据；不回写历史 attend/rsvp。
 */
function checkEligibility(meet) {
  if (!meet) return { eligible: false, reason: "会议不存在" };
  if (isDeclinedRsvp(meet.rsvp_status)) {
    return { eligible: false, reason: "已拒绝/未参加该会议，不允许生成会议纪要" };
  }
  const end = parseMeetingEnd(meet);
  if (Number.isNaN(end.getTime())) return { eligible: false, reason: "会议时间不完整，无法判断资格" };
  if (end.getTime() > Date.now()) return { eligible: false, reason: "会议尚未结束，暂不能生成纪要" };
  return { eligible: true, reason: "" };
}

export function createMinutesService(deps) {
  const {
    ctx,
    dataRoot,
    readStore,
    saveStore,
    resolvePython,
    engineDir,
    transcribeRunner
  } = deps;

  const minutesDir = () => process.env.TIDYWORK_MINUTES_DIR || join(dirname(engineDir()), "meeting-minutes");

  // ---------- 存储 ----------
  const meetingDir = (meetingId) => join(dataRoot(), "meeting-minutes", meetingId);
  const docsDir = (meetingId) => join(meetingDir(meetingId), "documents");
  const stateFile = (meetingId) => join(meetingDir(meetingId), "state.json");

  async function loadState(meetingId) {
    const fresh = () => ({
      meeting_id: meetingId,
      state: "idle",
      transcript: "",
      segments: [],
      source_filename: "",
      recommendation: null,
      types: [],
      documents: [],
      idempotency: {},
      task_id: "",
      generation: 0,
      transcribe_error: null,
      transcribe_error_code: null
    });
    try {
      const raw = JSON.parse(await readFile(stateFile(meetingId), "utf8"));
      return { ...fresh(), ...raw };
    } catch (error) {
      if (error.code !== "ENOENT") {
        // 状态文件损坏/不可读：回退空状态，避免刷新重载或异常恢复时整链路 500。
      }
      return fresh();
    }
  }

  async function saveState(meetingId, state) {
    state.updated_at = new Date().toISOString();
    await mkdir(meetingDir(meetingId), { recursive: true });
    await saveStore(stateFile(meetingId), state);
  }

  // ---------- 增量转写任务（真实分段事件，任务 ID 短轮询） ----------
  // 任务记录保存在内存注册表；已收到的段落/部分稿同时增量落 state.json，
  // 关闭重开（或插件重启后）可从快照恢复部分稿。旧代次任务被新上传取代后，迟到事件不得回写新稿。
  const transcriptionTasks = new Map();

  const TASK_STATE_MAP = {
    running: "transcribing",
    done: "transcript_ready",
    error: "transcribe_failed",
    cancelled: "transcribe_cancelled",
    interrupted: "transcribe_interrupted"
  };

  function taskView(task) {
    if (!task) return null;
    return {
      task_id: task.taskId,
      meeting_id: task.meetingId,
      status: task.status,
      transcript: task.transcript,
      segments: task.segments,
      source_filename: task.source_filename,
      error: task.error || null,
      error_code: task.error_code || null,
      segment_count: task.segments.length,
      generation: task.generation,
      provider: task.provider || null,
      offline: !!task.offline
    };
  }

  async function persistTaskState(task) {
    const state = await loadState(task.meetingId);
    // 已有更新代次的任务在跑：旧任务的部分稿不得回写污染新稿。
    if ((state.generation || 0) > task.generation) return;
    state.generation = task.generation;
    state.task_id = task.taskId;
    state.segments = task.segments;
    state.transcript = task.transcript;
    state.source_filename = task.source_filename;
    if (TASK_STATE_MAP[task.status]) state.state = TASK_STATE_MAP[task.status];
    if (task.status === "error") {
      state.transcribe_error = task.error;
      state.transcribe_error_code = task.error_code;
    } else {
      state.transcribe_error = null;
      state.transcribe_error_code = null;
    }
    await saveState(task.meetingId, state);
  }

  function failTask(task, error, code) {
    if (task.status === "cancelled" || task.status === "superseded") return;
    task.status = "error";
    task.error = error;
    task.error_code = code;
    task.finished_at = new Date().toISOString();
    persistTaskState(task).catch(() => {});
  }

  function handleTaskEvent(task, ev) {
    if (task.status === "cancelled" || task.status === "superseded") return;
    if (!ev || typeof ev !== "object") return;
    if (ev.event === "segment") {
      const text = String(ev.text || "").trim();
      if (!text) return;
      task.segments.push({
        start: ev.start != null ? ev.start : null,
        end: ev.end != null ? ev.end : null,
        speaker: ev.speaker != null ? ev.speaker : null,
        text
      });
      task.transcript = task.transcript ? task.transcript + "\n" + text : text;
      persistTaskState(task).catch(() => {});
    } else if (ev.event === "start") {
      task.provider = ev.provider || null;
      task.language = ev.language || null;
      task.offline = !!ev.offline;
    } else if (ev.event === "done") {
      const finalText = typeof ev.transcript === "string" ? ev.transcript.trim() : "";
      const finalSegments = Array.isArray(ev.segments) ? ev.segments : [];
      if (!finalText && !finalSegments.length) {
        // 空稿/无语音：明确失败（ASR_EMPTY），保留空状态，不得伪造文本。
        failTask(task, "未识别到有效语音内容，请检查音频质量或人工校对后重试。", "ASR_EMPTY");
        return;
      }
      if (typeof ev.transcript === "string" && ev.transcript) task.transcript = ev.transcript;
      if (Array.isArray(ev.segments)) task.segments = ev.segments;
      task.status = "done";
      task.finished_at = new Date().toISOString();
      persistTaskState(task).catch(() => {});
    } else if (ev.event === "error") {
      failTask(task, String(ev.error || "转写失败"), ev.error_code || "ASR_RUNTIME_ERROR");
    }
  }

  function supersedeMeetingTasks(meetingId, exceptTaskId) {
    for (const t of transcriptionTasks.values()) {
      if (t.meetingId === meetingId && t.taskId !== exceptTaskId && t.status === "running") {
        t.status = "superseded";
        try { if (t.child && typeof t.child.kill === "function") t.child.kill(); } catch (_) { /* 忽略 */ }
      }
    }
  }

  async function cancelTask(taskId) {
    const task = transcriptionTasks.get(taskId);
    if (!task) return null;
    if (task.status === "running") {
      task.status = "cancelled";
      try { if (task.child && typeof task.child.kill === "function") task.child.kill(); } catch (_) { /* 忽略 */ }
      task.finished_at = new Date().toISOString();
      await persistTaskState(task);
    }
    return task;
  }

  // 默认 runner：spawn Python `transcribe-stream`，逐行解析 JSONL 事件；不引入新依赖。
  // 测试可注入 deps.transcribeRunner（同签名）用受控分段迭代器驱动同一任务/状态/HTTP 链路。
  function defaultStreamRunner({ audioPath, language, onEvent }) {
    const python = resolvePython();
    const args = [join(minutesDir(), "run.py"), "transcribe-stream", "--audio", audioPath];
    if (language) args.push("--language", language);
    const child = spawn(python, args, { cwd: minutesDir(), windowsHide: true });
    let buffer = "";
    let stderrText = "";
    let terminated = false;
    const emit = (ev) => {
      if (ev && (ev.event === "done" || ev.event === "error")) terminated = true;
      onEvent(ev);
    };
    const done = new Promise((resolve) => {
      child.on("error", (err) => {
        emit({ event: "error", error: String(err && err.message || err), error_code: "ENGINE_FAILED" });
        resolve();
      });
      child.on("close", (code) => {
        if (buffer.trim()) { try { emit(JSON.parse(buffer.trim())); } catch (_) { /* 跳过残行 */ } }
        // 子进程非零退出且未收到 done/error 终态事件：按引擎失败处理，附带 stderr 摘要，不静默中断。
        if (!terminated && code !== 0) {
          const detail = stderrText.trim() || `转写引擎退出码 ${code}`;
          emit({ event: "error", error: "转写引擎执行失败：" + detail.slice(0, 500), error_code: "ENGINE_FAILED" });
        }
        resolve();
      });
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += String(chunk);
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try { emit(JSON.parse(line)); } catch (_) { /* 跳过无法解析的行 */ }
      }
    });
    if (child.stderr && typeof child.stderr.on === "function") {
      child.stderr.on("data", (d) => { stderrText += String(d); });
    }
    return { child, done };
  }

  async function runTranscribeTask(task, audioPath, language) {
    const runner = typeof transcribeRunner === "function" ? transcribeRunner : defaultStreamRunner;
    let child = null;
    try {
      const { child: spawned, done } = await runner({
        audioPath,
        language,
        task,
        onEvent: (ev) => handleTaskEvent(task, ev),
        minutesDir,
        resolvePython
      });
      child = spawned;
      task.child = child;
      await done;
    } catch (error) {
      if (task.status !== "cancelled" && task.status !== "superseded") {
        failTask(task, String(error && error.message || error), "ENGINE_FAILED");
      }
    } finally {
      try { await unlink(audioPath); } catch (_) { /* 清理失败不阻断 */ }
      if (task.status === "running") {
        // 流意外结束且未收到 done/error：标记中断，保留已收到部分，不伪造全文。
        task.status = "interrupted";
        await persistTaskState(task).catch(() => {});
      }
    }
  }

  async function findMeeting(meetingId) {
    const store = await readStore(join(dataRoot(), "meetings.json"), "meetings");
    return (store.items || []).find((x) => x.id === meetingId) || null;
  }

  async function linkDocumentToMeeting(meetingId, doc) {
    const file = join(dataRoot(), "meetings.json");
    const store = await readStore(file, "meetings");
    const meet = (store.items || []).find((x) => x.id === meetingId);
    if (!meet) return;
    meet.documents = meet.documents || [];
    if (!meet.documents.some((d) => d.document_id === doc.id)) {
      meet.documents.push({
        document_id: doc.id,
        filename: doc.filename,
        template_type: doc.template_type,
        created_at: doc.created_at
      });
    }
    await saveStore(file, store);
  }

  // ---------- Python 引擎 ----------
  async function runEngine(args, timeout = 180000) {
    const python = resolvePython();
    try {
      const { stdout } = await execFileAsync(python, [join(minutesDir(), "run.py"), ...args], {
        cwd: minutesDir(),
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      });
      const text = String(stdout || "").trim();
      try {
        const parsed = JSON.parse(text);
        return { ok: parsed.ok !== false, data: parsed.data || null, error: parsed.error || null, error_code: parsed.error_code || null, text };
      } catch (error) {
        return { ok: false, error: "引擎返回格式不正确：" + String(error.message || error), error_code: "ENGINE_OUTPUT_INVALID", text };
      }
    } catch (error) {
      const detail = String(error && error.stdout ? error.stdout : "").trim() ||
        String(error && error.stderr ? error.stderr : "").trim() ||
        String(error && error.message ? error.message : error);
      let parsed = null;
      try { parsed = JSON.parse(detail); } catch (_) { /* 非 JSON */ }
      return {
        ok: false,
        error: (parsed && parsed.error) || "会议纪要引擎执行失败：" + detail,
        error_code: (parsed && parsed.error_code) || "ENGINE_FAILED",
        text: detail
      };
    }
  }

  async function writeTempJson(meetingId, payload) {
    const dir = meetingDir(meetingId);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `tmp-${rid("p")}.json`);
    await writeFile(file, JSON.stringify(payload, null, 2), "utf8");
    return file;
  }

  // ---------- 模板笔记 ----------
  function templateBodyFile(code) {
    const entry = TYPES[code];
    return entry ? join(minutesDir(), "templates", entry.file) : null;
  }

  async function readTemplateBody(code) {
    const file = templateBodyFile(code);
    if (!file || !existsSync(file)) return "";
    try { return await readFile(file, "utf8"); } catch (_) { return ""; }
  }

  /** 七篇模板笔记幂等初始化：不覆盖同标题用户笔记或非本任务笔记；重复启动不重复。 */
  async function initTemplateNotes() {
    const file = join(dataRoot(), "notes.json");
    const store = await readStore(file, "notes");
    store.items = store.items || [];
    const result = { created: [], skipped: [], collisions: [] };

    for (const [code, entry] of Object.entries(TYPES)) {
      const userNote = store.items.find((n) => n.title === entry.title && n.minutes_template !== true);
      if (userNote) {
        result.collisions.push({ code, title: entry.title, reason: "同标题存在用户笔记，未覆盖" });
        continue;
      }
      const existing = store.items.find((n) => n.title === entry.title && n.minutes_template === true);
      if (existing) {
        result.skipped.push({ code, title: entry.title, reason: "模板已存在，保留原文" });
        continue;
      }
      const body = await readTemplateBody(code);
      const stamp = new Date().toISOString();
      store.items.push({
        id: rid("n"),
        title: entry.title,
        content: body,
        format: "markdown",
        tags: [TEMPLATE_TAG],
        pinned: false,
        preview: body.slice(0, 120),
        rev: 1,
        minutes_template: true,
        minutes_type: code,
        createdAt: stamp,
        updatedAt: stamp,
        versions: []
      });
      result.created.push({ code, title: entry.title });
    }

    // 无新增模板时不写库：避免全 skipped/collisions 也改动 rev 与文件更新时间。
    if (result.created.length > 0) await saveStore(file, store);
    return result;
  }

  /** 模板笔记有效 format：仅 markdown 视为 Markdown，其余（含缺失/非法）按纯文本；只读判定不回写。 */
  function effectiveNoteFormat(note) {
    return note && note.format === "markdown" ? "markdown" : "text";
  }

  /**
   * 运行时只按「精确标签 + 精确标题」读取模板笔记完整正文与当前 format。
   * 不回退引擎内置模板文件（内置文件仅用于幂等初始化）；
   * 同标题存在非本任务笔记 → TEMPLATE_COLLISION；笔记缺失/正文为空 → TEMPLATE_MISSING。
   */
  async function readTemplateNote(code) {
    const entry = TYPES[code];
    if (!entry) throw new MinutesError(`未知模板类型代码：${code}`, "TEMPLATE_MISSING");
    let store;
    try {
      store = await readStore(join(dataRoot(), "notes.json"), "notes");
    } catch (error) {
      throw new MinutesError("模板笔记库不可用，无法读取模板「" + entry.title + "」。", "TEMPLATE_MISSING");
    }
    const items = store.items || [];
    const colliding = items.find(
      (n) => n.title === entry.title && !(Array.isArray(n.tags) && n.tags.includes(TEMPLATE_TAG))
    );
    if (colliding) {
      throw new MinutesError(`同标题存在用户笔记「${entry.title}」，模板被碰撞，未覆盖。`, "TEMPLATE_COLLISION");
    }
    const note = items.find(
      (n) => n.title === entry.title &&
        Array.isArray(n.tags) && n.tags.includes(TEMPLATE_TAG) &&
        n.minutes_template === true
    );
    if (!note || !String(note.content || "").trim()) {
      throw new MinutesError(`模板笔记「${entry.title}」不存在或正文为空。`, "TEMPLATE_MISSING");
    }
    return { content: String(note.content), format: effectiveNoteFormat(note) };
  }

  async function readTemplateNoteBody(code) {
    return (await readTemplateNote(code)).content;
  }

  // ---------- 业务流程 ----------
  function documentView(doc) {
    return {
      id: doc.id,
      filename: doc.filename,
      template_type: doc.template_type,
      type_name: doc.type_name,
      created_at: doc.created_at,
      download_url: `/tidywork-api/meeting-minutes/download/${doc.id}`
    };
  }

  async function getMeetingSnapshot(meetingId) {
    const meet = await findMeeting(meetingId);
    const elig = checkEligibility(meet);
    const state = await loadState(meetingId);
    return { meet, elig, state };
  }

  async function handleUpload(meetingId, filename, dataBase64) {
    const { meet, elig, state } = await getMeetingSnapshot(meetingId);
    if (!meet) return { status: 404, error: "会议不存在" };
    if (!elig.eligible) return { status: 409, error: elig.reason };

    const ext = extname(filename || "").toLowerCase();
    let transcript = "";
    let segments = [];

    if (TEXT_EXTS.includes(ext)) {
      const buf = Buffer.from(String(dataBase64 || ""), "base64");
      transcript = buf.toString("utf8").trim();
      if (!transcript) return { status: 400, error: "文字稿内容为空" };
    } else if (MEDIA_EXTS.includes(ext)) {
      const dir = meetingDir(meetingId);
      await mkdir(dir, { recursive: true });
      const audioPath = join(dir, `upload-${rid("a")}${ext}`);
      const buf = Buffer.from(String(dataBase64 || ""), "base64");
      await writeFile(audioPath, buf);

      // 取代同会议仍在运行的旧任务（换文件/重复上传）：旧任务标记 superseded，迟到事件不回写。
      supersedeMeetingTasks(meetingId, null);
      const generation = (state.generation || 0) + 1;
      const taskId = rid("t");
      const task = {
        taskId,
        meetingId,
        generation,
        status: "running",
        transcript: "",
        segments: [],
        source_filename: filename,
        error: null,
        error_code: null,
        child: null,
        provider: null,
        language: null,
        offline: false,
        started_at: new Date().toISOString(),
        finished_at: null
      };
      transcriptionTasks.set(taskId, task);

      state.transcript = "";
      state.segments = [];
      state.source_filename = filename;
      state.task_id = taskId;
      state.generation = generation;
      state.state = "transcribing";
      state.transcribe_error = null;
      state.transcribe_error_code = null;
      await saveState(meetingId, state);

      // 异步逐段转写：上传响应不等待整段音频转完；段落经任务注册表/轮询接口实时暴露。
      runTranscribeTask(task, audioPath, null).catch(() => {});

      return {
        status: 200,
        data: {
          meeting_id: meetingId,
          task_id: taskId,
          state: "transcribing",
          transcript: "",
          segments: [],
          documents: state.documents.map(documentView)
        }
      };
    } else {
      return { status: 400, error: `不支持的文件格式：${ext}；支持文字 ${TEXT_EXTS.join("/")} 与音视频 ${MEDIA_EXTS.join("/")}` };
    }

    state.transcript = transcript;
    state.segments = segments;
    state.source_filename = filename;
    state.state = "transcript_ready";
    await saveState(meetingId, state);
    return {
      status: 200,
      data: { meeting_id: meetingId, state: state.state, transcript, segments, documents: state.documents.map(documentView) }
    };
  }

  async function handleConfirmTranscript(meetingId, transcript) {
    const { meet, elig, state } = await getMeetingSnapshot(meetingId);
    if (!meet) return { status: 404, error: "会议不存在" };
    if (!elig.eligible) return { status: 409, error: elig.reason };

    const text = String(transcript || "").trim();
    if (!text) return { status: 400, error: "确认稿内容为空" };

    // 未完成稿（进行中/失败/已取消/中断）禁止确认；空闲或已有完成稿/已确认状态维持既有口径。
    const INCOMPLETE_STATES = ["transcribing", "transcribe_failed", "transcribe_cancelled", "transcribe_interrupted"];
    // 内存任务优先于落盘快照，消除异步落盘竞态：进程内任务处于进行中/失败/取消/中断时，
    // 即使磁盘快照滞后为上一代完成态，也不得凭已收到的部分稿确认（与 GET 快照路由同一口径）。
    const liveTask = state.task_id ? transcriptionTasks.get(state.task_id) : null;
    const effectiveState = liveTask ? (TASK_STATE_MAP[liveTask.status] || state.state) : state.state;
    if (INCOMPLETE_STATES.includes(effectiveState)) {
      return { status: 409, error: "转写尚未完成（" + effectiveState + "），请等待转写完成、重新上传或取消后再确认。", error_code: "TRANSCRIBE_INCOMPLETE" };
    }

    state.transcript = text;
    const dir = meetingDir(meetingId);
    await mkdir(dir, { recursive: true });
    const transcriptFile = join(dir, `transcript-${rid("t")}.txt`);
    await writeFile(transcriptFile, text, "utf8");
    // 分类证据优先级：主题 > 描述/议程 > 原始邮件正文 > 转写稿；元数据字段防御性读取，缺省为空。
    const classifyArgs = [
      "classify",
      "--transcript-file", transcriptFile,
      "--title", String(meet.title || ""),
      "--description", String(meet.description || ""),
      "--agenda", String(meet.agenda || meet.agenda_text || ""),
      "--raw", String(meet.raw || meet.raw_text || meet.body || meet.mail_body || "")
    ];
    const res = await runEngine(classifyArgs);
    try { await unlink(transcriptFile); } catch (_) { /* 忽略 */ }
    if (!res.ok) return { status: 422, error: res.error, error_code: res.error_code };

    state.recommendation = res.data.recommendation;
    state.types = res.data.types;
    state.state = "type_ready";
    await saveState(meetingId, state);
    return {
      status: 200,
      data: { state: state.state, transcript: text, recommendation: state.recommendation, types: state.types }
    };
  }

  function normalizeManualType(manual) {
    const code = String(manual || "").trim().toUpperCase();
    if (!code) return { code: null, invalid: false };
    return TYPES[code] ? { code, invalid: false } : { code: null, invalid: true };
  }

  function fallbackType(recommendation) {
    const rec = recommendation && recommendation.type;
    return TYPES[rec] ? rec : "MTG";
  }

  async function generateMinutes({ meetingId, transcript, templateType, confirmed, minutes, idempotencyKey }) {
    const { meet, elig, state } = await getMeetingSnapshot(meetingId);
    if (!meet) return { status: 404, error: "会议不存在" };
    if (!elig.eligible) return { status: 409, error: elig.reason };
    if (confirmed !== true) return { status: 400, error: "未确认（confirmed 必须为 true），未生成纪要" };

    const text = String(transcript || state.transcript || "").trim();
    if (!text) return { status: 400, error: "缺少会议转写稿，无法生成纪要" };

    // 幂等：相同 idempotency_key 返回同一文档，不重复生成。
    if (idempotencyKey) {
      const existingId = state.idempotency[idempotencyKey];
      if (existingId) {
        const existing = state.documents.find((d) => d.id === existingId);
        if (existing) {
          return { status: 200, data: { state: "generated", document: documentView(existing), recommendation: state.recommendation } };
        }
      }
    }

    const manual = normalizeManualType(templateType);
    if (manual.invalid) {
      return {
        status: 400,
        error: `非法模板类型：${String(templateType)}；可选 ${Object.keys(TYPES).join("/")}。`,
        error_code: "INVALID_TEMPLATE_TYPE"
      };
    }
    const typeCode = manual.code || fallbackType(state.recommendation);
    const entry = TYPES[typeCode];

    // 与独立读取工具共用同一查找/读取链路；不复制第二套模板规则。
    const template = await readTemplateTool({ template_type: typeCode });
    if (!template.ok) {
      return { status: 422, error: template.text, error_code: template.data && template.data.error_code || "TEMPLATE_MISSING" };
    }
    const templateBody = template.data.template_body;
    const templateFormat = template.data.template_format || "text";

    let modelMinutes = minutes && typeof minutes === "object" ? minutes : null;
    let offline = false;
    let modelUsed = null;

    if (!modelMinutes) {
      try {
        const extracted = await extractMinutesFromModel({
          ctx,
          transcript: text,
          templateType: typeCode,
          templateBody,
          meetingTitle: meet.title
        });
        modelMinutes = extracted.minutes;
        offline = extracted.offline;
        modelUsed = extracted.model;
      } catch (error) {
        const code = error instanceof MinutesError ? error.code : "MODEL_CALL_FAILED";
        return {
          status: 422,
          error: error instanceof MinutesError ? error.message : String(error && error.message || error),
          error_code: code,
          data: {
            template_type: typeCode,
            template_title: entry.title,
            template_body: templateBody,
            requirements: "请按统一 JSON 结构补充 minutes 对象后再次调用生成工具。"
          }
        };
      }
    }

    // Python 统一 JSON 校验。
    const minutesFile = await writeTempJson(meetingId, modelMinutes);
    try {
      const validateRes = await runEngine(["validate", "--minutes-file", minutesFile, "--template-type", typeCode]);
      if (!validateRes.ok) {
        return {
          status: 422,
          error: validateRes.error,
          error_code: validateRes.error_code,
          data: { errors: (validateRes.data && validateRes.data.errors) || [], template_type: typeCode }
        };
      }
      const normalized = validateRes.data.minutes;

      // 文件名：{前缀}－{核心议题}－{YYYY-MM-DD}.docx
      const meta = normalized.meta || {};
      const dateRaw = String(meta.meeting_time || "");
      let datePart = dateRaw.slice(0, 10);
      // 模型把缺失时间标成占位符（如【时间待确认】）时，日期槽不得沿用占位符：
      // 先回落到会议日期，仍不合法再兜底当天日期，保证文件名符合 YYYY-MM-DD 契约。
      if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) datePart = String(meet.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) datePart = todayDate();
      const topic = sanitizeTopic(
        (normalized.filename && normalized.filename.topic) || normalized.document_title || meet.title || "未命名议题"
      );
      await mkdir(docsDir(meetingId), { recursive: true });
      let filename = `${entry.prefix}－${topic}－${datePart}.docx`;
      let outPath = join(docsDir(meetingId), filename);
      let suffix = 2;
      while (existsSync(outPath)) {
        filename = `${entry.prefix}－${topic}－${datePart}-${suffix}.docx`;
        outPath = join(docsDir(meetingId), filename);
        suffix += 1;
      }

      const renderRes = await runEngine(["render", "--minutes-file", minutesFile, "--out", outPath, "--template-type", typeCode]);
      if (!renderRes.ok) {
        return { status: 422, error: renderRes.error, error_code: renderRes.error_code, data: { template_type: typeCode, template_format: templateFormat } };
      }

      const doc = {
        id: rid("d"),
        filename,
        template_type: typeCode,
        type_name: entry.name,
        topic,
        created_at: new Date().toISOString(),
        size: existsSync(outPath) ? (await import("node:fs")).statSync(outPath).size : 0,
        offline,
        model: modelUsed
      };
      state.documents.push(doc);
      state.state = "generated";
      if (idempotencyKey) state.idempotency[idempotencyKey] = doc.id;
      state.transcript = text;
      await saveState(meetingId, state);
      await linkDocumentToMeeting(meetingId, doc);

      return {
        status: 200,
        data: { state: "generated", document: documentView(doc), recommendation: state.recommendation, offline, model: modelUsed, template_format: templateFormat }
      };
    } finally {
      try { await unlink(minutesFile); } catch (_) { /* 忽略临时文件清理失败 */ }
    }
  }

  async function findDocument(docId) {
    const root = join(dataRoot(), "meeting-minutes");
    if (!existsSync(root)) return null;
    const { readdir } = await import("node:fs/promises");
    const meetingDirs = await readdir(root).catch(() => []);
    for (const mid of meetingDirs) {
      const statePath = join(root, mid, "state.json");
      if (!existsSync(statePath)) continue;
      try {
        const state = JSON.parse(await readFile(statePath, "utf8"));
        const doc = (state.documents || []).find((d) => d.id === docId);
        if (doc) return { meetingId: mid, doc, statePath };
      } catch (_) { /* 跳过损坏状态文件 */ }
    }
    return null;
  }

  // ---------- HTTP 路由 ----------
  async function handleApi(req, res, url, helpers) {
    const segs = url.pathname.split("/").filter(Boolean);
    if (segs[0] !== "tidywork-api" || segs[1] !== "meeting-minutes") return false;
    const { readBody, sendJson, serverError } = helpers;

    try {
      // GET /meeting-minutes/download/<docId>
      if (segs[2] === "download" && segs[3] && req.method === "GET") {
        const found = await findDocument(segs[3]);
        if (!found) { sendJson(res, 404, { ok: false, error: "文档不存在" }); return true; }
        const filePath = join(docsDir(found.meetingId), found.doc.filename);
        // 路径穿越防护：必须落在该会议 documents 目录内，且扩展名为 .docx。
        const resolved = join(dirname(filePath), basename(filePath));
        if (!resolved.startsWith(docsDir(found.meetingId) + sep) || extname(resolved).toLowerCase() !== ".docx" || !existsSync(resolved)) {
          sendJson(res, 404, { ok: false, error: "文档不存在或不可读" });
          return true;
        }
        const buf = await readFile(resolved);
        res.writeHead(200, {
          "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Length": buf.length,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.doc.filename)}`
        });
        res.end(buf);
        return true;
      }

      // GET /meeting-minutes/transcribe-tasks/<taskId>：读取某转写任务的实时部分稿/状态。
      if (segs[2] === "transcribe-tasks" && segs[3] && !segs[4] && req.method === "GET") {
        const task = transcriptionTasks.get(segs[3]);
        if (!task) { sendJson(res, 404, { ok: false, error: "转写任务不存在或已结束" }); return true; }
        sendJson(res, 200, { ok: true, data: taskView(task) });
        return true;
      }

      // POST /meeting-minutes/transcribe-tasks/<taskId>/cancel：取消转写，阻断旧响应，保留部分稿但不可确认。
      if (segs[2] === "transcribe-tasks" && segs[3] && segs[4] === "cancel" && req.method === "POST") {
        const task = await cancelTask(segs[3]);
        if (!task) { sendJson(res, 404, { ok: false, error: "转写任务不存在或已结束" }); return true; }
        sendJson(res, 200, { ok: true, data: taskView(task) });
        return true;
      }

      // POST /meeting-minutes/upload
      if (segs[2] === "upload" && req.method === "POST") {
        const body = JSON.parse(await readBody(req, UPLOAD_BODY_LIMIT));
        const result = await handleUpload(String(body.meeting_id || ""), String(body.filename || ""), body.data_base64);
        sendJson(res, result.status, result.status === 200 ? { ok: true, data: result.data } : { ok: false, error: result.error, error_code: result.error_code });
        return true;
      }

      // POST /meeting-minutes/confirm-transcript
      if (segs[2] === "confirm-transcript" && req.method === "POST") {
        const body = JSON.parse(await readBody(req, JSON_BODY_LIMIT));
        const result = await handleConfirmTranscript(String(body.meeting_id || ""), body.transcript);
        sendJson(res, result.status, result.status === 200 ? { ok: true, data: result.data } : { ok: false, error: result.error, error_code: result.error_code });
        return true;
      }

      // POST /meeting-minutes/generate
      if (segs[2] === "generate" && req.method === "POST") {
        const body = JSON.parse(await readBody(req, JSON_BODY_LIMIT));
        const result = await generateMinutes({
          meetingId: String(body.meeting_id || ""),
          transcript: body.transcript,
          templateType: body.template_type,
          confirmed: body.confirmed,
          minutes: body.minutes,
          idempotencyKey: body.idempotency_key
        });
        sendJson(res, result.status, result.status === 200 ? { ok: true, data: result.data } : { ok: false, error: result.error, error_code: result.error_code, data: result.data });
        return true;
      }

      // GET /meeting-minutes/<meeting_id>
      if (segs[2] && !segs[3] && req.method === "GET") {
        const { meet, elig, state } = await getMeetingSnapshot(segs[2]);
        if (!meet) { sendJson(res, 404, { ok: false, error: "会议不存在" }); return true; }
        // 内存任务优先于落盘快照，消除异步落盘竞态；插件重启后内存任务丢失，悬空 transcribing 归一为 interrupted。
        const liveTask = state.task_id ? transcriptionTasks.get(state.task_id) : null;
        let effectiveState = state.state;
        let effectiveTranscript = state.transcript;
        let effectiveSegments = state.segments;
        let effectiveTaskId = state.task_id || "";
        let effectiveError = state.transcribe_error || null;
        let effectiveErrorCode = state.transcribe_error_code || null;
        if (liveTask) {
          effectiveState = TASK_STATE_MAP[liveTask.status] || effectiveState;
          effectiveTranscript = liveTask.transcript || effectiveTranscript;
          effectiveSegments = liveTask.segments && liveTask.segments.length ? liveTask.segments : effectiveSegments;
          effectiveError = liveTask.error || null;
          effectiveErrorCode = liveTask.error_code || null;
          effectiveTaskId = liveTask.status === "running" ? liveTask.taskId : "";
        } else if (effectiveState === "transcribing") {
          effectiveState = "transcribe_interrupted";
        }
        sendJson(res, 200, {
          ok: true,
          data: {
            meeting_id: segs[2],
            eligible: elig.eligible,
            reason: elig.reason,
            state: effectiveState,
            transcript: effectiveTranscript,
            segments: effectiveSegments,
            task_id: effectiveTaskId,
            transcribe_error: effectiveError,
            transcribe_error_code: effectiveErrorCode,
            recommendation: state.recommendation,
            documents: state.documents.map(documentView)
          }
        });
        return true;
      }

      sendJson(res, 404, { ok: false, error: "not found" });
      return true;
    } catch (error) {
      const msg = error && error.message ? error.message : String(error);
      if (/payload too large/i.test(msg)) {
        sendJson(res, 413, { ok: false, error: "请求体过大：音视频上传上限约 200MB（JSON body 300MB），请压缩后重试。", error_code: "PAYLOAD_TOO_LARGE" });
      } else if (error instanceof SyntaxError) {
        sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON：" + msg, error_code: "JSON_INVALID" });
      } else {
        serverError(res, error);
      }
      return true;
    }
  }

  // ---------- DSH 工具 ----------
  const OUTPUT_SCHEMA = { type: "object", properties: { ok: { type: "boolean" }, text: { type: "string" }, data: { type: "object" } } };
  const renderText = (_args, value) => [{ type: "text", text: value && value.text ? value.text : "（会议纪要工具无输出）" }];

  async function transcribeFile({ file_path, language, meeting_id }) {
    if (!file_path) return { ok: false, text: "缺少 file_path：需要提供本地音视频文件路径。" };
    if (!existsSync(file_path)) return { ok: false, text: `音频文件不存在：${file_path}` };
    const res = await runEngine(["transcribe", "--audio", file_path, ...(language ? ["--language", language] : [])]);
    if (!res.ok) return { ok: false, text: res.error, data: { error_code: res.error_code } };

    let persisted = false;
    if (meeting_id) {
      const { meet, elig, state } = await getMeetingSnapshot(String(meeting_id));
      if (meet && elig.eligible) {
        state.transcript = res.data.transcript || "";
        state.segments = res.data.segments || [];
        state.source_filename = basename(file_path);
        state.state = "transcript_ready";
        await saveState(String(meeting_id), state);
        persisted = true;
      }
    }
    return {
      ok: true,
      text: `转写完成${persisted ? "，已关联会议 " + meeting_id : ""}。\n\n${res.data.transcript || ""}`,
      data: { transcript: res.data.transcript, segments: res.data.segments, offline: res.data.offline, persisted }
    };
  }

  async function generateTool(args) {
    const meetingId = String(args.meeting_id || "");
    if (!meetingId) return { ok: false, text: "缺少 meeting_id。" };
    const confirmed = args.confirmed === true;
    const minutes = args.minutes && typeof args.minutes === "object" ? args.minutes : null;

    if (!confirmed || !minutes) {
      const manual = normalizeManualType(args.template_type);
      if (manual.invalid) {
        return {
          ok: false,
          text: `非法模板类型：${String(args.template_type)}；可选 ${Object.keys(TYPES).join("/")}。`,
          data: { error_code: "INVALID_TEMPLATE_TYPE" }
        };
      }
      const typeCode = manual.code || fallbackType(null);
      const entry = TYPES[typeCode];
      const template = await readTemplateTool({ template_type: typeCode });
      const templateBody = template.ok ? template.data.template_body : "";
      const templateFormat = template.ok ? (template.data.template_format || "text") : null;
      const templateError = template.ok ? null : template.data && template.data.error_code || "TEMPLATE_MISSING";
      const missing = [];
      if (!confirmed) missing.push("confirmed 必须为 true");
      if (!minutes) missing.push("缺少 minutes 结构化纪要对象");
      return {
        ok: false,
        text: `未生成纪要：${missing.join("、")}。请按所选模板「${entry.name}」与统一 JSON 要求准备 minutes 后再次调用。`,
        data: {
          template_type: typeCode,
          template_title: entry.title,
          template_body: templateBody,
          template_format: templateFormat,
          template_error: templateError,
          requirements: "minutes 需包含 meta、document_title、executive_summary 及对应章节数组（decisions/action_items/risks/open_issues/topics 等），字段口径由 Python 引擎统一校验。"
        }
      };
    }

    const result = await generateMinutes({
      meetingId,
      transcript: args.transcript,
      templateType: args.template_type,
      confirmed: true,
      minutes,
      idempotencyKey: args.idempotency_key
    });
    if (result.status !== 200) {
      return { ok: false, text: result.error || "生成失败", data: { error_code: result.error_code, ...(result.data || {}) } };
    }
    return { ok: true, text: `纪要已生成：${result.data.document.filename}`, data: result.data };
  }

  /** 独立模板查找/读取：无参数列目录，指定代码时读取当前笔记全文；不写库、不生成纪要。 */
  async function readTemplateTool(args) {
    const code = String(args && args.template_type || "").trim().toUpperCase();
    if (!code) {
      const templates = Object.entries(TYPES).map(([type, entry]) => ({ template_type: type, type_name: entry.name, template_title: entry.title, prefix: entry.prefix }));
      return { ok: true, data: { templates }, text: "可用会议纪要模板：\n" + templates.map((t) => `- ${t.template_type}｜${t.type_name}｜${t.template_title}`).join("\n") };
    }
    if (!TYPES[code]) return { ok: false, text: `未知模板类型：${code}；可选 ${Object.keys(TYPES).join("/")}。`, data: { error_code: "INVALID_TEMPLATE_TYPE" } };
    try {
      const tpl = await readTemplateNote(code);
      const entry = TYPES[code];
      return {
        ok: true,
        data: { template_type: code, type_name: entry.name, template_title: entry.title, prefix: entry.prefix, template_body: tpl.content, template_format: tpl.format },
        text: `模板：${entry.title}\n类型：${code}（${entry.name}，格式：${tpl.format}）\n\n${tpl.content}`
      };
    } catch (error) {
      const errorCode = error instanceof MinutesError ? error.code : "TEMPLATE_MISSING";
      return { ok: false, text: String(error && error.message || error), data: { error_code: errorCode, template_type: code } };
    }
  }

  function createTools() {
    return [
      {
        name: "tidywork_read_minutes_template",
        description: "只读查找和读取会议纪要模板。无 template_type 时列出七类可用模板；指定类型时按精确标签与标题读取当前笔记完整正文。REG 项目例会沿用内部 WEEK 类型和 REG 文件前缀。不修改笔记、不生成纪要；缺失或同标题碰撞会明确报错。",
        parameters: {
          type: "object",
          properties: {
            template_type: { type: "string", enum: ["DISC", "REQ", "ARCH", "WEEK", "TECH", "RPT", "MTG"], description: "可选模板类型；项目例会使用 WEEK，输出文件前缀仍为 REG" }
          },
          required: []
        },
        output: { schema: OUTPUT_SCHEMA, render: renderText },
        async execute(args) { return readTemplateTool(args || {}); }
      },
      {
        name: "tidywork_transcribe_meeting",
        description: "只把本地音视频（mp3/wav/m4a/mp4/mov/avi/mkv/flac/aac/ogg/webm）转写成文字稿，不生成会议纪要。真实语音识别依赖未配置时返回明确错误与配置方法；可选 meeting_id 时把转写稿关联到对应会议。",
        parameters: {
          type: "object",
          properties: {
            file_path: { type: "string", description: "本地音视频文件绝对路径" },
            language: { type: "string", description: "语言代码，如 zh；省略由模型自动识别" },
            meeting_id: { type: "string", description: "可选：关联的会议条目 id" }
          },
          required: ["file_path"]
        },
        output: { schema: OUTPUT_SCHEMA, render: renderText },
        async execute(args) { return transcribeFile(args || {}); }
      },
      {
        name: "tidywork_generate_meeting_minutes",
        description: "在用户确认后，按所选模板把会议转写稿渲染为标准可编辑 Word 纪要并持久关联会议。人工选择的 template_type 优先于推荐类型；未确认或 minutes 缺失时不生成，返回所选模板全文与统一 JSON 要求。minutes 为模型按模板提取的结构化对象。",
        parameters: {
          type: "object",
          properties: {
            meeting_id: { type: "string", description: "会议条目 id" },
            transcript: { type: "string", description: "会议转写稿（可沿用已保存稿）" },
            template_type: { type: "string", enum: ["DISC", "REQ", "ARCH", "WEEK", "TECH", "RPT", "MTG"], description: "人工选择的模板类型，优先于推荐" },
            confirmed: { type: "boolean", description: "仅用户明确确认后为 true" },
            minutes: { type: "object", description: "模型按模板提取的统一 JSON 纪要对象" },
            idempotency_key: { type: "string", description: "可选幂等键：相同键重复请求返回同一文档" }
          },
          required: ["meeting_id", "transcript", "template_type", "confirmed"]
        },
        output: { schema: OUTPUT_SCHEMA, render: renderText },
        async execute(args) { return generateTool(args || {}); }
      }
    ];
  }

  return {
    handleApi,
    initTemplateNotes,
    createTools,
    getMeetingSnapshot,
    generateMinutes,
    handleUpload,
    handleConfirmTranscript,
    findDocument,
    readTemplateNoteBody
  };
}

export { TYPES, MINUTES_MODEL, offlineEnabled, UPLOAD_BODY_LIMIT, JSON_BODY_LIMIT, checkEligibility, isDeclinedRsvp };
