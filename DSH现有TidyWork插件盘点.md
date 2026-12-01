# DSH 现有 TidyWork 插件盘点

> 盘点日期：2026-11-25  
> 范围：项目开发源码、DSH 插件安装目录、desktop profile 安装目录与实际注册配置。  
> 原则：以当前文件为准，不以旧说明文档代替代码；本次只读盘点，未修改插件或数据。

## 1. 结论先行

- DSH 中目前只有 **1 个 TidyWork 插件包**：`@tidywork/dsh-plugin`，不是多个独立插件。
- 它在项目源码和 DSH 中共有 **3 份主要实体副本**：开发源码、插件安装目录、desktop profile 的 `node_modules`；另有历史备份，不参与加载。
- `package.json` 版本仍为 **3.28**，但代码已包含后续未升号改动（如 v3.29 导航表单、Markdown 笔记等），因此真实功能版本应描述为：**3.28 包版 + 后续迭代代码**。
- desktop profile 已完成依赖与 bundle 登记，属于**已安装并登记**；但盘点时 DSH 进程未运行，记录的本地接口连接被拒绝，故当前状态是**未运行，未做本轮端到端验证**。
- 当前注册 **8 个启用的 Agent 工具**，另有 **3 个旧直接写库工具停用保留**。
- 三份主要副本共核对 13 个文件：核心 `lib/index.js`、`lib/client.js` 等 12 个文件一致，只有 `ui/app.js` 存在两处“本周是否包含逾期”的逻辑差异。
- 服务端和客户端源码均通过 `node --check` 语法检查。

## 2. 插件在整体架构中的位置

```text
DSH 宿主 Agent
  └─ 调用 TidyWork Agent 工具
       └─ dsh-plugin（Node：导航、API、数据投影、前端面板）
            ├─ engine/run.py（QQ 邮箱/日历扫描与清单状态）
            ├─ tencent-meeting/tencent_meeting.py（腾讯会议建会）
            └─ profile/tidywork/*.json（工作台本地数据）
```

职责边界：

- **DSH 宿主**：提供 Agent、侧边栏、工作区、HTTP 服务和工具注册能力。
- **TidyWork 插件**：提供面板、路由、表单草稿、工具定义和本地 JSON 数据读写。
- **Python 引擎**：负责邮箱/日历确定性扫描、字段抽取和 `todo.json` 状态。
- **腾讯会议工具**：通过插件的 HTTP 路由被会议表单调用。

## 3. 副本与安装状态

| 副本 | 位置 | 作用 | 当前核对结果 |
|---|---|---|---|
| 开发源码 | `TidyWorky邮箱模块/dsh-plugin/plugin/` | 项目内主要维护副本 | 包版 3.28；13 个文件；语法检查通过 |
| DSH 插件目录 | `%USERPROFILE%/.dsh/plugins/tidywork-plugin/` | 安装脚本复制的固定插件目录 | 包版 3.28；实体目录，非链接；12/13 文件与源码一致 |
| desktop profile 副本 | `%USERPROFILE%/.dsh/profiles/desktop/node_modules/@tidywork/dsh-plugin/` | desktop profile 下的安装副本 | 包版 3.28；实体目录，非链接；13/13 文件与源码一致 |
| 历史备份 | 项目 `_archive/` 下的 v3.21、v3.28 与源码备份 | 回滚和对比 | 不在 DSH bundle 中，不参与当前加载 |

### profile 登记

`%USERPROFILE%/.dsh/profiles/desktop/package.json` 已包含：

- `dependencies["@tidywork/dsh-plugin"]` 指向 `file:%USERPROFILE%/.dsh/plugins/tidywork-plugin`；
- `dsh.profile.bundles` 包含 `@tidywork/dsh-plugin`。

### 当前运行状态

- `apply-ran.txt` 存在，说明插件历史上执行过 `apply()`。
- 本次未发现 DSH 进程；历史 `api-endpoint.txt` 中的地址当前无法连接。
- 因此只能确认“文件已安装、profile 已登记、代码可静态解析”，不能据此声称“当前正在运行且全部功能实测可用”。

## 4. 当前前端面板

主前端 `lib/client.js` 实际注册 4 个入口：

| 面板 | 面板 ID | 当前主要能力 |
|---|---|---|
| 工作台 | `tidywork-home` | 今日日程、待办视图、本周进度、最近笔记、快捷操作；待办页签含今天/近期/本周/逾期/全部 |
| 待办 | `tidywork-todos` | 全部/今天/本周/逾期/已完成、分类、搜索、分页、统计、新增/编辑/删除、截止改期、一般待办与待反馈字段 |
| 会议 | `tidywork-meetings` | 月历、周条带、日视图、新建/编辑/删除、参加状态、会后跟进、腾讯会议建会入口 |
| 笔记 | `tidywork-notes` | Markdown 笔记、即时/编辑/分屏/预览、标签、置顶、搜索、大纲、版本历史、图片附件、待办/会议内链 |

补充：

- 当前代码没有独立的“归档”面板。
- 当前主前端没有引用 `iframe` 或 `/tidywork-api/ui/`；`plugin/ui/` 是通过静态路由可访问的设计/过渡页面，不等同于主前端已经使用它。

## 5. Agent 工具清单

### 5.1 启用：导航工具（3 个）

| 工具 | 用途 | 写入行为 |
|---|---|---|
| `tidywork_open_todo_form` | 打开新建待办表单，可传 `raw_text` | 只写表单草稿，不直接新增业务待办 |
| `tidywork_open_meeting_form` | 打开新建会议表单，可传 `raw_text` | 只写表单草稿，不直接新增会议 |
| `tidywork_open_note` | 导航到笔记面板 | 不直接新增笔记 |

### 5.2 启用：邮箱清单工具（5 个）

| 工具 | 用途 | 关键参数 |
|---|---|---|
| `tidywork_mail_scan` | 扫描收件箱、已发送和日历，抽取一般待办、待反馈、会议并同步看板 | `days`、`calendar_days` |
| `tidywork_mail_list` | 读取已扫描的本地清单并渲染 | `tag`、`status` |
| `tidywork_mail_rsvp` | 按清单编号确认参加/不参加 | `id`、`decision=accept/decline` |
| `tidywork_mail_done` | 按编号把待反馈标记完成 | `id` |
| `tidywork_mail_add` | 不扫邮箱，手动补一条清单 | `tag`、`title`、`deadline`、`feedback_to`、`meeting_start`、`location` |

### 5.3 停用保留：旧直接写库工具（3 个）

- `tidywork_add_todo`
- `tidywork_add_meeting`
- `tidywork_add_note`

这些定义仍在 `index.js`，但注册语句已注释，不属于当前启用工具。

## 6. 本地 HTTP 路由

统一前缀：`/tidywork-api`。

| 路由组 | 当前用途 |
|---|---|
| `ui/<file>` | 提供静态 UI 文件访问 |
| `todos[/:id]` | 待办查询、新增、修改、删除、视图和分类筛选 |
| `meetings[/:id]` | 会议按月查询、新增、修改、删除 |
| `notes[/:id]` | 笔记查询、新增、修改、删除、版本回滚 |
| `attachments[/:file]` | 笔记图片上传与读取 |
| `mail-action` | 邮箱来源条目的完成/参加/拒绝动作，先走引擎再同步看板 |
| `parse` | 调本地引擎做自然语言字段识别，供表单预填 |
| `draft` | 导航工具与前端之间的表单草稿通道 |
| `tencent-meeting/schedule` | 从会议表单调用腾讯会议工具真实建会 |

## 7. 数据与外部依赖

### 本地数据目录

`%USERPROFILE%/.dsh/profiles/desktop/tidywork/`

当前存在：

- `todos.json`
- `meetings.json`
- `notes.json`
- `api-endpoint.txt`
- `apply-ran.txt`
- `daily-session.log`
- `tw`

### 邮箱引擎

- 插件通过 `engine/run.py` 调用邮箱能力。
- 默认引擎路径仍是本机项目目录下的绝对路径。
- 可通过 `TIDYWORK_ENGINE_DIR` 覆盖，通过 `TIDYWORK_PYTHON` 指定 Python。
- 这意味着复制给其他机器时，必须处理引擎路径和 Python 环境，不能只复制插件目录。

### 腾讯会议

- 当前插件已具备会议表单到 `tencent-meeting/schedule` 的调用链。
- 真实建会依赖腾讯会议 Token、网络和独立 Python 工具；本次未做真实建会验证。

## 8. 尚未接入当前插件的内容

| 内容 | 当前状态 |
|---|---|
| 邮箱本地化归档 v1.1 | 仅设计已确认，未开发，未接入 DSH |
| `mail-c/` 重要性评分与旧归档原型 | 独立目录，未注册为 DSH 工具或面板 |
| 归档空间、归档检索、归档任务 API | 当前代码不存在 |
| 腾讯会议独立 CLI 全部能力 | 插件只接入了建会路由，不等于全部 CLI 已工具化 |

## 9. 需要注意的差异与风险

1. **版本标识滞后**：包版仍是 3.28，旧文档中的“当前功能”不能完整代表实际代码。
2. **安装副本有一处差异**：项目源码和 profile 副本的 `ui/app.js` 会把逾期事项纳入“本周”；`.dsh/plugins` 副本不纳入。核心 `lib` 文件一致，且该静态 UI 当前未被主前端引用，因此影响有限，但后续同步时应统一口径。
3. **会议状态链路需核验**：服务端存在 `/mail-action`，但当前会议面板的参加/拒绝函数直接 `PATCH /meetings/:id`。这与旧文档“先改引擎状态再同步”的描述不完全一致，重扫后的状态一致性需要专项验证。
4. **引擎路径本机化**：默认绝对路径会影响迁移和给同事分发。
5. **运行态未验证**：当前 DSH 未启动，本轮结论属于文件与注册配置盘点，不替代 UI、邮箱扫描、会议参加和腾讯建会的端到端验收。

## 10. 建议的后续整理顺序

1. 启动 DSH 后验证 4 个面板、8 个工具和本地 API 是否实际加载。
2. 决定“本周是否包含逾期”的统一产品口径，再同步两处安装副本的 `ui/app.js`。
3. 核验会议参加/拒绝是否应统一改走 `/mail-action`，避免引擎与看板状态分叉。
4. 将真实功能版本、工具清单和安装说明与当前代码重新对齐。
5. 邮箱归档按已确认的 v1.1 方案另行开发，不与现有 `mail-c` 原型混为已上线能力。
