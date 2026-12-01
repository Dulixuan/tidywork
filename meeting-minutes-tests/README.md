# 会议纪要第一阶段离线测试套件（meeting-minutes-tests）

> 本目录是会议纪要功能的**离线测试 harness**，只新建本目录内文件，**不修改任何生产代码**。
> 测试通过隔离 ctx/HTTP 桩真实加载生产插件 `dsh-plugin/plugin/lib/index.js`、真实调用生产工具与路由 handler、
> 真实执行生产 Python 引擎（classify / validate / render）；不做静态关键字充数。
> 生产代码尚未完成或离线环境无法覆盖的分支标 `pending-integration`，**断言原样保留、不放宽**。

## 1. 运行方式（一命令）

```powershell
# 在 meeting-minutes-tests 目录下
python run_minutes_tests.py
```

常用参数：

```powershell
python run_minutes_tests.py --group eligibility      # 只跑某一分组（可重复）
python run_minutes_tests.py --case MM-ELIG-001         # 只跑指定用例（可重复）
python run_minutes_tests.py --strict-pending          # 联调收尾阶段：待联调项也计为失败
python run_minutes_tests.py --with-legacy             # 额外执行既有 DSH 契约回归套件（见第 6 节说明）
```

- Node 检查：`harness/checks/check-*.mjs`（真实加载生产插件，调用真实工具注册与路由 handler）。
- Python 检查：`harness/checks/check-docx.py`（纯标准库 zipfile + XML 解析；优先调生产引擎 render）。
- 运行环境：Node.js 22、Python 3.10+；检查脚本不依赖第三方包（python-docx / jsonschema 均未使用）。

## 2. 输出与机器可读结果

| 产物 | 说明 |
|---|---|
| `results/minutes-report.json` | 机器可读汇总：每用例 `status / expected / actual / errors / probe / duration_ms`，分组计数、隔离环境与替身标记、基线信息 |
| `results/minutes-report.md` | 人读摘要表 |
| `results/work/<run-id>/` | 每次运行的隔离数据目录（`TIDYWORK_DATA_DIR`）、隔离 DSH_HOME、参考渲染 docx |

状态口径（`reference` / `pending-integration` 不计入验收通过）：

| status | 含义 |
|---|---|
| `passed` | 生产代码已落地且断言通过（docx 用例 `actual.tier=production` 表示由生产引擎渲染） |
| `failed` | 生产代码已落地但断言不通过（真实缺陷，保留 actual vs expected，不得放宽） |
| `pending-integration` | 离线环境无法覆盖、或生产面板渲染断言尚未落地；预期断言原样保留 |
| `skipped` | 环境不具备 |

退出码：`0` 无 `failed`；`1` 存在 `failed`（或 `--strict-pending` 下存在 `pending-integration`）；`2` 目录/资产错误。

### 实测结果（当前 canonical：round7 / round8，2026-11-28）

- 总计 **80** 条用例；两轮干净隔离运行一致：**80 passed / 0 failed / 0 pending-integration / 0 skipped**，退出码 0；逐轮 JSON/MD 见 `results/minutes-report-round7.*`、`round8.*`，汇总比对见 `results/rounds.md`。
- **4.8.1 项目例会改造后**：用例由 80 条扩至 **92** 条（新增 12 条 `project-weekly` 专项），离线全套 **92 passed / 0 failed / 0 pending-integration / 0 skipped**，退出码 0；报告见 `results/project-weekly-4.8.1-full.*`，既有 DSH 契约 26/26、UI/API/组件 67/67 复核通过。
- 历史基线：round1/2 为早期 71 口径（68 冻结场景 + 3 条合成用例，3 项 pending-integration）；round3/4 补齐面板渲染与模型边界检查后达 80/80；round5/6 各 1 项失败已原样保留为历史，未覆盖或放宽断言。
- 七类 docx 全部由**生产引擎**渲染并通过 ZIP/XML/章节/条目一致性/命名检查；参考渲染器仅在生产 render 不可用时兜底，兜底结果标 `tier=reference`，不计验收。

## 3. 隔离与离线替身（不触碰真实服务）

运行器为每次装配独立 `TIDYWORK_DATA_DIR`（`results/work/<run-id>/data/`），所有会议/笔记/清单写入只落该目录；另起隔离 `DSH_HOME` / `DSH_PROFILE`。

| 环境变量 | 用途 |
|---|---|
| `TIDYWORK_DATA_DIR` | 隔离数据目录（会议/笔记/清单/纪要文档全部只写这里） |
| `DSH_HOME` / `DSH_PROFILE` | 隔离 DSH 主目录与 profile，不读真实配置 |
| `TIDYWORK_PLUGIN_ENTRY` | 生产插件入口（默认 `../dsh-plugin/plugin/lib/index.js`） |
| `TIDYWORK_MINUTES_OFFLINE=1` | 生产离线替身开关：**按用例按需开启**；默认关闭 |
| `TIDYWORK_ENGINE_DIR` | 引擎目录覆盖（默认指向生产 `meeting-minutes/`） |
| `TIDYWORK_PYTHON` | Python 解释器覆盖 |

替身定位：

- **生产离线替身为主**：转写/模型抽取的成功路径走生产内置离线 stub（`TIDYWORK_MINUTES_OFFLINE=1`），确定性输出、不调用真实额度。
- `harness/stubs/mock_transcriber.py`、`mock_model.py`、`mock_engine_run.py` 为**参考兜底/对照**实现，不替代生产 stub；成功路径断言以生产代码真实行为为准。
- 失败路径保持替身关闭：走真实依赖缺失（`ASR_DEPENDENCY_MISSING`，附 pip 安装与模型配置提示）、模型不可用（`MODEL_UNAVAILABLE`）等可操作错误分支。

**本套件不做**：不连接邮箱、不调用真实模型额度、不访问音频云转写服务、不新建会议、不发送邮件、不读写真实 `notes.json` / `meetings.json`。

## 4. 目录结构

```
meeting-minutes-tests/
├─ README.md                         # 本文件：测试计划、运行方式、报告规范、联调注意事项
├─ run_minutes_tests.py              # 一命令运行器 + 报告汇总（--group/--case/--strict-pending/--with-legacy）
├─ contract/
│  ├─ types.json                     # 七类类型码/名称/精确标题/关键词/章节/扩展名/命名正则（契约冻结副本）
│  ├─ minutes-schema.json            # 统一 minutes 中间态 JSON Schema（离线附加严格基线）
│  └─ scenarios.json                 # 80 条机器可读场景：前置、调用、预期断言、探针、标签
├─ harness/
│  ├─ register-plugin.mjs             # 隔离 ctx 桩加载生产插件，收集 tools/routes/workspaces；源码探针扫描 lib/*.js
│  ├─ api-client.mjs                 # HTTP req/res 桩（JSON 与二进制下载），复用生产 handler
│  ├─ lib/
│  │  ├─ harness.mjs                 # 夹具播种、探针、断言、结果汇总共享库
│  │  ├─ minutes_validator.py        # 统一 JSON 严格校验器（纯标准库）
│  │  ├─ reference_docx.py            # 参考 OOXML 渲染器（仅兜底验证检查器/夹具，不替代生产渲染）
│  │  └─ docx_inspect.py             # docx ZIP/XML/部件/章节/条目一致性/命名检查器
│  ├─ stubs/                         # 参考兜底替身（见上节定位说明）
│  ├─ fixtures/
│  │  ├─ meetings.json               # 资格状态 + 分类专用会议条目夹具（17 条）
│  │  ├─ transcripts/                # txt/md/text 文本夹具 + 音视频/失败/坏格式占位
│  │  └─ minutes-payloads/            # 七类完整 minutes + 缺字段/非法类型夹具
│  └─ checks/                        # 各分组检查脚本（Node / Python）
├─ results/                           # 运行时报告与隔离工作目录
└─ .reference/                       # 从会议纪要 Skill.zip 解压的只读参考（模板/示例/SKILL）
```

## 5. 场景覆盖（对应任务要求）

| 分组 | 覆盖点 |
|---|---|
| eligibility（9） | 未开始 / 进行中 / 已结束参加 / 已结束未参加 / declined / accepted 兼容口径；不存在会议 404；后端不信任前端传参覆盖资格；入口响应结构与 documents 项字段 |
| upload（9） | txt/md/text 三类文字稿分支；mp3/m4a 音视频转写；无说话人不伪造 speaker；转写失败错误与配置提示；不支持扩展名；空文件/非法 base64；上传不自动生成文档 |
| confirm（4） | 确认稿保存 → type_ready，返回 transcript/recommendation/types，不生成 Word；空稿拒绝；未参加会议被资格校验拒绝；**二次人工确认回写编辑稿**，状态保持 type_ready，不产生文档 |
| classification（11） | DISC/REQ/ARCH/WEEK/TECH/RPT 关键词映射；无法识别兜底 MTG 低置信；主题与正文冲突 conflict 与提示；recommendation 字段结构；**元数据（会议主题）硬优先级高于转写稿**；人工改选在生成环节生效 |
| templates（4） | 精确标签 `会议纪要模板` + 精确标题读取完整 Markdown；实际标题回传；缺模板兜底不串用；历史文档快照不被模板改写 |
| generation（7） | 确认门槛；minutes 缺失回包模板全文与统一 JSON 要求；缺字段/类型非法校验拒绝；模型非 JSON 不冒充；模型固定 deepseek-flash 高思考档（常量直连 `minutes-model.js` 核对） |
| docx（8） | 七类 docx ZIP 可打开、`[Content_Types].xml`/`word/document.xml` XML 合法、章节齐全、条目一致、命名合规；Word 与中间态同源 |
| persistence / download（4） | 会议条目持久 documents 关联并在重载可见；下载 docx MIME 与安全 Content-Disposition；路径穿越拒绝；未登记 id 404 |
| idempotency / reload（3） | 相同 key 返回同一文档不重复生成；不同 key 产生新文档不覆盖历史；重载反映 transcript/recommendation/documents |
| cleanup（3） | 转写失败无残留文档；校验失败不留半成品 docx；失败场景不残留临时文件 |
| client-state（2） | 生产 client.js 轻量运行时加载；纪要纯函数（资格/文件分类/拒绝状态/类型选项）真实执行；面板状态机渲染断言待补 |
| regression（4） | 基线 18 工具仍注册；既有 todos/meetings/notes 路由隔离夹具读写正常；写入只落隔离目录；既有 24 契约场景 + 纪要新增 2 项与 67 项 UI/API 检查资产保留，本套件不删除或放宽 |
| e2e / tools（3） | 入口→上传→确认→生成→下载→重载全链路走生产 handler；两个 DSH 工具直调：转写只出文字稿；生成工具确认/minutes 门槛 |
| project-weekly（12） | 项目例会命名/REG 前缀/旧周会关键词兼容命中仍显示项目例会；冲突与人工改选优先；UI 不外显内部 WEEK；rev12 顶层正文读取、versions 旧正文不被选中；初始化幂等逐字段不变；缺输入不虚构；历史 WEEK 文档与生产数据只读哈希比对；六类不误伤 |

## 6. 联调注意事项（生产落地后逐条核对）

1. **路由与工具命名**：两个工具 `tidywork_transcribe_meeting`、`tidywork_generate_meeting_minutes`；HTTP 前缀 `/tidywork-api/meeting-minutes/...`（GET `/<meeting_id>`、POST `/upload`、POST `/confirm-transcript`、POST `/generate`、GET `/download/<docId>`）。
2. **离线已通过、残留真实链路待联调项（断言未放宽）**：以下用例在 round7/8 离线套件中均已 passed；括号内为仍需真实环境复核的分支。
   - `MM-GEN-006`：模型未按统一 JSON 输出 → 拒绝，不得以固定纪要冒充。离线验证了 `MODEL_UNAVAILABLE` 安全回退；接上真实模型后仍需补非 JSON 输入用例复核解析拒绝分支。
   - `MM-UI-001` / `MM-UI-002`：client.js 纯函数与面板状态机离线加载/执行已通过；面板状态机（eligible→transcript_ready→type_ready→generated）、冲突提示、人工改选控件的**渲染级交互断言**待生产面板稳定后在 `check-client-state.mjs` 补充。
   - `MM-UPL-005`：无说话人信息时 `speaker=null`；真实 small ASR 转写证据（run3–run6）已观察到 `speaker=null`，离线替身固定返回讲话人 A/B，不伪造 null。
3. **校验口径偏宽松（需后端对齐）**：生产 `minutes_schema.validate_minutes` 当前只拦截缺标题/缺主题/列表非数组/无实质内容；**未校验**枚举值、字段前缀、文件名正则。`contract/minutes-schema.json` 与 `harness/lib/minutes_validator.py` 是更严的附加基线，后端校验应对齐该口径。
4. **模板来源**：七类模板是标签为 `会议纪要模板`、`minutes_template=true` 的笔记，按契约精确标题读取完整正文；缺模板必须报错或显式兜底，禁止静默串用。测试夹具笔记已带 `minutes_template` / `minutes_type` 标记供生产匹配。
5. **模型配置**：生产常量 `deepseek-flash`、reasoningEffort=`high`（断言直读 `minutes-model.js`）；离线替身输出带离线标记，报告中区分真实路径与替身路径。
6. **状态机**：入口 `eligible` → 上传 `transcript_ready` → 确认 `type_ready` → 生成 `generated`；前端状态以接口返回为准，前端传参不得覆盖后端资格判断。
7. **命名规则**：`{前缀}－{核心议题}－{YYYY-MM-DD}.docx`（全角破折号），非法文件名字符清理，同名不覆盖；项目例会内部兼容码 `WEEK`，新文件前缀 `REG`，历史 `WEEK－...docx` 保持可读不改名。
8. **既有回归**：`../DSH工具测试用例` 的 26 契约场景（冻结 legacy 24 + 纪要新增 MTG-001/002）与 67 项 UI/API/组件检查不得删除或放宽；本套件 `check-regression.mjs` 复核工具基线数（18）、隔离夹具读写与契约场景资产。
   - `manifest.json` / `suite.json` 已扩展覆盖两个纪要工具（18 工具、44 场景 = 26 契约 + 18 Flash），早先的 `registered-only` 同步校验阻塞已解除。
9. **后续任务**：安装副本隔离复验已通过（源码↔A↔B 哈希/工具/路由/链路/生产数据一致，见 `results/deployment-final/`）；P0 运行态恢复（见 `results/runtime-p0-recovery/`）：旧 00:48 进程入口 404，10:52 重启后新 host PID 12796（API 62220），后端全链路 10 步 200、真实 high 生成 docx 两次下载同 SHA、重载持久可见。**待补**：点击级 UI 复核（弹窗/文件选择器/编辑器/分类控件/下载按钮，本轮仅 HTTP API 闭环）；`FLASH-NAV-001` 已在 headless low 覆盖层真实通过，其余 17 项 dsh_headless 真机 Flash 场景待账号/额度可用后补验。

## 7. 非目标

- 不实现纪要业务功能；不修改 `dsh-plugin`、`engine`、`meeting-minutes/` 等生产目录任何文件。
- 参考 docx 渲染器仅用于验证检查器与夹具，不代表生产 Word 排版标准；生产渲染必须使用标准字体/字号/页边距/表格样式。
