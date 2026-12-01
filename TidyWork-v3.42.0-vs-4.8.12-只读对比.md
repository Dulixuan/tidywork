# TidyWork v3.42.0（ZIP） vs 4.8.12（当前源码）只读对比

> 对比对象
> - **A（旧包）**：`%USERPROFILE%\Desktop\TidyWork-DSH桌面插件-v3.42.0.zip`，隔离解包于本 agent 工作目录 `extracted-v3.42.0\TidyWork-DSH桌面插件-v3.42.0\`，未运行其中任何代码。
> - **B（当前）**：`%USERPROFILE%\Desktop\ai agent项目案例\TidyWorky邮箱模块\dsh-plugin\plugin\`；同主项目旁挂 `engine\`、`meeting-minutes\`、`tencent-meeting\`。
>
> 本报告只做静态读取与代码解析，**不评判版本先后优劣，不做整合建议**。所有数量均来自实际代码解析；查不到的条目明确标注「未找到」。

## 1. 只读边界（本次实际执行）

- 未修改原 ZIP、当前源码、A/B 安装目录或任何生产数据；ZIP 仅解包到 agent 自有目录。
- 未联网、未安装依赖、未执行 ZIP 内 JS/Python、未运行引擎、未重启 DSH。
- 仅读取文件内容、正则/人工解析注册项与路由分支。

## 2. 包结构对比

| 项 | v3.42.0（ZIP） | 4.8.12（当前源码） | 证据 |
|---|---|---|---|
| package 名 / 版本 | `@tidywork/dsh-plugin`，`3.42.0` | `@tidywork/dsh-plugin`，`4.8.12` | 两侧 `plugin\package.json` |
| cordis 补丁 | `id: tidywork` | 同左，内容逐行一致 | 两侧 `plugin\cordis.patch.yml` |
| plugin 内文件总数 | **378**（其中 `lib\vendor\` 355；非 vendor 23） | **20** | 两侧目录递归计数 |
| 插件内业务 JS | 5：`index.js / client.js / feishu.js / mail.js / imessage.js` | 6：`index.js / client.js / archive.js / contacts.js / minutes.js / minutes-model.js` | 两侧 `plugin\lib\` |
| 类型声明 | 2 个 `.d.ts` | 2 个 `.d.ts` | 两侧 `lib\types\` |
| 静态前端 | 无 `ui\` 目录；内置 `lib\vendor\vditor\` 与 `vendor\lark\lark-sdk.cjs` | `ui\` 8 个文件（`index.html / app.js / app.css / base.css / tokens.css / archive.html / archive.js / archive.css`）；无 vendor | 两侧目录 |
| Python 引擎位置 | **打包在插件内** `plugin\engine\`（11 个文件） | **插件外同级** `engine\`（13 个文件）；`plugin\` 内无 `engine\` 目录 | 两侧目录 |
| 旁挂引擎 | 未找到 | `meeting-minutes\`（run.py、classify.py、docx_writer.py、minutes_schema.py、templates.py、transcribe.py、requirements.txt + `templates\` 8 个 md）；`tencent-meeting\` | 当前主项目目录 |
| 配置模板 | `plugin\config.example.ini`（account/imap/smtp/caldav/carddav/storage） | plugin 内未找到 `config.example.ini` | 两侧目录 |
| 安装脚本 | `windows\`（bat×2、ps1×2）、`mac-linux\`（command×2、sh×2） | 同构，目录与文件名一致 | 两侧 `dsh-plugin\` |

### 结构差异要点

- **3.42.0 特有文件/目录**：`feishu.js`、`mail.js`、`imessage.js`、`lib\vendor\`（vditor、lark-sdk.cjs）、插件内 `engine\`、`config.example.ini`。
- **4.8.12 特有文件/目录**：`archive.js`、`contacts.js`、`minutes.js`、`minutes-model.js`、`ui\` 静态目录；插件外的 `engine\` 增量归档模块、`meeting-minutes\`、`tencent-meeting\`。
- `imessage.js` 在 3.42.0 包内为**孤立文件**：`index.js / feishu.js / mail.js / client.js` 对 `imessage` 的引用计数均为 0；且未列入 `package.json` 的 `files` 清单。

## 3. DSH 依赖注入与侧边栏面板

| 项 | v3.42.0 | 4.8.12 | 证据 |
|---|---|---|---|
| `inject` 依赖 | `webServer, tools, workspaceRegistry, systemPrompt, sessionController` | `webServer, tools, workspaceRegistry, systemPrompt, llm` | 3.42.0 `lib\index.js:49`；4.8.12 `lib\index.js:36` |
| 侧边栏面板 | 4 个：home + todos + meetings + notes | 5 个：home + todos + meetings + notes + archive | 3.42.0 `lib\client.js:5276-5280`；4.8.12 `lib\client.js:4281-4286` |
| locale 文案 | 仅 panel/todos/meetings/notes 键 | 同左，未含 archive 标签键；`zh.json` 描述仍写「四个工作区页面」 | 两侧 `plugin\locale\zh.json` |

## 4. Agent 工具注册计数

### 4.1 总数（按 `ctx.tools.register(...)` 实际注册统计）

| 侧 | 已注册工具数 | 说明 |
|---|---:|---|
| v3.42.0 | **8** | index 3 + mail 5 |
| 4.8.12 | **22** | index 11 + archive 8 + minutes 3；另有 3 个旧工具定义保留但注册被注释 |

### 4.2 工具清单与归属

**共有（5 个，两侧同名）**

| 工具名 | 两侧证据 |
|---|---|
| `tidywork_mail_scan` | 3.42.0 `mail.js:575`；4.8.12 `index.js:1942` |
| `tidywork_mail_list` | 3.42.0 `mail.js:606`；4.8.12 `index.js:1969` |
| `tidywork_mail_rsvp` | 3.42.0 `mail.js:637`；4.8.12 `index.js:2036` |
| `tidywork_mail_done` | 3.42.0 `mail.js:663`；4.8.12 `index.js:2062` |
| `tidywork_mail_add` | 3.42.0 `mail.js:688`；4.8.12 `index.js:2085` |

**3.42.0 特有（注册态，3 个）**：`tidywork_add_meeting`、`tidywork_add_note`、`tidywork_add_todo`（3.42.0 `index.js:1856/1895/1930`，apply 内 `2084-2091` 注册）。
- 4.8.12 中这三个工具**定义仍在文件内**（`index.js:1799/1868/1903`），但注册语句已注释停用（`index.js:2328-2331`），不计入已注册。

**4.8.12 特有（17 个）**

- index 导航/只读 6 个：`tidywork_open_todo_form`、`tidywork_todo_list`、`tidywork_meeting_list`、`tidywork_open_meeting_form`、`tidywork_open_note`、`tidywork_open_archive`（`index.js:2121/1994/2015/2151/2185/2208`，注册 `2295-2301`）。
- archive 8 个：`tidywork_open_archive_panel`、`tidywork_archive_preview`、`tidywork_archive_run`、`tidywork_archive_job`、`tidywork_archive_list_spaces`、`tidywork_archive_search`、`tidywork_archive_detail`、`tidywork_archive_open_item`（`archive.js:117/127/134/151/158/165/172/190`）。
- minutes 3 个：`tidywork_read_minutes_template`、`tidywork_transcribe_meeting`、`tidywork_generate_meeting_minutes`（`minutes.js:736/749/764`）。

## 5. HTTP 路由计数（前缀 `/tidywork-api`）

### 5.1 总数（按 method + path 分支统计）

| 侧 | 路由处理器数 |
|---|---:|
| v3.42.0 | **33** |
| 4.8.12 | **35** |

### 5.2 v3.42.0 路由（33）

| 分组 | 方法 + 路径 | 数 |
|---|---|---:|
| feishu | `GET /feishu/status`、`POST /feishu/config`、`POST /feishu/test`、`POST /feishu/ask` | 4 |
| 自检 | `GET /health` | 1 |
| 备份 | `GET /export` | 1 |
| 回收站 | `GET /recycle`、`POST /recycle/restore`、`DELETE /recycle/:id` | 3 |
| 导入 | `POST /import` | 1 |
| 邮箱 | `GET /mail/status`、`POST /mail/config`、`POST /mail/scan`、`POST /mail/rsvp` | 4 |
| 待办 | `GET /todos`、`POST /todos`、`GET /todos/:id`、`PATCH /todos/:id`、`DELETE /todos/:id` | 5 |
| 会议 | `GET /meetings`、`POST /meetings`、`GET /meetings/:id`、`PATCH /meetings/:id`、`DELETE /meetings/:id` | 5 |
| 静态 | `GET /vendor/vditor/*` | 1 |
| 附件 | `POST /attachments`、`GET /attachments/:file` | 2 |
| 笔记 | `GET /notes`、`POST /notes`、`GET /notes/:id`、`PUT /notes/:id`、`DELETE /notes/:id`、`POST /notes/:id/restore` | 6 |

证据：`index.js` 分支行 `879 / 955 / 967 / 998 / 1028 / 1158 / 1249 / 1333 / 1439 / 1490 / 1541`。

### 5.3 4.8.12 路由（35）

| 分组 | 方法 + 路径 | 数 |
|---|---|---:|
| 静态 | `GET /ui/<file>`（白名单 8 个前端文件） | 1 |
| 待办 | `GET /todos`、`POST /todos`、`PATCH /todos/:id`、`DELETE /todos/:id` | 4 |
| 腾讯会议 | `POST /tencent-meeting/schedule` | 1 |
| 会议 | `GET /meetings`、`POST /meetings`、`PATCH /meetings/:id`、`DELETE /meetings/:id` | 4 |
| 附件 | `POST /attachments`、`GET /attachments/:file` | 2 |
| 邮箱动作 | `POST /mail-action`（accept/decline/done） | 1 |
| 联系人 | `GET /note-contacts` | 1 |
| 笔记 | `GET /notes`、`POST /notes`、`GET /notes/:id`、`PUT /notes/:id`、`DELETE /notes/:id`、`POST /notes/:id/restore` | 6 |
| 识别 | `POST /parse` | 1 |
| 草稿 | `GET /draft`、`DELETE /draft` | 2 |
| 归档 | `GET /archive/attachment`、`GET /archive/spaces`、`GET /archive/items`、`GET /archive/item`、`GET /archive/job`、`POST /archive/preview`、`POST /archive/run` | 7 |
| 纪要 | `GET /meeting-minutes/download/:docId`、`POST /meeting-minutes/upload`、`POST /meeting-minutes/confirm-transcript`、`POST /meeting-minutes/generate`、`GET /meeting-minutes/:meetingId` | 5 |

证据：`index.js` 分支行 `815 / 843 / 944 / 994 / 1151 / 1211 / 1235 / 1267 / 1430 / 1455`；`archive.js:218/241/242/248/255/258/262`；`minutes.js:551/572/580/588/603`。

### 5.4 路由归属判断

- **共有资源族**：todos、meetings、notes、attachments（两侧都有 CRUD 主干；3.42.0 另带 `GET /todos/:id`、`GET /meetings/:id`，4.8.12 未找到这两个单条 GET）。
- **3.42.0 特有路由**：`/feishu/*`、`/health`、`/export`、`/recycle/*`、`/import`、`/mail/{status,config,scan,rsvp}`、`/vendor/vditor/*`。
- **4.8.12 特有路由**：`/ui/*`、`/tencent-meeting/schedule`、`/mail-action`、`/note-contacts`、`/parse`、`/draft`、`/archive/*`（7）、`/meeting-minutes/*`（5）。

## 6. 引擎子命令计数

### 6.1 邮箱引擎 `engine\run.py` → `qqmail_cli.py`

| 侧 | 注册子命令数 | 构成 |
|---|---:|---|
| v3.42.0 | **38** | `add_parser` 字面 35 + 循环注册 3（`todo-accept / todo-decline / todo-done`） |
| 4.8.12 | **38** | 同一组 35 + 循环 3，两侧清单一致 |

35 个字面命令：`folders, create-folder, search, detail, attachment-check, download-attachment, send, reply, forward, daily-stats, pending-important, person-unhandled, lookup-recipient, batch-mark-read, batch-mark-unread, batch-add-category, flag, unflag, batch-flag, batch-unflag, batch-move, batch-delete, self-check, summarize, calendars, list-events, event-detail, create-event, update-event, delete-event, event-from-mail, todo-scan, todo-list, todo-add, todo-parse`。

### 6.2 4.8.12 增量引擎（3.42.0 包内未找到对应模块）

| 引擎 | 子命令数 | 命令 | 证据 |
|---|---:|---|---|
| 归档 `qqmail_archive_cli.py` | **8** | `archive-plan, archive-preview, archive-run, archive-job, archive-space-list, archive-search, archive-detail, archive-attachment` | `engine\qqmail_archive_cli.py:160-224`，挂载于 `qqmail_cli.py:1598` |
| 纪要 `meeting-minutes\run.py` | **4** | `classify, transcribe, validate, render` | `meeting-minutes\run.py:109/117/122/127`，独立入口，不经邮箱引擎 |

## 7. 功能主题对比

### 7.1 待办 / 会议 / 笔记看板（两侧共有，实现有差异）

| 主题 | 共有点 | 差异 |
|---|---|---|
| 待办 | `todos.json` 清单；列表/新建/改/删；引擎 `todo-scan/todo-list/todo-add` 等对接 | 3.42.0 提供 Agent 直写库工具；4.8.12 直写库工具停用，改为导航表单工具 + `/parse` 自然语言识别 + `/draft` 草稿轮询 |
| 会议 | `meetings.json`；列表/新建/改/删；RSVP 接受/拒绝回写 | 4.8.12 会议字段扩展：`notify / invitees / cc / meeting_kind / tencent_meeting_id / join_url / meeting_code / meeting_rooms / online_meeting_ids / participants / meeting_end`（`index.js:332`）；3.42.0 源码中未找到 `invitees / cc / meeting_code / join_url` |
| 笔记 | `notes` 列表/详情/增改删；`rev` 版本号、`versions` 历史、`POST /notes/:id/restore` 回滚；附件图片落盘 | 存储结构不同：3.42.0 为 `notes.json` 索引 + `notes/<id>.json` 正文单文件（`index.js:650-654`）；4.8.12 正文与索引同写 `notes.json` 单库（`index.js:242/1268`，头部注释 v4.0） |
| 看板删除 | 两侧均有 DELETE | 3.42.0 删除先入回收站（`/recycle` 列表/恢复/彻底清除，带 TTL）；4.8.12 源码中未找到 `recycle` 路由或回收站模块 |
| 整库备份 | 3.42.0 有 `GET /export`、`POST /import` | 4.8.12 未找到 export/import 路由 |
| 自检 | 3.42.0 有 `GET /health` | 4.8.12 未找到 health 路由 |

### 7.2 会议通知模板与模拟 SMTP 链路（仅 4.8.12）

- **3.42.0**：未找到任何 SMTP 发送、会议通知模板、`notify/invitees/cc` 相关实现（`index.js` 对 `smtp/notification/通知/archive/invitees` 检索为 0 命中）。
- **4.8.12 证据**（`lib\index.js`）：
  - 模板笔记：标题「邮件模板－会议邀请」，`email_template_type = meeting_invite`，幂等初始化不覆盖用户笔记（`221-257`）。
  - 占位符 12 个：`recipient_name / short_date / weekday_short / weekday_full / day_period / meeting_title / full_date / start_time / end_time / meeting_location / meeting_code_line / join_url_line`（`279-305`）。
  - 读取校验：同标题碰撞、模板缺失/重复、未知占位符分别抛 `EMAIL_TEMPLATE_COLLISION / EMAIL_TEMPLATE_MISSING / EMAIL_TEMPLATE_PLACEHOLDER`，未发送（`260-312`）。
  - 发送链路：`TIDYWORK_SMTP_MOCK=1` 时不连 SMTP，仅把 `{meeting_id, template_note_id, to, cc, subject, body}` 写入数据目录 `smtp-mock/<meeting_id>.json`（`319-324`）；否则走引擎 `send --to --subject --body [--cc]`（`326-329`）。

### 7.3 纪要模板读取与 REG 前缀（仅 4.8.12）

- **3.42.0**：未找到纪要（minutes/transcribe/docx）相关模块、工具或路由。
- **4.8.12 证据**（`lib\minutes.js`）：
  - 模板类型表 **7 类**：`DISC 需求讨论会 / REQ 需求评审会 / ARCH 架构评审会 / WEEK 项目例会 / TECH 技术方案讨论 / RPT 汇报版 / MTG 通用会议`（`26-33`）。
  - **REG 前缀**：`WEEK` 为内部兼容标识；用户可见名称/标题/文件前缀均为「项目例会 / REG」（`30` 行注释与字段）。
  - 模板读取：运行时按精确标签 + 精确标题读取当前笔记完整正文；内置 Markdown 文件仅用于幂等初始化，不在运行时回退（`199-205、256-280`；独立读取工具定义 `736`）。
  - 模板目录实有 **8 个 md**：上述 7 个 + `项目周会.md`；`项目周会` 在插件代码中检索为 0 命中，未被 `TYPES` 引用。
  - 纪要引擎独立入口 `meeting-minutes\run.py`：`classify / transcribe / validate / render`；模型路径见 `minutes-model.js`（`provider: deepseek-account`，`model: deepseek-flash`，`reasoningEffort: high`；离线替身仅 `TIDYWORK_MINUTES_OFFLINE=1` 开启）。

### 7.4 归档：独立实例 / 空间调整 / 附件 / 两阶段删除（仅 4.8.12）

- **3.42.0**：包内与插件代码中未找到归档（archive）模块、工具、路由或引擎命令。
- **4.8.12 证据**：Node 侧 `archive.js` 8 工具 + 7 路由；引擎侧 `qqmail_archive.py / qqmail_archive_cli.py` 8 命令。设计要点（`engine\qqmail_archive.py:3-16`）：
  - **独立实例**：不按 UID/SHA 去重、不共享物理 blob；每次归档生成独立 `.eml`、独立附件目录、独立主键与空间关联，文件名带实例后缀。
  - **空间调整**：预览只读，不提前建空间；空间调整后旧预览/确认立即失效，必须重新预览，执行只使用最终确认空间（`8-9`、`431-436`）。
  - **附件**：独立 `attachments/<item_id>/` 目录，附件元数据经 `archive-attachment` 读取。
  - **两阶段提交 / 永久删除**：先把 `.eml` 原文、SQLite 索引、空间关联、全部附件落盘并逐项校验；本地全部成功后按 账号/文件夹/UIDVALIDITY/UID 复核身份再永久删除服务器邮件，删除后复查不存在；任一步本地失败都不删服务器邮件（`10-12`、`920`）。
  - **模拟边界**：开发测试只允许接模拟 IMAP；真实永久删除须另行确认，本轮不执行（`13`）。

### 7.5 飞书桥接（仅 3.42.0）

- `lib\feishu.js` + `lib\vendor\lark\lark-sdk.cjs`；路由 `feishu/status|config|test|ask`（`index.js:879-947`）；凭据落数据目录 `feishu/config.json`。
- 4.8.12 源码中未找到 feishu/imessage 模块、vendor SDK 与相关路由。

### 7.6 腾讯会议（仅 4.8.12）

- `POST /tencent-meeting/schedule` → 调用插件外同级 `tencent-meeting\tencent_meeting.py`（`index.js:156-166、944-969`）；3.42.0 包内未找到对应目录或调用。

## 8. 潜在共存/冲突点（仅记录事实，不判定好坏）

1. **同包同 id**：两侧 `package.json` 包名均为 `@tidywork/dsh-plugin`，`cordis.patch.yml` 均登记 `id: tidywork`；若两套并存于同一 DSH profile，登记名会互相覆盖。
2. **同一数据目录**：两侧默认数据目录均为 `$DSH_HOME/profiles/<profile>/tidywork/`，共享 `todos.json / meetings.json / notes.json / attachments`；会议字段、笔记存储结构存在差异，互相读取时可能出现字段缺失或结构不识别。
3. **路由前缀相同**：均挂 `/tidywork-api`；资源族 `todos / meetings / notes / attachments` 路径重叠；其余路径彼此不重叠（3.42.0 的 feishu/health/export/recycle/import/mail/*，4.8.12 的 mail-action/archive/meeting-minutes 等）。
4. **工具名重叠**：5 个 `tidywork_mail_*` 两侧同名同签名大类；`add_*` 三个在 4.8.12 仅为注释保留定义；`open_* / archive_* / minutes_*` 为 4.8.12 新增。
5. **引擎解析路径不同**：3.42.0 引擎随插件包内 `plugin\engine\run.py` 调用；4.8.12 引擎在插件外，默认硬编码桌面绝对路径，可用 `TIDYWORK_ENGINE_DIR` 覆盖（`index.js:86-90`）；纪要 Python 另有 `TIDYWORK_MINUTES_PYTHON / TIDYWORK_MINUTES_DIR` 覆盖项。

## 9. 未找到项清单（避免误判为缺失功能）

- **3.42.0 中未找到**：归档模块/工具/路由、会议纪要模块、腾讯会议调用、会议通知模板与 SMTP mock、`note-contacts`、`/parse`、`/draft`、`/mail-action`、`llm` 依赖注入、`ui\` 静态目录、插件外引擎目录。
- **4.8.12 中未找到**：feishu 桥接模块与路由、imessage 模块、vendor vditor/lark-sdk、`/health`、`/export`、`/import`、`/recycle`、`/mail/{status,config,scan,rsvp}` 独立路由、插件内 `engine\` 目录、`config.example.ini`。

## 10. 计数汇总

| 指标 | v3.42.0 | 4.8.12 |
|---|---:|---:|
| 已注册 Agent 工具 | 8 | 22（另有 3 个定义未注册） |
| HTTP 路由处理器 | 33 | 35 |
| 邮箱引擎子命令 | 38 | 38 |
| 归档引擎子命令 | 未找到 | 8 |
| 纪要引擎子命令 | 未找到 | 4 |
| 侧边栏面板 | 4 | 5 |
| plugin 内文件 | 378（vendor 355） | 20 |
| 插件内业务 JS | 5 | 6 |
