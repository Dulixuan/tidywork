# TidyWorky 4.8.1 最终验收报告

- 验收时间：2026-11-28（Asia/Shanghai，UTC+8）
- 项目根：`%USERPROFILE%\Desktop\ai agent项目案例\TidyWorky邮箱模块`
- 被测版本：`@tidywork/dsh-plugin@4.8.1`（项目例会 / REG 命名改造；4.8.0 历史交付保留，见 `TidyWorky-4.8.0-最终验收报告.md`）
- 机器：ZC017DLXU2（Windows NT 10.0.19044）；Node v22.23.2；Python 3.13.18（项目 `.venv`）

## 0. 总结论

> **离线功能、双副本部署复验与后端真实运行态 high 链路通过；桌面点击级 UI 验收仍待补验。**

- **通过**：离线纪要套件 **92/92**（原 80 + 项目例会专项 12）、DSH 契约 **26/26**、UI/API/组件渲染 **67/67**；源码 ↔ 副本 A ↔ 副本 B **48** 文件 SHA 一致、三侧版本 4.8.1、注册表各 18 工具；真实两次重启后，专用合成验收会议上的后端全链路闭环（入口 → 上传 → 确认分类 → 人工确认 → 真实 high 生成 → 双次下载同 SHA → 重载持久可见）；历史 WEEK 文档与生产 notes/todos 只读不变，28 项数据安全检查全部通过。
- **未完成，不得宣称全部验收通过**：
  1. **真实鼠标点击级 UI 未验证**：本轮无桌面 GUI 控制工具，链路由真实进程对外暴露的同一套 HTTP API 驱动；弹窗打开、文件选择器、编辑器、分类控件、下载按钮等点击级交互仍待用户手动或具备 GUI 能力时补验；
  2. 离线 92 套件运行于日期回退补丁之前；补丁后的文件名日期行为仅由真实最终链路验证，**未在修复后再重跑一轮离线 92**；
  3. 其余 17 项 dsh_headless 真机 Flash 场景未运行；真实 ASR 仅本地 small 样本；
  4. 干净换机 / 异目录全新安装未复验；真实邮箱同步、RSVP、归档写库链路未连真服务复验。

## 1. 验收范围与约束

- 离线套件 92/92 为隔离 harness 证据，成功路径由生产离线替身与注入夹具覆盖；本轮未重跑完整离线套件，未改测试断言。
- 4.8.1 真实链路验收中，部署同步、两次真实重启与链路执行发生在验收环节；本报告收尾阶段未停止、未强制结束、未再次重启任何 DSH 进程。
- 生产代码改动仅限 `dsh-plugin/plugin/lib/minutes.js` 文件名组装段的日期回退最小修复（见第 6 节）；未改动既有生产 docx、模板笔记、生产 notes/meetings/todos。
- 真实链路未设 `TIDYWORK_MINUTES_OFFLINE=1`（三级环境均未设置），未使用模型/转写替身；验收会议与转写稿为本地合成，未创建真实腾讯会议、日历事件或邮件。
- 生产写前备份留存于 runtime 证据目录 `backups/`（不随回归包分发）；审计快照与正文留存于 `project-weekly-4.8.1-audit/`（不随回归包分发）。

## 2. 统计结果汇总

| 验证层 | 结果 | 口径 / 拆分 | 模型与链路属性 | 主要证据（相对项目根） |
|---|---:|---|---|---|
| 纪要离线套件 · 4.8.1 | **92/92**，0 failed / 0 pending-integration / 0 skipped，退出码 0，工作目录 `results/work/20261128-150257` | classification 11 / client-state 2 / confirm 4 / e2e 3 / eligibility 9 / generation 17 / project-weekly 9 / regression 4 / templates 4 / upload 8 / asr-speaker 1 / docx 8 / project-weekly-docx 3 / schema 9 | 离线：生产离线替身/注入桩；未调真实模型额度 | `meeting-minutes-tests/results/project-weekly-4.8.1-full-final.json/.md`、`project-weekly-4.8.1-full-legacy.json/.md` |
| 项目例会专项 12 条 | **12/12 passed**（MM-PW-001…012） | 分类兼容/冲突改选/UI 不外显内部码/rev12 顶层正文/初始化幂等/REG 命名与缺输入不虚构/历史只读/六类不误伤 | 离线 | 同上 `project-weekly` 与 `project-weekly-docx` 分组 |
| DSH 契约回归 | **26/26**，0 failed | 冻结 legacy 24 + 会议纪要新增 2（MTG-001、MTG-002） | 离线：模拟邮箱引擎 + 隔离数据目录；未连真实邮箱、未跑真实 Flash | `DSH工具测试用例/results/contract-report.json/.md` |
| UI / 导航 / API / 组件渲染 | **67/67**，0 failed | 4 个 `check-meeting-*.mjs` / `check-todo-date-filters.mjs` | 离线：真实加载生产 `client.js`/handler 轻量运行时渲染 | 同上 `contract-report.json`（`ui_contract`） |
| 双副本部署复验 | 源码 ↔ A ↔ B **48** 文件 SHA 全一致；三侧版本 **4.8.1**；注册表各 **18** 工具、工具名两侧相等；`node --check` / `py_compile` 双侧通过 | 副本 A：`%USERPROFILE%\.dsh\plugins\tidywork-plugin`；副本 B：`profiles\desktop\node_modules\@tidywork\dsh-plugin` | 隔离注册表工作区（独立 `TIDYWORK_DATA_DIR`），不指向生产数据 | `meeting-minutes-tests/results/project-weekly-4.8.1-runtime/diffs/deploy-verify.json`、`registry-AB-tools.json`、`deploy-sync.json` |
| 真实运行态 high 链路（P0 等价验收） | 9 步全部 **200**；`idle → transcript_ready → type_ready → generated`；REG docx 双次下载同 SHA，重载持久可见 | 真实桌面进程 `http://127.0.0.1:53167`；`offline=false`，`deepseek-account/deepseek-flash/high`；非替身、非音视频 | `project-weekly-4.8.1-runtime/requests/01…09-*.json`、`chain-report.json`、`acceptance-docx-inspect.json`、`docx/` |
| 历史 WEEK 文档只读安全 | 旧文档 `df3bf509e` 真实旧入口重下载 200，SHA 与基线、生产文件三者一致 | 5426 字节，未改名、未重写 | 真实下载链路 | `runtime/docx/legacy-WEEK-redownload-df3bf509e.docx`、`requests/safety-check.json` |
| 数据安全 | **28/28 项通过** | 模板笔记 rev12/正文 SHA/updatedAt/versions/tags 逐字段不变；notes 9→9、todos 9→9 哈希不变；会议 22→23 仅新增验收会议 | 只读比对 + 写前备份 | `runtime/requests/safety-check.json` |
| 其余 17 项 dsh_headless 真机 Flash | 未运行 | 需已登录 DSH 账号与 deepseek-flash 额度 | 未进入真实模型调用 | — |

## 3. 命名与模板口径（4.8.1）

1. 内部 `template_type` / `minutes_type` 兼容码仍为 `WEEK`；**用户可见**的界面类型名、模板标题、推荐语、正文、文档元数据与新文件名一律为「项目例会 / REG」，UI 不暴露内部码 WEEK。
2. 新生成 Word 文件：`REG－{核心议题}－{YYYY-MM-DD}.docx`（全角破折号，非法字符清理，同名不覆盖）。
3. 旧「项目周会 / 周会 / 下周计划」仅作为分类兼容关键词；命中后推荐与显示仍为项目例会，不把旧名称回写到任何新展示位。
4. 历史 `WEEK－...docx`、旧 documents 记录与下载保持可读，不改名、不重写。
5. 运行时只读取生产当前顶层 rev12 正文；`versions` 内旧版本正文只作元数据，不参与运行正文选择，禁止回退旧模板。

### 3.1 生产模板基线（只读，未回写）

| 项目 | 值 |
|---|---|
| 模板笔记 id | `n4acc23c1` |
| 顶层标题 | `会议纪要模板－项目例会` |
| rev / updatedAt | `12` / `2026-11-28T11:36:05` |
| minutes_type | `WEEK`（内部兼容码） |
| 顶层正文 SHA256 | `2d7afd0165180b3ecd563915a9b4065970af78977cd80f268cd0759159dc5f87`（1919 字节 / 1149 字符） |
| versions | 9 条旧快照，仅元数据，未提取旧正文 |
| 源码模板 | `meeting-minutes/templates/项目例会.md`，与上述顶层正文逐字节一致（同 SHA） |

## 4. 真实运行态链路（后端 API，非桌面点击）

### 4.1 双副本部署与两次真实重启

- 同步区块：插件 `dsh-plugin/plugin`、`engine/`、`meeting-minutes/`（含新模板 `templates/项目例会.md`）；A/B 各自 `config.ini` 保留未覆盖，两侧 SHA256 `261e56b4dce270600715b30e371f5bd699014a9facd3d3a6826e8e513750af3b`。
- **重启 #1**（加载 4.8.1 双副本）：旧进程（端口 62220，PID 16092/11680/18040/27332/12796）全部退出；新进程端口 `http://127.0.0.1:64440`，PID 22984（主）、14324、24932、25080、20352（host），启动 15:33:45–15:33:50。
- **重启 #2**（加载文件名日期回退补丁）：旧 64440 进程全部退出；新进程端口 `http://127.0.0.1:53167`，**主 PID 10912**、**host PID 16708**（另 24224、19736、19656），启动 15:47:43–15:47:50，host 约第 32 秒绑定新端口并通过就绪探针。
- 两次重启后 `GET /tidywork-api/meetings` 与旧纪要入口 `GET /tidywork-api/meeting-minutes/md69ac6c0` 均 **200**；两轮旧 PID 复核均已不存在。
- 证据：`runtime/process/restart-timeline.json`、`restart-transition.json`、`process-before/pre-stop/after/final.json`；`runtime/requests/pre-restart-*`、`post-restart-*`。

### 4.2 专用验收会议（幂等、合成）

- 固定 id `m481regacceptance`，标题 `4.8.1项目例会真实验收`；`date=2026-11-28`、`time=09:00`、`meeting_end=10:00`（已结束）、`attend=true`、`rsvp_status=已确认参加`、`origin=manual`、`meeting_kind=note`；`join_url`/`tencent_meeting_id`/`meeting_code` 均为空。
- 写前备份三件套到 `backups/pre-run-20261128-153755/`；语义 diff：会议 22 → 23，仅新增该条，无删除，其余既有会议逐条 `changed=[]`。
- 转写稿：`runtime/transcripts/4.8.1项目例会验收转写稿.txt`，含项目进展/讨论要点/一条决策/待办/风险/遗留问题；负责人、截止日期、完成比例等未提供字段明确写「待确认」，无真实人名、邮箱、百分比。

### 4.3 全链路 HTTP 实录（基址 `http://127.0.0.1:53167`）

| # | 步骤 | 方法 | HTTP | 后端状态 / 关键结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| 1 | 入口快照 | GET | 200 | `idle`，`eligible=true` | `requests/01-idle-snapshot.json` |
| 2 | 上传合成 `.txt`（base64，非音频、非替身） | POST `/upload` | 200 | `transcript_ready` | `requests/02-upload.json` |
| 3 | 上传后快照 | GET | 200 | `transcript_ready` | `requests/03-after-upload-snapshot.json` |
| 4 | 编辑确认并分类 | POST `/confirm-transcript` | 200 | `type_ready`；推荐 WEEK / 项目例会，confidence=**high**，conflict=false；枚举 UI 元数据不含「项目周会」 | `requests/04-confirm-classify.json` |
| 5 | 人工确认生成（`template_type=WEEK`、`confirmed=true`、`minutes=null`） | POST `/generate` | 200 | `generated`；幂等键 `acc481-m481regacceptance-02` | `requests/05-generate.json` |
| 6 | 生成后快照 | GET | 200 | `generated`，documents 1 条 | `requests/06-after-generate-snapshot.json` |
| 7 | 第一次下载 docx | GET `/download/d7b30c807` | 200 | 4903 字节，SHA `1f4aecf0…2133` | `requests/07-download-1.json` |
| 8 | 第二次下载（幂等核验） | GET `/download/d7b30c807` | 200 | 字节数与 SHA 与首次一致 | `requests/08-download-2.json` |
| 9 | 重载快照 | GET | 200 | `generated`，transcript/recommendation/documents 回读可见 | `requests/09-reload-snapshot.json` |

### 4.4 生成与模型真实性

- 请求未传 `minutes` 对象（`minutes:null`，`minutes_omitted:true`），后端必须调用宿主注入的 `llm` 服务真实抽取。
- 生成回包：`offline=false`；`model={provider:deepseek-account, model:deepseek-flash, reasoningEffort:high}`；未启用离线替身。
- **token 用量**：生成接口回包未携带 usage / 用量字段；本轮不伪造用量数据，额度级 usage 需后续从 DSH 宿主会话日志核对。

### 4.5 最终验收文档

| 项 | 值 |
|---|---|
| 文档 id | `d7b30c807` |
| 文件名 | `REG－4.8.1项目例会真实验收－2026-11-28.docx` |
| 大小 | 4903 字节（两次下载一致） |
| SHA-256 | `1f4aecf010937a7ad3c226e24ca73a9eb2f7e44db38ecf5f2a322837488e2133` |
| 章节 | 项目进展、核心议题与讨论、决策事项、待办事项、风险与问题、遗留问题、成果应用指引（`sections_missing=[]`） |
| 旧模板痕迹 | 未检出「本周进展 / 下周重点 / 项目周会 / 下周计划」 |
| 不虚构 | 未检出转写稿之外的具体人名、邮箱、百分比、具体日期；负责人/截止日期/决策人保持「待确认」；未知参会人以「讲话人A」占位 |
| 命名契约 | 符合 `^(DISC|REQ|ARCH|REG|TECH|RPT|MTG)－…－\d{4}-\d{2}-\d{2}\.docx$` |
| 生产落盘 | `…\tidywork\meeting-minutes\m481regacceptance\documents\REG－4.8.1项目例会真实验收－2026-11-28.docx` |

### 4.6 历史 WEEK 文档只读核验

- 旧文档 `df3bf509e`：`WEEK－2222222项目进度同步会议－2026-11-27.docx`，5426 字节，生产 SHA `8a0264012c558d2d1905178c3c6c710ef4c7f28dc2c23f3a26ea7403ec020702`。
- 经真实旧下载入口 `GET /tidywork-api/meeting-minutes/download/df3bf509e` 重新下载（200），落盘 `runtime/docx/legacy-WEEK-redownload-df3bf509e.docx`，SHA 与基线、生产文件三者一致；下载后生产文件哈希仍不变。未复用 `md69ac6c0` 生成新文档。

### 4.7 生产数据差异范围

| 存储 | 变更前 | 变更后 | 变更条目 |
| --- | ---: | ---: | --- |
| meetings | 22 | 23 | 仅新增 `m481regacceptance`；无删除；其余既有会议 `changed=[]` |
| notes | 9 | 9 | 无变更，文件 SHA `e58f475f5e91330af23898441d952028f9fa4bf3611f6eacddda90e385f9222f` |
| todos | 9 | 9 | 无变更，文件 SHA `1ad3200268931023b2f83e7d32a63cd940d8d731e63a945c8db10cd2a72e8291` |

- 模板笔记 `n4acc23c1` 的 content/rev/updatedAt/versions/tags 本轮均未修改；运行正文取自顶层 content，versions 旧正文未被选中。

### 4.8 UI / 自动化边界（如实声明）

- 本轮会话**没有桌面 GUI 控制工具**，未执行任何真实鼠标/界面点击；未自动打开弹窗、文件选择器、文本编辑器、分类控件或下载按钮。
- 链路驱动方式：直接调用真实 DSH 进程对外暴露的同一套 HTTP API（面板前端调用的 `/tidywork-api/meeting-minutes/*` 路由），请求体字段与前端处理函数对齐。
- 待补点击级验证：会议卡片入口打开弹窗与分阶段渲染；文件选择器上传 `.txt`、编辑器改稿、分类推荐控件与人工改选交互；面板内下载按钮落盘与文档卡片可见性；冲突提示与低置信兜底分支界面表现。

## 5. 真实模型口径

- 生产纪要模型常量：provider `deepseek-account`，model `deepseek-flash`，**reasoningEffort `high`**（`lib/minutes-model.js`，三侧哈希一致）。
- 4.8.1 真实链路 high 档抽取/生成路径已在真实本机进程走过一次：`offline=false` + 模型三字段 + 正文非占位替身（见 4.4、4.5）。API 未回传 token 用量，额度级证据待补宿主日志。
- 历史对照：4.8.0 阶段 `FLASH-NAV-001` 为 headless **low** 覆盖层导航类真实会话，未触发纪要抽取；该结论作为历史保留。账号与 `deepseek-flash` 通道经真实会话确认可用，未使用替身冒称真实调用。

## 6. 缺陷与最小修复边界

### 6.1 首轮真实生成暴露的缺陷

- 首轮文档 `d60e736e8`，文件名 `REG－4.8.1项目例会真实验收－【时间待确认】.docx`（5645 字节，SHA256 `732b6edae65a376ca00a9b79e985852fd9b58a5423b97d0ff1a599613b82d1b7`）。
- 转写稿未提供会议时间，模型按口径在 `meta.meeting_time` 填 `【时间待确认】`；文件名日期回退逻辑未校验日期格式，把占位符写进日期槽，违反 `YYYY-MM-DD` 命名契约。
- 首轮响应、两次下载件与现场原样归档于 `runtime/run1-defect/`，未手工改写其 docx 冒充成功。

### 6.2 最小修复

- 位置：`dsh-plugin/plugin/lib/minutes.js` 文件名组装段。
- 修复：日期段先正则校验 `^\d{4}-\d{2}-\d{2}$`；不合法时回落 `meet.date`，仍不合法再兜底当天日期。正文 `会议时间` 仍保留 `【时间待确认】` 占位（缺省字段不臆造），仅文件名日期槽保证合法日期。
- 修复后：重新同步 A/B（三侧 SHA 再次一致）、第二次真实重启、新幂等键 `acc481-m481regacceptance-02` 重新生成；首轮缺陷产物在生产侧备份后复位，证据保留于 `backups/pre-rerun-20261128-155200/acceptance/` 与 `run1-defect/`。修复说明：`runtime/diffs/fixes.md`。
- **口径限制**：离线 92 套件在修复前运行；修复后未再重跑一轮离线 92，补丁后的日期槽行为以 4.8.1 真实最终链路为证据。
- 历史遗留（4.8.0，保留不改）：`MM-ELIG-004` 为 harness 跨午夜夹具问题，仅测试侧播种动态化；`MM-UPL-006` 为 ASR 失败指引文案边界，后续轮次保持通过。

## 7. 环境与依赖

- 用户级环境变量：`TIDYWORK_ENGINE_DIR` → A 副本 `engine`；`TIDYWORK_MINUTES_DIR` → A 副本 `meeting-minutes`；`TIDYWORK_MINUTES_PYTHON` → 项目 `.venv\Scripts\python.exe`；隔离运行时由 harness 各自注入 `TIDYWORK_DATA_DIR`/`DSH_HOME`。
- `meeting-minutes/requirements.txt` 锁定 `av==16.1.0,<17`；faster-whisper 1.2.1 / ctranslate2 4.9.1 等配套版本以注释记录；`pip check` 无破损依赖。
- **jsonschema 未安装**：资产校验仅执行内置 basic 结构/覆盖校验，未跑完整 JSON Schema 校验；属环境限制，非断言失败。

## 8. 剩余限制与未完成事项

1. **桌面点击级 UI 验收仍待补验**：见 4.8；本轮无 GUI 控制工具，真实进程 API 通过不等于真实鼠标点击 UI 通过。
2. **离线 92 未在补丁后重跑**：日期回退补丁后的离线套件回归需后续补跑；当前补丁证据仅来自真实最终链路。
3. **17 项真机 Flash 场景未运行**；真实 ASR 仅本地 small 样本；生成链路 token 用量未由 API 回传。
4. **干净换机 / 异目录全新安装未复验**：本机离线结果、本机 A/B 副本复验与本机真实进程链路，不代表对方环境或干净机器通过迁移验收；对方环境须按 `DSH工具测试用例/MIGRATION.md` 验收顺序跑通。
5. 未连接 QQ 邮箱/CalDAV，未创建真实腾讯会议，未发送邮件；真实邮箱同步、RSVP、归档写库链路未在本轮连真服务复验。
6. 两份休眠旧模板文件待人工清理（自动化删除被真实确认弹窗超时阻塞，未执行，未用复制覆盖/改名绕写）：`meeting-minutes/templates/项目周会.md`、`meeting-minutes-tests/.reference/templates/项目周会.md`；当前注册表、播种逻辑、契约与夹具均只指向 `项目例会.md`。

## 9. 证据相对路径清单（相对项目根）

- 离线套件：`meeting-minutes-tests/results/project-weekly-4.8.1-full-final.json/.md`、`project-weekly-4.8.1-full-legacy.json/.md`（canonical 92/92；专项批次中间轮 `pw.json` 因遗留 work 基线目录缺失导致 MM-PW-011 首跑未通过，隔离重跑 `pw11.json/.md` 通过，最终全量 `full-final` 12 条专项全部 passed；中间轮报告不随回归包分发）。
- 契约 / UI：`DSH工具测试用例/results/contract-report.json/.md`。
- 实现报告与改动前哈希基线：`meeting-minutes-tests/results/project-weekly-4.8.1/project-weekly-4.8.1-implementation-report.md`、`legacy-baseline-sha256.json`。
- 运行态证据：`meeting-minutes-tests/results/project-weekly-4.8.1-runtime/runtime-report.md`；`diffs/deploy-verify.json`、`deploy-sync.json`、`registry-AB-tools.json`、`fixes.md`；`process/`；`requests/01…09-*.json`、`04-confirm-classify.json`、`05-generate.json`、`chain-report.json`、`safety-check.json`、`acceptance-docx-inspect.json`、`seed-report.json`；`docx/REG-acceptance-download-1.docx`、`docx/REG-acceptance-download-2.docx`、`docx/legacy-WEEK-redownload-df3bf509e.docx`；`transcripts/`；`scripts/`；`evidence-manifest.json`。
- 审计基线（本地只读，不随回归包分发）：`meeting-minutes-tests/results/project-weekly-4.8.1-audit/`。
- 4.8.0 历史交付：`TidyWorky-4.8.0-最终验收报告.md`、`TidyWorky-4.8.0-最终回归包.zip`、`meeting-minutes-tests/results/runtime-p0-recovery/`。
- 自测与迁移口径：`DSH工具测试用例/自测记录.md`、`DSH工具测试用例/MIGRATION.md`、`DSH工具清单.md`。

## 10. 回归包外部前置条件（不随包分发）

- 模型缓存（faster-whisper small 权重、ctranslate2 运行时模型）与项目 `.venv` 不进入回归包；在目标机按 `meeting-minutes/requirements.txt` 独立安装依赖并预置本地模型缓存后，离线替身/错误分支用例可跑，真实 ASR 用例另需模型就位。
- 包内不含生产 `notes.json / meetings.json / todos.json`、生产写前备份、审计快照与正文、`config.ini`（含邮箱凭据）、首轮缺陷 docx、任何凭据或敏感授权信息。
