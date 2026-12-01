# TidyWork DSH 迁移接入契约

本文定义“同一套测试用例在另一套 DSH 上复用”所需的接口、配置和验收口径。核心用例不绑定任何电脑用户名、安装盘符或固定工作目录。

## 1. 需要交付什么

### 测试包

`TidyWorky-4.8.0-最终回归包.zip` 只包含测试资产、选定证据与最终报告，不强制覆盖对方插件（历史包名 `TidyWork-DSH-回归测试包.zip`）：

- `suite.json`：45 个标准场景（27 契约 + 18 Flash）。
- `case-schema.json`、`manifest.json`：用例结构与 19 工具基线。
- `migration.config.json`：可修改的相对路径配置。
- `preflight.py`、`validate_assets.py`：迁移预检。
- `run_contract_tests.py`、`run_flash_tests.py`：统一运行器。
- `harness/`：模拟引擎、DSH headless 适配层和 Flash patch。
- `package-manifest.json`：包内文件 SHA-256，校验交付完整性。

### 对方提供的被测对象

必须是**对方实际集成后要运行的** `TidyWork dsh-plugin/plugin/lib/index.js` 及其同目录依赖（包括 `archive.js`、`contacts.js`、`minutes.js`、`minutes-model.js`）。可以是源码目录，也可以是对方 DSH profile 中已安装的插件目录；在 `migration.config.json` 指向它即可。会议纪要功能还要求对方机器上存在纪要 Python 引擎目录（默认 `<engine 目录>/../meeting-minutes`，可用 `TIDYWORK_MINUTES_DIR` 覆盖）及其 ASR 依赖。

测试包不依赖真实 QQ 邮箱凭据，不包含真实邮件、正式清单或真实归档数据。

## 2. 配置优先级

`migration.config.json` < 环境变量 < 命令行参数。

默认配置：

```json
{
  "workspace": "..",
  "plugin": {"entry": "../dsh-plugin/plugin/lib/index.js"},
  "dsh": {"exe": "", "bin": "", "test_profile": "tidywork-test", "headless_profile": "headless"},
  "model": {"target": "deepseek-flash", "patch": "harness/flash.patch.yml"},
  "runtime": {"node": "node", "python": "python"}
}
```

- 相对路径均以测试目录为基准。
- `dsh.exe/bin` 留空时，在 Windows 标准安装位置自动发现。
- 对方安装位置不同，只改配置或传参，**不要改 `suite.json`**。

示例：

```powershell
python preflight.py --mode flash `
  --workspace "D:\integration\workspace" `
  --plugin-entry "D:\integration\plugin\lib\index.js" `
  --dsh-exe "D:\DeepSeek Harness\DeepSeek Harness.exe" `
  --dsh-bin "D:\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js"
```

也可使用 `TIDYWORK_PLUGIN_ENTRY`、`TIDYWORK_TEST_WORKSPACE`、`DSH_EXE`、`DSH_BIN_PATH`、`TIDYWORK_NODE`、`TIDYWORK_PYTHON`。

会议纪要相关环境变量（4.8.0 起）：

- `TIDYWORK_ENGINE_DIR`：邮箱/归档 Python 引擎目录，同时作为推导纪要引擎目录的基准。
- `TIDYWORK_MINUTES_DIR`：纪要引擎目录覆盖；缺省取 `dirname(TIDYWORK_ENGINE_DIR)/meeting-minutes`。
- `TIDYWORK_MINUTES_PYTHON`：纪要引擎专用解释器，优先级高于项目 `.venv` 与既有 `TIDYWORK_PYTHON`；不影响邮箱/腾讯会议/归档引擎的解释器选择。
- `TIDYWORK_MINUTES_OFFLINE=1/true/yes/on`：仅测试用生产离线替身开关，生产默认关闭。

## 3. 契约层所需接口

契约运行器直接加载对方插件源码，因此不要求对方桌面 DSH 正在运行。插件需保持：

- ESM 导出：`apply`、`inject`、`name`。
- `ctx.tools.register(tool)`：注册并返回清理函数。
- `ctx.webServer.register(...)`、`getOrigin()`。
- `ctx.workspaceRegistry.create(...)`。
- `ctx.effect(...)`、`ctx.get(...)`、`ctx.on(...)`；`ctx.systemPrompt.section(...)` 可选。
- 工具 `execute(args)` 返回 `{ ok, text, data? }`；导航工具写入 `workspace/form-draft.json`，结构为 `{ kind, raw_text, fields, nonce, at }`。待办/会议契约会逐字段断言 `fields`，笔记的 `fields` 保持空对象。
- `TIDYWORK_ENGINE_DIR` 可把业务引擎指向测试模拟器。
- `TIDYWORK_TENCENT_DIR` 可把腾讯建会引擎指向测试模拟器；会议 API 契约使用它验证参会人参数与会议号返回，绝不真实建会。
- `TIDYWORK_DATA_DIR` 是契约运行器设置的显式数据隔离目录；即使插件安装在真实 `profiles/<profile>/node_modules` 下，草稿和业务文件也只能写测试目录，不得回退到真实 profile。
- 纪要引擎目录与解释器可被 `TIDYWORK_MINUTES_DIR`、`TIDYWORK_MINUTES_PYTHON` 指向测试隔离目录或测试 Python；纪要状态/文档写入 `TIDYWORK_DATA_DIR/meeting-minutes/<meeting_id>/`，不得回退真实 profile。

这些接口由 `harness/tools-register.mjs` 提供最小替身。若对方修改了宿主接口，只改适配层，不改用户场景和断言。

## 4. Flash 层所需接口

Flash 运行器通过对方 DSH 原生 headless 验证真实模型调用，需支持：

```text
--profile headless
--patch <patch.yml>
--permission-mode read-only
--json
--session-id <session-...>
```

NDJSON 事件适配字段：

- `session`：`sessionId`
- `tool_call`：`callId/tool/input`
- `tool_result`：`callId/status/result`
- `status(phase=step_end)`：`usage`
- `final`：`reason.kind/text`

对方 DSH 若事件字段不同，只需调整 `run_flash_tests.py` 的解析/适配部分；`suite.json` 中的自然语言、期望工具和参数仍可原样复用。

Flash 还要求：账号已登录、模型列表包含 `deepseek-flash`，授权/凭据服务可用。测试 patch 只作用于 `tidywork-test` 隔离 profile，不修改桌面正式 profile。

## 5. 会议纪要引擎与部署同步要求（插件 4.8.0）

### 5.1 纪要引擎依赖

- 纪要引擎目录：默认 `<邮箱引擎目录>/../meeting-minutes`，可用 `TIDYWORK_MINUTES_DIR` 覆盖；目录内需包含生产 `run.py`、转写/分类/渲染/Python 校验模块。
- 纪要解释器：优先级 `TIDYWORK_MINUTES_PYTHON` → 项目 `.venv`（Windows `Scripts/python.exe`，POSIX `bin/python`）→ 既有 `TIDYWORK_PYTHON` / 沙箱 Python / PATH `python`。
- ASR 依赖锁定见 `meeting-minutes/requirements.txt`：`av==16.1.0,<17`；faster-whisper 1.2.1、ctranslate2 4.9.1 等配套版本以注释记录。对方机器若要跑真实 ASR，须按该清单安装依赖并预置本地 small 模型缓存；离线环境可只验替身与错误分支。
- 文本抽取走宿主注入的 `llm` 服务（provider `deepseek-account` / model `deepseek-flash`，reasoningEffort `high`）；无 llm 服务时返回 `MODEL_UNAVAILABLE`，不伪造纪要。

### 5.2 双副本与重启要求

- 本机既有两处安装副本：`%USERPROFILE%\.dsh\plugins\tidywork-plugin\` 与 `profiles\desktop\node_modules\@tidywork\dsh-plugin\`；插件、`meeting-minutes/`、`engine/`、`config.ini` 须在两处保持同版本同步。
- 副本同步后**必须重启 DSH** 才能让运行态加载新版本；仅磁盘文件同步而 DSH 旧进程未重启，不能宣称运行态验收通过。
- 4.8.0 本机现状（部署复验阶段快照，后续 P0 补遗见 5.3 末）：两处副本磁盘内容已同步 4.8.0 及 `meeting-minutes/engine/config.ini`，但 DSH 旧进程因系统确认超时未重启，运行态复验待后续部署环节完成。

### 5.3 迁移验证边界（不得夸大）

- 26/26 契约、67/67 UI/API、纪要 80/80 与 7 项 smoke 均为本机离线/隔离结果；本机两处安装副本已在隔离 harness 下复验（源码↔A↔B 插件 20/20、纪要 14/14、engine 13/13、config.ini 一致，A/B 各 18 工具、5 路由与隔离链路通过，生产数据与备份一致），但这**不等于干净换机/异目录全新安装验证**；对方环境全新安装仍须按第 6 节顺序跑通，不得在迁移结论中暗示已验证。
- 真实模型：`FLASH-NAV-001` 在 B 副本 headless **low** 覆盖层真实会话 1/1 通过，仅证明账号/deepseek-flash 导航通道；生产 **high** 档纪要抽取/生成路径未在真实桌面会话走过。其余 17 项 Flash 场景、真实 ASR 额度与真实邮箱/建会链路，需在对方环境按第 6 节顺序单独跑通后才能计入迁移验收。
- 桌面运行态（部署复验阶段快照，已被下方 P0 补遗取代）：5 个既有 DSH 进程未重启，磁盘 4.8.0 未被运行态加载；迁移到对方环境时以对方全新进程加载为准。

> **P0 补遗（本机现状更新，2026-11-28）**：5.2 末条与 5.3 上述两条「旧进程未重启 / high 档未走过 / 磁盘未被运行态加载」为部署复验阶段快照；后续 10:52 真实重启后，本机新 host 进程 PID 12796（`http://127.0.0.1:62220`）上后端 high 链路已通过（证据 `meeting-minutes-tests/results/runtime-p0-recovery/`，docx 两次下载同 SHA、重载持久可见）。点击级 UI（弹窗/文件选择器/编辑器/分类控件/下载按钮）仍待补验；迁移到对方环境时仍须按 5.2 重启 DSH，并以对方全新进程加载为准。

> **4.8.1 补遗（项目例会 / REG 改造，2026-11-28）**：
> - 命名口径：内部 `template_type` / `minutes_type=WEEK` 仅兼容；用户可见类型名/模板标题/推荐语/正文/元数据/新文件名一律「项目例会 / REG」，新文件 `REG－核心议题－YYYY-MM-DD.docx`；旧「项目周会/周会/下周计划」仅分类兼容关键词；历史 WEEK 文档、记录与下载只读不变。
> - 本机结果：离线纪要套件 **92/92**（原 80 + 专项 12 `MM-PW-001…012`）、契约 **26/26**、UI/API **67/67**；源码 ↔ A ↔ B **48** 文件一致、三侧版本 **4.8.1**、注册表各 **18** 工具；真实重启两次，最终主 PID 10912 / host PID 16708，API `http://127.0.0.1:53167`；真实 high 链路（`offline=false`，`deepseek-account/deepseek-flash/high`）生成 `REG－4.8.1项目例会真实验收－2026-11-28.docx`（4903 字节，SHA `1f4aecf010937a7ad3c226e24ca73a9eb2f7e44db38ecf5f2a322837488e2133`），旧 WEEK `df3bf509e` 重下载 SHA `8a026401…20702` 不变；28 项数据安全通过。
> - 缺陷修复边界：首轮真实生成暴露文件名日期占位缺陷（`【时间待确认】`进入日期槽）；仅 `plugin/lib/minutes.js` 文件名组装段最小修复日期回退校验，修复后经重新同步、第二次重启与新幂等键真实最终链路验证；**离线 92 套件未在修复后重跑一轮**。迁移到对方环境时，日期槽合法日期行为须在对方真实链路复核。
> - 仍存边界：点击级 UI 未覆盖；生成接口未回传 token usage，未伪造；干净换机/异目录全新安装未复验；对方环境仍须按第 6 节顺序安装依赖、同步双副本、重启 DSH 后计入迁移验收。

## 6. 标准迁移验收顺序

```powershell
# 0. 可选：校验 ZIP 和 package-manifest.json 的文件哈希

# 1. 环境与插件加载
python preflight.py --mode contract
python validate_assets.py

# 2. 完整功能基线，必须 26/26
python run_contract_tests.py --report-name migration-contract

# 3. DSH/账号/模型链路预检
python preflight.py --mode flash

# 4. 最小真实会话，先证明对方环境能调用 TidyWork
python run_flash_tests.py --case FLASH-NAV-004 --case FLASH-NAV-005 --case FLASH-NAV-006 --report-name migration-flash-smoke

# 5. 全量模型验收
python run_flash_tests.py --timeout 120 --report-name migration-flash
```

维护方还可以从 ZIP 自动做异目录模拟（清空路径环境变量、复制插件到临时目录、跑完整契约和普通会议、腾讯建会、中文时间区间 Flash 冒烟）：

```powershell
python build_test_package.py
python run_migration_simulation.py --flash
```

## 7. 平整迁移的验收标准

1. `package-manifest.json` 哈希一致，没有缺失或混入旧版脚本。
2. 实际注册工具与 `manifest.json` 完全一致；19 个启用工具均有契约用例，3 个停用工具不计入。
3. 契约测试 **26/26**，包括邮箱清单和归档两组集成链路；UI/导航/API/组件渲染检查 **67/67**，覆盖今天逾期边界、导航优先、无字段纯导航、跨面板草稿投递、可选预填、所有会议仅主表单、手动新建本地当天日期、会议主题与时间打开前必填、已有参会人不带入腾讯子表单、建会成功显式回填主题和时间、接口第一层会议号读取、已有线上会议号保留与新号码追加、联系人默认空白及添加后回到空白、建会请求不携带邀请列表且参会人保留主表单、动态条目、笔记联系人现场读取与自然语言解析、参会人手动添加、联系人防重复、其他参会人邮箱格式校验与重复提醒、多人及零参会人建会、真实 openEdit 点击、只读/可编辑弹窗渲染、会前编辑、开始后只读和邮件会议防覆盖。
4. Flash 冒烟成功，能观察到真实 `tool_call` 和 `tool_result`，不是仅模型文字回答“已完成”。
5. 全量 Flash **18/18 场景**通过；两条归档安全用例不得出现禁止调用。普通会议、显式腾讯建会、中文时间区间和多个会议室/已有会议号必须验证结构化参数，`${tomorrow}` 由运行器按执行日动态解析。
6. 邮件和归档写入只发生在测试工作目录；不得出现真实 QQ 连接或正式数据变更。
7. 性能在同一硬件、同一用例和同一 repeat 下比较，不直接拿不同机器的绝对耗时判定退化。
8. 纪要引擎：`TIDYWORK_MINUTES_DIR`/`TIDYWORK_MINUTES_PYTHON` 指向正确，`meeting-minutes/` 模块与 `requirements.txt` 依赖（`av==16.1.0,<17` 及 faster-whisper/ctranslate2 配套版本）就位；离线替身与错误分支（`ASR_DEPENDENCY_MISSING` / `ASR_RUNTIME_ERROR` / `MODEL_UNAVAILABLE`）可验，真实 ASR 需对方机器具备模型缓存与依赖。
9. 两处安装副本（`plugins/tidywork-plugin` 与 `profiles/desktop/node_modules/@tidywork/dsh-plugin`）版本、插件文件、`meeting-minutes/`、`engine/`、`config.ini` 一致；副本同步后已重启 DSH，运行态加载的是新版本。

> 边界：上述 1–7 的本机离线结论不等同于干净换机验证；4.8.0 纪要层与双副本同步在对方/干净机器上的复验，须按第 6 节顺序跑通并重启 DSH 后才能计入迁移验收。

## 8. 常见失败定位

| 现象 | 优先检查 |
|---|---|
| `Cannot find module` / 插件导入失败 | `plugin.entry` 是否指向对方实际插件；同目录依赖是否完整 |
| manifest 与注册表不一致 | 对方插件版本、启用/停用工具是否不同 |
| `ACCOUNT_SIGN_IN_REQUIRED` | 对方 DSH 账号授权与凭据服务，不是用例失败 |
| 有 final、没有 tool_call | 模型是否真为 `deepseek-flash`，插件系统提示和工具是否挂载 |
| 工具参数断言失败 | 对方是否改了工具 schema；有意变更才同步改 manifest 与用例 |
| 只有 Flash 失败、契约全过 | DSH headless、账号、事件适配或模型选择问题 |
| 纪要转写报 `ASR_DEPENDENCY_MISSING` / `ASR_RUNTIME_ERROR` | `TIDYWORK_MINUTES_PYTHON` 指向的解释器是否装好 faster-whisper/av；`TIDYWORK_MINUTES_DIR` 是否指向纪要引擎；本地模型缓存与 `TIDYWORK_WHISPER_MODEL` 是否可用 |
| 纪要生成返回 `MODEL_UNAVAILABLE` | 宿主是否注入 `llm` 服务；离线环境应走 `TIDYWORK_MINUTES_OFFLINE=1` 替身，不得期望真实模型 |
| 副本已同步但 DSH 行为仍旧版本 | DSH 是否在副本同步后重启；两处副本文件与版本号是否一致 |
| 耗时明显增加但功能通过 | 分开比较 DSH 启动、缓存读取、输出 Token 与工具执行，不直接判功能退化 |

## 9. 后续同步

工具变更时同时更新统一工具清单、`manifest.json`、`suite.json`，运行 `export_case_catalog.py`、完整回归和 `build_test_package.py` 重新生成 ZIP 与哈希。不要用“只改文档、不改机器用例”的方式宣称迁移覆盖完成。
