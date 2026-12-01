# TidyWorky 邮箱模块 × DSH 桌面端 集成方案

> 状态：已迁移到插件 v3.28（2026-11-22）；第 6 节的字段名为方案稿，最终实现字段见第 11 节「实现落地」
> 更新：2026-11-22

## 1. 背景与目标

- 现有产出：**TidyWorky 邮箱模块**（豆包 skill，Python），从 QQ 邮箱/日历抽取「待反馈 + 会议」两类清单，已通过 55 项离线断言与多轮真机验证。
- 接入对象：**TidyWork-DSH 桌面插件 v3.21**（DeepSeek Harness 桌面版 Cordis 插件），提供侧边栏「工作台/待办/会议/笔记」四面板，数据存本地 JSON，暴露 `/tidywork-api` 本地 HTTP 接口。
- 目标：让 DSH 成为一个**自然语言任务入口**——用户说一句话，DSH 宿主自带的 Agent 理解意图，调用邮箱模块的底层能力执行，结果返回展示。同时保留侧边栏面板作为持久化展示与「参加/不参加」点选交互。

## 2. 已定架构决策（共识）

| # | 决策 | 结论 |
|---|---|---|
| 1 | skill 运行位置 | 本地跑（与 DSH 桌面版同一台电脑，数据桥可直连，无需云端桥接） |
| 2 | 职责划分 | **脑子留在 skill**（邮箱、扫描、抽取、授权码、判断逻辑）；DSH 承担入口 + 展示 + 交互 |
| 3 | 参加/不参加入口 | DSH 会议面板真按钮（不是豆包对话卡片） |
| 4 | 数据同步 | 最小闭环双向：skill 结果写入 DSH；DSH 点选结果回写 skill 的 `todo.json` |
| 5 | 入口形态 | **自然语言**，复用 DSH 宿主自带 Agent（方案甲）——否决「死映射」和「自建本地智能体」 |

**设计原则（能力 vs 说明书）**：能力（Python 脚本）只写一次，两边共用；说明书按环境各配一份——豆包侧是 `SKILL.md`，DSH 侧是「工具 description + systemPrompt」。引导逻辑同一套，只是「写给哪个 Agent 看」不同。

## 3. 关键澄清：宿主与插件

DSH 桌面版 = **宿主**，自带一个 Agent（DeepSeek 大脑）；`@tidywork/dsh-plugin` = **插件**，没有大脑，只有「壳子 + 数据 + 接口 + 工具注册」。

```
DSH 桌面版（宿主）────────────────
  ├─ 自带 Agent（大脑）          ← 智能体在这里
  └─ 加载 @tidywork/dsh-plugin（壳子）
        ├─ client.js（前端四面板）   ← 纯展示 + 交互
        ├─ index.js（数据 + HTTP API）← 纯读写
        └─ 注册 3 个工具 add_todo/add_meeting/add_note  ← 挂到宿主 Agent 上
```

插件头部 `inject: ["webServer","tools","workspaceRegistry","systemPrompt"]` 即「向宿主借这些服务」。因此「复用 DSH 自带 Agent」是现成路径：把 skill 函数注册成 DSH 工具，Agent 就能在对话里自然语言调用。

## 4. 目标链路（方案甲：自然语言入口）

```
DSH 对话入口（用户说一句话）
   │
   ▼
DSH 宿主自带 Agent（DeepSeek 大脑）
   │  ① 理解自然语言
   │  ② 读「工具 description + systemPrompt」判断该调哪个工具、传什么参数
   │     ↑ 调度 = 模型原生 function calling，无需额外调度器
   ▼
工具 execute(args) 被触发
   │  ③ Node → Python 桥（child_process 或本地服务）调 skill 函数
   ▼
Python skill 函数执行（todo-list / todo-scan / todo-accept…）
   │
   ▼
execute 返回结果 → output.render 渲染文本 → Agent 组织成自然语言回复
```

**要点**：

- 无「调度器 / 调度类 skill」；调度由宿主 Agent 的原生 function calling 完成。
- 「引导 Agent 何时调什么工具」靠两层文字：**工具 description**（工具级）+ **systemPrompt**（会话级）。
- skill 函数被包成 DSH 的 `ToolDefinition`（`name / description / parameters / output.render / execute`），插件里已有的 `tidywork_add_*` 即为范本。

## 5. 现状盘点

### 5.1 skill 侧（豆包，Python，本地）

| 模块 | 职责 |
|---|---|
| `scripts/qqmail_todo.py` | 纯抽取引擎：日期/截止/反馈对象/三分类/会议角色/回执识别 |
| `scripts/qqmail_agenda.py` | 扫描编排、邮件↔日历去重、`todo.json` 状态机、Markdown 渲染 |
| `scripts/qqmail_cli.py` | `todo-scan / todo-list / todo-accept / todo-decline / todo-done / todo-add` |
| `todo.json` | 唯一权威清单存储 |

`todo.json` 条目关键字段：`key`、`short_id`、`tag`（待反馈/会议）、`summary/title`、`deadline`、`deadline_time`、`deadline_limiter`（前/下班前等）、`feedback_to`、`feedback_names`、`meeting_start`、`location`、`status`（pending/accepted/done/declined）、`rsvp`、`needs_decision`、`source`（发件人+时间/日程日期）。

### 5.2 DSH 壳子侧（Node）

| 组成 | 说明 |
|---|---|
| `plugin/lib/index.js` | 服务端：`/tidywork-api/{todos,meetings,notes,attachments}` 路由 + 数据读写 + 3 个 Agent 工具 + 会话系统提示 |
| `plugin/lib/client.js` | 前端：四面板 React UI |
| 数据目录 | `%USERPROFILE%\.dsh\profiles\desktop\tidywork\{todos,meetings,notes}.json` |
| 地址发现 | `tidywork\api-endpoint.txt` 存本实例 `http://127.0.0.1:<随机端口>`，另有 `tw` 脚本 |

## 6. 字段映射与工具 schema

> 字段映射用于「侧边栏面板持久化展示」（把清单同时落在 DSH 面板）；对话问答主链路走工具返回值，不依赖它。

### 6.1 待反馈（tag=待反馈）→ DSH todos

| skill 字段 | DSH 字段 | 处理 |
|---|---|---|
| `summary` | `title` | 直接映射 |
| `deadline` | `due` | 取 `YYYY-MM-DD`；无则 `none` |
| `deadline`+`deadline_time`+`deadline_limiter` | `due_text`（**新增**） | 完整截止描述，如 `2026-11-20 17:00 前` |
| `urgency` | `priority` | `high`→high，其余→mid |
| `tag=待反馈` | `category` | 固定 `待反馈` |
| `feedback_to`/`feedback_names` | `feedback`（**新增**） | 复用渲染文本，如 `综合处 / lisi@example.com` |
| `source` | `source`（**新增**） | `发件人：x / 时间：2026-11-16` |
| `status=done` | `done` | 直接映射 |
| `key` | `tw_key`（**新增**） | 双向对齐主键 |

### 6.2 会议（tag=会议）→ DSH meetings

| skill 字段 | DSH 字段 | 处理 |
|---|---|---|
| `title` | `title` | 直接映射 |
| `meeting_start` | `date` / `time` | 拆成 `YYYY-MM-DD` + `HH:MM` |
| `location` | `location` | 直接映射（5 类已归一化） |
| 时长 | `duration` | 有则填，无则默认 `09:00 - 10:00` |
| 参与人 | `participants` | 有则填，无则 `1` |
| 参加状态 | `rsvp`（**新增**） | `accepted`→`accept`；`pending`+`needs_decision`→`pending`；本人发起→`accept` |
| `meeting_role` | `role`（**新增**） | 本人发起→`mine`；他人邀请→`invited` |
| `source` | `source`（**新增**） | 邮件/日程来源属性式 |
| `key` | `tw_key`（**新增**） | 双向对齐主键 |

### 6.3 壳子需扩展的字段（向后兼容，全部可选）

```jsonc
// todos 项新增
{ "tw_key": "…", "due_text": "2026-11-20 17:00 前", "feedback": "综合处 / lisi@example.com", "source": "…" }
// meetings 项新增
{ "tw_key": "…", "rsvp": "pending|accept|decline", "role": "mine|invited", "source": "…" }
```

### 6.4 工具 schema（每个 skill 函数 → 一个 ToolDefinition）

沿用插件既有格式，把 skill 子命令逐个包成工具：

| skill 子命令 | 注册的工具 | 用途 |
|---|---|---|
| `todo-list` | `tidywork_list_todo` | 列出待反馈/会议清单 |
| `todo-scan` | `tidywork_scan_mail` | 扫描邮箱/日历，刷新清单 |
| `todo-accept` | `tidywork_accept_meeting` | 确认参加某场会议 |
| `todo-decline` | `tidywork_decline_meeting` | 拒绝参加某场会议 |
| `todo-done` | `tidywork_done_todo` | 标记某项待反馈已完成 |

示例（`tidywork_list_todo`）：

```js
const LIST_TODO_TOOL = {
  name: "tidywork_list_todo",
  description: "列出当前邮箱模块的待反馈清单与会议清单。无参数。",
  parameters: { type: "object", properties: {} },
  output: {
    render: (args, value) => [{ type: "text", text: value.text }]
  },
  async execute(args) {
    // Node → Python 桥：调用本地 skill 函数
    return runPython(["scripts/run.py", "todo-list"]); // child_process 或本地服务
  }
};
```

## 7. 改动清单

### 7.1 skill 侧（豆包，Python）

1. 保持现有脚本不变；补一个**稳定的进程入口**供 Node 调用（`scripts/run.py <cmd>` 已可复用）。
2. 如需面板持久化：新增 `scripts/qqmail_dsh.py`，提供 `export_dsh()`（写 DSH todos/meetings）与 `pull_rsvp()`（读回 DSH 点选结果）。
3. `config.ini` 新增 DSH 数据目录配置（默认 `%USERPROFILE%\.dsh\profiles\desktop\tidywork`）。
4. `SKILL.md` + 功能清单补充 DSH 集成说明。

### 7.2 DSH 壳子侧（Node）

1. `plugin/lib/index.js`：
   - 注册 5 个新工具（上表），每个 `execute` 里接 `runPython` 桥。
   - 扩展 `todos`/`meetings` POST/PATCH 支持 6.3 扩展字段。
   - 更新 `systemPrompt`：加入「邮箱/待办/会议类问题优先用这些工具」的引导。
2. `plugin/lib/client.js`：
   - 会议面板渲染 `rsvp` 状态 + 「参加/不参加」按钮（`PATCH /meetings/<id>`）。
   - 待办面板渲染 `feedback` / `source` / `due_text`。
3. `plugin/locale/zh.json`：补充新文案。

### 7.3 数据契约

- `tw_key` 为 skill `key` 与 DSH 条目 `id` 之间的对齐主键。
- 写入统一走 `/tidywork-api`（读 `api-endpoint.txt` 拿地址），**不直接改 JSON**（会绕过串行写锁）。

## 8. 实施阶段

| 阶段 | 内容 | 产出 |
|---|---|---|
| 1 | 打通 1 个工具：`tidywork_list_todo` 注册 + Node→Python 桥跑通 | DSH 对话里能「列出待办」 |
| 2 | 补齐 `scan/accept/decline/done` 工具 + 更新 systemPrompt 引导 | 对话里能完成全套邮箱任务 |
| 3 | 前端 `rsvp` 真按钮 + `pull_rsvp` 双向回写 + 面板持久化 | 交互闭环 + 两边一致 |

## 9. 风险与待定

- **待确认①（入口形态）**：DSH 宿主的任务输入是否为「对话」（据 systemPrompt 注入到会话推断，是对话）；若要独立「任务输入框」需另定。
- **待确认②（跨语言桥）**：`execute` 里能否 `child_process` 起 Python 子进程，需确认 DSH 宿主未限制插件这么做；若受限，改为常驻本地 Python 服务（HTTP）供 execute 调用。
- **DSH 环境**：需用户已装 DSH 桌面版且至少打开过一次（生成 profile 目录）。
- **写入口选择**：直接写 JSON 有写锁风险，走 HTTP API；`api-endpoint.txt` 未生成时需重试等待。
- **壳子升级覆盖**：重装插件会覆盖 `plugin/`，扩展改动需保留 patch（改动落成补丁或记录到方案，升级后重放）。
- **凭据**：QQ 授权码继续只存 skill 侧 `config.ini`，不落 DSH。

## 10. 持续迭代约定

- 本文档与功能清单一样持续迭代，作为集成工作的单一权威方案来源。
- 「工具 description + systemPrompt」随用户使用习惯持续打磨（发现 Agent 调错/漏调 → 补进引导文字 → 下次更准），闭环同 skill 的迭代方式。

## 11. 实现落地（2026-11-20 · v1）

### 11.1 最终架构（数据源形态）

```
任务看板 todos.json（单一主数据源）
├─ 待办   kind=todo     （口述 add_todo / 手动面板新增）
└─ 待反馈 kind=feedback （邮箱扫描 todo.json 投影 + 口述 add_todo kind=feedback）
会议看板 meetings.json   （独立：口述 add_meeting + 邮箱扫描会议投影，含 rsvp_status/source）
笔记看板 notes.json      （原样）
```

- 邮箱引擎 `todo.json` 降级为「工作底稿 + 状态权威」：待反馈/会议的状态（done/accept/decline）由引擎维护，`syncMailToBoard()` 把引擎清单投影到看板 JSON。
- 待反馈是待办主看板的子看板（侧栏「待反馈」入口 + 橙色标签）；会议因字段差异大，独立成板。

### 11.2 实际字段命名（与第 6 节方案稿的对照）

| 方案稿字段 | 实际实现字段 | 说明 |
|---|---|---|
| tw_key | mail_key | 邮箱条目对齐主键（= 引擎 item.key） |
| due_text | deadline_text / deadline_time / deadline_limiter | 分开存，前端拼显示 |
| feedback | feedback_to / feedback_names | 数组 |
| rsvp(accept/pending/decline) | rsvp_status（确认参加（本人发起）/待确认/已确认参加） | 直接存渲染后的三值文案 |
| role(mine/invited) | meeting_role | 透传引擎字段 |
| — | todo.kind = todo\|feedback | 区分普通待办与待反馈；原 category 仍做工作/个人/学习分类 |

### 11.3 已落地改动

- **index.js**：新增 `engineTodoPath()`、`syncMailToBoard()`、`mapFeedback/mapMeeting/attendStatus/feedbackDue/meetingDuration`；`filterTodos` 支持 `view=feedback`；todos/meetings 的 POST/PATCH 扩展 kind·feedback·rsvp_status 等字段；新增 `/tidywork-api/mail-action`（done/accept/decline 走引擎再同步，保证状态权威在引擎）；5 个邮箱工具 execute 成功后触发同步；`add_todo` 工具支持 kind；systemPrompt 改为「邮箱清单已并入看板」口径。
- **client.js**：待办侧栏加「待反馈」子看板 + 专属字段渲染 + 橙色标签 + 邮箱待反馈完成走 mail-action（单向不可撤销）；会议卡片渲染 rsvp_status/source，待确认时显示参加/不参加点选，邮箱会议「删除」走 decline。
- 已同步到 `.dsh\plugins` 与 `profiles\desktop\node_modules` 两处，MD5 一致；`node --check` 通过；映射逻辑离线验证通过（2 待反馈 + 2 会议，declined 正确排除）。

### 11.4 待用户验收 / 待确认

- **待确认②**：`child_process` 起 Python 在 DSH Electron 宿主内是否可用——命令行 node 已验证，宿主内需重启 DSH 后实测。
- 需重启 DSH 加载新工具与前端；重启后走「扫描 → 待反馈进子看板 / 会议进会议看板 → 点选参加/不参加」端到端。
- 测试数据未清理：收件箱 UID 993–997、已发送 118–122、todo.json 4 条，等验收后统一清。

### 11.5 v3.28 迁移（2026-11-22）

按用户最新约束执行：**前端 100% 用 v3.28 官方版（回滚之前所有邮箱前端改动），服务端完整保留邮箱集成**。

**迁移方式**：v3.28 相对 v3.21 原始只有 3 处服务端改动——`/tidywork-api/ui/<file>` 静态路由、`installDailyNaming()`、apply 里 `bootedAt + installDailyNaming` 调用——且都不碰邮箱锚点，故采用「反向迁移」：在 v3.21 邮箱集成版 index.js 上打这 3 处补丁，得到 v3.28 基线 + 邮箱集成。

**结果**：
- `index.js`（服务端）：v3.28 基线 + 邮箱集成，`node --check` 通过；`diff(输出, v3.28)` 确认差异恰好为邮箱改动——v3.28 自身功能零丢失，仅有的 4 处删除均为邮箱改动的预期字段替换。
- `client.js`（前端）：v3.28 官方原样、零改动（邮箱前端改动全部回滚）。
- `ui/` 目录：v3.28 新增，5 文件（index.html / app.css / app.js / base.css / tokens.css）。
- `package.json` 等其余文件：v3.28 原样。
- 已同步 `.dsh\plugins` 与 `profiles\desktop\node_modules` 两处，13 个文件三处 MD5 一致。

**当前展示层状态（如实）**：服务端邮箱扫描/投影/状态机照常，但前端 v3.28 不识别 `kind=feedback` / `rsvp_status`——待反馈会混在「全部待办」里当普通待办显示、会议无参加状态徽标与点选；数据无损，只是展示层暂不区分。前端后续改动由用户另行设计后再做。

**遗留**：v3.28 官方 `installDailyNaming()` 内调用的 `dateKey()` 未定义（官方自带小问题），忠实保留未改。

### 11.6 v3.29 交互模式改造（2026-11-22）

按用户要求，把插件从「AI 直接写库的插入工具」改造成「AI 只导航、用户表单确认」：

**核心原则**
- AI 只做意图识别 + 导航，**不直接写业务数据**；唯一写入路径 = 用户确认提交的表单。
- 字段解析交给**本地引擎**（表单「智能识别」框），不用大模型。
- 字段标准：**以邮箱字段为准**设计新建表单。

**前端（client.js）**
- 新建待办表单：`待办内容` 必填；`类型 / 优先级 / 分类 / 截止` 选填；`kind=feedback` 时追加 `反馈对象 / 截止描述` 选填；顶部「智能识别」框（原文 → 识别按钮调 `/tidywork-api/parse`）；截止用 `DuePicker` 日历框。
- 新建会议表单：`会议标题 / 日期` 必填；`开始时间 / 时长 / 地点 / 参会人数` 选填；`rsvp_status` 只读展示；顶部「智能识别」框；日期用 `type=date` 日历框。
- 侧边栏新增「新建」聚合入口（新建待办 / 新建会议两个大按钮，笔记走现有面板）。
- 实时刷新：待办 / 会议看板轮询（每 2.5 秒）；草稿轮询（导航工具写草稿 → 前端读草稿 → 弹表单并预填原文）。

**服务端（index.js）**
- 新增 3 个导航工具：`tidywork_open_todo_form` / `tidywork_open_meeting_form` / `tidywork_open_note`（只写草稿，不写业务数据）。
- 旧 3 个插入工具 `tidywork_add_todo / add_meeting / add_note` **停用保留**（不 register，可回滚）。
- 新增 `form-draft.json` 草稿通道（`GET/DELETE /tidywork-api/draft`）+ `POST /tidywork-api/parse` 识别接口。
- `WORKSPACE_PROMPT` 改为「AI 只导航不写数据」语义。

**引擎（engine/qqmail_cli.py）**
- 新增 `todo-parse` 子命令：单句自然语言 → 待办 / 会议字段（复用抽取函数），表单识别框调用。
