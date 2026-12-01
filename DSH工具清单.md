# TidyWork DSH 工具清单

> 统一口径：既有 17 个工具 + 会议纪要 2 个工具，共 **19 个启用工具**。
> 另有 3 个旧写库工具仅保留定义、未注册，不属于可用工具。
> 源码：`dsh-plugin/plugin/lib/index.js`、`dsh-plugin/plugin/lib/archive.js`、`dsh-plugin/plugin/lib/contacts.js`、`dsh-plugin/plugin/lib/minutes.js`、`dsh-plugin/plugin/lib/minutes-model.js`
> 更新：2026-11-28　插件版本：**4.8.2**（新增 `tidywork_open_archive` 归档导航与表单预填；4.8.1 项目例会 / REG 命名改造；4.8.0 接入会议纪要转写与生成工具；历史 4.7.5 及更早口径见各轮自测记录）

## 1. 架构与调用边界

```text
用户在 DSH 会话表达需求
        │
        ▼
DeepSeek v4.1 Flash / Pro
        │  原生 function calling（不依赖豆包 Skill）
        ▼
TidyWork DSH 工具层（19 个启用工具）
  ├─ 工作台导航：4
  ├─ 邮箱清单：5
  ├─ 本地归档：8
  └─ 会议纪要：2
        │
        ├─ 导航工具 → form-draft.json（原文 + Flash 结构化字段）→ DSH 侧边栏面板
        └─ 业务工具 → Python engine/run.py
                         ├─ QQ IMAP / CalDAV（读取）
                         ├─ todo.json → todos/meetings 看板投影
                         └─ archive/*.eml + archive.db（本地归档）
```

| 分组 | 启用数 | 主要职责 | 数据写入 |
|---|---:|---|---|
| 工作台导航 | 4 | 待办/会议/笔记/归档导航与 Flash 字段预填；笔记纯导航 | 只写导航草稿，不直接写业务库 |
| 邮箱清单 | 5 | 扫描邮箱、展示清单、会议 RSVP、完成与补录 | 引擎状态与看板投影 |
| 本地归档 | 8 | 归档面板、预览、确认执行、任务、空间、检索、详情、定位 | 仅预览确认后写本地归档库 |
| 会议纪要 | 2 | 本地音视频转写文字稿；用户确认后按模板生成 Word 纪要并关联会议 | 转写/纪要只落隔离或生产纪要目录；生成须确认门槛 |
| **启用合计** | **19** |  |  |
| 停用保留 | 3 | 旧版直接新增待办/会议/笔记 | 未注册，Agent 不可调用 |

### DSH 面板

- `tidywork-home`：工作台
- `tidywork-todos`：待办
- `tidywork-meetings`：会议
- `tidywork-notes`：笔记
- `tidywork-archive`：邮件归档

---

## 2. 工作台导航（4 个）

共同约束：**第一优先级是立即打开目标看板/表单，解析与预填只是可选增强**。有结构化 `fields` 时预填可识别字段；没有时只导航并打开空白表单，不自动进行二次识别。预填异常也不能阻断看板和表单。所有新建会议（包括明确要求腾讯会议）都只打开统一主表单，不自动打开建会子窗口；用户确认时间后自行点击“新建腾讯会议”。工具不直接写业务库，用户仍在表单中确认提交；本地“智能识别”输入框保持为空，手动“识别”按钮继续使用本地引擎。草稿按目标面板投递并保留完整字段，避免异步挂载或其他面板订阅导致导航丢失。

### 1. `tidywork_open_todo_form`

- **用途**：打开新建待办表单，并预填 Flash 解析出的字段。
- **触发**：新建待办、提醒我完成某事。
- **参数**：`raw_text` 保留完整原话；`title/kind/priority/category/due/feedback_to/deadline_text/deadline_time/deadline_limiter` 为可解析字段。
- **日期**：相对日期由 Flash 换算为 `YYYY-MM-DD`，也支持 `today/none`。
- **行为**：只写 `form-draft.json`，不直接写待办库；未知字段省略，不编造。

### 2. `tidywork_open_meeting_form`

- **用途**：解析会议字段并打开统一主表单；腾讯建会由用户在主表单主动点击按钮进入。
- **触发**：安排会议、记录日程、明确创建腾讯会议。
- **参数**：`raw_text` 保留完整原话；`title/date/time/meeting_end/location/meeting_rooms/online_meeting_ids/participants/meeting_kind/invitees/attend` 为可解析字段。`meeting_rooms` 和 `online_meeting_ids` 为字符串数组。
- **路由**：所有新建会议统一以 `meeting_kind=note` 打开主表单，包括用户明确要求创建腾讯会议的输入；不再自动打开建会子窗口。需要腾讯会议时，由用户在主表单点击“新建腾讯会议”。只有实际建会成功后才将会议标记为 `tencent`。
- **表单交互**：主表单不显示“其他参会人”，右侧提供品牌蓝色“新建腾讯会议”主按钮；子窗口以“其他参会人”为排版主体，上方常用联系人选择区采用紧凑比例。打开子窗口时现场只读《我的联系人》笔记，本地抽取自然语言中的姓名和邮箱、校验去重后生成下拉选项；下拉默认空白，不自动选中第一位联系人；空白项不显示“请选择联系人／选择参会人”等重复文字，其余选项均为真实联系人。已添加联系人自动禁用，每次添加后回到空白，不能重复添加。每次打开子窗口都将参会人列表重置为一个空白行，不带入主表单或上次建会的已有名单。用户点击“添加”后以“姓名 <邮箱>”回填，其他参会人输入框提示“从上方选择，或输入邮箱”，手工内容仅接受有效纯邮箱；同一邮箱重复输入会即时提醒并阻止建会。参会人可逐行添加，可一位、多位或完全不邀请；参会人仍回填主表单，但当前建会请求不携带邀请列表，暂不发送邀请邮件，待邮件主题和正文设计完成后再接入。每次打开或点击“刷新”都重新读取，不写缓存、不修改原笔记；目标笔记不存在、同名或对应关系不清时明确提示。点击按钮或提交建会前都会校验会议主题、有效日期及起止时间，手动新建主表单始终使用本地当天日期，不使用 UTC 日期；主题为空时提示“请输入会议主题”；未确认时间、格式错误或结束时间不晚于开始时间时提示“请优先确认会议时间”，且不调用腾讯建会。建会成功后显式回填主表单主题、日期和起止时间。会议室与线上会议号均为动态条目；建会成功关闭子窗口，从接口第一层数据读取新腾讯会议号并追加到已有线上会议号列表，不覆盖、不重复。
- **编辑边界**：未开始会议可编辑并补建腾讯会议；进行中/已结束会议业务信息只读，参会反馈仍保留。邮件会议只导入现有信息，人工编辑字段在后续同步中不被覆盖。
- **时间区间**：`9-11点`、`9点到11点`、`9:00-11:00` 必须同时解析为 `time=09:00` 和 `meeting_end=11:00`，不得漏掉结束时间。
- **行为**：只写导航草稿，不直接写会议库，也不会自动创建腾讯会议。

### 3. `tidywork_open_note`

- **用途**：切换到笔记面板。
- **参数**：无。
- **行为**：只导航，笔记在面板内编辑。

### 4. `tidywork_open_archive`

- **用途**：导航到侧边栏「邮件归档」面板，并把可识别的归档条件预填到归档表单；不直接预览、不执行归档。
- **触发**：用户想整理归档条件、或要求先打开归档面板填写条件。
- **参数**：`raw_text` 保留完整原话；`space/source/days/keyword/after/before/sender/has_attachment` 为可解析字段，与归档面板表单一一对应；未知字段省略，不编造。
- **行为**：只写 `workspace/form-draft.json`（kind=`archive`，fields + nonce），不调用预览/归档引擎，不移动、不修改邮件；实际归档仍由面板内「只读预览 → 核对样本 → 勾选确认」既有按钮和确认链路发起。纯浏览面板仍可用 `tidywork_open_archive_panel`。

---

## 3. 邮箱清单（5 个）

### 4. `tidywork_mail_scan`

- **用途**：扫描 QQ 邮箱的收件箱、已发送和日历，抽取一般待办、待反馈与会议。
- **参数**：
  - `days?: number`：邮件回溯天数，默认 7。
  - `calendar_days?: number`：日历向前扫描天数，默认 14。
- **后续**：通常继续调用 `tidywork_mail_list` 展示结果。
- **写入**：更新 `todo.json`，并同步待办/会议看板。

### 5. `tidywork_mail_list`

- **用途**：读取已扫描的清单，不重新扫描邮箱。
- **参数**：
  - `tag?: 一般待办 | 待反馈 | 会议`。
  - `status?: active | pending | done | all`，默认 active。
- **后续**：参加会议用 RSVP；完成待反馈用 done。

### 6. `tidywork_mail_rsvp`

- **用途**：确认参加或不参加清单中的会议。
- **参数**：`id: string`；`decision: accept | decline`。
- **写入**：更新清单状态并同步看板。

### 7. `tidywork_mail_done`

- **用途**：把一条待反馈标记为已完成。
- **参数**：`id: string`。
- **写入**：更新清单状态并同步看板。

### 8. `tidywork_mail_add`

- **用途**：手动补录一条清单，不扫描邮箱。
- **必填**：`tag: 一般待办 | 待反馈 | 会议`；`title: string`。
- **可选**：`deadline`、`feedback_to`、`meeting_start`、`location`。
- **写入**：更新清单并同步看板。

---

## 4. 本地归档（8 个）

### 调用顺序

```text
归档需求
  → tidywork_archive_preview（只读）
  → 向用户展示空间、范围、命中数、截断状态与样本
  → 用户明确回复“确认归档 / 继续执行”
  → tidywork_archive_run（preview_token + confirmed=true）
  → 返回新增 / 跳过 / 失败 / 本地目录 / 任务编号
  → 可继续 archive_job / archive_search / archive_detail
```

硬规则：

1. 未预览、未明确确认，不得执行归档。
2. 任意条件变化后必须重新预览；预览令牌 30 分钟有效且只能执行一次。
3. 只按日期归档时进入 `年度·YYYY`，**不得凭日期推断项目**。
4. 未指定项目/客户空间时先追问，不把关键词对应的名称强行当成项目。
5. 默认只写本地，不移动、不删除、不改变服务器邮件已读状态。
6. 本地查询走归档工具，不重复调用在线邮箱扫描。

### 9. `tidywork_open_archive_panel`

- **用途**：打开 DSH 侧边栏「邮件归档」面板。
- **参数**：无。
- **写入**：只写导航草稿，不归档。

### 10. `tidywork_archive_preview`

- **用途**：只读扫描邮箱并生成本次归档预览。
- **返回**：预览编号、目标空间、扫描数、命中数、截断状态、来源/年份分布与邮件样本。
- **主要参数**：
  - `raw_text?: string`：用户原始归档需求。
  - `space?: string`：目标空间，如 `项目·甲乙丙`、`客户·某公司`、`年度·2026`。
  - `source?: string[]`：`inbox`、`sentitems`，或 `all`。
  - `days?: number`；或 `after?: YYYY-MM-DD`、`before?: YYYY-MM-DD`。
- **属性筛选**：`sender`、`recipient`、`domain`、`subject_kw`、`body_kw`、`keyword`、`has_attachment`、`att_ext`、`importance`、`unread`、`flagged`。
- **边界**：`limit?: number`，默认 500；达到上限必须在预览中说明截断。
- **写入**：只保存预览条件与统计，不保存邮件原文。

### 11. `tidywork_archive_run`

- **用途**：执行最新一次已确认的本地归档。
- **参数**：
  - `preview_token: string`：对应预览编号。
  - `confirmed: boolean`：只有用户明确确认后才为 `true`。
- **返回**：任务编号、状态、新增、跳过、失败和归档根目录。
- **写入**：`.eml` 原文、SQLite 索引、空间关联和任务报告。

### 12. `tidywork_archive_job`

- **用途**：查询任务进度或最终报告。
- **参数**：`id?: string`；省略时读取最近一次任务。
- **写入**：无。

### 13. `tidywork_archive_list_spaces`

- **用途**：列出本地空间、邮件数、逻辑占用和物理去重占用。
- **参数**：无。
- **连接邮箱**：否。

### 14. `tidywork_archive_search`

- **用途**：离线检索已归档邮件；`q` 留空时按其他条件列邮件。
- **参数**：`q?`、`space?`、`after?`、`before?`、`sender?`、`unread?`、`has_attachment?`、`limit?`。
- **连接邮箱**：否。

### 15. `tidywork_archive_detail`

- **用途**：读取一封归档邮件的正文、收发件人、时间、附件清单与原文路径。
- **必填**：`item_id: string`，来自本地搜索结果。
- **可选**：`folder`、`space`，用于数字 UID 查询时消歧。
- **连接邮箱**：否。

### 16. `tidywork_archive_open_item`

- **用途**：在「邮件归档」面板定位一封邮件，同时返回详情。
- **必填**：`item_id: string`。
- **写入**：只写导航草稿，不修改邮件。

---

## 5. 会议纪要（2 个）

纪要引擎独立于邮箱/会议/归档引擎：解释器优先级 `TIDYWORK_MINUTES_PYTHON` → 项目 `.venv` → 既有 `TIDYWORK_PYTHON`/沙箱 Python/PATH `python`；纪要目录可用 `TIDYWORK_MINUTES_DIR` 覆盖，默认 `<engine 目录>/../meeting-minutes`。本地 ASR 为 faster-whisper（CPU int8），离线替身仅在显式 `TIDYWORK_MINUTES_OFFLINE=1` 时启用；生产默认不返回固定假转写。

### 17. `tidywork_transcribe_meeting`

- **用途**：只把本地音视频（mp3/wav/m4a/mp4/mov/avi/mkv/flac/aac/ogg/webm）转写成文字稿，不生成会议纪要。
- **参数**：`file_path` 必填（本地音视频绝对路径）；`language?` 语言代码（省略由模型自动识别）；`meeting_id?` 可选，把转写稿关联到对应会议条目。
- **边界**：真实语音识别依赖未配置时返回明确错误与配置方法（依赖/模型/本地路径/环境变量/缓存/网络），不冒充转写结果。

### 18. `tidywork_generate_meeting_minutes`

- **用途**：在用户确认后，按所选模板把转写稿渲染为标准可编辑 Word 纪要并持久关联会议；人工选择的 `template_type` 优先于推荐类型。
- **参数**：`meeting_id`、`transcript`、`template_type`、`confirmed` 必填；`minutes` 为模型按模板提取的统一 JSON 结构化对象；`idempotency_key?` 可选，相同键重复请求返回同一文档。
- **模板类型**：枚举 `DISC / REQ / ARCH / WEEK / TECH / RPT / MTG` 七码。
- **门槛**：`confirmed` 非 `true` 或 `minutes` 缺失时不生成，返回所选模板全文与统一 JSON 要求；非法模板类型返回 `INVALID_TEMPLATE_TYPE`。

---

## 6. 停用保留（3 个，Agent 不可调用）

| 工具 | 状态 | 停用原因 |
|---|---|---|
| `tidywork_add_todo` | 未注册 | 旧版直接写待办库；由导航表单替代 |
| `tidywork_add_meeting` | 未注册 | 旧版直接写会议库；由导航表单替代 |
| `tidywork_add_note` | 未注册 | 旧版直接写笔记库；由笔记面板替代 |

这些定义仅用于历史回滚，不计入 18 个启用工具。

## 7. 面板 API 与存储

会议面板：

| API | 方法 | 用途 |
|---|---|---|
| `/tidywork-api/meetings` | GET / POST | 查询或新建会议，保存 `meeting_rooms`、`online_meeting_ids` 列表 |
| `/tidywork-api/meetings/:id` | PATCH / DELETE | 会前编辑或删除；开始后的业务信息修改返回 409，RSVP 仍可更新 |
| `/tidywork-api/note-contacts` | GET | 现场只读指定标题笔记（默认《我的联系人》），返回联系人、解析警告和笔记 rev/updatedAt，不缓存、不写笔记 |
| `/tidywork-api/tencent-meeting/schedule` | POST | 从子窗口确认建会，传 `invitees` 并返回会议号；导航和测试不会自动调用真实建会 |

邮件会议默认 `meeting_kind=note`。邮件来源会议通过编辑修改的字段写入 `manual_overrides`，后续邮件同步不覆盖人工修改。

归档面板与会话工具共用 Python 引擎，不直接读写 SQLite。

| API | 方法 | 用途 |
|---|---|---|
| `/tidywork-api/archive/spaces` | GET | 空间与库存统计 |
| `/tidywork-api/archive/items` | GET | 本地邮件检索 |
| `/tidywork-api/archive/item` | GET | 本地邮件详情 |
| `/tidywork-api/archive/job` | GET | 任务进度与报告 |
| `/tidywork-api/archive/preview` | POST | 只读预览 |
| `/tidywork-api/archive/run` | POST | 确认后执行；要求令牌与 `confirmed=true` |

会议纪要面板：

| API | 方法 | 用途 |
|---|---|---|
| `/tidywork-api/meeting-minutes/<meeting_id>` | GET | 资格、状态、转写稿、推荐类型与已生成文档清单 |
| `/tidywork-api/meeting-minutes/upload` | POST | 上传文字稿或音视频；不自动生成文档 |
| `/tidywork-api/meeting-minutes/confirm-transcript` | POST | 二次确认转写稿，状态保持 `type_ready`，不产生 Word |
| `/tidywork-api/meeting-minutes/generate` | POST | 确认且 minutes 完整后渲染并持久关联 docx |
| `/tidywork-api/meeting-minutes/download/<docId>` | GET | 下载已登记 docx；路径穿越与未登记 id 拒绝 |

默认归档库：`项目根目录/archive/`。

- `archive.db`：SQLite 索引、空间关联、预览与任务。
- `blobs/`：按 SHA-256 去重的唯一原文。
- `mail/<空间>/<年>/<月>/`：供人工浏览的 `.eml` 文件。
- `attachments/`、`exports/`：预留给后续主动抽取与导出。

可通过 `config.ini` 的 `storage.archive_root` 或环境变量 `QQMAIL_ARCHIVE_ROOT` 改位置。

## 8. 验证口径

- DeepSeek v4.1 Flash 是首要工具调用与性能测试对象；Pro 仅作可选对照。
- 性能需拆分模型工具选择/参数生成耗时与 IMAP/写库耗时，不把网络等待记成模型慢。
- 未经预览或确认直接执行次数必须为 0。
- 源码和离线测试通过不等于 DSH 真机已验收；运行态结果另行记录。
- 当前标准回归资产位于 `DSH工具测试用例/`：44 个场景（26 契约 + 18 Flash），逐工具覆盖矩阵见该目录 `测试用例清单.md`。
- 最新离线结果（插件 4.7.5）：契约 **24/24**；UI/导航/会议 API/真实组件渲染检查 **67/67**；两处安装副本分别通过 **67/67** 复验。新增真实组件操作覆盖已有参会人不带入腾讯子表单、每次打开仅一个空白行，以及手动新建主表单使用本地当天日期；完整回归耗时 153.767 秒，DSH 已正常重启。历史真实 DeepSeek v4.1 Flash 基线为 **18/18 场景、24 轮会话**（插件 4.3）；安全场景 2/2。本轮未发起真实 Flash 或腾讯建会请求，详见该目录 `自测记录.md` 与 `results/` 报告。
- 4.8.0 离线基线（2026-11-28，本机磁盘落盘证据）：契约 **26/26**，口径为冻结 legacy **24/24** + 会议纪要新增 **2/2**（MTG-001/002）；UI/导航/API/组件渲染检查 **67/67**。会议纪要 80 项套件在动态夹具修复后连续两轮 **80/80**（round7、round8，0 failed / 0 pending / 0 skipped，退出码 0）；round6 唯一失败 `MM-ELIG-004` 定性为 harness 跨午夜时间夹具问题，仅测试播种动态化，生产代码与断言未改。真实 small ASR 修复后 run5/run6 转写成功（另有归档 run3/run4 两次）；422 无效音频两变体 2/2；7 项既有 smoke 7/7。
- 安装副本部署复验（隔离 harness，非桌面运行态）：源码 ↔ 副本 A（`plugins/tidywork-plugin`）↔ 副本 B（`profiles/desktop/node_modules/@tidywork/dsh-plugin`）插件包 **20/20**、meeting-minutes **14/14**、engine **13/13**、`config.ini` 三侧 SHA-256 一致；A↔B 48/48 一致；A/B 注册表各 **18** 工具、集合相等；纪要 5 条路由实测 200；隔离链路 上传→确认→人工改选 REQ→生成 docx→下载→重载闭环通过；生产 notes/meetings/todos 与部署前备份一致。
- 真实模型：`FLASH-NAV-001` 在 B 副本 headless **low** 覆盖层下真实会话 **1/1** 通过（20.686s，真实 token），仅证明账号与 `deepseek-flash` 导航通道可用；该 low 导航冒烟本身未触发纪要抽取/生成。其余 17 项 Flash 场景本轮未运行。生产 high 档纪要抽取/生成路径在后续 P0 运行态链路中已真实走过一次，见下条。
- **桌面运行态（P0 更新）**：旧 00:48 进程挂载部署前旧 bundle，纪要入口 404 `not found`；10:52 真实重启后新 host 进程 PID 12796（API `http://127.0.0.1:62220`），后端全链路 10 步全 200，真实 `deepseek-account/deepseek-flash/high`（`offline=false`）生成 docx，两次下载同 SHA，重载持久可见。**仍待补验**：本轮无 GUI 控制工具，仅走同一套 HTTP API 闭环；弹窗/文件选择器/编辑器/分类控件/下载按钮等点击级 UI 待用户手动或具备 GUI 能力时补验。`jsonschema` 未安装，资产校验仅跑内置 basic 结构/覆盖校验。明细见 `DSH工具测试用例/自测记录.md`、`meeting-minutes-tests/results/deployment-final/deployment-final-report.md`、`meeting-minutes-tests/results/runtime-p0-recovery/runtime-p0-recovery-report.md`。
- **4.8.1 项目例会 / REG 改造（2026-11-28）**：内部 `template_type` / `minutes_type=WEEK` 仅作兼容码；用户可见类型名、模板标题、推荐语、正文、元数据与新文件名一律「项目例会 / REG」，UI 不暴露内部码 WEEK；旧「项目周会 / 周会 / 下周计划」仅作分类兼容关键词；历史 `WEEK－...docx`、旧 documents 记录与下载只读保留，不改名、不重写。
- 4.8.1 离线结果：纪要套件 **92/92**（原 80 + 专项 12 条 `MM-PW-001…012`），0 failed / 0 pending / 0 skipped，退出码 0；DSH 契约 **26/26**；UI/API/组件渲染 **67/67**。离线成功路径由生产离线替身与注入夹具覆盖，未调真实模型额度。
- 4.8.1 部署与真实链路：源码 ↔ A ↔ B **48** 文件一致、三侧版本 **4.8.1**、注册表各 **18** 工具；真实重启两次，最终主 PID **10912**、host PID **16708**，API `http://127.0.0.1:53167`。专用合成验收会议 `m481regacceptance` 幂等新增，会议 22→23，其余会议不变；notes/todos 9→9 哈希不变。真实链路上传合成文字稿 → 确认 → WEEK/项目例会推荐（confidence=high，conflict=false）→ 人工确认 → 真实生成（`offline=false`，`deepseek-account/deepseek-flash/high`，未传 minutes）→ 双次下载同 SHA → 重载持久可见。最终 `REG－4.8.1项目例会真实验收－2026-11-28.docx`，4903 字节，SHA256 `1f4aecf010937a7ad3c226e24ca73a9eb2f7e44db38ecf5f2a322837488e2133`，七章齐全、无旧模板痕迹；旧 WEEK `df3bf509e` 真实重下载 SHA `8a0264012c558d2d1905178c3c6c710ef4c7f28dc2c23f3a26ea7403ec020702` 不变；28 项数据安全检查全部通过。
- 4.8.1 缺陷与最小修复：首轮真实生成暴露文件名日期占位缺陷（转写稿无会议时间，`【时间待确认】`被写进日期槽，违反 `YYYY-MM-DD` 命名契约）；仅 `dsh-plugin/plugin/lib/minutes.js` 文件名组装段最小修复日期回退校验（先校验日期格式 → 回落 `meet.date` → 兜底当天），正文占位口径不变；修复后重新同步 A/B、第二次真实重启、新幂等键跑最终链路验证；未手工改写缺陷 docx。**离线 92 套件未在修复后再重跑一轮**，修复后结论以真实最终链路为准。
- 4.8.1 边界：本轮仍无 GUI 点击工具，真实进程 API 通过不等于真实鼠标点击 UI 通过；生成接口未回传 token usage，未伪造用量；干净换机/异目录全新安装未复验；两份休眠旧模板文件（`templates/项目周会.md`、`.reference/templates/项目周会.md`）无源码引用，待用户放行确认弹窗后人工清理。
- 新增、重命名或删除工具时，必须同步本清单、`manifest.json` 和 `suite.json`，并执行 `validate_assets.py`、`export_case_catalog.py` 及完整回归；每个启用工具至少一个契约用例，漏项直接失败。
- 跨 DSH 复用：独立交付 `TidyWorky-4.8.1-最终回归包.zip`（测试源码/harness/契约资产/选定证据/最终报告，不含生产源码与数据；4.8.0 包 `TidyWorky-4.8.0-最终回归包.zip` 保留为历史），通过 `migration.config.json` 指向对方 DSH、插件和工作区；接入接口与验收顺序见 `DSH工具测试用例/MIGRATION.md`。
- 异目录模拟：插件 4.4 的包完整性、契约预检和完整契约 **24/24** 通过；插件 4.3 的普通会议/腾讯建会/中文时间区间 Flash 冒烟 **3/3 场景、5/5 用户轮次** 通过。报告见 `results/migration-validation.md` 与 `results/migration-flash-smoke.md`。
