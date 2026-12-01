# TidyWorky 4.8.0 最终验收报告

- 验收时间：2026-11-28（Asia/Shanghai，UTC+8）
- 项目根：`%USERPROFILE%\Desktop\ai agent项目案例\TidyWorky邮箱模块`
- 被测版本：`@tidywork/dsh-plugin@4.8.0`
- 机器：ZC017DLXU2（Windows NT 10.0.19044）；Node v22.23.2；Python 3.13.18（项目 `.venv`）

## 0. 总结论

> **离线功能、安装副本复验与后端真实运行态 high 链路通过；桌面点击级 UI 验收仍待补验。**

- **通过**：离线契约回归、UI/API/组件渲染检查、会议纪要 80 项套件（连续两轮 80/80）、离线 smoke 与错误分支、真实本地 small ASR 转写；本机两处安装副本在隔离 harness 下的哈希/工具/路由/链路/生产数据一致性复验；1 项 headless low 覆盖层真实导航冒烟；**真实桌面进程上的纪要后端全链路闭环（入口→上传→确认→WEEK 推荐并采纳→真实 high 抽取生成→docx 两次下载同 SHA→重载持久可见）**，生产 high 档纪要模型路径已在真实会话中走过一次。
- **未完成，不得宣称全部验收通过**：
  1. **真实鼠标点击级 UI 未验证**：本轮无桌面 GUI 控制工具，链路由真实进程对外暴露的同一套 HTTP API 驱动；弹窗打开、文件选择器、编辑器、分类控件、下载按钮等点击级交互仍待用户手动或具备 GUI 能力时补验；
  2. 其余 17 项 dsh_headless 真机 Flash 场景未运行；
  3. 干净换机 / 异目录全新安装未复验，本机结果不等于迁移到对方环境已通过；
  4. 真实邮箱同步、RSVP、归档写库链路未连真服务复验。

## 1. 验收范围与约束

- 本轮未重跑完整 80 条契约/legacy 套件以外的全新完整回归；离线路径复用既有 harness 与既有 fixture，由生产离线替身或注入桩驱动。
- 未修改生产代码、未修改测试断言；P0 运行态复验开始前，DSH 已按用户要求于 10:52 完成重启，本轮未停止、未强制结束、未再次重启任何 DSH 进程。
- 未连接 QQ 邮箱/CalDAV，未创建真实腾讯会议，未发送邮件；离线隔离写入只落各 `results/work/<run>/` 与部署复验 `evidence/work/` 隔离目录。
- P0 运行态链路未设置 `TIDYWORK_MINUTES_OFFLINE=1`（会话 shell 该变量为空，证据 `OFFLINE_ENV=[]`），未使用模型/转写替身，未上传音视频；测试文字稿为合成项目周会内容，不含真实个人姓名与邮箱。
- 生产数据基线备份：既有 `backups\20261128-105156\`（重启前 10:51:56）与链路前另存 `backups\pre-run-20261128-110228\`（11:02:28），两份三件套字节一致，说明其间无生产写入。

## 2. 统计结果汇总

| 验证层 | 结果 | 口径 / 拆分 | 模型与链路属性 | 主要证据（相对项目根） |
|---|---:|---|---|---|
| Legacy 契约回归 | **26/26**，0 failed / 0 skipped | 冻结 legacy **24/24**（导航 6 + 邮箱 7 + 归档 11）+ 会议纪要新增 **2/2**（MTG-001、MTG-002） | 离线：模拟邮箱引擎 + 每用例隔离 `TIDYWORK_DATA_DIR`/`DSH_HOME`；未连真实邮箱、未跑真实 Flash | `meeting-minutes-tests/results/final-legacy/reports/legacy-regression-summary.json`、`final-legacy.md`；`DSH工具测试用例/results/final-legacy.md` |
| UI / 导航 / API / 组件渲染 | **67/67**，0 failed | 待办日期过滤 31 + 会议 API 18 + 编辑渲染 6 + 参会人 12 | 离线：真实加载生产 `client.js`/handler 在轻量运行时渲染；无真实 Flash 会话、无真实腾讯建会 | 同上 `legacy-regression-summary.json`（`ui_api.by_script`） |
| 纪要 80 项 · round7 | **80/80**，0 failed / 0 pending / 0 skipped，退出码 0，297.269 s | classification 11 / client-state 2 / confirm 4 / e2e 3 / eligibility 9 / generation 17 / regression 4 / templates 4 / upload 8 / asr-speaker 1 / docx 8 / schema 9 | 离线：生产离线替身/注入桩；未调真实模型额度、未联网下载 ASR 模型 | `meeting-minutes-tests/results/minutes-report-round7.json/.md`、`results/real-asr/post-error-fix/round7-runner.*` |
| 纪要 80 项 · round8 | **80/80**，0 failed / 0 pending / 0 skipped，退出码 0，212.103 s | 同上分组 | 离线，同上 | `meeting-minutes-tests/results/minutes-report-round8.json/.md`、`round8-runner.*` |
| 纪要 80 项 · round5（历史保留） | 79/80，1 failed（`MM-UPL-006`） | ASR 失败响应可操作指引文案边界；round6/7/8 check-upload 均 8/8 通过 | 离线 | `meeting-minutes-tests/results/minutes-report-round5.json/.md` |
| 纪要 80 项 · round6（历史保留） | 79/80，1 failed（`MM-ELIG-004`） | 定性为 harness 跨午夜时间夹具问题，非产品缺陷；仅测试播种动态化，生产代码与断言未改 | 离线 | `meeting-minutes-tests/results/minutes-report-round6.json/.md`、`results/real-asr/post-error-fix/round6-failure-classification.md` |
| 真实 small ASR 转写 | run3 / run4 / **run5 / run6** 四次 `ok=true`，退出码 0，四次转写文本一致 | 修复后批次为 run5/run6 | **真实本地模型**：faster-whisper small、CPU int8，`provider=faster-whisper`、`offline=false`，非 `offline-stub`；样本为真实 WAV | `meeting-minutes-tests/results/real-asr/run3-*`、`run4-*`、`post-error-fix/run5-*`、`run6-*` |
| 422 无效音频探针 | **2/2** | dep-missing → `ASR_DEPENDENCY_MISSING`；runtime-corrupt 损坏 mp3 → `ASR_RUNTIME_ERROR`；均 HTTP 422，不产文档、无残留 docx | 离线 HTTP 桩；错误分支走真实生产代码路径 | `meeting-minutes-tests/results/real-asr/post-error-fix/probe-422-result.json`、`dep-missing-*`、`runtime-corrupt-*` |
| 既有 7 项 smoke | **7/7**，退出码 0，stderr 全空 | 4 node + 3 python；model smoke A 离线替身 200 `offline=true`，B 关闭替身且无 llm 服务 → 422 `MODEL_UNAVAILABLE` | 离线桩驱动 | `meeting-minutes-tests/results/real-asr/post-error-fix/smoke/summary.csv` 及各 `*.meta/.stdout/.stderr` |
| 真实模型冒烟 `FLASH-NAV-001` | **1/1 通过**，20.686 s，1 turn | B 副本 headless **low** 覆盖层；真实工具调用 `tidywork_open_note`；真实用量 input 11798 / output 39 / cacheRead 11520 / total 23357 tokens；会话 `session-fcff60d5-6d82-4e24-af3e-614aa4ce1f3b` | **真实会话**：账号与 `deepseek-flash` 导航通道可用；导航用例未触发纪要抽取/生成 | `meeting-minutes-tests/results/deployment-final/evidence/flash-deployment-smoke.json/.md`、`flash-smoke-events.jsonl`、stdout/stderr 日志 |
| 其余 17 项 dsh_headless 真机 Flash | 未运行 | 需已登录 DSH 账号与 deepseek-flash 额度 | 未进入真实模型调用 | — |
| **真实运行态纪要全链路（P0 恢复）** | 10 步全部 **200**；状态机 `idle → transcript_ready → type_ready → generated`；docx 两次下载同 SHA，重载持久可见 | 真实桌面进程（`http://127.0.0.1:62220`）；`offline=false`，`provider=deepseek-account`、`model=deepseek-flash`、`reasoningEffort=high`；非替身、非音视频 | `meeting-minutes-tests/results/runtime-p0-recovery/runtime-p0-recovery-report.md`、`requests/01…10-*.json`、`chain-state.json`、`data-diff.json`、`docx-inspect.json`、`docx/*` |

## 3. 安装副本部署复验（隔离 harness，非桌面运行态）

副本 A（store / profile dependency 指向）：`%USERPROFILE%\.dsh\plugins\tidywork-plugin`
副本 B（node_modules / 桌面运行加载副本）：`%USERPROFILE%\.dsh\profiles\desktop\node_modules\@tidywork\dsh-plugin`

### 3.1 SHA-256 一致性

| 集合 | 源码文件数 | A 一致 | B 一致 | 缺失 / 差异 |
|---|---:|---:|---:|---|
| 插件包文件 | 20 | **20/20** | **20/20** | 无 |
| meeting-minutes | 14（6 .py + requirements.txt + 7 模板） | **14/14** | **14/14** | 无 |
| engine | 13（12 .py + `run.cmd`） | **13/13** | **13/13** | 无 |
| `config.ini` | 481 字节 | 三侧一致 | 三侧一致 | SHA-256 `261e56b4dce270600715b30e371f5bd699014a9facd3d3a6826e8e513750af3b` |

- A ↔ B 直接互校：**48/48** 文件哈希一致；三侧 `package.json` 版本号均 **4.8.0**。
- Profile dependency / bundle / `pnpm-lock.yaml` 与部署前备份逐字段一致；`desktop\package.json` SHA-256 `9bc2e310…ce29509`。

### 3.2 工具注册表与路由

- A、B 注册表各 **18** 工具，集合完全相等；纪要 2 工具（`tidywork_transcribe_meeting`、`tidywork_generate_meeting_minutes`）在位；manifest `tool_count=18`，`sync_errors: []`。
- 前缀路由 `/tidywork-api`（B、A 一致）；纪要 5 条子路由经 api-client 实测均 **200**：入口 GET、上传、确认稿、生成、下载。

### 3.3 隔离纪要链路

`TIDYWORK_DATA_DIR` 隔离到 `evidence/work/deploy/data-chain`，`TIDYWORK_MINUTES_OFFLINE=1`：

| 步骤 | HTTP | 关键结果 |
|---|---:|---|
| 入口 | 200 | `transcript_ready`，资格 eligible=true |
| 上传文字稿（week.txt） | 200 | `transcript_ready`，源文件名落库 |
| 确认稿 | 200 | `type_ready`，分类推荐 `WEEK / 项目周会`，confidence=medium，conflict=false |
| 生成（**人工改选 REQ**，覆盖 WEEK 推荐） | 200 | `generated`，文档类型取人工选择 **REQ**；`REQ－软件需求规格评审会－2026-08-21.docx`，id `dbaf576b8` |
| 下载 | 200 | 3509 字节，MIME 为 docx；隔离目录落盘 3647 字节 docx |
| 重载入口 | 200 | `type_ready`，历史文档持久可见，`documents=1` |

资格边界快照：已结束已参加 / 已结束已接受 eligible=true；未参加、未开始、进行中 eligible=false，原因文案符合预期。工具直调门槛：未确认（`confirmed=false`）生成被拒；缺 minutes 生成被拒；离线转写返回确定性占位稿，未调真实 ASR。

### 3.4 生产数据完整性

- 生产 **9** 篇笔记：7 篇纪要模板（DISC/REQ/ARCH/WEEK/TECH/RPT/MTG）+ 2 篇无关笔记（`n3273c396`「我的联系人」、`n09a198cf`「未命名笔记」）；模板与无关笔记的内容哈希/长度/类型/rev/版本数/更新时间/标签/标题与审计基线 **0 差异**。
- `notes.json`、`meetings.json`、`todos.json` 整文件 SHA-256 与部署前备份复测一致（冒烟前后各一次）；本轮隔离复验未写生产。

## 4. 真实运行态 P0 闭环（后端链路，非桌面点击）

### 4.1 故障现场与重启对比

- **重启前（旧后端）**：00:48 启动的旧 DSH 进程早于 4.8.0 部署定稿，内存中挂载部署前旧 bundle；同一会议 `md69ac6c0` 的 `GET /tidywork-api/meeting-minutes/md69ac6c0` 落到兜底 **404 `not found`**，面板弹窗显示“纪要信息加载失败：not found”（截图 `screenshots/pre-restart-404-panel.png`）。
- **10:52 重启后**：当前 5 个 `DeepSeek Harness` 进程启动于 2026-11-28 10:52:40–10:52:53，host 进程 **PID 12796**；API 基址从 profile `api-endpoint.txt` 动态读取为 `http://127.0.0.1:62220`（未沿用旧端口 55565）。
- 入口复核：`after-restart-entry.json`（10:55:34）与 `01-get-before.json`（11:07:57）均 **200**，`eligible=true`、`state=idle`、`documents=[]`。
- 副本一致性：A、B `package.json` 均为 `@tidywork/dsh-plugin@4.8.0`，`lib/minutes-model.js` 两侧 SHA-256 一致；本轮未再部署、未再重启。
- 根因置信度边界：磁盘证据支持“旧 bundle 路由未注册”或“旧 bundle 数据目录指向漂移”两种内存态原因，未能二选一；代码层未发现会导致该会议 404 的缺陷，本轮未改任何生产代码。

### 4.2 全链路 HTTP 实录（基址 `http://127.0.0.1:62220`）

| # | 步骤 | 方法 | 路径 | HTTP | 后端状态 / 关键结果 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| 00 | 既有路由只读探针 | GET | `/tidywork-api/{todos,meetings,notes}` | 200/200/200 | 会议 22、笔记 9 | `requests/00-legacy-readonly-probe.json` |
| 01 | 入口快照 | GET | `/meeting-minutes/md69ac6c0` | 200 | `idle` | `01-get-before.json` |
| 02 | 上传真实文字稿（`.txt`，base64；非音频、非离线桩） | POST | `/upload` | 200 | `transcript_ready` | `02-upload.json` |
| 03 | 上传后快照 | GET | 同上 | 200 | `transcript_ready` | `03-get-after-upload.json` |
| 04 | 编辑后确认文字稿（补充“周报已于周五下午汇总发出”） | POST | `/confirm-transcript` | 200 | `type_ready`，返回 recommendation/types | `04-confirm-transcript.json` |
| 05 | 确认后快照 | GET | 同上 | 200 | `type_ready` | `05-get-after-confirm.json` |
| 06 | 确认类型并真实生成（`confirmed=true`，**未传 `minutes`**，走真实模型抽取） | POST | `/generate` | 200 | `generated` | `06-generate.json` |
| 07 | 生成后快照 | GET | 同上 | 200 | `generated`，documents 1 条 | `07-get-after-generate.json` |
| 08 | 第一次下载 docx | GET | `/download/df3bf509e` | 200 | docx MIME，`Content-Length:5426` | `08-download-first.json` |
| 09 | 第二次下载（幂等核验） | GET | `/download/df3bf509e` | 200 | 字节数与 SHA256 与首次一致 | `09-download-redownload.json` |
| 10 | 重开面板等价：重载快照 | GET | 同上 | 200 | `generated`，transcript/recommendation/documents 回读可见 | `10-get-reload.json` |

### 4.3 分类推荐与人工确认

- 推荐 `type=WEEK`（项目周会），`confidence=medium`，`conflict=false`；命中关键词“进度、里程碑、风险、下周计划、阻塞、周报、同步、阶段汇报、验证、周会”共 10 个；会议主题 `2222222` 无关键词命中，未形成冲突。
- 人工动作：**采纳推荐类型**，生成请求 `template_type=WEEK`（未做改选）；七类得分 WEEK 10、RPT 1，其余 0（见 `state.json` 的 `types`）。

### 4.4 生成与模型真实性

- 请求体：`meeting_id`、编辑后确认稿 `transcript`、`template_type=WEEK`、`confirmed=true`、幂等键 `mm-md69ac6c0-20261128110806-feakju`；**未传 `minutes` 对象**，后端必须调用宿主注入的 `llm` 服务真实抽取。
- 生成返回：`state=generated`；文档 `id=df3bf509e`，`template_type=WEEK`。
- 真实性判据：响应 `offline=false`；`model={provider:deepseek-account, model:deepseek-flash, reasoningEffort:high}`；docx 正文不含两条离线替身签名句；正文为语义抽取产物。API 未回传 token 用量，额度级 usage 记录需后续从 DSH 会话日志补充。

### 4.5 docx 完整性

| 项 | 值 |
| --- | --- |
| 文件名 | `WEEK－2222222项目进度同步会议－2026-11-27.docx` |
| 大小 | 5426 字节（两次下载一致） |
| SHA-256 | `8A0264012C558D2D1905178C3C6C710EF4C7F28DC2C23F3A26EA7403EC020702` |
| 正文 | 2289 字、171 段 |
| WEEK 章节 | 7/7：本周进展、核心议题与讨论、决策事项、待办事项、风险与问题、遗留问题、成果应用指引 |
| 校验 | ZIP 可打开、document.xml XML 合法、文件名合规、非空、非离线替身；生产落盘件与证据件 SHA 一致；无临时残留 |

### 4.6 持久化与生产数据差异范围

- 磁盘状态：`…\tidywork\meeting-minutes\md69ac6c0\state.json` 为 `generated`，transcript、recommendation、types、documents、幂等记录齐全；`meetings.json` 中 `md69ac6c0.documents` 新增 1 条关联；重载快照回读同一文档。
- 差异比对（`pre-run-20261128-110228` → 当前，`requests/data-diff.json`）：

| 存储 | 变更前 | 变更后 | 新增 | 删除 | 变更条目 |
| --- | ---: | ---: | --- | --- | --- |
| meetings | 22 | 22 | 无 | 无 | 仅 `md69ac6c0`：`documents` 由 `null` → 1 条 WEEK 文档关联 |
| notes | 9 | 9 | 无 | 无 | 无 |
| todos | 9 | 9 | 无 | 无 | 无 |

- 其余 21 场会议零变更；未创建新会议、未发送邮件。
- **关于纪要笔记**：本轮生产链路未在 `notes.json` 生成独立笔记条目；纪要产物为 docx 文件 + `meeting-minutes/<id>/state.json` + 会议 documents 关联，`notes.json` 中 7 篇模板笔记保持原样。此点只客观记录为产品口径待核对项，**不列为本轮 P0 缺陷**。

### 4.7 UI / 自动化边界（如实声明）

- 本轮会话**没有可用的桌面 GUI 控制工具**，没有、也未伪称在面板上执行真实鼠标点击；未自动打开弹窗、文件选择器、文本编辑器、分类控件或下载按钮。
- 链路驱动方式：直接调用真实 DSH 进程对外暴露的同一套 HTTP API（面板前端 `client.js` 调用的 `/tidywork-api/meeting-minutes/*` 路由），请求体字段与前端 `handleFile / confirmTranscript / generateMinutes` 对齐。
- 只读截图（未抢占鼠标键盘）：`screenshots/pre-chain-desktop.png`、`screenshots/post-chain-desktop.png`，面板均停留在“邮件归档”页，纪要弹窗未被自动化打开。
- 待补点击级验证：会议卡片入口打开弹窗与分阶段渲染；文件选择器上传 `.txt`、编辑器改稿、分类推荐控件与人工改选交互；面板内下载按钮落盘与文档卡片可见性；冲突提示与低置信兜底（MTG）分支界面表现。

## 5. 真实模型口径（含 low 导航冒烟历史）

- 生产纪要模型常量：provider `deepseek-account`，model `deepseek-flash`，**reasoningEffort `high`**（`lib/minutes-model.js`，A/B 哈希随插件 20/20 一致）。
- **high 档纪要抽取/生成路径已在 P0 运行态走通一次**：见第 4.4 节，`offline=false` + 模型三字段 + 正文非占位替身；宿主 `llm` 服务实际可用并返回可解析 JSON。API 未回传 token 用量，额度级证据待补会话日志。
- 历史对照：部署复验阶段的 `FLASH-NAV-001` 跑在 headless **low** 覆盖层，仅导航类真实会话，未触发纪要抽取；该结论作为历史保留，不代表 high 档路径。账号与 `deepseek-flash` 通道经两次真实会话确认可用，未使用替身冒称真实调用。

## 6. 历史失败与修复边界

- `MM-ELIG-004`（round6）：夹具 `mt-ongoing` 写死 2026-11-27 00:00–23:59，跨午夜后生产按“已结束且已参加”返回 `eligible=true`，夹具仍按“进行中”断言。**仅测试侧** `harness/lib/harness.mjs` 播种动态化为当日 `00:00–23:59`；`attend`/`rsvp_status`/`invitees` 等其余字段不变。生产 `minutes.js` 资格逻辑、契约断言 `contract/scenarios.json`、原始夹具 `harness/fixtures/meetings.json` 均未改动。已知边界：当日 23:59:00–23:59:59 最后一分钟内运行该用例仍可能翻为“已结束”。
- `MM-UPL-006`（round5）：ASR 失败响应可操作指引不足；round6/7/8 check-upload 8/8 通过，修复保持有效。
- 本轮未删除或放宽任何既有断言；24 项冻结 legacy 场景与 67 项 UI/API 检查资产保留。

## 7. 环境与依赖

- 用户级环境变量：`TIDYWORK_ENGINE_DIR` → A 副本 `engine`；`TIDYWORK_MINUTES_DIR` → A 副本 `meeting-minutes`；`TIDYWORK_MINUTES_PYTHON` → 项目 `.venv\Scripts\python.exe`；`TIDYWORK_DATA_DIR`/`DSH_HOME`/`DSH_PROFILE` 未设置，由 harness 各自注入隔离值。
- AST 语法解析（`ast.parse`，不写 bytecode、不导入生产模块）：minutes-A 6/6、minutes-B 6/6、engine-A 12/12、engine-B 12/12，语法失败 0。
- `pip check`：**No broken requirements found.**
- ASR 依赖锁定 `meeting-minutes/requirements.txt`：`av==16.1.0,<17`；faster-whisper 1.2.1 / ctranslate2 4.9.1 等配套版本以注释记录。
- **jsonschema 未安装**：`validate_assets.py` 仅执行内置 basic 结构/覆盖校验，未跑完整 JSON Schema 校验；属环境限制，非断言失败。

## 8. 剩余限制与未完成事项

1. **桌面点击级 UI 验收仍待补验**：旧 00:48 进程加载旧后端导致真实纪要入口 404；10:52 真实重启后新 host 进程 PID 12796（API `http://127.0.0.1:62220`），后端链路与真实 high 生成已通过（见第 4 节）。但本轮无 GUI 控制工具，未自动打开弹窗/文件选择器/编辑控件/分类控件/下载按钮；面板交互、文件选择器、编辑器、分类改选、下载按钮与文档卡片可见性等点击级验收，仍待用户手动或具备 GUI 能力时补验。
2. **17 项真机 Flash 场景未运行**；真实 ASR 仅本地 small 样本，未覆盖云端模型与额度场景；P0 high 链路的 token 用量未由 API 回传，额度级证据需从 DSH 会话日志补。
3. **干净换机 / 异目录全新安装未复验**：本机离线结果与本机 A/B 副本复验，不代表对方环境或干净机器通过迁移验收；对方环境须按 `DSH工具测试用例/MIGRATION.md` 验收顺序跑通。
4. 未连接 QQ 邮箱/CalDAV，未创建真实腾讯会议，未发送邮件；真实邮箱同步、RSVP、归档写库链路未在本轮连真服务复验。

## 9. 证据相对路径清单（相对项目根）

- 契约 / legacy：`meeting-minutes-tests/results/final-legacy/reports/legacy-regression-summary.json`、`final-legacy.md`、`legacy-regression-report.md`；`DSH工具测试用例/results/final-legacy.md`、`final-legacy.json`、`minutes-preinstall-26-r2.md`。
- 纪要套件轮次：`meeting-minutes-tests/results/minutes-report-round5.json/.md`、`round6.json/.md`、`round7.json/.md`、`round8.json/.md`；`results/rounds.md`。
- 真实 ASR / 错误分支 / smoke：`meeting-minutes-tests/results/real-asr/run3-*`、`run4-*`、`post-error-fix/run5-*`、`run6-*`、`post-error-fix/closure-summary.md`、`round6-failure-classification.md`、`probe-422-result.json`、`smoke/summary.csv`。
- 部署复验：`meeting-minutes-tests/results/deployment-final/deployment-final-report.md`；`deployment-final/evidence/`（`sha256/summary.json` 与各集合 json/csv、`deployment-harness.json/.mjs`、`registry-B-tools.json`、`production-notes-audit.json`、`model-config.json`、`flash-deployment-smoke.json/.md`、`flash-smoke-events.jsonl`、`process-snapshot.json`、`process-snapshot-after.json`、`env-runtime.json`、`pip-check.txt`）。
- **P0 运行态恢复**：`meeting-minutes-tests/results/runtime-p0-recovery/runtime-p0-recovery-report.md`、`after-restart-entry.json`、`chain-state.json`；`requests/00…10-*.json`、`data-diff.json`、`docx-inspect.json`；`docx/`（首次与重下载两份 docx）；`transcripts/`；`screenshots/`（404 故障、链路前后桌面只读截图）；`run-chain.ps1`、`inspect-docx.py`、`diff-data.py`。
- 自测与迁移口径：`DSH工具测试用例/自测记录.md`、`DSH工具测试用例/MIGRATION.md`、`DSH工具清单.md`。

## 10. 回归包外部前置条件（不随包分发）

- 模型缓存（faster-whisper small 权重、ctranslate2 运行时模型）与项目 `.venv` 不进入回归包；在目标机按 `meeting-minutes/requirements.txt` 独立安装依赖并预置本地模型缓存后，离线替身/错误分支用例可跑，真实 ASR 用例另需模型就位。
- 包内不含生产 `notes.json / meetings.json / todos.json`、部署前备份、`config.ini`（含邮箱凭据）、任何凭据或敏感授权信息。
