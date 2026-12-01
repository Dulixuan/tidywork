# TidyWork 3.42 分支 → 当前 4.8.x 插件 整体前端升级评估报告（只读）

> 任务编号：75（原 73）· 性质：只读迁移评估，**未执行真实迁移、未运行任何来源代码**
> 评估日期：2026-11-29（最新定位纠正：2026-11-30）
> 文件名说明：本报告文件名仍含历史版本号 `4.8.19`，属既有文件名保留；**内容口径以 §9.1 与本报告头为准**——历史评估快照为 4.8.19，运行能力基线为 **4.8.20**，当前发布 **4.8.21**（仅测试校验与版本号变化，运行时代码与 4.8.20 一致）。
> 对照基准：历史对比文档标题中的 4.8.12 与历史工具清单 19 个工具均为**漂移口径**，本报告以代码实读为准。
> 只读边界：除本报告新建外，**未修改任何源码、ZIP、配置、数据**；未运行 ZIP 内任何脚本/引擎；来源侧复用此前隔离解包目录（只读），未解压到可执行位置。

## 0. 证据路径与口径

| 侧 | 根路径 | 说明 |
|---|---|---|
| 来源 S（3.42.0 分支，另一并行更新分支） | `…\.sessions\38456301592804866\agents\s_000KQ18XzqG\extracted-v3.42.0\TidyWork-DSH桌面插件-v3.42.0\` | 隔离解包，只读复用；原始 ZIP `%USERPROFILE%\Desktop\TidyWork-DSH桌面插件-v3.42.0.zip` 未改动 |
| 目标 T（当前分支，磁盘实读） | `%USERPROFILE%\Desktop\ai agent项目案例\TidyWorky邮箱模块\dsh-plugin\plugin\`；引擎 `…\TidyWorky邮箱模块\engine\` | 实读校准；package.json:4 = 4.8.21 |
| 历史报告 | `主项目\TidyWork-v3.42.0-vs-4.8.12-只读对比.md` | 历史文档，已读；结论按当前分支代码复核 |

行号引用格式：`S lib/index.js:49` = 3.42 分支 `plugin\lib\index.js` 第 49 行；`T lib/index.js:36` = 当前分支 `dsh-plugin\plugin\lib\index.js` 第 36 行。

**分支中性口径**：除"在途响应/被取代任务/历史备份"等运行时语义外，全文不把 3.42 称为"旧版/淘汰来源/回迁对象"；两侧为同包名、不同架构分叉的并行分支。`3.42 分支`指 S 侧，`当前分支`指 T 侧（4.8.20 基线 / 4.8.21 发布）。

**估算口径**：下文人日为基于代码规模与依赖摩擦的粗估，含编码与自测，**不含全量回归、联调等待、权限申请与真机环境准备，不构成交付承诺**。

---

## 1. 谁往谁迁：方向判定与理由

### 1.1 初评结论（已被 1.2 取代，保留备查）

> **以下为早期只读初评口径：以当前分支为基线，从 3.42 分支有选择地回补缺口能力。该口径已被最新定位纠正取代（superseded），仅作为历史判断保留，不作为执行主线。**

- 初评假设：不是把 3.42 整包覆盖到当前分支，也不是整包退回 3.42。
- 初评表格（包名/前端形态/引擎位置/注入服务/工具清单/已有能力）见下，证据行号仍有效，但"选择性回补"的主线判定不再采用。

| 对比项 | 3.42 分支 | 当前分支（实测） | 判定 |
|---|---|---|---|
| 包名/版本 | `@tidywork/dsh-plugin` v3.42.0（`S package.json:2-4`） | 同名 `@tidywork/dsh-plugin` v4.8.21（`T package.json:2-4`） | 同包同 id，**不可并存注册** |
| 前端形态 | 工厂 JS 内联渲染 + 内联样式，`client.js` 5311 行 | slots 壳 + `/tidywork-api/ui/` 静态 SPA（`ui/app.js` 1909 行、`app.css` 1971 行、`archive.js` 915 行等） | 架构分叉，3.42 前端实现不可直接覆盖挂载 |
| 引擎位置 | 随包 `plugin/engine/` 10 个 py，`ENGINE_DIR=plugin/engine`（`S lib/mail.js:23`） | 插件外置 `engine/` 12 个 py，`TIDYWORK_ENGINE_DIR` 可覆盖，默认本机绝对路径（`T lib/index.js:87-90`） | 引擎以当前外置演进版为准 |
| 注入服务 | `webServer, tools, workspaceRegistry, systemPrompt, sessionController`（`S lib/index.js:49`）；前端另用 `ctx.workspaces/ctx.uiWorkspace/ctx.sessions`（`S client.js:307/312/317/341`） | `webServer, tools, workspaceRegistry, systemPrompt, llm`（`T lib/index.js:36`）；前端同样注入 `workspaces/uiWorkspace`（`T client.js:4420`） | 前端工作区服务两侧同层；**后端** `sessionController vs llm` 契约不同，仅飞书桥接类模块受阻塞（T4/§3.10） |
| 工具清单 | **8 个已注册**：3 直写 add + 5 邮箱（§2.2 实测） | **22 个已注册 + 3 个停用保留**（`T lib/index.js:2303-2338`） | 历史文档 19 个为漂移口径；`tidywork:workspace` 为系统提示，两侧均非工具 |
| 已有能力 | 待办/会议/笔记基础、邮箱清单、飞书桥接、回收站、整库导入导出、Vditor | 待办/会议/笔记、邮箱清单、**本地归档、会议纪要、联系人抽取、腾讯会议日程、邮件通知模板、真实增量转写** | 当前分支独有模块不得回退 |

### 1.2 权威结论（最新主线）

**用户目标：前端整体按 3.42 分支升级——以 3.42.0 的视觉、布局、导航、交互、笔记编辑器形态与功能入口为设计基线；同时完整保留当前分支 4.8.20（当前发布 4.8.21）的后台、22 个已注册工具、数据结构、归档/纪要/通知/联系人/真实增量转写能力。**

- 这不是"在当前 ui/ 上选择性加几个入口"，也不是整包覆盖 3.42；是**页面级整体前端重设计/重建**，后台与数据沿当前分支演进版继续运行。
- 可选迁移路径与风险对照见 **§10**（路径 A 整套挂载 / 路径 B 逐页重建，推荐 B）。
- 下列三类事实决定不能整包复制：
  1. **当前分支在 3.42 分叉后持续演进**：引擎核心（core 1106→1141、cli 1362→1386、mime 438→450、common 260→264）、归档、纪要、联系人、转写等模块为 3.42 分支所没有；整包复制会销毁这些能力。
  2. **两侧前端与引擎目录结构已分叉**：3.42 自包含打包（内联工厂前端 + 随包引擎 + vendor），当前解耦为外置引擎 + `ui/` SPA + 独立归档页；整包覆盖必然破坏运行路径与静态资源白名单。
  3. **3.42 分支仍有当前缺失的少量前端/后端能力**（回收站、整库导入导出、health、邮箱配置/状态 HTTP 片段、Vditor 编辑器、内链插入、PDF 导出），这些能力在整体重建中按 §10 适配层承接，而不是整段搬入。

---

## 2. 分维度评估：3.42 分支 → 当前分支 → 依赖冲突

### 2.1 前端页面 / 组件 / 交互

| # | 来源证据（3.42 分支） | 来源能力 | 当前分支现状 | 依赖 / 冲突 | 建议 | 优先级 | 估算人日 |
|---|---|---|---|---|---|---|---|
| F1 | `S client.js:5274` inject 含 `sessions`；面板注册 `5276-5279`（工作台/待办/会议/笔记） | 侧边栏四面板工厂渲染 | `T client.js:4420` inject `["slots","locale","layout","workspaces","uiWorkspace"]`（无 sessions）；面板 iframe 加载 ui/（`T lib/index.js:817` 白名单 `index.html/app.js/app.css/archive.html/archive.css/archive.js`） | 两套前端架构：内联工厂 vs slots+iframe SPA；3.42 `client.js` 5311 行不可直接挂载覆盖 | 整体视觉升级按 §10.3 路径 B 在当前 SPA 架构内逐页重建；路径 A 直接挂载风险见 §10.2 | P0（架构红线） | 0（核查 0.5） |
| F2 | 回收站 UI：`S client.js:655-661` 恢复、`780-801` RecycleModal、待办撤销 `1565-1570`、会议撤销 `2115-2120`、笔记撤销 `4066-4076`、挂载 `5251` | 回收站列表/恢复/彻底删 + toast 撤销 | 当前无回收站 UI 与路由 | 依赖回收站后端（见 A4）；UI 在当前 ui/ SPA 内按 3.42 交互重建，不搬 3.42 client 片段 | **适配迁移**：后端先行，前端在 ui/ 重建 | P1 | 后端 2–3；前端 2–4 |
| F3 | 导出入口 `S client.js:764/837-853`；导入入口 `698-718/765` | 整库 JSON 下载、选文件导入 | 当前无入口与路由 | 依赖 `/export`、`/import`；导入须写当前单库 notes 结构（见 D2） | **适配迁移**，入口挂到重建后 ui/ 菜单 | P1 | 后端 2；前端 1–2 |
| F4 | 飞书弹窗：`S client.js:1096/1148/1164/1173/1183`；事件 `tidywork:feishu-open` `1122-1123`；菜单 `758` | 飞书凭据/提醒/白名单设置与连通测试 | 当前无飞书模块、无路由 | 依赖飞书桥接与 `/feishu/*`；桥接受 sessionController 阻塞（见 §3.1、§3.10、B6） | **随桥接决策**：不迁桥接则不迁；迁则在 ui/ 重建 | P2 | 1–2（前端部分） |
| F5 | 邮箱弹窗：`S client.js:887-1039/1606/2041` | 账号/授权码保存、自检、清除、扫描按钮 | 当前邮箱走 DSH 工具 → 外置引擎 CLI（`T lib/index.js:2310-2314`），无 mail HTTP 配置/状态路由；状态文件在引擎旁（`T lib/index.js:188-190`） | 配置/状态片段可参考；scan/rsvp/done/add 当前已有，不得覆盖 | **适配迁移**仅 config/status/自检片段 | P1 | 2–4 |
| F6 | Vditor：`S client.js:2813-2821` loadVditor、`3396-3400` 实例化、`2844-2896` 主题 CSS；vendor 354 文件 6.9MB；静态路由 `S lib/index.js:103/1436-1439` | 离线 Typora 式 ir 编辑器 | 当前无 vendor 目录、无 Vditor 引用（`T client.js` 仅通用 `liveEditorNode`；`ui/index.html:251-260` 即时/编辑/分屏/预览四模式 + textarea） | 6.9MB 离线资源 + 静态路由 + 主题适配，且需接入当前 ui/ 架构 | **并行可选接入（包4）**；默认当前编辑器；**不整包带入 vendor**（门禁见 9.4） | P2 | 5–10 |
| F7 | 笔记 PDF 导出 `S client.js:3280-3285/4439` | 克隆渲染态 DOM + 打印样式另存 | 当前编辑器形态不同，3.42 DOM 选择器失效 | 纯前端能力，无新依赖 | **重写**或暂缓 | P2 | 1 |
| F8 | 附件上传 `S client.js:4111/4130` | 图片 dataUrl 落盘回读 | 当前附件路由已存在且等价（`T lib/index.js:1151-1174`） | 无冲突 | **直接复用现状**，不迁 3.42 分支版本 | P0 | 0 |

### 2.2 DSH 工具（ctx.tools.register）

> **3.42 分支实测：`ctx.tools.register` 共注册 8 个工具**——3 个直写 add（`tidywork_add_todo/meeting/note`）+ 5 个邮箱（`tidywork_mail_scan/list/rsvp/done/add`），注册装配 `S lib/index.js:2084-2090`。**3.42 不存在任何"工作区/会话工具"**：`tidywork:workspace` 是 `ctx.systemPrompt.section` 注册的会话级系统提示名称（`S lib/index.js:1820-1852/2097`），不是工具，详见 §2.2.1。
> **当前分支实测：已注册 22 个，停用保留 3 个**（25 个工具定义）。历史文档记载 19 个为漂移口径，以代码为准。

**当前 22 个已注册工具清单（实测）**

- 导航/看板 6（`T lib/index.js:2127/2000/2021/2157/2191/2214`）：`tidywork_open_todo_form`、`tidywork_todo_list`、`tidywork_meeting_list`、`tidywork_open_meeting_form`、`tidywork_open_note`、`tidywork_open_archive`
- 邮箱清单 5（`T lib/index.js:1948/1975/2042/2068/2091`）：`tidywork_mail_scan`、`tidywork_mail_list`、`tidywork_mail_rsvp`、`tidywork_mail_done`、`tidywork_mail_add`
- 归档 8（`T lib/archive.js:119/129/136/158/165/172/179/197`）：`tidywork_open_archive_panel`、`tidywork_archive_preview`、`tidywork_archive_run`、`tidywork_archive_job`、`tidywork_archive_list_spaces`、`tidywork_archive_search`、`tidywork_archive_detail`、`tidywork_archive_open_item`
- 纪要 3（`T lib/minutes.js:1019/1032/1047`）：`tidywork_read_minutes_template`、`tidywork_transcribe_meeting`、`tidywork_generate_meeting_minutes`

**两侧工具差异：** 5 个邮箱工具两侧同名等价；3 个直写 add 两侧同名、当前停用；当前多出 17 个导航/看板 + 归档 + 纪要工具，3.42 分支没有对应工具。

**停用保留 3 个**（定义仍在，注册被注释）：`tidywork_add_todo`、`tidywork_add_meeting`、`tidywork_add_note`（`T lib/index.js:2336-2338`）。

| # | 来源证据 | 来源能力 | 当前现状 | 依赖 / 冲突 | 建议 | 优先级 | 估算人日 |
|---|---|---|---|---|---|---|---|
| T2 | 直写新增工具 `S lib/index.js:1930/1856/1895`，注册 `2084` | 工具直写 todos/meetings/notes | 当前同名工具定义保留、注册注释停用（`T lib/index.js:1909/1805/1874` 定义，`2336-2338` 停用）；系统提示引导 Agent 走表单/API（`T lib/index.js:1781/1786/1950`） | 口径冲突：直写库 vs 导航+API | **不迁移**启用状态；**直写 add 工具不默认恢复**，是否恢复属产品决策 | P2（决策确认） | 0 |
| T3 | 邮箱工具 `S lib/mail.js:575/606/637/663/688` | 扫描/清单/RSVP/完成/补登 | 当前 5 个等价工具已注册，且引擎为外置演进版 | 3.42 mail.js 打包路径与当前外置引擎冲突 | **直接复用现状**，禁止 3.42 mail.js 覆盖 | P0 | 0 |
| T4 | 后端飞书桥接注入 `sessionController`（`S lib/index.js:49`；`S lib/feishu.js:546-603`） | 飞书问答建/续会话的后端会话控制 | 当前注入 `llm`（`T lib/index.js:36`），供纪要流式抽取（`T lib/minutes-model.js:84-95/161-182`） | **仅指后端桥接会话契约**，与前端 `workspaces/uiWorkspace` 不是同一服务（见 §2.2.1）；契约二选一，不可混用 | 见 §3.10，**P0 前置核查** | P0（核查） | 0.5–1 |

### 2.2.1 前端工作项链路与会话级系统提示（非工具，两层）

> 本节更正早期 T1 误判：下列能力**不是** `ctx.tools.register` 工具，不进入工具迁移清单；属前端会话链路与会话级提示对照，两侧为同层实现。

**① 主机前端会话链路（`ctx.workspaces` / `ctx.uiWorkspace`）**

- **3.42 分支**：「＋ 新建工作项」走 `openTodayWorkItem`（`S client.js:305-317`）：`findTidyWorkspace` → 无工作区则 `ensureWorkspaceDir` + `ctx.workspaces.create` → 取/建今日会话 → `ctx.uiWorkspace.openSession(sid)`；链路注释与步骤见 `153-157`；槽位注入 `openTodayWork: () => openTodayWorkItem(ctx)`（`5491-5493`）。
  - **宿主服务不可用 fallback**：`ctx.workspaces/uiWorkspace` 缺失或抛错时，调用方传入 `fallback` 回调开页内弹窗，避免按钮无响应（`S client.js:307/318-322`）。
  - **普通新会话路由隔离**：`installNewSessionRouting` 包一层 `ctx.uiWorkspace.startSession`——不指定工作区的「新会话」改走 `ctx.sessions.create({})` 开普通会话，与「＋新建工作项」的 TidyWork 日期会话分开；显式传 workspaceId 与预填草稿入口不接管；降级时退回宿主原行为（`S client.js:326-349`）。
- **当前分支**：同层已有等价实现——`openTodayWorkItem`（`T client.js:254-275`）：`findTidyWorkspace`（`204-229`）→ `ensureWorkspaceDir`（`243-251`）→ `ctx.workspaces.create`（`260`）→ `uiWorkspace.connectWorkspace(ws.workspaceId)` 取会话（`269`）→ `openSession`（`271`）；槽位 `openTodayWork`（`T client.js:4125/4601`）；注入含 `workspaces/uiWorkspace`（`T client.js:4420`）。
  - **差异**：当前 `openTodayWorkItem` 失败仅 toast 提示（`273`），未见 3.42 那样的页内弹窗 fallback；当前未见 `installNewSessionRouting` 普通会话隔离包装（已检索 `T client.js` 无 `startSession`/`sessions.create` 调用）。

**② 会话级系统提示（`ctx.systemPrompt.section`）**

- **3.42 分支**：`WORKSPACE_PROMPT`（`S lib/index.js:1820-1852`，`name: "tidywork:workspace"`，`order: 800`），经 `ctx.systemPrompt.section(WORKSPACE_PROMPT)` 注册（`2097`）；内容为归类默认值、写入方式、邮箱工具指引等会话上下文。
- **当前分支**：同层已有同名提示 `T lib/index.js:1772-1773`（`name: "tidywork:workspace"`），经 `2359-2360` `systemPrompt.section` 注册；文案已改为"导航第一、预填可选、禁止直接写库"口径，与当前表单/API 引导一致。

**风险定性**：前端 `workspaces/uiWorkspace` 服务两侧均已注入、实现同层，**不构成阻塞**；重建时按 §10.4 对照保留今日工作项入口，并评估是否补入页内弹窗 fallback 与普通会话隔离包装。真正的后端桥接会话阻塞是飞书 `sessionController`（T4/B6/§3.10），不要与前端工作区服务混为一谈。

### 2.3 Python 引擎

| # | 来源证据 | 来源能力 | 当前现状 | 依赖 / 冲突 | 建议 | 优先级 | 估算人日 |
|---|---|---|---|---|---|---|---|
| E1 | `S plugin/engine/` 10 个 py（run.py 49、cli 1362、core 1106、agenda 948、todo 760、mime 438、caldav 327、icalendar 342、common 260、patch 15；无归档模块） | IMAP/SMTP 收件、CalDAV、待办/会议抽取、iCalendar | 外置 `engine/` 12 个 py，已演进并新增归档/纪要相关能力：core 1141、cli 1386、mime 450、common 264，`qqmail_archive.py` 1292、`qqmail_archive_cli.py` 238 | 3.42 分支引擎若随包带回，会覆盖现状修复与归档/纪要扩展；**3.42 Python 不覆盖当前外置引擎** | **不迁移、不随包重打包**；3.42 引擎仅作回溯参考，以当前外置引擎为准 | P0 | 0 |
| E2 | `S lib/mail.js:23` `ENGINE_DIR=join(PLUGIN_ROOT,"engine")`；`124-136` 校验 `run.py` 后 `execFile(python,…)`，cwd=ENGINE_DIR | 引擎自包含于插件 | 当前 `engineDir()`：`TIDYWORK_ENGINE_DIR` 环境变量或本机绝对路径（`T lib/index.js:87-90`）；纪要 Python 另有独立解析链（`T lib/index.js:108-113`） | 路径解析方式冲突 | 不迁 3.42 路径解析；新片段沿用当前 `engineDir()` | P0 | 0 |
| E3 | `S engine/patch_dsh_package.py:1-19` | 把插件登记进 profile `package.json` | 当前 `dsh.bundle.patch` 结构 | 硬编码 `%USERPROFILE%/.dsh/…` 个人机路径 | **不迁移** | P2 | 0 |
| E4 | 引擎依赖：纯标准库（imaplib/smtplib/email/http.client/urllib/xml/zoneinfo） | 无第三方安装需求 | 当前同构；`run.py:34/44-50` 校验标准库与 Python ≥3.9 | 无新增安装负担 | 保持标准库口径 | P0 | 0 |

### 2.4 API（HTTP 路由，前缀 `/tidywork-api`）

**当前分支现有路由分组（实测）**：`ui`（`T lib/index.js:817`）、`archive`（`T lib/archive.js:215`，8 路由）、`todos`（`843`）、`tencent-meeting/schedule`（`944`）、`meetings`（`994`）、`attachments`（`1151`）、`mail-action`（`1211`）、`note-contacts`（`1235`）、`notes`（`1267`）、`parse`（`1430`）、`draft`（`1455`）、`meeting-minutes`（`T lib/minutes.js:791`，7 路由）。

**归档 8 路由（`T lib/archive.js`）**：`GET attachment:225`、`GET spaces:248`、`GET items:249`、`GET item:255`、`GET job:262`、`POST preview/cancel:265`、`POST preview:271`、`POST run:275`。

**纪要 7 路由（`T lib/minutes.js`）**：`GET download:796`、`GET transcribe-tasks/<taskId>:817`、`POST transcribe-tasks/<taskId>/cancel:825`、`POST upload:833`、`POST confirm-transcript:841`、`POST generate:849`、`GET 详情:864`。

| # | 来源证据 | 来源路由 | 能力 | 当前对照 | 建议 | 优先级 | 估算人日 |
|---|---|---|---|---|---|---|---|
| A1 | `S lib/index.js:955-964` | GET `/health` | 回版本、dataRoot、`status.json` 降级状态 | 当前无 | **适配迁移**（诊断价值低）；连同 `status.json` 降级写入（`S lib/index.js:288`）一并评估 | P2 | 0.5–1 |
| A2 | `S lib/index.js:966-994` | GET `/export` | 打包 todos/meetings/notes 正文为 JSON 下载 | 当前无 | **适配迁移**；注意导出**不含附件二进制**（仅清单 + 笔记正文，`973-981`），迁移时先定是否带 attachments | P1 | 1.5–2 |
| A3 | `S lib/index.js:1026-1153` | POST `/import` | 同 id 跳过、字段校验后落库；笔记走 `saveNote` | 当前无 | **适配迁移**；导入器必须兼容当前单库 notes 结构（D2） | P1 | 1.5–2 |
| A4 | `S lib/index.js:996-1026` | GET `/recycle`、POST `/recycle/restore`、DELETE `/recycle/<id>` | 回收站列表/恢复/彻底删 | 当前无 | **适配迁移**（随 F2） | P1 | 1–1.5 |
| A5 | `S lib/index.js:1164-1175` GET `/mail/status`；`1178-1199` POST `/mail/config`；`1200-1219` POST `/mail/scan`；`1220-1243` POST `/mail/rsvp` | 邮箱状态/凭据保存自检/扫描/邀请回复 | 当前无 mail HTTP 路由；清单状态权威在引擎 `todo.json`（`T lib/index.js:1209`） | status/config 片段 **适配迁移**；scan/rsvp 以当前工具为准，不重复建路由 | P1 | 1–2 |
| A6 | `S lib/index.js:1488-1507` | `/attachments[/:file]` | 图片落盘 + 原样回读 | 当前等价路由已存在（`T lib/index.js:1151-1174`） | **复用现状** | P0 | 0 |
| A7 | `S lib/index.js:103/1436-1439` | `/vendor/vditor/*` | 编辑器静态资源 | 当前无 vendor 目录 | 随 F6 决策；编辑器不迁则不迁该路由 | P2 | 0.3 |
| A8 | 来源 `guardRequest`（Host/Origin/Sec-Fetch-Site/Content-Type 校验，见 `S 说明.md:17`） | 来源/CSRF 防护 | webServer | 当前应有自有等价防护（本次未逐行比对） | **核对现状**，不直接搬 3.42 实现 | P1 | 0.5 |

### 2.5 数据结构

| # | 来源证据 | 来源结构 | 当前现状 | 冲突 / 建议 | 优先级 | 估算人日 |
|---|---|---|---|---|---|---|
| D1 | `S lib/index.js:405` todos.json、`412` meetings.json：`store.items[]` | 待办/会议清单条目 | 当前同名清单文件，字段口径基本一致（含 `normalizeMeeting` 归一化） | 清单结构可直接复用；导入器按字段白名单校验（`S lib/index.js:1056-1100`） | P1 | 0.5 |
| D2 | 笔记**拆分存储**：索引 `notes.json` `647-648`；正文目录 `notes/` `650-651`；单篇 `notes/<id>.json` `653-654`；`saveNote/readNote` `725-759` | 索引只存 title/preview/tags/rev，正文独立文件 | 当前**单库**：`notes.json` items 直接带 `content`（`T lib/index.js:242-255/261/1268`），无 `notes/<id>.json` 层 | **不迁移拆分方案**，保持当前单库；`/import` 须能读 3.42 导出的 `content` 字段并写入当前结构；反向备份注明不兼容拆分目录 | P1 | 1–2 |
| D3 | `recycle.json` `350-352`；TTL 7 天 `347`；上限 500 `348`；条目含原 id/正文/版本历史快照 | 回收站存储 | 当前无 | **适配迁移**，随 A4；快照须保留 notes versions 与邮件来源字段 | P1 | 0.5 |
| D4 | `attachments/` 目录 `S lib/index.js:804` | 笔记图片 | 当前已有 | 复用现状 | P0 | 0 |
| D5 | 邮箱状态 `mail/todo.json`、凭据 `mail/config.ini`（`S lib/mail.js:157-190/478/557/762`） | 模块自管配置与清单 | 当前清单状态在引擎旁 `todo.json`（`T lib/index.js:188-190`），凭据布局以当前引擎为准 | 布局不一致；迁移 config 片段时按当前目录约定落盘，不照搬 `mail/` 子目录 | P1 | 0.5 |
| D6 | 飞书 `feishu/config.json` + `state.json`（`S lib/feishu.js:21-22`、`207-233`）；iMessage 同名双文件（`S lib/imessage.js:21-22`） | 模块凭据/会话/提醒状态 | 当前无 | 随对应桥接决策；凭据 600 权限 + 临时文件 rename 模式（`S lib/feishu.js:235-245`）可作实现参考 | P2 | — |
| D7 | `status.json` `S lib/index.js:288`、日志 `logs/plugin.log` `260`、端点 `api-endpoint.txt`、CLI 脚本 | 运行时诊断/引导 | 当前有端点文件机制（`T lib/index.js:561-574`） | 随 health 决策 | P2 | 0.3 |

### 2.6 配置 / 凭据

- **邮箱模板**：`S plugin/config.example.ini`（0.3KB）账号/授权码占位；凭据只落数据目录 600 权限，不进包（`S lib/mail.js:166-190`、`S 说明.md:12`）。当前沿用此原则，模板可直接参考。
- **飞书凭据**：`appId`（校验 `cli_`+16 位十六进制，`S lib/feishu.js:303-307`）、`appSecret`、`enabled`、`remind{dailyAt,todoAt,meetingLeadMinutes,quietStart/End}`、白名单；写入 tmp→rename→`chmod 0o600`（`S lib/feishu.js:235-245`）。来源包内**不含真实凭据**。
- **iMessage 凭据**：`selfHandle`、`allowlist`、`autoReply`、`pollSeconds`、提醒段（`S lib/imessage.js:29-47`）；macOS 专用。
- **安装登记**：3.42 脚本改 profile `package.json` 的 `dependencies` 与 `dsh.profile.bundles`（`S 说明.md:116-119`）；当前 `package.json` 已改为 `dsh.bundle.patch` 结构，`files` 仅 `icon.svg / locale/*.json / lib/*.js / ui/* / cordis.patch.yml / lib/types/**/*.d.ts`（`T package.json:22-29`），无 vendor 条目，lib 下不存在 feishu.js/mail.js/imessage.js。
- **边界**：任何桥接模块迁移，凭据目录必须沿用数据目录 600 模式，**不得把 config.json/config.ini 打进交付包**，不随导出文件外发。

### 2.7 外部依赖

| 依赖 | 来源证据 | 当前对照 | 建议 |
|---|---|---|---|
| npm 依赖 | `S package.json:34` `dependencies: {}` | 当前同为 `{}` | 无包管理器负担，vendor 为离线内聚 |
| Vditor | `S vendor/vditor/` 354 文件 6.9MB；`S client.js:2817` `VD_BASE` | 当前无 | 见 F6，暂缓/并行可选，**不整包带入** |
| 飞书 SDK | `S vendor/lark/lark-sdk.cjs` 1.9MB 压缩打包；加载 `S lib/feishu.js:275-281`；API 面 `Client/EventDispatcher/WSClient/LoggerLevel` `311-321/342` | 当前无 | 随飞书桥接决策；SDK 为打包产物，升级与漏洞排查不可见，迁移前先核验来源与许可证 |
| Node 内置 | `node:fs/promises`、`node:path`、`node:os`、`node:crypto`、`node:child_process`、`node:url`、`createRequire(import.meta.url)` | 当前同构 | 无冲突 |
| Python 依赖 | 仅标准库（见 E4） | 当前引擎同为标准库实现 | 无第三方安装需求 |
| 网络出口 | 飞书 `open-apis`（`S lib/feishu.js:360/395/640/654/660`）；IMAP/SMTP/CalDAV（Python 侧） | 当前邮件出口已在用；纪要转写依赖引擎 `transcribe` 子命令/外部 ASR，未配置时返回明确错误（`T lib/minutes.js:750/321/643`） | 飞书出口为新增面，需企业权限审批；ASR 可用性与凭据列为部署阻塞（见 §6） |
| 宿主客户端包 | `S package.json:40-48` inject `@deepseek-ai/dsh-client-locale / dsh-client-ui-primitives / dsh-api-gateway`，external `dsh-api-gateway/client` | 当前 `package.json` client 段同构 | 兼容 |

---

## 3. 十个重点专题逐项结论

### 3.1 飞书桥接 —— **重写或暂缓（P2），前置依赖核查**

- **来源**：`S lib/feishu.js` 810 行；装配 `S lib/index.js:2057-2074`（`createFeishuBridge({ctx,dataRoot,getWorkspaceId,readTodos,readMeetings})`）；清理 `2076-2080`。
- **能力**：长连接收 `im.message.receive_v1`（`S lib/feishu.js:313-316/342`）；消息分流 帮助/早报/待办/问答（`423-488`）；问答经会话控制器建/续会话（`546-603`）；定时早报/待办/会前提醒（`792-835`）；卡片失败降级纯文本、超长分片。
- **依赖**：① 后端桥接会话控制器 `sessionController`（非前端 `workspaces/uiWorkspace`，见 §2.2.1；`create/state/prompt/wait/rename`，`550/554/564/570/587/594/599-603`）；② vendor lark-sdk.cjs；③ `/feishu/status|config|test|ask` 路由；④ 定时轮询。
- **冲突**：当前注入**无 sessionController**（T4），该服务契约是否仍由宿主提供未核实；当前模型调用走 `llm.stream`，与会话控制器是两套机制。
- **建议**：**先做 P0 前置核查**宿主是否仍导出 `sessionController` 及其方法签名；不通过则桥接问答需改走当前会话/LLM 能力**重写**。估算 **8–15 人日**（SDK 适配 + 会话桥 + 提醒 + 真机联调），不含企业权限申请等待。

### 3.2 回收站 —— **适配迁移（P1），优先项**

- **来源**：后端 `S lib/index.js:347-460`（loadRecycle/recycleView/移入/恢复/彻底删），路由 `996-1026`；前端见 F2。
- **能力**：删除不物理抹除，7 天可恢复，保留原 id 与版本历史；上限 500。
- **依赖**：清单/笔记存储；前端 toast 与弹窗。
- **冲突**：当前删除为物理删除，无回收站文件与路由。
- **建议**：后端先落 `recycle.json` 与三路由，前端在 ui/ SPA 按 3.42 交互重建撤销与回收站弹窗。**后端 2–3 + 前端 2–4 人日**。

### 3.3 整库导入导出 —— **适配迁移（P1），优先项**

- **来源**：`/export` `S lib/index.js:966-994`；`/import` `1026-1153`；前端 F3。
- **能力**：导出 todos/meetings/notes JSON；导入同 id 跳过、逐条字段校验、计数回包。
- **依赖**：清单与笔记存储；导入需写当前单库 notes 结构（D2）。
- **冲突/缺口**：导出不含 attachments 二进制；3.42 拆分笔记正文与当前单库格式不同，导入器需结构映射。
- **建议**：**后端 3–4 + 前端 1–2 人日**；先定备份格式是否带附件。

### 3.4 health —— **适配迁移（P2）**

- **来源**：`S lib/index.js:955-964`，读 `status.json`（`288` 降级写入）。
- **冲突**：当前无该路由。
- **建议**：诊断用途，优先级低；**0.5–1 人日**，连同 status 降级机制一并补。

### 3.5 独立 mail 路由 —— **部分适配迁移（P1）**

- **来源**：`S lib/index.js:1155-1246`；`S lib/mail.js` 725 行；引擎白名单 `S lib/mail.js:36-44`（todo-scan/todo-list/todo-accept/todo-decline/todo-done/todo-add/self-check）。
- **能力**：HTTP 状态/配置/扫描/RSVP；模块自管 `config.ini` 与 `todo.json`。
- **冲突**：当前邮箱走工具 + 外置引擎 CLI，状态文件在引擎旁（`T lib/index.js:188-190`），无 mail HTTP 路由；引擎已是外置演进版。
- **建议**：仅补 `status/config/self-check` 适配片段；**scan/list/rsvp/done/add 一律复用当前工具与外置引擎，禁止整包覆盖 mail.js**。**2–4 人日**。

### 3.6 vendor vditor / lark-sdk —— **不整包带入（P2，分别决策）**

- **来源**：vditor 354 文件 6.9MB；lark-sdk.cjs 1.9MB；`S package.json:31` `lib/vendor/**`。
- **冲突**：当前无 vendor 目录；6.9MB 资源随包分发，编辑器若不在本期接入，vditor 不入库。
- **建议**：vditor 随 F6（包4，并行可选）；lark-sdk 随 §3.1。两者均为离线打包产物，迁移前需核验版本、许可证与已知漏洞；**禁止通过复制 vendor 目录方式整包覆盖当前 lib/**。

### 3.7 iMessage 孤立文件 —— **不迁移（排除项，P2）**

- **证据**：`S lib/imessage.js` 1019 行；`S package.json:22-32` `files` 清单**未列入**；index.js/client.js/mail.js/feishu.js 均无 import 或 `createIMessage` 引用（业务 JS 仅命中自身）；文件自导出工厂。
- **能力**：macOS 专用，读 `~/Library/Messages/chat.db`（需完全磁盘访问）+ `osascript` 控制「信息」App；问答与会话提醒双链路（`S lib/imessage.js:1-14`）。
- **冲突**：依赖 macOS 私有数据库与自动化授权；当前为 Windows 环境主线。
- **建议**：**不迁移**，不纳入打包清单；如未来需要，按 macOS 特性单独立项重写。**0 人日**。

### 3.8 直写 add 工具 —— **不迁移启用状态（P2 决策项）**

- **来源**：`S lib/index.js:1726-1814` addTodo/addMeeting/addNote；工具定义 `1856/1895/1930`；注册 `2084`。
- **冲突**：当前同名工具定义保留、注册注释停用（`T lib/index.js:2336-2338`），Agent 写入引导走表单/API。
- **建议**：维持当前停用口径；**直写 add 不默认恢复**；是否恢复直写属产品/稳定性决策，不由迁移默认带出。**0 人日**。

### 3.9 笔记存储差异 —— **保留当前单库，导入侧兼容（P1）**

- **来源**：拆分索引+正文 `S lib/index.js:647-654/725-759`；当前单库 `T lib/index.js:242-255/261/1268`。
- **冲突**：读路径、迁移逻辑、备份格式均不同；拆分方案下 notes.json 不被正文撑大（附件另走 attachments），当前单库靠 URL 引用避免正文塞图（`T lib/index.js:1149-1151`）。
- **建议**：不并入拆分结构；`/import` 映射 3.42 导出的 `content/format/tags/versions/rev` 到当前字段。**1–2 人日**（含历史备份兼容校验）。

### 3.10 sessionController 与 llm 冲突 —— **P0 前置核查，不可混用**

- **证据**：3.42 注入 `sessionController`（`S lib/index.js:49`），飞书/iMessage 桥接均靠它建会话、取状态、发提示、等回复、改名（`S lib/feishu.js:546-603`）；当前注入 `llm`（`T lib/index.js:36`），纪要走 `llm.stream`（`T lib/minutes-model.js:87-95/181-182`）。
- **冲突**：两套服务契约不在同一注入清单；桥接代码直接引用 `controller.create/state/prompt/wait/rename`，若宿主不再提供该服务，桥接会在运行期降级失败。**本节冲突仅指后端桥接会话服务；前端 `workspaces/uiWorkspace` 两侧同层，不是阻塞项（§2.2.1）。**
- **建议**：先核查宿主 DSH 当前实际导出的服务清单与 `sessionController` 签名；核查结论决定 §3.1 走"适配"还是"基于 llm/当前会话重写"。**核查 0.5–1 人日**，结论未出前不启动桥接迁移。

---

## 4. 当前分支已有能力基线（升级不得回退，实测校准）

以下为当前分支已落地、前端升级时须完整保留的能力，均经代码实读：

### 4.1 归档（本地邮件归档，`T lib/archive.js` + `engine/qqmail_archive.py` + `ui/archive.js`）

- **工具 8 + 路由 8**（见 §2.2、§2.4）。
- **真归档无业务去重 + 两阶段提交**：不按 UID/SHA 跳过、不共享物理 blob，每封独立物理副本（`engine/qqmail_archive.py:5-6`）；先把 `.eml` 原文、索引、空间关联、全部附件落盘并逐项校验，本地全部成功后才按 账号/文件夹/UIDVALIDITY/UID 复核身份并永久删除服务器邮件，删除后复查不存在；本地失败不删服务器邮件（`engine/qqmail_archive.py:10-11`、`archive.js:137`；删除段 `qqmail_archive.py:1073-1109`）。
- **空间关联自愈**：`item_spaces_fix` 修复表回补空间关联（`engine/qqmail_archive.py:465-471`）。
- **前置空间**：预览必须有目标空间，`needs_space` 抛错（`ui/archive.js:792`；后端 `validate_final_space` `qqmail_archive.py:123/1126`）；空间名 ≤100 字（`qqmail_archive.py:135-136`）。
- **纯元数据快照**：预览只在主题/发件人等元数据匹配，不下载正文全文（`archive.js:94-95`；快照 `preview_meta` `qqmail_archive.py:991`）。
- **排除机制**：`exclusion_key` 五元组哈希（账号/文件夹/UIDVALIDITY/UID/Message-ID），仅排除当前快照内邮件，不删服务器或本地既有数据（`qqmail_archive.py:44-45/1133-1139`；`archive.js:144`）。
- **上限**：预览批次冻结 **100** 封，超出 overflow 提示（`qqmail_archive.py:41/1141/1226-1227`；`archive.js:101/438`）；检索默认 **50**、上限 500（`qqmail_archive.py:761/789`；`archive.js:112`）；前端分页 **20/50** 切换（`ui/archive.js:853`）。
- **导航原话**：`raw_text` 原样留痕，不作为筛选条件反推（`archive.js:83/130`）。
- **root 固定**：归档库根由配置/环境变量确定，附件读取强制落在根内防穿越（`archive.js:7-13`；`qqmail_archive.py:353-358/830`；前端回显 `ui/archive.js:614/594`）。
- **按需检索 / 重置 / 错误态**：未检索或刚重置不自动查询（`ui/archive.js:28/763-764/676-681`）；`resetSearch` 清条件与结果、递增代次使在途响应失效（`686-692`）；空间列表/检索失败显式错误态，不得伪装成空库或 0 封（`587-603/699-706`）。
- **最新（76）空间调整语义**：预览区改选已有/新建仅作最终去向二次确认，不重新预览、不查询邮箱、不触发表单提交，空间与预览不同也沿用原冻结快照（`archive.js:137/143`；`ui/archive.js:823-846`）；**run = 冻结 UID 快照 − 排除集 + 最终确认空间**（`archive.js:151-153`；`qqmail_archive.py:1133-1141/1126`）；**reset 清 UI 批次状态，并经 `preview/cancel` 使后端令牌作废**（`ui/archive.js:311-316/346-360`；后端 `invalidate_preview` `qqmail_archive.py:555-566/1019-1020`）。
- 预览有效期 30 分钟（`ui/archive.js:551`）；摘要卡片：扫描/候选、命中邮件、未读/含附件、预览有效期（`ui/archive.js:547-551`）。

### 4.2 会议纪要（`T lib/minutes.js` + `minutes-model.js` + 外置引擎）

- **工具 3 + 路由 7**（见 §2.2、§2.4）；七类模板笔记幂等初始化、不覆盖用户笔记（`minutes.js:26-33/216-237`）。
- **纪要模板复用**：模板正文从笔记读取（`minutes.js:197-199/421-425/717-726`）；生成前引擎 `validate`，渲染走引擎 `render`（`minutes.js:462/494`）；幂等键重复请求返回同一文档（`minutes.js:774`）。
- **转写链路**：完整结果 `transcribe` 子命令保持兼容，真实增量音视频转写使用 `transcribe-stream` JSONL + 任务轮询/取消路由；真实 ASR 未配置时返回明确错误与配置方法（`minutes.js:311-329/640-643/750/816-825`）。
- **确认制**：未确认或 minutes 缺失不生成纪要（`minutes.js:765/776`）。

### 4.3 会议通知模板与会议表单

- **通知模板（SMTP）**：模板存为笔记（`email_template` 标记，`T lib/index.js:222-255`）；主会议落库成功后、用户勾选通知且存在有效 To，才进入 SMTP 分支（`T lib/index.js:1058`）；`TIDYWORK_SMTP_MOCK=1` 时只落隔离 JSON，绝不连 SMTP（`T lib/index.js:315-322`）。
- **会议表单**：`tidywork_open_meeting_form` 导航到主表单，通知只预填 To/Cc 不发送；中文时间区间拆起止字段；新建导航固定 `meeting_kind=note`，不自动开建会子窗口、不代建腾讯会议（`T lib/index.js:1781/2174`）。

### 4.4 其他现状模块（避让清单）

- 联系人抽取 `T lib/contacts.js`（只读笔记，歧义进 warnings，`71` 条上限 50）；邮件通知模板初始化、纪要模板初始化失败仅写 error.log 不阻断启动（`T lib/index.js:2321-2331`）。
- 邮箱双库权威：引擎 `todo.json` 为邮箱来源状态权威，done/accept/decline 先走引擎子命令再同步回看板 `todos.json`（`T lib/index.js:1209/188-190/508-510`）。

---

## 5. 分阶段实施计划（迁移执行阶段遵循，本报告不执行）

> 仅为规划顺序；每阶段结束应有可回退快照与核验记录。**严禁整包覆盖**。阶段号与 §9.2 迁移包编号相互独立。

1. **基线冻结**：固定当前 4.8.20 插件目录、外置引擎、`ui/`、数据目录的当前版本（发布 4.8.21）；记录包名/版本、22 工具清单、路由清单、数据文件清单；对源码与引擎做哈希存档。
2. **隔离**：在独立副本/分支内开展适配与重建，不直接改运行实例；凭据与真实邮箱/日历/ASR 在隔离阶段一律用 mock 或测试账号。
3. **适配层**：以当前 `engineDir()`、数据目录约定、ui/ SPA 架构为接入点；3.42 分支代码只做功能片段摘取与视觉参照，不引入 3.42 打包路径、3.42 vendor、3.42 引擎目录。
4. **功能开关**：适配层能力（回收站、导入导出、mail config/status、health）先挂开关，默认关闭；整体 UI 重建受 §10.5 差异清单门禁约束；核查未通过的桥接类模块不接开关。
5. **逐模块 A/B 对照**：按模块单独开启对照（3.42 交互离线只读参考 vs 重建实现），同包名/id 下不得双份 bundle 并存；需要双副本对照时只在隔离目录进行，测试后重启单一实例。
6. **备份 dry-run**：导入导出先在隔离数据副本上 dry-run，校验字段映射、同 id 跳过、单库 notes 兼容、不含/含附件两种口径；不触达真实邮箱与服务器邮件。
7. **真实工具 / API / GUI 验证**：开关开启后依次验证 DSH 工具调用 → HTTP API → 侧边栏 GUI 三层；归档/纪要走确认制与两阶段提交路径，不跳过预览与确认。
8. **哈希与回退**：上线前再次哈希比对基线；保留回退包与数据备份；任一层异常即回退到冻结基线，不就地修补覆盖。

---

## 6. 阻塞项（Blockers）与最终顺序

### 6.1 当前阻塞清单（须在对应模块动手前解除或确认）

| # | 阻塞 | 证据 | 影响 |
|---|---|---|---|
| B1 | **同包名 / 同 bundle id**：两侧均为 `@tidywork/dsh-plugin`（`S package.json:2`、`T package.json:2`） | 双份插件不可在同一 profile 并存注册；对照只能在隔离目录 | 所有"双副本 A/B"环节受限 |
| B2 | **engineDir 与 archive_root 为本机绝对路径**：引擎默认绝对路径 `T lib/index.js:87-90`；归档根 `cfg.archive_root` / `QQMAIL_ARCHIVE_ROOT` / 默认 `package_root/archive`（`engine/qqmail_common.py:176/190-191`、`qqmail_archive.py:830`） | 换机/换目录后引擎与归档库定位失效 | 部署与迁移前须改为可配置路径或环境变量 |
| B3 | **archive.db 存绝对 eml_path**：`items.eml_path`、`item_spaces.eml_path` 写 `str(display_path)` 绝对路径（`engine/qqmail_archive.py:678/693-694`） | 归档库迁移/换机后附件与原文路径需重锚 | 数据搬迁脚本须做路径重锚与校验 |
| B4 | **todo.json 与 todos.json 双库**：引擎状态 `todo.json`（`T lib/index.js:188-190`）与看板 `todos.json`（`T lib/index.js:510/844/1500/1553`） | 同步方向与权威源不清会造成状态漂移；导入导出须明确以哪侧为准 | 回收站等能力接入前先定双库映射 |
| B5 | **notes 单库 vs 3.42 拆分**：当前单库 `content` 在 items 内；3.42 索引+`notes/<id>.json` 拆分（见 D2） | 3.42 备份导入需结构映射；拆分方案不得并入当前结构 | 导入器兼容先行 |
| B6 | **后端桥接 `sessionController` vs llm**：注入契约不同（T4 / §3.10）；前端 `workspaces/uiWorkspace` 不在本阻塞项内 | 飞书桥接在当前宿主上可能无后端会话控制器可用 | 桥接类模块 P0 前置核查 |
| B7 | **双 A/B 副本与重启**：同包名下双副本需隔离目录，对照结束须重启单一实例 | 运行实例切换需重启生效 | 按阶段安排重启窗口 |
| B8 | **宿主接口及凭据 / ASR 依赖**：宿主服务清单待核实；邮箱/日历/SMTP/飞书凭据、纪要 ASR 未配置时能力不可用（`T lib/minutes.js:750`；`S lib/feishu.js` 凭据段） | 桥接、通知、转写在缺凭据/缺服务时降级 | 部署前逐项核验凭据与外部服务可用性 |

### 6.2 最终实施顺序（建议，以 §10.6 选定路径为前提）

1. **P0 核查与基线**：冻结基线、哈希存档；核实宿主服务清单（B6）、22 工具与路由现状、凭据/ASR/外部接口可用性（B8）。
2. **P1 数据与后端适配**：先定双库权威与 notes 导入映射（B4/B5）；再适配回收站后端（A4/D3）、整库导入导出后端（A2/A3）、mail config/status 片段（A5）。
3. **P1 前端重建/接入**：按 §10 选定路径完成四页整体视觉重建；在重建后 ui/ 内补回收站、导入导出入口与表单片段（F2/F3/F5）；附件复用现状（F8/A6）；归档/纪要/通知/联系人/转写入口在新导航中就位（§10.4）。
4. **P2 可选/暂缓**：health（A1）、邮件通知/纪要模板避让现状；飞书桥接待 B6 核查通过后再定适配或重写（§3.1）；Vditor 编辑器独立决策，并行可选，不整包带入（F6/§3.6）；iMessage 不迁（§3.7）；直写 add 不默认恢复（§3.8）。前端工作项链路与系统提示属同层现状，不作为工具迁移项（§2.2.1）。
5. **验证与回退**：隔离 dry-run → 工具/API/GUI 三层验证 → 单点开启对照 → 异常回退冻结基线。

### 6.3 明确不做（本期红线）

- 不把 3.42 解包树整包复制进 `dsh-plugin\plugin`，不覆盖任何当前模块。
- 不把 3.42 Python 引擎并入当前包、不把 engine 重新打进插件包。
- 不整包带入 vditor / lark-sdk vendor 目录。
- 不默认恢复 3 个停用的直写 add 工具。
- 不迁移 iMessage 桥接。
- 不改动真实邮箱、日历、服务器邮件与现有数据；评估阶段未执行任何写入。

---

## 7. 来源侧工作量汇总（初评口径，估算，非承诺）

> 下表为早期"选择性回补"初评下的模块估算，**不等于 §10 整体前端升级口径**；整体重建的定性区间以 §10.6 为准。

| 优先级 | 事项 | 建议 | 估算人日 |
|---|---|---|---|
| P0 | 引擎打包、已有邮箱工具、附件路由、前端架构、vendor 整包覆盖 | 复用现状 / 不迁移 | 0（核查约 1） |
| P1 | 回收站（后端 + 前端） | 适配迁移 | 5–7 |
| P1 | 整库导入导出（后端 + 前端） | 适配迁移 | 4–6 |
| P1 | mail config/status/自检片段 | 适配迁移 | 2–4 |
| P1 | 笔记导入结构兼容 | 适配迁移 | 1–2 |
| P1 | 来源安全中间件核对 | 核对现状 | 0.5 |
| P2 | 飞书桥接（依赖 §3.10 核查） | 重写 / 暂缓 | 8–15 |
| P2 | Vditor 编辑器接入 | 并行可选 / 暂缓 | 5–10 |
| P2 | health、PDF 导出、状态诊断 | 适配 / 重写 / 暂缓 | 约 2–3 |
| 排除 | iMessage 桥接、patch_dsh_package.py、直写工具启用、引擎文件随包带回 | 不迁移 | 0 |

**初评口径 P1 合计约 13–19.5 人日；P2 合计约 15–28 人日（条件触发）。** 以上为代码规模与依赖摩擦的粗估，不含全量回归、联调等待、权限申请与真机环境准备，**不构成交付承诺**。注：早期 T1「workspace 工具核查 0.5 人日」项已撤回（§2.2.1 更正：`tidywork:workspace` 为会话级系统提示，非工具）；前端会话链路对齐计入 §10.6 重建块，不单独计工具迁移人日。

---

## 8. 只读边界声明

- 本报告为任务 75 唯一新建交付物；除该 `.md` 外未修改任何源码、ZIP、配置、数据文件。
- 来源侧代码仅在既有隔离解包目录内只读查阅；未重新解压 ZIP，未执行 ZIP 内任何脚本、引擎或桥接代码。
- 当前分支仅做只读读取与检索；未运行插件、未调用邮箱/日历/ASR、未写入任何数据目录。
- 报告内所有行号均来自本次实读；若后续代码变更，行号需重新校准。

---

## 9. 现有能力零回归与稳定性门禁（强制约束，A/B 路径共同适用）

> 本章为前文 §2、§3 中所有"适配迁移/复用"建议以及 §10 整体前端重建的**前置强制约束**：凡未满足本章门禁的条目，不得进入发布。本章所述验证门禁为未来迁移阶段要求；本轮为只读评估，**未执行**真实生成、SMTP、GUI 或全量回归验证。

### 9.1 版本口径校准

- 前文以 **4.8.19** 为历史评估快照，保留不改；它不是当前最新部署。
- 74 收尾后当前发布版本为 **4.8.21**（`T package.json:4`，包名仍 `@tidywork/dsh-plugin` `T package.json:2`）；运行时代码与 **4.8.20** 一致，4.8.21 仅为测试校验与版本号变化。
- **零回归运行基线统一写作：`4.8.20 运行能力基线 / 当前发布 4.8.21`。** 本章所有 off/on 一致性、基线矩阵与回退比对，均以该基线为准；不再以 4.8.19 作为运行基线。

### 9.2 迁移包编号（与 §5 阶段号相互独立，不冲突）

| 迁移包 | 内容 | 对应前文 | 备注 |
|---|---|---|---|
| 包1 | 回收站（待办/会议/笔记删除恢复、撤销、回收站列表/恢复/彻底删） | F2 / A4 / D3 / §3.2 | P1 适配 |
| 包2 | **笔记/联系人数据与导入导出**（notes 单库兼容、联系人保真、整库导入导出、模板硬保护） | F3 / A2 / A3 / D1 / D2 / §3.3 / §3.9 | P1 适配，本章 9.6/9.7 硬保护 |
| 包3 | mail config/status/自检只读片段 | F5 / A5 / §3.5 | P1 适配，不重复建 scan/rsvp 路由 |
| 包4 | **Vditor 并行可选接入**（默认当前编辑器，开关控制） | F6 / A7 / §3.6 | P2 可选，本章 9.4 门禁 |
| 包5 | 飞书桥接（暂缓/阻塞） | §3.1 / §3.10 | 依赖 B6 核查结论 |
| 排除 | iMessage、整包覆盖、3.42 client 覆盖、3.42 引擎随包带回、直写 add 恢复 | §3.7 / §3.8 / E1–E2 | 见 9.9 |

### 9.3 高风险禁止项与接入约束

**以下方式为高风险，明确禁止：**

1. **整包替换**：把 3.42 解包树整体复制进 `dsh-plugin\plugin`，或用 3.42 包覆盖当前任意模块（见 §6.3）。
2. **3.42 `client.js` 覆盖**：3.42 分支 5311 行内联工厂前端不得挂载或覆盖当前 slots 壳 + `ui/` SPA 架构（F1）。
3. **直接替换当前编辑器**：Vditor 不得先于当前编辑器成为默认编辑器，不得替换现有编辑器组件（见 9.4）。

**接入约束（包1/包2/包3 及后端能力承接）：**

- 只能**新增**命名空间、路由前缀、工具别名或功能开关；既有路由路径、数据文件、工具名、响应字段保持不变。
- 新功能一律挂**功能开关，默认关闭**；开关未打开时，行为与 `4.8.20 运行能力基线 / 当前发布 4.8.21` **逐项一致**。
- 开关打开后，除 §10.5 经批准列入差异清单的视觉/布局/导航/交互差异外，**现有界面、数据、API、工具行为零变化**；不得修改既有响应字段的名称、类型、语义与默认值。
- 不得为接入新功能而重写当前 notes 单库结构、双库权威关系或外置引擎路径（见 B4/B5/E2）。

### 9.4 包4：Vditor 并行可选门禁

- **并行可选，默认当前编辑器**：当前编辑器保持为默认与唯一生效路径；Vditor 仅在开关显式开启后作为可选入口出现。
- **Markdown 保真**：原始 Markdown 按字节/文本保真；Vditor 加载与保存**不得自动转换、不得重写正文、不得破坏占位符**（含会议邀请模板 `{{recipient_name}}` 等模板变量）；不得绕过现有版本逻辑（`id/rev/versions`）。
- **一键回退无反向迁移**：回退只切回当前编辑器，不需要任何反向内容迁移；切回后正文与版本号与切换前一致。
- **vendor 不整包覆盖**：不得复制整个 `vendor/` 目录覆盖当前；所需离线资源按隔离目录按需引入，并先核验版本、许可证与已知漏洞（§3.6）。
- 若接入方案要求"先替换现有编辑器"或"自动迁移/重写笔记正文"，该方案转入 **必须阻塞**（见 9.9）。

### 9.5 零回归基线矩阵

> 验证层级：**L1** 接口/存储 dry-run（隔离数据副本）；**L2** DSH 工具调用 + HTTP API；**L3** 真实侧边栏 GUI 回归。当前环境**没有可靠的桌面 GUI 自动化能力**，L3 记为未来发布前强制门禁，本轮不声称已通过 L3。
> off = 新功能开关关闭；on = 开关开启（仅包4 涉及编辑器切换；其余包 on 指新增入口可见；整体 UI 重建的 on 差异边界见 §10.5）。

| # | 能力域 | 基线证据（4.8.20/4.8.21） | off 预期 | on 预期 | 验证层级 | 失败处置 |
|---|---|---|---|---|---|---|
| M1 | 笔记 增/删/改、版本历史、附件 | notes 路由 `T lib/index.js:1267`；条目顶层字段 `content/title/tags/rev/versions/id` `250-253`；附件路由 `1151-1174` | 笔记 CRUD、版本回溯、附件上传/回读与基线一致 | 包2 导入导出入口可见；既有笔记读写路径与字段零变化 | L1 + L2（L3 未来门禁） | 任一笔记正文/版本/附件丢失或字段语义变化 → 阻断，回退检查点 |
| M2 | 待办 前端交互 + API | todos 路由 `T lib/index.js:843`；看板只读工具 `tidywork_todo_list` `2304`；todo.json↔todos.json 双库权威 `188-190/1209` | 待办列表、筛选、完成状态、表单导航与基线一致 | 包1 撤销/回收站入口仅在操作删除后出现；既有待办写入路径不变 | L1 + L2（L3 未来门禁） | 双库状态漂移或既有待办字段变化 → 阻断 |
| M3 | 会议 前端交互 + API | meetings 路由 `T lib/index.js:994`；`tidywork_meeting_list` `2305`、`tidywork_open_meeting_form` `2306`；时间拆分/参会人/cc 字段 `1781/2174` | 会议列表、详情、表单预填、参会/抄送与基线一致 | 包1 会议撤销入口按基线交互出现；既有会议写入路径不变 | L1 + L2（L3 未来门禁） | 会议字段、参会人或导航预填异常 → 阻断 |
| M4 | 会议通知（模板 + SMTP/mock） | 邀请模板笔记 `T lib/index.js:221-257`；SMTP 硬顺序分支 `1058`；`TIDYWORK_SMTP_MOCK=1` 仅落隔离 JSON `315-322` | 未勾选通知/无有效 To 不发信；mock 路径与基线一致 | 不新增真实发信路径；模板渲染结果与基线一致 | L1（模拟 SMTP 渲染）；真实 SMTP 为未来发布门禁 | 模板被覆盖、占位符丢失或误连真实 SMTP → 阻断 |
| M5 | 联系人 抽取/唯一/歧义匹配/选择 | `T lib/contacts.js:36-72`；note-contacts 路由 `1235-1263`（404 缺失、409 同名碰撞、warnings 上限 50） | 联系人查询、姓名↔邮箱、歧义 warnings 与基线一致 | 包2 导入导出不覆盖较新联系人；表单参会/抄送选择不变 | L1 + L2（L3 未来门禁） | 联系人丢失/重复/误匹配 → 阻断 |
| M6 | 纪要 模板/分类/生成/下载/确认 | 7 类模板 `T lib/minutes.js:26-33`；路由 download/upload/confirm-transcript/generate/详情 `796/833/841/849/864`；工具 `1019/1032/1047`；validate/render `707/739`；幂等键 `644-646/757` | 模板读取、分类枚举、确认制生成、下载与基线一致 | 不改变模板笔记与生成流程 | L1 + L2（L3 未来门禁） | 模板条目、生成结果或下载链接异常 → 阻断 |
| M7 | 74 增量转写 / 失败 / 取消 / 重开 | 转写 `T lib/minutes.js:926`；任务状态机 `190-231/238/244/519/826`；ASR_EMPTY/ASR_RUNTIME_ERROR/ENGINE_FAILED 明确错误码 | 上传文字稿/音视频、取消、取代前一任务、失败后重开与基线一致 | 转写链路不被编辑器或存储适配影响 | L1 + L2（ASR 可用性见 B8） | 转写状态回写错乱、迟到事件覆盖新稿 → 阻断 |
| M8 | 归档 预览/快照/排除/空间/重置/检索/详情/附件/root | 工具 `T lib/archive.js:119-197`；路由 `225/248/249/255/262/265/271/275`；无去重 + 两阶段删除 `engine/qqmail_archive.py:5-11/1073-1109`；冻结批次 100、检索 50/500、分页 20/50 `41/761/789`、`ui/archive.js:853`；预览/cancel 后端作废令牌 `qqmail_archive.py:555-566/1019-1020`；路径防穿越 `archive.js:7-13` | 预览、UID 快照、逐条排除、最终空间不重扫、重置作废 token、本地检索/详情/附件/root 回显与基线一致 | 归档模块不在任何迁移包内改动；仅做回归对照 | L1 + L2（L3 未来门禁） | 归档删除、快照、令牌作废或路径安全任一回归 → 阻断 |
| M9 | 22 个已注册 DSH 工具 + 3 个停用工具 | 注册清单见 §2.2（导航/看板 6、邮箱 5、归档 8、纪要 3）；停用 3 个 `T lib/index.js:2336-2338` | 22 工具名称、参数 schema、输出 schema、行为与基线一致；停用 3 个**不复活** | 新增工具只能使用新命名；不得改动既有工具 schema 与描述 | L2 | 既有工具行为/描述/输出变化，或停用工具被重新注册 → 阻断 |
| M10 | Python 引擎现有全部子命令 | 邮箱/日历/待办 CLI（folders/create-folder/search/detail/attachment-check/download-attachment/send/reply/forward/daily-stats/pending-important/person-unhandled/lookup-recipient/batch-mark-read/batch-mark-unread/batch-add-category/flag/unflag/batch-flag/batch-unflag/batch-move/batch-delete/self-check/summarize/calendars/list-events/event-detail/create-event/update-event/delete-event/event-from-mail/todo-scan/todo-list/todo-accept/todo-decline/todo-done/todo-add/todo-parse）；归档 CLI 9 个（archive-plan/preview/preview-cancel/run/job/space-list/search/detail/attachment）；纪要引擎 transcribe/transcribe-stream/classify/validate/render/self-check | 全部既有子命令入参、退出码、JSON 输出与基线一致 | 不并入 3.42 引擎、不随包重打 engine/（E1/E2） | L1（隔离副本 dry-run） | 任一既有子命令行为或输出回归 → 阻断 |

### 9.6 模板硬保护（8 篇，同级强制资产）

**受保护模板清单：**

1. 会议纪要 7 篇：DISC 需求讨论会、REQ 需求评审会、ARCH 架构评审会、WEEK 项目例会（前缀 REG）、TECH 技术方案讨论、RPT 汇报版、MTG 通用会议（`T lib/minutes.js:26-33`）。
2. 邮件模板 1 篇：《邮件模板－会议邀请》（`T lib/index.js:221/250-251`，`email_template=true`，`email_template_type=meeting_invite`，标签 `邮件模板`）。

**权威字段与保护规则：**

- `notes.json` 各条目**顶层** `content`、标题、精确标签、`minutes_template`/`email_template`/模板类型、`id`/`rev`/`versions` 为权威；读取以当前顶层正文为准，不读 versions 硬编码回退（`T lib/index.js:259-272`）。
- 用户对模板的后续修改、以及今后新增的模板，与内置模板同级受保护：必须随当前笔记功能完整创建/保留并真实可用，**不受导入导出、存储适配、Vditor 接入影响**。
- 3.42 分支模板**不得覆盖**较新的用户版本；内置 Markdown 仅在条目缺失时初始化，已有正文一律不覆盖（邀请模板 `T lib/index.js:246-254`；纪要模板 `T lib/minutes.js:216-237`）。
- 导入导出对模板条目**全字段保真、幂等**；碰撞必须报告，不得重复、不得丢失、不得静默改写；碰撞默认**阻断或隔离为待处理**，不自动覆盖。

**发布门禁（未来迁移发布前执行，本轮未执行）：**

1. 8 篇模板在库中**唯一存在**（同名重复/缺失均不通过）。
2. 迁移前后、导出→导入往返、编辑器切换前后，正文及受保护字段无意外差异（字节或文本级比对）。
3. 7 类独立模板工具读取结果与对应条目顶层全文一致。
4. 项目例会（WEEK/REG）真实生成一篇纪要验证链路。
5. 会议邀请模板在 mock SMTP 下完成一次渲染验证，占位符正确替换。
6. 以上任一失败，**不发布**。

### 9.7 联系人笔记硬保护

- 联系人笔记虽非模板，但通知与参会选择依赖，属**同级硬保护资产**：标题、正文、标签、联系人字段、`id/rev/versions` 及用户修改全部保真。
- 导入导出幂等，**不得覆盖较新联系人**；Vditor 接入不得破坏笔记内结构化内容（姓名↔邮箱行、歧义 warnings）。
- 发布前验证（未来门禁）：联系人查询、唯一/歧义匹配（404/409）、会议表单参会人与抄送选择、对话导航预填均正常；迁移前后无丢失、无重复、无误匹配。

### 9.8 阶段隔离、回归与回退

- 每一阶段必须在**隔离 profile + 隔离数据副本**中进行；依次执行 L1 存储/接口 dry-run、L2 工具与 API 回归、L3 真实 GUI 回归；每阶段结束保留可回退检查点与哈希记录。
- 任一阶段回归失败，**不发布、不进入下一阶段**。
- 回退路径按优先级：① 关闭功能开关（flag off，回到基线行为）；② 单插件恢复到冻结基线包；③ 数据快照恢复。回退必须可操作、可验证；**不空泛承诺"零风险"**。
- 当前没有可靠桌面 GUI 自动化能力：这不阻碍把 L3 写为未来强制门禁，但本轮评估**不得声称 GUI 已验证**。

### 9.9 三分类结论

**A. 相对低风险（须同时满足：新增隔离、off 与基线一致、数据保真、9.5 全部门禁通过）**

- 包1 回收站后端 + 前端（适配迁移，P1）。
- 包2 笔记/联系人数据与导入导出（适配迁移，P1，含 9.6/9.7 硬保护门禁）。
- 包3 mail config/status/自检只读片段（适配迁移，P1，不触碰既有邮箱工具与外置引擎）。

**B. 必须阻塞（条件解除前不得开工/发布）**

- 飞书桥接：`sessionController` 服务契约未核查（B6 / §3.10）；核查不通过则需基于当前 llm/会话能力重写。
- Vditor 若方案为**直接替换**现有编辑器，或要求自动转换/重写笔记正文（违反 9.4）。
- 任何需要**重写当前 notes 单库结构**或改动双库权威、既有路径的方案（B4/B5）。
- 任何改动 22 个既有工具的 schema/描述/输出、既有 API 响应字段语义或既有存储路径的接入。

**C. 建议放弃（不进入迁移范围）**

- iMessage 桥接（§3.7，macOS 专用孤立文件）。
- 整包覆盖、3.42 `client.js` 覆盖、3.42 Python 引擎随包带回或随包重打（F1/E1/E2）。
- 直写 add 工具默认恢复（§3.8，维持停用）。
- 3.42 vendor（vditor/lark-sdk）整包带入当前 lib/（§3.6）。

---

## 10. 整体前端升级重评：路径 A / 路径 B（权威章节）

> 本章取代 §1.1 初评中"选择性回补"的主线判断。证据行号沿用 §2–§4；本章风险、前提与工作量为定性评估，**非交付承诺**；本轮未升级任何代码、未验证真实 GUI。

### 10.1 目标基线与必须保留的资产

**前端设计基线（取自 3.42 分支）**：工作台 / 待办 / 会议 / 笔记四面板的视觉、布局、侧边导航、弹窗形态、笔记编辑器形态、功能入口位置与交互节奏；回收站、整库导入导出、邮箱配置/状态、内链插入、PDF 导出等入口与交互参照 3.42 实现。

**必须完整保留的当前分支资产（不得因前端升级回退）**：

- 后台：外置 Python 引擎 12 个 py 及其全部既有子命令（M10）；webServer 现有路由分组（§2.4）。
- 工具：22 个已注册 DSH 工具的名称、schema、描述、输出与行为；3 个停用工具不复活（M9）。
- 数据：notes 单库结构、todo.json/todos.json 双库权威、attachments、归档库结构与路径约定（D1/D2/D4/B4/B5）。
- 业务能力：本地归档 8 工具 8 路由及两阶段提交/快照/排除/重置/检索语义（§4.1/M8）；会议纪要模板/分类/生成/下载/确认/真实增量转写（§4.2/M6/M7）；会议通知模板与 SMTP/mock 分支（§4.3/M4）；联系人抽取与唯一/歧义匹配（§4.4/M5）；草稿导航 nonce 预填机制（`T client.js:4620-4636`）。

### 10.2 路径 A：整套 3.42 前端直接挂载

**做法**：把 3.42 分支内联工厂前端（`client.js` 5311 行 + 内联样式 + 内建 Vditor + vendor）整体挂进当前宿主，以 3.42 面板/弹窗为运行时界面。

**必须逐项解决的依赖与风险（任一未解决即不得判为低风险）：**

1. **宿主 inject / 会话契约**：前端 `workspaces/uiWorkspace` 两侧均已注入（`S client.js:307/312/317`；`T client.js:4420/254-275`），属同层现状，不构成阻塞。需分别核查两类缺口：① 前端 `ctx.sessions`（普通新会话隔离包装，`S client.js:340-341`）当前未见对应注入与调用；② **后端** `sessionController`（`S lib/index.js:49`，飞书桥接会话控制）当前注入为 `llm`（`T lib/index.js:36`）。挂载前须核实宿主 DSH 当前实际导出的全部服务与签名；`sessionController` 缺失只影响飞书桥接（B6/T4/§3.10），不要与前端工作区服务混判。
2. **webServer 路由契约**：3.42 前端调用 `/recycle`、`/export`、`/import`、`/health`、`/mail/*`、`/feishu/*`、`/vendor/vditor/*` 等路由；当前路由表（§2.4）缺这些端点。直接挂载意味着要么补齐一整套 3.42 路由，要么前端大量 404；补齐路由又会与当前外置引擎、双库权威、notes 单库产生对接面（A1–A5/D2/D5）。
3. **数据契约**：3.42 笔记为索引 + `notes/<id>.json` 拆分（D2），当前为单库 content-in-items；待办/会议清单字段需逐条映射；回收站 `recycle.json` 不存在。直挂前端会直接读写拆分结构或迫使后端改库，触碰 B5 阻塞线。
4. **静态 vendor 与白名单**：当前 ui 白名单仅 `index.html/app.js/app.css/base.css/tokens.css/archive.html/archive.css/archive.js`（`T lib/index.js:817`）；3.42 vendor 含 vditor 354 文件 6.9MB、lark-sdk 1.9MB，直挂需放开静态资源白名单并引入整包离线产物（§3.6/A7），许可证与漏洞面需先核验。
5. **面板挂载与注册**：当前面板注册表走 iframe 加载 ui/ SPA（`T client.js:4427/4508/4511`，归档面板 `tidywork-archive` 挂 `archive.html` iframe，`4390-4396`）；3.42 为侧边栏四面板工厂渲染，无归档页、无纪要工作区、无联系人选择入口。直挂后当前独有模块（归档/纪要/通知/联系人/转写）在 3.42 导航中**没有入口位置**，会被挤出可见界面。
6. **弹窗与事件总线**：3.42 `Modal` 为本地状态工厂组件（`S client.js:517/780/1007/1207/1893/2431/4461/4485`）；当前为原生 `<dialog>` 表单 + 草稿导航 nonce 事件流（`ui/index.html:295/342/392/408`；`T client.js:4620-4636`）。两套弹窗生命周期、关闭回流、预填字段不能直接互通。
7. **纪要 / 归档接入风险**：归档两阶段提交、冻结快照、排除、令牌作废等语义由当前 `archive.js` + 引擎 + `ui/archive.js` 闭环实现（§4.1）；纪要确认制、转写状态机、幂等键由 `minutes.js` 闭环（§4.2）。3.42 前端没有这些流程的界面与状态约定，直挂后需在 3.42 壳内反向补一套对接，否则预览/确认/取消/重开链路不可达。
8. **引擎与打包结构**：3.42 引擎随包、`ENGINE_DIR=plugin/engine`（E1/E2）；当前为外置引擎 + `engineDir()`。直挂若沿用 3.42 打包方式，会破坏当前外置引擎路径与归档根配置（B2/B3）。

**路径 A 前提**：宿主服务契约核查通过；路由/数据/vendor/弹窗四层适配层全部补齐；当前独有模块在 3.42 导航内补回入口；同包名隔离双副本对照（B1/B7）。
**定性判断**：A 的适配量不低于 B，且把两套架构分叉长期叠加在同一运行实例上，遗留架构债务；**不可轻易判为低风险**。

### 10.3 路径 B（推荐）：以 3.42 为设计基线，逐页整体重建到当前可运行架构

**做法**：保留当前 slots 壳 + `ui/` SPA + 外置引擎 + 22 工具 + 现有数据结构；以 3.42 的视觉、布局、导航、交互、编辑器形态为设计稿，**逐页整体重建**前端；3.42 缺失而后端需要的能力（回收站、导入导出、mail config/status、health、内链、PDF 导出）经**适配层**承接；3.42 前端代码仅作参照与交互蓝本，不整段搬入。

**这不是"保留现 UI 只加按钮"**：四面板的页面结构、侧边导航、弹窗、列表/表单/编辑器布局按 3.42 基线重做；差异边界受 §10.5 差异清单门禁约束。

**复用与重建分界：**

- **复用当前**：后台引擎与子命令、22 工具及 schema、现有 API 路由与响应字段、notes 单库与双库权威、归档/纪要/通知/联系人/转写后端、草稿导航 nonce 机制、附件路由。
- **按 3.42 重建**：工作台、待办、会议、笔记四页页面与交互；回收站弹窗/撤销条；导入导出入口与表单；邮箱配置/状态/自检弹窗（包3）；笔记内链插入；PDF 导出（可选）。
- **适配层承接**：3.42 前端需要的新端点（recycle/export/import/health/mail config-status）以当前数据目录约定与单库结构实现；不反向要求后端迁就 3.42 拆分结构。
- **编辑器**：当前编辑器默认保留；Vditor 按包4 独立开关并行可选（9.4），不先替换。

### 10.4 完整前端对照矩阵（改版后接入与可达性）

> "3.42 基线"列取自 `S client.js`；"当前现状"列取自 `T client.js` / `ui/index.html` / `ui/archive.html`。改版后接入方式为路径 B 目标态；路径 A 对应接入见 §10.2。

#### 10.4.1 面板与导航

| # | 界面元素 | 3.42 分支现状 | 当前分支现状 | 改版后接入 / 可达方式（B） |
|---|---|---|---|---|
| P1 | 工作台 | 四面板之一（`S client.js:5276-5279`）；今日待办/本周进度/最近会议笔记摘要 | home 视图：日期、今日日程时间轴、今日待办、本周账本、节奏、最近笔记（`ui/index.html:60-127`） | 按 3.42 布局重建 home；数据仍来自当前 todos/meetings/notes API；最近笔记/会议条目走当前清单接口 |
| P2 | 待办 | 侧边智能视图 all/today/week/late/done/category + 新建分类（`S client.js:1702-1748`）；弹窗编辑 `1893-1894` | todos 视图：rail 智能视图 + 分类筛选 + 搜索 + 排序（`ui/index.html:136-178`）；`todoDialog` `295-336` | 按 3.42 视图/分类交互重建；后端仍走 todos 路由与双库权威（M2）；停用 add 工具不复活 |
| P3 | 会议 | 月历 + 今日/明日视图 + 弹窗编辑（`S client.js:2245-2260/2431-2432`） | meetings 视图：月历、prev/今天/next、日详情、冲突检查、参会/抄送、地点、时长（`ui/index.html:185-211/342-386`；`app.js:1091`） | 按 3.42 日历/详情布局重建；保留当前冲突检查、参会人/cc、`meeting_kind=note` 导航口径（M3/M5） |
| P4 | 笔记 | 笔记列表 + Vditor Typora 编辑器 + 历史弹窗 + 内链弹窗（`S client.js:3515/4461/4485`） | notes 视图：列表 + 标题/收藏/标签/字数/保存态 + 即时/编辑/分屏/预览四模式 + historyDialog + duePop 无关；操作 删除/转待办/历史/保存（`ui/index.html:216-278/392-402`） | 按 3.42 笔记页布局重建；编辑器默认当前四模式编辑器，Vditor 包4 并行可选（9.4）；保留版本历史、附件、收藏、标签、勾选项转待办（M1） |
| P5 | 邮件归档（当前独有） | 无面板、无归档能力 | 独立 `archive.html` 页；归档面板工具导航 `tidywork_open_archive`（`T client.js:4427/4390-4396`）；预览/排除/确认/重置/检索/详情/附件全流程（§4.1） | **必须在重建后导航中保留独立入口**；页面视觉可随整体改版调整，但两阶段提交、冻结快照、排除、令牌作废、检索/错误态语义不得改（M8） |
| P6 | 会议纪要（当前独有） | 无纪要工作区 | 经会议详情/草稿导航 + 3 纪要工具 + 7 路由接入；模板/分类/确认制生成/下载/转写任务轮询与取消状态机（§4.2） | 在重建后会议详情或笔记区保留纪要入口；模板笔记在笔记列表可检索；生成/下载/确认/重开链路不变（M6/M7） |
| P7 | 联系人选择（当前独有能力） | 无独立联系人模块 | 会议表单参会人/cc 选择 + note-contacts 路由；抽取/唯一/歧义 warnings（`T lib/contacts.js:36-72`、`1235-1263`） | 重建会议表单时保留联系人查询与选择控件；结构化联系人笔记在笔记编辑器中不被破坏（M5/9.7） |
| P8 | 会议通知 / 邀请模板（当前独有） | 无 SMTP 通知分支 | 会议表单勾选通知 + To/Cc；邀请模板笔记（`T lib/index.js:221-257/1058/315-322`） | 表单通知勾选与模板笔记入口保留；mock SMTP 渲染门禁不变（M4/9.6） |
| P9 | 增量转写（当前独有） | 无 | 纪要流程内上传文字稿/音视频、取消、取代任务、失败重开、ASR 错误码（`T lib/minutes.js:926/190-231/238/244/519/826`） | 纪要入口内保留转写上传/状态/取消/重开控件；状态机与迟到事件处理不变（M7） |

#### 10.4.2 菜单、弹窗与编辑器

| # | 界面元素 | 3.42 分支现状 | 当前分支现状 | 改版后接入 / 可达方式（B） |
|---|---|---|---|---|
| D1 | 回收站弹窗 + 撤销条 | RecycleModal `780-801`；待办/会议/笔记撤销 `1565-1570/2115-2120/4066-4076`；恢复入口 `655-661` | 无回收站；`ui/index.html:289-291` 仅有草稿/操作 undo 条 | 包1：后端 recycle.json + 三路由先行；弹窗与撤销条在重建 SPA 内按 3.42 交互实现（M1/M2/M3） |
| D2 | 整库导入 / 导出入口 | 导出 `764/837-853`；导入 `698-718/765` | 无入口无路由 | 包2：菜单/设置区加入口；后端 `/export` `/import` 按单库结构与保真门禁实现（9.6/9.7） |
| D3 | 邮箱配置 / 状态 / 自检弹窗 | `S client.js:887-1039/1606/2041`；`/mail/status|config|scan|rsvp` | 走工具 + 外置引擎 CLI；状态在引擎旁 todo.json | 包3：仅 config/status/自检片段重建为弹窗；scan/rsvp/done/add 复用当前工具，不重复建路由（A5） |
| D4 | 飞书配置弹窗（阻塞） | `S client.js:1096-1183`；事件 `tidywork:feishu-open` | 无模块无路由 | B6 核查通过前不接入；核查不通过则不建入口（§3.1/9.9-B） |
| D5 | 待办新建 / 编辑弹窗 | `S client.js:1893-1894` 本地 Modal | `todoDialog` 原生 dialog，标题/优先级/分类/截止（`ui/index.html:295-336`） | 按 3.42 弹窗视觉重建；字段与校验沿用当前表单逻辑 |
| D6 | 会议新建 / 编辑弹窗 | `S client.js:2431-2432` 本地 Modal | `meetingDialog` 原生 dialog，主题/日期/起止/时长/地点/参会/冲突提示（`ui/index.html:342-386`） | 按 3.42 弹窗视觉重建；保留冲突检查与通知勾选 |
| D7 | 笔记历史弹窗 | `S client.js:4461-4462` | `historyDialog`（`ui/index.html:392-402`） | 视觉随重建；版本列表/回溯语义不变（M1） |
| D8 | 截止日期选择弹层 | 3.42 内联组件 | `duePop` 日历弹层（`ui/index.html:408-428`） | 保留当前日历弹层能力；视觉对齐 3.42 |
| D9 | 笔记内链插入弹窗 | `S client.js:4485-4496` 选待办/会议插入内链 | 无 | 可选重建；插入数据走当前待办/会议清单接口；不改变笔记正文存储格式 |
| D10 | 笔记编辑器 | Vditor Typora ir 模式（`S client.js:3515/3396-3400`） | textarea + 即时/编辑/分屏/预览（`ui/index.html:251-260`） | 默认当前编辑器；包4 Vditor 独立开关并行可选；切换无反向内容迁移（9.4） |
| D11 | 附件上传 | 图片 dataUrl 落盘回读（`S client.js:4111/4130`） | 当前等价路由 `T lib/index.js:1151-1174` | 复用当前附件路由与回读；编辑器内上传控件按重建稿接入（F8/A6） |
| D12 | 笔记 PDF 导出 | 克隆渲染 DOM + 打印样式（`S client.js:3280-3285/4439`） | 无 | 可选重写；不影响存储与版本逻辑 |
| D13 | 草稿导航预填 | 3.42 自有会话/草稿口径 | draft nonce 轮询 → 面板导航 → `#prefill=` 编码预填（`T client.js:4620-4636/4377-4392`） | 机制必须保留；重建面板/弹窗继续消费当前草稿预填协议 |
| D14 | 全局撤销 / Toast | 3.42 撤销 toast | 当前 undo 条（`ui/index.html:289-291`） | 包1 回收站撤销并入；其余提示风格随重建 |
| D15 | 「＋新建工作项」会话入口 + 服务不可用 fallback | `openTodayWorkItem` `S client.js:305-317`；服务缺失/抛错时走 `fallback` 开页内弹窗 `307/318-322`；槽位 `5491-5493` | 同层已有 `openTodayWorkItem` `T client.js:254-275`，槽位 `4125/4601`；失败仅 toast（`273`），无页内弹窗 fallback | 重建保留今日工作项入口；是否补入页内弹窗 fallback 列入差异清单评估；属前端链路，**不是工具迁移项**（§2.2.1） |
| D16 | 普通新会话隔离路由 | `installNewSessionRouting` 覆写 `uiWorkspace.startSession`：无工作区的「新会话」走 `ctx.sessions.create({})` 开普通会话，与 TidyWork 日期会话分开；降级退回宿主原行为（`S client.js:326-349`） | 当前未见该包装（`T client.js` 无 `startSession`/`sessions.create` 调用） | 可选重建；依赖宿主是否仍导出 `sessions` 服务，核查通过前不默认接入；不影响飞书 `sessionController` 阻塞判定 |
| D17 | 会话级系统提示 | `WORKSPACE_PROMPT` `tidywork:workspace`，`systemPrompt.section` 注册（`S lib/index.js:1820-1852/2097`） | 同名提示 `T lib/index.js:1772-1773/2359-2360`，文案为当前"导航第一、预填可选、禁止写库"口径 | 沿用当前提示文案；3.42 提示中的直写/脚本写入指引不回灌；提示属 `systemPrompt` 服务，**不是工具** |

### 10.5 UI 总开关、差异清单与零回归调和

整体 UI 改变与"flag on 零变化"按以下规则调和，二者不矛盾：

1. **UI 总开关 off**：界面行为与 `4.8.20 运行能力基线 / 当前发布 4.8.21` **逐项一致**——现有界面、数据、API、22 工具、路径、业务语义零变化；off 状态下重建稿不得被用户可见。
2. **UI 总开关 on**：只允许出现**经用户逐项批准、列入差异清单**的 3.42 视觉/布局/导航/交互差异；差异清单逐条记录：元素、3.42 参照行号、当前基线表现、批准后的目标表现、影响面。**未列入差异清单的差异不得出现**。
3. **on 状态下仍零回归的部分**：后台路由与响应字段语义、数据结构、22 工具 schema/描述/输出、双库权威、归档/纪要/通知/联系人/转写业务语义、版本逻辑、附件与路径安全；这些不因界面改版而改变（M1–M10）。
4. **编辑器独立开关**：不随 UI 总开关绑定；默认当前编辑器，Vditor 仅独立开关开启后可选；Markdown 字节/文本保真、不自动转换重写、不破坏占位符、不绕过版本逻辑；一键切回当前编辑器无需反向内容迁移（9.4）。
5. **差异清单维护**：每批重建页面对照 3.42 基线截图/交互走查；清单外的视觉改动回归 off 口径；发布前对照 9.5 矩阵逐项过 L1/L2，L3 为未来门禁。
6. **与 §9.3 的关系**：§9.3"on 除新增入口外现有界面零变化"的约束，在整体升级场景下以本章差异清单为准——即 on 的界面变化必须全部有清单条目且经批准；后台/数据/工具侧仍沿用 §9.3 不变约束。

### 10.6 A/B 风险、前提、工作量、推荐路径与决策点

**风险对照：**

| 维度 | 路径 A 整套挂载 | 路径 B 逐页重建（推荐） |
|---|---|---|
| 架构匹配 | 两套前端架构叠加，宿主 inject/面板/弹窗契约需反向适配 | 沿用当前 slots+iframe SPA，无架构叠加 |
| 后台/数据 | 需补 3.42 路由与拆分数据契约，触碰 B5 | 复用当前 API/单库/双库，适配层只补新端点 |
| 当前独有模块 | 3.42 导航无归档/纪要/通知/联系人/转写入口，易丢失或不可达 | 新导航中显式保留 P5–P9 入口，回归矩阵覆盖 |
| vendor 包袱 | 整包引入 6.9MB vditor + 1.9MB lark-sdk 风险 | 按需引入，包4 独立开关 |
| 回退 | 双架构叠加，回退面大 | 功能开关 off 即回基线；页面级检查点可回退 |
| 遗留债务 | 长期分叉叠加 | 收敛到当前架构 |

**工作量定性估算（非承诺，不含全量回归等待、权限申请、L3 真机环境准备）：**

| 工作块 | 路径 B 定性区间（人日） | 说明 |
|---|---|---|
| 四页整体视觉/布局/导航/弹窗重建（home/todos/meetings/notes + D5/D6/D7/D8/D14/D15/D16/D17） | 18–28 | 以 3.42 为设计基线，复用当前数据接口；前端工作项链路、普通会话隔离包装、会话提示对齐均含在本块内，**不计工具迁移人日** |
| 后端适配层：回收站、导入导出、mail config/status、health | 7–12 | 对应包1/包2/包3/A1，沿用 §7 初评模块估 |
| 当前独有模块新导航接入与走查（归档/纪要/通知/联系人/转写 P5–P9） | 4–7 | 入口归位 + 流程可达性回归 |
| 内链插入 / PDF 导出（可选） | 1–3 | 条件触发 |
| Vditor 包4（可选，独立开关） | 5–10 | 不替换默认编辑器 |
| 隔离 L1/L2 回归、差异清单核对、发布门禁 | 8–15 | L3 真机 GUI 门禁单列，环境就绪后执行 |
| **合计（B，含可选块下限不含、上限含）** | **约 35–72 人日** | 粗估，非承诺；路径 A 因 §10.2 适配面，区间不低于 B 且另加架构叠加风险 |

**推荐路径：B。** 理由：B 在保留当前后台/工具/数据/独有业务能力的前提下完成页面级整体升级；风险面可控、可分阶段开关回退；A 的适配量不低于 B，且长期叠加两套分叉架构。

**需要用户讨论确认的决策点（本报告不替用户拍板）：**

1. **路径选择**：是否按推荐走 B；是否保留 A 作为对照备选。
2. **差异清单范围**：3.42 基线中哪些视觉/布局/导航/交互差异经批准进入 on 差异清单；哪些当前改进（如归档预览交互、会议冲突检查）保留当前设计而非对齐 3.42。
3. **新导航入口归属**：归档、纪要工作区、联系人、通知模板、转写在重建后侧边栏/菜单中的入口位置与层级（P5–P9）。
4. **编辑器归属**：默认编辑器形态；Vditor 开关形态与是否进入本期。
5. **包3 与飞书入口节奏**：邮箱配置弹窗是否随本期重建；飞书配置入口是否在 B6 核查前完全隐藏。
6. **备份格式口径**：整库导出是否包含附件二进制（A2 缺口）。

**本轮状态声明**：本报告为只读评估；未升级前端、未挂载 3.42 代码、未执行 L3 真实 GUI 回归；所有发布门禁为未来迁移阶段要求。
