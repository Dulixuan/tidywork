// 临时调试：仅复现 MM-INC-002，打印确认前状态文件与确认响应。用完即删。
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { freshWorkspace, seedAll, PROJECT } from "./harness/lib/harness.mjs";
import { request } from "./harness/api-client.mjs";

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

const b64 = Buffer.from("placeholder-media-bytes").toString("base64");
const SEG1 = "第一段：需求评审通过。";
const dataDir = freshWorkspace("debug-inc002");
seedAll(dataDir);

const { runner, ctrl } = makeRunner();
const readStore = async (file) => {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return { items: [] }; }
};
const saveStore = async (file, data) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2), "utf8");
};
const service = createMinutesService({
  ctx: { get: () => null }, dataRoot: () => dataDir, readStore, saveStore,
  resolvePython: () => "python", engineDir: () => join(PROJECT, "engine"),
  transcribeRunner: runner
});
const route = {
  kind: "prefix", path: "/tidywork-api",
  handler: async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    await service.handleApi(req, res, url, { readBody, sendJson, serverError });
  }
};

const up = await request(route, "POST", "/tidywork-api/meeting-minutes/upload", {
  meeting_id: "mt-ended-attended", filename: "fail-audio.mp3", data_base64: b64
});
console.log("upload", up.status, JSON.stringify(up.body && up.body.data));
const api = ctrl.api;
api.emit({ event: "segment", start: 0, end: 2, speaker: null, text: SEG1 });
await api.tick();
api.emit({ event: "error", error: "转写运行失败", error_code: "ASR_RUNTIME_ERROR" });
api.finish();
await api.tick();

const stateFile = join(dataDir, "meeting-minutes", "mt-ended-attended", "state.json");
await new Promise((r) => setTimeout(r, 300));
const persisted = JSON.parse(await readFile(stateFile, "utf8"));
console.log("PRE-CONFIRM STATE:", JSON.stringify({ state: persisted.state, transcript: persisted.transcript, transcribe_error_code: persisted.transcribe_error_code, generation: persisted.generation }));

const confirm = await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
  meeting_id: "mt-ended-attended", transcript: SEG1
});
console.log("CONFIRM STATUS:", confirm.status);
console.log("CONFIRM BODY:", JSON.stringify(confirm.body));

const after = JSON.parse(await readFile(stateFile, "utf8"));
console.log("POST-CONFIRM STATE:", after.state);
