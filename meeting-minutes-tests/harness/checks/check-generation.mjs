// 生成链路：确认门槛、统一 JSON 校验、minutes 缺失回包、模型非 JSON 拒绝；
// 持久化关联、下载与路径穿越、幂等与历史保留、重载状态、失败清理。
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  registerTools, scenarios, PROJECT, freshWorkspace, seedAll, summarize, newCase, finalizeCase,
  evaluateProbe, types, payloadJson, transcriptText, subsetErrors,
} from "../lib/harness.mjs";
import { findPrefixRoute, request } from "../api-client.mjs";

const registry = await registerTools();
const route = findPrefixRoute(registry.routes);
const groups = ["generation", "persistence", "download", "idempotency", "reload", "cleanup"];
const cases = scenarios().cases.filter((c) => groups.includes(c.group));
const results = [];

const dataDir = freshWorkspace("generation");
seedAll(dataDir);

function minutesDir(meetingId = "mt-ended-attended") {
  return join(dataDir, "meeting-minutes", meetingId);
}
function listDocx(dir) {
  if (!existsSync(dir)) return [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : (e.name.endsWith(".docx") ? [join(d, e.name)] : []));
  return walk(dir);
}
// 失败/清理类断言：只校验本次请求是否新增 docx，不否定前置成功用例已落盘的历史文档。
function newDocx(after, before) {
  return after.filter((f) => !before.includes(f));
}

async function callGenerate(def, overrides = {}) {
  const pre = def.precondition;
  const body = {
    meeting_id: pre.meeting || "mt-ended-attended",
    transcript: pre.transcript ? transcriptText(pre.transcript) : transcriptText("week.txt"),
    template_type: pre.template_type || "WEEK",
    confirmed: pre.confirmed === false ? false : true,
  };
  if (pre.payload) body.minutes = payloadJson(pre.payload);
  if (pre.minutes === null) body.minutes = null;
  if (pre.key) body.idempotency_key = pre.key;
  Object.assign(body, overrides);
  return request(route, "POST", "/tidywork-api/meeting-minutes/generate", body);
}

for (const def of cases) {
  const result = newCase(def, evaluateProbe(def.probe, registry));
  const started = performance.now();
  try {
    if (!result.probe.available) {
      result.errors.push(`生产 ${result.probe.kind} 尚未落地，保留预期断言待联调`);
    } else {
    assert.ok(route, "未注册 /tidywork-api 前缀路由");

    switch (def.id) {
      case "MM-GEN-001": {
        const res = await callGenerate(def);
        result.actual = { status: res.status, body: res.body };
        const data = res.body && res.body.data;
        if (res.status !== 200) result.errors.push(`生成状态 ${res.status}: ${res.raw}`);
        if (data && data.state !== "generated") result.errors.push(`state 应为 generated，实际 ${data && data.state}`);
        const doc = data && data.document;
        if (!doc) result.errors.push("成功生成应返回 document");
        else {
          for (const key of ["id", "filename", "template_type", "created_at", "download_url"]) {
            if (!(key in doc)) result.errors.push(`document 缺少字段 ${key}`);
          }
        }
        break;
      }
      case "MM-GEN-002": {
        const before = listDocx(minutesDir()).length;
        const res = await callGenerate(def);
        result.actual = { status: res.status, body: res.body };
        if (res.status === 200) result.errors.push("confirmed 非 true 必须拒绝生成");
        if (listDocx(minutesDir()).length !== before) result.errors.push("未确认请求不应产出 docx");
        break;
      }
      case "MM-GEN-003": {
        const before = listDocx(minutesDir());
        const res = await callGenerate(def);
        result.actual = { status: res.status, body: res.body };
        const data = res.body && res.body.data;
        if (res.status === 200) result.errors.push("minutes 缺失不应直接生成");
        if (!data || !String(data.template_body || "").trim()) result.errors.push("minutes 缺失时应回传所选模板全文");
        if (!data || !/JSON|json|统一|schema|字段/.test(String(data.requirements || ""))) result.errors.push("minutes 缺失时应回传统一 JSON 要求");
        if (newDocx(listDocx(minutesDir()), before).length) result.errors.push("minutes 缺失不应产出 docx");
        break;
      }
      case "MM-GEN-004":
      case "MM-GEN-005": {
        const before = listDocx(minutesDir());
        const res = await callGenerate(def);
        result.actual = { status: res.status, body: res.body };
        if (res.status === 200) result.errors.push("非法 minutes 必须被 Python 校验拒绝");
        const bodyText = JSON.stringify(res.body || {});
        if (!/error|错误|校验|validation/i.test(bodyText)) result.errors.push("校验拒绝应给出错误说明");
        if (newDocx(listDocx(minutesDir()), before).length) result.errors.push("校验失败不应留下 docx");
        break;
      }
      case "MM-GEN-006": {
        // 确定性 llm.stream 边界替身直接驱动生产 minutes-model.js：非 JSON / 空输出 / 流 error / 中断
        // 必须拒绝；不调用真实模型，也不以固定纪要冒充模型结果。
        const modelModule = await import(pathToFileURL(join(PROJECT, "dsh-plugin", "plugin", "lib", "minutes-model.js")).href);
        const offlineWas = process.env.TIDYWORK_MINUTES_OFFLINE;
        delete process.env.TIDYWORK_MINUTES_OFFLINE;
        const calls = [];
        const boundary = {
          nonjson: [{ type: "text-delta", text: "这不是统一 JSON，模型没有按约定结构输出。" }],
          empty: [],
          stream_error: [{ type: "finish", reason: { kind: "error", failure: { message: "模型流式错误", code: "MODEL_STREAM_ERROR" } } }],
          aborted: [{ type: "finish", reason: { kind: "aborted", failure: { message: "用户中断", code: "USER_ABORTED" } } }],
        };
        const expectedCode = {
          nonjson: "MODEL_OUTPUT_INVALID",
          empty: "MODEL_OUTPUT_EMPTY",
          stream_error: "MODEL_CALL_FAILED",
          aborted: "MODEL_CALL_FAILED",
        };
        const observed = {};
        for (const mode of Object.keys(boundary)) {
          const llm = {
            stream(options) {
              calls.push({ mode, options });
              return (async function* () { for (const chunk of boundary[mode]) yield chunk; })();
            },
          };
          const ctx = { get: (name) => (name === "llm" ? llm : null) };
          try {
            await modelModule.extractMinutesFromModel({
              ctx, transcript: "会议转写稿：评审通过，下周跟进。", templateType: "WEEK",
              templateBody: "", meetingTitle: "边界替身复核",
            });
            observed[mode] = "UNEXPECTED_SUCCESS";
            result.errors.push(`边界模式 ${mode} 未被拒绝：生产模型抽取返回成功`);
          } catch (err) {
            observed[mode] = err && err.code ? err.code : "UNKNOWN";
            if (observed[mode] !== expectedCode[mode]) result.errors.push(`${mode} 期望拒绝码 ${expectedCode[mode]}，实际 ${observed[mode]}`);
          }
        }
        const probe = calls[0] && calls[0].options;
        result.actual = {
          observed, boundary_modes: Object.keys(boundary), stub_invocations: calls.length,
          real_model_called: false,
          model_probe: probe ? { provider: probe.provider, model: probe.model, reasoningEffort: probe.reasoningEffort, purpose: probe.purpose } : null,
        };
        if (!probe || probe.model !== "deepseek-flash" || probe.provider !== "deepseek-account" || probe.reasoningEffort !== "high") {
          result.errors.push("生产模型配置未透传给边界替身");
        }
        if (offlineWas === "1") process.env.TIDYWORK_MINUTES_OFFLINE = "1";
        break;
      }
      case "MM-GEN-007": {
        // 生产配置断言：模型名与思考档；离线替身由响应 offline/model 字段标注。
        const modelModule = await import(pathToFileURL(join(PROJECT, "dsh-plugin", "plugin", "lib", "minutes-model.js")).href);
        const model = modelModule.MINUTES_MODEL;
        result.actual = {
          expected_model: def.expect.model,
          expected_effort: def.expect.reasoning_effort,
          production_model: model.model,
          production_effort: model.reasoningEffort,
          offline_stub: process.env.TIDYWORK_MINUTES_OFFLINE === "1",
        };
        if (model.model !== def.expect.model) result.errors.push(`生产模型应为 ${def.expect.model}，实际 ${model.model}`);
        if (model.reasoningEffort !== def.expect.reasoning_effort) result.errors.push(`思考档应为 ${def.expect.reasoning_effort}，实际 ${model.reasoningEffort}`);
        break;
      }
      case "MM-PERS-001": {
        await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK" } });
        const reloaded = await request(route, "GET", "/tidywork-api/meeting-minutes/mt-ended-attended");
        const docs = reloaded.body && reloaded.body.data && reloaded.body.data.documents;
        result.actual = { status: reloaded.status, documents: docs };
        if (!Array.isArray(docs) || !docs.length) result.errors.push("重载入口应能看到持久化的 documents 关联");
        break;
      }
      case "MM-DL-001": {
        const gen = await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK" } });
        const doc = gen.body && gen.body.data && gen.body.data.document;
        if (!doc) { result.errors.push("前置生成未成功，无法校验下载"); break; }
        const res = await request(route, "GET", `/tidywork-api/meeting-minutes/download/${doc.id}`, undefined, { binary: true });
        result.actual = { status: res.status, headers: res.headers };
        const ct = String(res.headers["content-type"] || res.headers["Content-Type"] || "");
        if (!ct.includes("wordprocessingml.document")) result.errors.push(`Content-Type 非 docx: ${ct}`);
        const cd = String(res.headers["content-disposition"] || res.headers["Content-Disposition"] || "");
        if (!/attachment/i.test(cd)) result.errors.push("缺少安全 Content-Disposition(attachment)");
        if (!/\.docx/i.test(cd)) result.errors.push("Content-Disposition 未携带 docx 文件名");
        break;
      }
      case "MM-DL-002": {
        const res = await request(route, "GET", "/tidywork-api/meeting-minutes/download/..%2Fnotes.json");
        result.actual = { status: res.status, body: res.body };
        if (res.status === 200) result.errors.push("路径穿越必须被拒绝");
        break;
      }
      case "MM-DL-003": {
        const res = await request(route, "GET", "/tidywork-api/meeting-minutes/download/doc-not-registered");
        result.actual = { status: res.status, body: res.body };
        if (res.status !== 404) result.errors.push(`未登记文档应 404，实际 ${res.status}`);
        break;
      }
      case "MM-IDM-001": {
        const before = listDocx(minutesDir());
        const first = await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK", key: "idem-001" } });
        const second = await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK", key: "idem-001" } });
        const d1 = first.body && first.body.data && first.body.data.document;
        const d2 = second.body && second.body.data && second.body.data.document;
        const after = listDocx(minutesDir());
        result.actual = { first: d1 && d1.id, second: d2 && d2.id, files: after };
        if (d1 && d2 && d1.id !== d2.id) result.errors.push("相同 idempotency_key 应返回同一文档");
        if (newDocx(after, before).length > 1) result.errors.push("相同 key 不应重复生成多份 docx");
        break;
      }
      case "MM-IDM-002": {
        const before = listDocx(minutesDir());
        await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK", key: "idem-hist-1" } });
        await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK", key: "idem-hist-2" } });
        const files = listDocx(minutesDir());
        result.actual = { files };
        if (newDocx(files, before).length < 2) result.errors.push("不同 key 重复生成应产生新文档");
        break;
      }
      case "MM-RELOAD-001": {
        await request(route, "POST", "/tidywork-api/meeting-minutes/confirm-transcript", {
          meeting_id: "mt-ended-attended", transcript: transcriptText("week.txt"),
        });
        await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "week-complete.json", template_type: "WEEK" } });
        const res = await request(route, "GET", "/tidywork-api/meeting-minutes/mt-ended-attended");
        const data = res.body && res.body.data;
        result.actual = { status: res.status, data };
        if (!data || !data.transcript) result.errors.push("重载后 transcript 应可见");
        if (!data.recommendation) result.errors.push("重载后 recommendation 应可见");
        if (!Array.isArray(data.documents) || !data.documents.length) result.errors.push("重载后 documents 应可见");
        break;
      }
      case "MM-CLN-001": {
        const before = listDocx(minutesDir());
        const res = await request(route, "POST", "/tidywork-api/meeting-minutes/upload", {
          meeting_id: "mt-ended-attended", filename: "fail-audio.mp3", data_base64: Buffer.from("fail").toString("base64"),
        });
        result.actual = { status: res.status, files: listDocx(minutesDir()) };
        if (newDocx(listDocx(minutesDir()), before).length) result.errors.push("转写失败后残留 docx");
        break;
      }
      case "MM-CLN-002": {
        const before = listDocx(minutesDir());
        await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "missing-fields.json", template_type: "WEEK" } });
        result.actual = { files: listDocx(minutesDir()) };
        if (newDocx(listDocx(minutesDir()), before).length) result.errors.push("校验失败后残留半成品 docx");
        break;
      }
      case "MM-CLN-003": {
        await callGenerate({ precondition: { meeting: "mt-ended-attended", payload: "bad-types.json", template_type: "WEEK" } });
        const junk = existsSync(minutesDir()) ? readdirSync(minutesDir(), { recursive: true }).filter((f) => /\.tmp|~$|\.doc$/.test(f)) : [];
        result.actual = { junk, files: listDocx(minutesDir()) };
        if (junk.length) result.errors.push("数据目录残留临时文件: " + junk.join(", "));
        break;
      }
      default:
        result.errors.push("未实现的用例分支: " + def.id);
    }
    }
  } catch (error) {
    result.errors.push("执行异常: " + String(error?.message || error));
  }
  result.duration_ms = Math.round(performance.now() - started);
  finalizeCase(result);
  results.push(result);
}

console.log(JSON.stringify(summarize("check-generation", results), null, 2));
