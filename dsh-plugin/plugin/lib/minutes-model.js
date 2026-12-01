// 会议纪要：真实模型集成（DeepSeek v4.1 Flash / deepseek-flash，高思考档位）。
//
// 生产路径：通过宿主注入的 `llm` 服务一次性调用真实模型，按模板抽取统一 JSON；
// 不允许用关键词拼接的固定纪要冒充模型结果。服务缺失/调用失败时抛出可操作错误，
// 不伪造成功。离线确定性替身只在显式测试环境变量 TIDYWORK_MINUTES_OFFLINE=1 开启。

const MINUTES_MODEL = {
  provider: "deepseek-account",
  model: "deepseek-flash",
  reasoningEffort: "high"
};

class MinutesError extends Error {
  constructor(message, code = "MINUTES_ERROR") {
    super(message);
    this.code = code;
    this.name = "MinutesError";
  }
}

function offlineEnabled() {
  return ["1", "true", "yes", "on"].indexOf(String(process.env.TIDYWORK_MINUTES_OFFLINE || "").trim().toLowerCase()) >= 0;
}

const SCHEMA_GUIDE = `输出必须是一个合法 JSON 对象（不要 Markdown 代码块以外的解释文字），结构如下：
{
  "meta": {
    "meeting_type": "类型中文名",
    "meeting_time": "YYYY-MM-DD HH:MM",
    "participants": ["参会人"],
    "recorder": "AI生成（建议人工确认）",
    "version": "v1.0",
    "project": "关联项目"
  },
  "document_title": "完整会议标题（不带类型缩写）",
  "executive_summary": {
    "meeting_topic": "一句话概括",
    "key_issues": ["核心问题1", "核心问题2"],
    "consensus": "主要共识",
    "next_focus": "下一步重点",
    "review_result": "评审类会议填 通过/有条件通过/不通过，否则省略"
  },
  "background": "背景与目标（纯文本）",
  "topics": [{ "id": "T1", "title": "议题名", "discussion": "完整讨论要点，不得一句话概括", "decisions": "相关决策", "pending": "待确认" }],
  "decisions": [{ "id": "D1", "content": "决策内容", "basis": "决策依据", "impact": "影响范围", "decision_maker": "决策人" }],
  "action_items": [{ "id": "A1", "task": "任务", "owner": "负责人", "deadline": "截止日期", "priority": "高/中/低" }],
  "risks": [{ "risk": "风险描述", "severity": "高/中/低", "impact": "影响范围", "mitigation": "缓解措施", "owner": "负责人", "status": "跟进中" }],
  "open_issues": ["遗留问题逐条"],
  "downstream_mapping": [{ "stage": "工作环节", "topic_ids": ["T1"], "content": "关键输入", "doc_type": "文档类型" }],
  "attachments": ["附件说明"]
}
可按模板类型补充对应章节数组（requirements/scenarios/rules/clarifications/functional_review/
nonfunctional_review/acceptance/solution_compare/recommended_solution/tech_risks/progress/
agreements/action_plan/questions）；未出现的章节可省略。同一内容只归入最匹配的单一章节，
不要在决策、待办、风险、遗留问题之间重复。`;

function buildSystemPrompt(templateType, templateBody) {
  const tpl = templateBody ? `\n本次使用的模板正文如下，请按其章节与表格字段组织内容：\n\n${templateBody}\n` : "";
  return [
    "你是金融科技项目会议纪要生成专家。基于会议转写稿做语义抽取，输出结构化纪要 JSON。",
    "要求：保留完整讨论要点，不得简化为一句话；口语化表达转为专业书面语；",
    "无法识别的人员标注“讲话人A/B/C”，无法确定的时间标注“【时间待确认】”，负责人/截止日期缺失填“待确认”。",
    SCHEMA_GUIDE,
    tpl,
    `目标模板类型代码：${templateType || "MTG"}。`
  ].filter(Boolean).join("\n");
}

function extractJson(text) {
  if (!text) throw new MinutesError("模型返回内容为空。", "MODEL_OUTPUT_EMPTY");
  let raw = String(text).trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) raw = fence[1].trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new MinutesError("模型返回内容不是合法 JSON 对象。", "MODEL_OUTPUT_INVALID");
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (error) {
    throw new MinutesError("模型 JSON 解析失败：" + (error && error.message || error), "MODEL_OUTPUT_INVALID");
  }
}

/** 从宿主上下文解析 llm 服务（cordis 服务名 `llm`，见 dsh-llm 与 dsh-acp 源码）。 */
function resolveLlm(ctx) {
  if (!ctx) return null;
  const fromGetter = typeof ctx.get === "function" ? ctx.get("llm", false) : null;
  const llm = fromGetter ?? ctx.llm ?? null;
  return llm && typeof llm.stream === "function" ? llm : null;
}

async function consumeStream(llm, options) {
  const chunks = [];
  let finish;
  const stream = llm.stream(options);
  for await (const chunk of stream) {
    if (!chunk) continue;
    if (chunk.type === "text-delta" && typeof chunk.text === "string") chunks.push(chunk.text);
    else if (chunk.type === "finish") finish = chunk.reason;
  }
  if (finish && (finish.kind === "error" || finish.kind === "aborted")) {
    const failure = finish.failure || {};
    const detail = failure.message || failure.code || finish.kind;
    throw new MinutesError(
      `模型流以 ${finish.kind} 结束：${detail}`,
      finish.kind === "aborted" ? "MODEL_CALL_ABORTED" : "MODEL_CALL_FAILED"
    );
  }
  return chunks.join("");
}

function buildOfflineMinutes({ transcript, templateType, meetingTitle }) {
  const summary = "【离线替身】测试环境生成的占位纪要，未调用真实模型语义抽取。";
  return {
    meta: {
      meeting_type: "通用会议",
      meeting_time: "",
      participants: [],
      recorder: "AI生成（建议人工确认）",
      version: "v1.0",
      project: ""
    },
    document_title: meetingTitle || "离线替身会议纪要",
    executive_summary: {
      meeting_topic: summary,
      key_issues: ["离线测试替身：请在生产环境使用真实模型重新生成。"],
      consensus: "",
      next_focus: "",
      review_result: null
    },
    background: "",
    topics: [{ id: "T1", title: "转写摘要", discussion: String(transcript || "").slice(0, 500), decisions: "", pending: "" }],
    decisions: [],
    action_items: [],
    risks: [],
    open_issues: ["离线替身纪要，需在真实模型环境下重新抽取确认。"],
    downstream_mapping: [],
    attachments: []
  };
}

/**
 * 调用真实模型抽取纪要 JSON。
 * @param {object} p
 * @param {any} p.ctx 宿主上下文（可取 llm 服务）
 * @param {string} p.transcript 转写稿
 * @param {string} p.templateType 模板代码
 * @param {string} [p.templateBody] 模板正文
 * @param {string} [p.meetingTitle] 会议标题
 * @returns {Promise<{minutes:object, offline:boolean, model:object}>}
 */
export async function extractMinutesFromModel({ ctx, transcript, templateType, templateBody, meetingTitle }) {
  if (offlineEnabled()) {
    return {
      minutes: buildOfflineMinutes({ transcript, templateType, meetingTitle }),
      offline: true,
      model: { ...MINUTES_MODEL, stub: "offline" }
    };
  }

  const llm = resolveLlm(ctx);
  if (!llm) {
    throw new MinutesError(
      "当前运行环境未注入 llm 模型服务，无法调用真实模型生成纪要。请在 DSH 桌面端运行；" +
      "隔离测试可显式设置环境变量 TIDYWORK_MINUTES_OFFLINE=1 启用离线替身。",
      "MODEL_UNAVAILABLE"
    );
  }

  const system = buildSystemPrompt(templateType, templateBody);
  const userContent = [
    `会议标题：${meetingTitle || "（未提供）"}`,
    `模板类型：${templateType || "MTG"}`,
    "会议转写稿如下：",
    "",
    String(transcript || "")
  ].join("\n");

  let text;
  try {
    text = await consumeStream(llm, {
      provider: MINUTES_MODEL.provider,
      model: MINUTES_MODEL.model,
      reasoningEffort: MINUTES_MODEL.reasoningEffort,
      system,
      messages: [{ role: "user", content: [{ type: "text", text: userContent }] }],
      purpose: "meeting-minutes-extraction"
    });
  } catch (error) {
    throw new MinutesError("模型调用失败：" + (error && error.message || error), "MODEL_CALL_FAILED");
  }

  const minutes = extractJson(text);
  return { minutes, offline: false, model: { ...MINUTES_MODEL } };
}

export { MINUTES_MODEL, MinutesError, offlineEnabled };
