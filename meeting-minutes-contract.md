# 会议纪要第一阶段接口契约（实现冻结版）

## 类型

| code | 名称 | 模板笔记精确标题 |
|---|---|---|
| DISC | 需求讨论会 | 会议纪要模板－需求讨论会 |
| REQ | 需求评审会 | 会议纪要模板－需求评审会 |
| ARCH | 架构评审会 | 会议纪要模板－架构评审会 |
| WEEK（内部兼容码） | 项目例会 | 会议纪要模板－项目例会（文件名前缀 REG） |
| TECH | 技术方案讨论 | 会议纪要模板－技术方案讨论 |
| RPT | 汇报版 | 会议纪要模板－汇报版 |
| MTG | 通用会议 | 会议纪要模板－通用会议 |

所有模板笔记具有且只依赖精确标签 `会议纪要模板` 做导航，再按精确标题读取完整 Markdown 正文。标题若实现中发现与原始资料冲突，以保持七类一一对应、精确读取和幂等为准，并在返回值中暴露实际标题。

## 前端 HTTP API

所有 JSON 非下载响应使用 `{ ok: boolean, data?: object, error?: string }`。失败同时返回合适 HTTP 状态与可操作的错误说明。

### GET `/tidywork-api/meeting-minutes/<meeting_id>`
返回 `{ meeting_id, eligible, state, transcript, recommendation, documents }`。documents 项至少含 `{ id, filename, template_type, created_at, download_url }`。历史文档不可被模板后续修改。

### POST `/tidywork-api/meeting-minutes/upload`
请求 `{ meeting_id, filename, data_base64 }`。
- 文字稿 `.txt/.md/.text`：UTF-8 解码，直接返回 `state="transcript_ready"` 与 `transcript`；不得生成纪要或分类后再直接生成。
- 音视频 `.mp3/.wav/.m4a/.mp4/.mov/.avi/.mkv/.flac/.aac/.ogg/.webm`：自动调用真实转写提供者，成功后同样只返回 `transcript_ready` 和 transcript。
- 转写结果若有真实 segments，可保留 `segments: [{start,end,speaker,text}]`；没有说话人信息时 speaker 为 null，禁止伪造。
- 返回 `{ meeting_id, state, transcript, segments, documents }`，不自动返回生成文档。

### POST `/tidywork-api/meeting-minutes/confirm-transcript`
请求 `{ meeting_id, transcript }`。保存用户确认稿，自动分类但不生成 Word。返回 `{ state:"type_ready", transcript, recommendation, types }`。
recommendation 至少含 `{ type, type_name, confidence, reasons:string[], conflict:boolean, conflict_message, template_title }`。不确定时 type=MTG、confidence=low，并明确提示。主题与正文明显冲突 conflict=true。

### POST `/tidywork-api/meeting-minutes/generate`
请求 `{ meeting_id, transcript, template_type, confirmed:true, idempotency_key?:string }`。只有 confirmed=true 才执行。人工传入的 template_type 优先于推荐。调用真实配置的 DeepSeek v4.1 Flash / `deepseek-flash`、高思考模式完成语义提取；Python 校验统一 JSON 并渲染标准 docx。成功返回 `{ state:"generated", document, recommendation }`；document 字段同上。相同 idempotency_key 重复请求返回同一文档，不重复生成。不得用固定纪要冒充模型结果。

### GET `/tidywork-api/meeting-minutes/download/<document_id>`
返回真实 `application/vnd.openxmlformats-officedocument.wordprocessingml.document` 文件，带安全 Content-Disposition。只能读取本会议数据目录中已登记的 docx，禁止路径穿越。

## 两个 DSH 工具

1. `tidywork_transcribe_meeting`
   - 参数至少 `file_path`，可选 `language`、`meeting_id`。
   - 只做音视频转文字稿，不生成纪要。真实提供者未配置或依赖缺失时返回明确错误与配置方法。
2. `tidywork_generate_meeting_minutes`
   - 参数至少 `meeting_id`、`transcript`、`template_type`、`confirmed`，以及模型按模板提取的 `minutes` 对象。
   - 未确认或 minutes 缺失时不生成；minutes 缺失可返回所选模板全文与统一 JSON 要求供模型下一次调用。
   - confirmed=true 且 minutes 完整时，Python 校验、渲染 docx 并持久关联会议。人工类型优先。

## 参会资格与状态

入口和后端都必须校验：会议结束时间早于当前时间，且用户已参加（attend=true 且 rsvp_status 不是 declined/未参加；兼容已确认参加/accepted）。未开始、进行中、已结束未参加均不允许生成。后端不能信任前端传入资格。

## 模型与离线测试

生产模型固定 `deepseek-flash`（DeepSeek v4.1 Flash），`reasoningEffort:"high"`。不得修改成其他模型或较低档位。离线测试通过显式环境变量注入确定性模型/转写替身，生产默认绝不启用替身；测试报告区分真实路径与离线替身路径。

## 文件与存储

- Python 引擎和原始模板：主项目 `meeting-minutes/`。
- 运行数据：`<TIDYWORK_DATA_DIR>/meeting-minutes/<meeting_id>/`，所有测试使用隔离 TIDYWORK_DATA_DIR。
- 会议条目持久保存 documents 关联；docx 文件名 `{前缀}－{核心议题}－{YYYY-MM-DD}.docx`，清理非法文件名字符并避免重名覆盖。
- 七类共用标准 Word 字体、字号、页边距、标题、正文、列表、表格样式；仅章节与表格字段随类型变化。
