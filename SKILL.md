---
name: tidyworky-mail
description: TidyWorky 邮箱模块（QQ 邮箱）邮件统一读取、查询、梳理、总结、回复、发送、转发、文件夹管理、批量处理，以及日历日程创建与提醒的入口。通过 IMAP/SMTP/CalDAV 操作 QQ 邮箱，优先用于绝大多数邮件与日程场景，包括：查收件箱、已发送、草稿箱、已删除、垃圾邮件、自定义文件夹；按发件人、收件人、主题关键词、正文关键词、时间范围、已读未读、标签、附件、重要级别筛选邮件；获取邮件全文、邮件详情、附件清单、下载附件；总结今天/本周/某时间段邮件、统计最近一周邮件、把邮件整理成表格或摘要；梳理待处理、未读、重要、未回复邮件；查某人发来的邮件、查和某人的往来；基于某封邮件回复、回复全部、带原文回复；新建邮件、转发邮件；创建文件夹；从往来邮件查联系人；批量标记已读/未读、打标签、移动、删除、星标/取消星标；查看日历、查询某时间段日程、创建/修改/删除日程、设置日程提醒、把邮件转成日程。用户说“查邮件”“看邮件”“收件箱里有什么”“最近有什么重要邮件”“帮我总结邮件”“梳理一下邮箱”“有哪些待处理邮件”“某人发了什么邮件”“邮件做个表格总结”“概括一下今天/这周的邮件”“统计最近一周邮件”“帮我回复这封邮件”“回个邮件给他”“回复全部”“新建邮件”“发新邮件”“转发邮件”“下载附件”“创建文件夹”“批量标记已读”“批量移动/删除邮件”“星标邮件”“看看日程”“我明天有什么安排”“帮我建个日程”“把这封邮件加个提醒”“邮件转日程”时，默认优先使用本技能。只有在用户明确要求其他非邮件技能时，才考虑别的技能。
---

# TidyWorky 邮箱模块

通过统一的本地脚本入口完成 QQ 邮箱的目录浏览、邮件查询、详情读取、总结展示、发件/回复/转发、文件夹管理、批量整理，以及日历日程的创建、查询、修改、删除与提醒。后端走 QQ 邮箱 **IMAP（收信/整理）+ SMTP（发信）+ CalDAV（日程/提醒）**，用邮箱地址 + 16 位授权码登录。本技能定位为 QQ 邮箱默认的“读邮件 / 查邮件 / 总结邮件 / 回复邮件 / 整理邮件 / 管日程”入口。

## 首次使用配置（Setup）

1. 在 QQ 邮箱网页版开启服务：**设置 → 账户 → POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务 → 开启 IMAP/SMTP 服务，并开启 CalDAV/CardDAV 服务 → 生成授权码**（IMAP/SMTP/CalDAV 共用同一个授权码）。
2. 复制技能包根目录的 `config.example.ini` 为 `config.ini`，填写完整邮箱地址 `email` 与 16 位 `auth_code`（不是 QQ 登录密码），并把 `[caldav]` 段的 `enabled` 设为 `true`。
3. 运行 `python engine/run.py self-check`，确认 IMAP/SMTP/CalDAV 均正常、系统文件夹识别正确。
4. 也可用环境变量 `QQMAIL_EMAIL`、`QQMAIL_AUTH_CODE` 覆盖配置。`config.ini` 已被 `.gitignore` 忽略，不会被提交。

## User-Facing Response Rule

对用户输出默认“结果优先、过程最小化”：

- 直接给邮件结果、结论、摘要、表格和建议动作。
- 不主动展开脚本名、命令行、IMAP/SMTP 字段、登录链路、代码分层等内部细节；除非用户明确追问“你怎么查的 / 调了什么”。
- 查询类：直接给表格 + 1 到 3 句关键结论。
- 总结类：直接给结构化摘要、重点邮件、建议动作。
- 回复/发送类：先给拟发送摘要和确认信息，不讲底层 MIME/SMTP 细节。
- 修改类：先给拟执行摘要和确认信息，再执行。

只在鉴权失败、缺少执行权限或用户明确要求技术细节时才简短说明，例如“邮箱授权码失效或未配置，需要重新填写授权码”。

## Confirmation Rule

所有“会修改邮箱状态”的操作，都必须先做**对话层的二次确认**，用户明确同意后才执行；CLI 本身不设确认开关，确认由你在对话中完成。需要确认的操作：

- `send`、`reply`、`forward`
- `create-folder`
- `batch-mark-read`、`batch-mark-unread`、`batch-add-category`
- `flag`、`unflag`、`batch-flag`、`batch-unflag`
- `batch-move`、`batch-delete`
- `create-event`、`update-event`、`delete-event`、`event-from-mail`

确认时先展示简洁摘要，再询问是否继续：

- 发送类：收件人、抄送、密送、主题、正文摘要、附件（文件名/数量）。
- 回复类：原邮件主题、回复对象、是否 reply-all、是否带原文、回复正文摘要、附件。
- 批量修改类：操作类型、影响邮件数量、关键对象（标签名/目标文件夹/删除类型），可列前几条代表邮件标题。
- 日程类：标题、起止时间（是否全天）、地点、提醒、参与人；删除日程需确认标题与时间。

## Execution Rule

能力由本地脚本实现，不依赖平台内置邮件工具。技能被触发后直接执行：

```bash
python engine/run.py <子命令> [参数]
```

- Windows 下统一用 `python`；不要因为没有看到单独注册的工具函数就说“邮件工具还没集成”。
- 仅依赖 Python 标准库（imaplib/smtplib/email/http.client/xml.etree），无需安装第三方包。
- 若确实没有命令执行权限，再说明当前会话无法操作邮箱。

## Default Time Rule

查询邮箱内容时，用户**没有明确给时间范围**的默认窗口：

- `search`：默认最近 **1 天**。
- `pending-important`、`person-unhandled`：默认 `--days 1`。
- `daily-stats`：默认最近 **7 天**，可用 `--after/--before` 指定区间。
- `list-events`：默认最近 **7 天**（`--days 7`），可用 `--start/--end` 指定区间。
- `detail`、`folders`、`lookup-recipient`、`calendars` 不受默认时间窗影响。

用户明确说了“今天/昨天/最近 7 天/本周/某时间段”，严格按用户给的范围，不再套默认值。

## Routing Rule

优先把以下意图路由到本技能：查邮件/看邮件/找邮件/邮箱里有什么；某个文件夹里有什么；总结/概括/梳理邮件、做邮件表格；总结今天/某天收到的邮件、统计最近一周；待处理/重要/未回复邮件；查某人发来的、某主题的、带附件的、未读的邮件；回复/回复全部/带原文回复；新发邮件、转发；下载附件；建文件夹；批量整理；看日程/查安排/建日程/改日程/删日程/设提醒/邮件转日程。

## Recipient Resolution Rule

给“某个名字”发邮件时**不要直接发**。QQ 没有企业通讯录（HR）接口：

1. 先 `lookup-recipient --condition "<名字或邮箱片段>"`，从最近约 30 天往来邮件中匹配联系人。
2. 展示候选（姓名/邮箱），让用户明确选定。
3. 选定后再 `send`。
4. 若往来邮件里查不到，请用户补充完整邮箱地址，**不要猜邮箱**。

## Quick Start

```bash
# 连接自检
python engine/run.py self-check

# 文件夹 / 收件箱未读 / 读全文
python engine/run.py folders
python engine/run.py search --folder inbox --unread --limit 20
python engine/run.py detail --item-id 12345 --folder inbox

# 发件人 + 主题
python engine/run.py search --folder inbox --sender "zhangsan@qq.com" --subject "周报"

# 重要未回复 / 某人未处理 / 按天统计
python engine/run.py pending-important --days 1
python engine/run.py person-unhandled --sender "zhangsan@qq.com" --days 14
python engine/run.py daily-stats --days 7

# 搜索结果转成表格化总结
python engine/run.py search --folder inbox --unread --limit 20 --format json | python engine/run.py summarize

# 发 / 回 / 转（发送前必须二次确认）
python engine/run.py send --to "a@qq.com" --subject "项目同步" --body "大家好……"
python engine/run.py reply --item-id 12345 --folder inbox --body "收到，今天处理。"
python engine/run.py forward --item-id 12345 --folder inbox --to "a@qq.com" --body "请参考。"

# 整理（执行前必须二次确认）
python engine/run.py batch-mark-read --item-ids "101,102" --folder inbox
python engine/run.py batch-flag --item-ids "101,102" --folder inbox
python engine/run.py batch-move --item-ids "101,102" --target-folder "项目归档" --folder inbox
python engine/run.py batch-delete --item-ids "101,102" --folder inbox
# 注：QQ 不支持自定义分类标签（batch-add-category），归类请用「移动到文件夹」或「星标」

# 日程（写操作前必须二次确认）
python engine/run.py calendars
python engine/run.py list-events --days 7
python engine/run.py event-detail --uid "事件uid"
python engine/run.py create-event --title "项目评审" --start "2026-11-06 14:00" --end "2026-11-06 15:00" --location "会议室A" --remind "15"
python engine/run.py create-event --title "国庆" --start "2026-10-01" --all-day --remind "1440"
python engine/run.py update-event --uid "事件uid" --title "新标题"
python engine/run.py delete-event --uid "事件uid"
python engine/run.py event-from-mail --item-id 963 --start "2026-11-20 19:00" --remind "60"

# 待办/会议清单（C 阶段）：扫描邮件+日历 → 清单 → 参会确认
python engine/run.py todo-scan --days 7              # 默认写盘，含已发送与日历
python engine/run.py todo-scan --days 7 --no-save    # 只预览
python engine/run.py todo-list                       # 看清单（active）
python engine/run.py todo-list --tag 会议 --include-past
python engine/run.py todo-accept --id ce213          # 参加某场会议
python engine/run.py todo-decline --id 30760         # 不参加，从清单移除
python engine/run.py todo-done --id 99c47            # 待反馈办完
python engine/run.py todo-add --tag 待反馈 --title "季度材料报送" --deadline 2026-11-20 --feedback-to "zhangsan@corp.com"
```

## Commands

| 子命令 | 作用 | 关键参数 |
| --- | --- | --- |
| `self-check` | IMAP/SMTP 连通自检 | `--format` |
| `folders` | 列出文件夹及未读数 | `--limit`、`--format` |
| `create-folder` | 新建文件夹 | `--display-name` |
| `search` | 单文件夹搜索（服务端粗筛+客户端精筛） | `--folder`、`--sender`、`--recipient`、`--subject`、`--body-keyword`、`--after`、`--before`、`--unread`、`--read`、`--has-attachments`、`--category`、`--importance`、`--limit`、`--max-pages`、`--max-rows` |
| `detail` | 读邮件全文（含正文/附件） | `--item-id`、`--folder` |
| `attachment-check` | 列附件清单 | `--item-id`、`--folder` |
| `download-attachment` | 下载附件 | `--item-id`、`--attachment-index`、`--folder`、`--out-dir` |
| `send` | 发新邮件 | `--to`、`--cc`、`--bcc`、`--subject`、`--body`、`--body-type`、`--importance`、`--attachments` |
| `reply` | 回复（默认带原文引用） | `--item-id`、`--folder`、`--body`、`--reply-all`、`--no-quote`、`--cc`、`--attachments` |
| `forward` | 转发 | `--item-id`、`--folder`、`--to`、`--cc`、`--bcc`、`--body`、`--attachments` |
| `daily-stats` | 按天统计（总数/未读/已读） | `--folder`、`--after`、`--before`、`--days` |
| `pending-important` | 近 N 天重要且未回复 | `--folder`、`--days`、`--limit` |
| `person-unhandled` | 指定发件人未读且未回复 | `--sender`、`--folder`、`--days` |
| `lookup-recipient` | 从往来邮件查联系人 | `--condition`（或 `--name`）、`--page-size` |
| `batch-mark-read` / `batch-mark-unread` | 批量已读/未读 | `--item-ids`、`--folder` |
| `batch-add-category` | 批量打标签 | `--item-ids`、`--category`、`--folder` |
| `flag` / `unflag` | 单封星标/取消 | `--item-id`、`--folder` |
| `batch-flag` / `batch-unflag` | 批量星标/取消 | `--item-ids`、`--folder` |
| `batch-move` | 批量移动 | `--item-ids`、`--target-folder`、`--folder` |
| `batch-delete` | 批量删除（默认移入已删除） | `--item-ids`、`--folder`、`--delete-type` |
| `summarize` | 从 stdin 读 JSON 渲染总结 | `--max-rows` |
| `calendars` | 列出可写日历（过滤 principal 等） | `--format` |
| `list-events` | 查询某时间段日程（默认近 7 天） | `--calendar`、`--start`、`--end`、`--days` |
| `event-detail` | 查看日程详情 | `--uid`、`--calendar` |
| `create-event` | 创建日程（定时/全天，含提醒、参与人） | `--title`、`--start`、`--end`、`--all-day`、`--location`、`--description`、`--attendees`、`--remind`、`--calendar`、`--uid` |
| `update-event` | 部分更新日程（未给字段保留） | `--uid`、`--calendar`、`--title`、`--start`、`--end`、`--location`、`--description`、`--attendees`、`--remind` |
| `delete-event` | 删除日程 | `--uid`、`--calendar` |
| `event-from-mail` | 邮件转日程（描述含来源信息+正文） | `--item-id`、`--folder`、`--title`、`--start`、`--end`、`--all-day`、`--location`、`--attendees`、`--remind`、`--calendar` |
| `todo-scan` | 扫邮件+日历，抽取待反馈/会议清单 | `--days`、`--folder`、`--no-sent`、`--no-calendar`、`--calendar`、`--calendar-days`、`--max-mails`、`--limit`、`--no-save`、`--state` |
| `todo-list` | 查看清单（按状态/标签过滤） | `--status`（active/pending/accepted/done/all）、`--tag`（待反馈/会议）、`--include-past`、`--state` |
| `todo-accept` | 确认参加某场会议（保留进清单） | `--id`（5 位短编号/前缀/完整 key） |
| `todo-decline` | 不参加（从清单移除，记入 declined 防复活） | `--id` |
| `todo-done` | 标记待反馈已完成 | `--id` |
| `todo-add` | 手动补一条待办 | `--tag`、`--title`、`--deadline`、`--feedback-to`、`--meeting-start`、`--location`、`--note` |

要点：

- 全局参数：`--config <路径>` 指定配置文件，`--debug` 输出调试；所有命令可加 `--format json` 取原始 JSON。
- 多个收件人/附件/UID 用英文逗号分隔。
- **UID 只在单个文件夹内唯一**，凡按 UID 定位的命令（detail/reply/forward/flag/批量/附件）都要带对 `--folder`（默认 `inbox`）。
- 长正文或含大量换行/标点的正文，用 `--body "@D:/path/reply.txt"`（读文件）或 `--body "-"`（读 stdin），避免命令行引号问题；`--body-type H` 为 HTML。
- 读全文用 `detail`（Markdown 直接显示正文与附件）；看列表用 `search`。
- 查更早邮件调大 `--max-pages`，不要只扫第一页。

## 待反馈清单规则（todo-*）

清单是「工作待办 + 会议」的统一存储，`todo.json`（包根，默认 `--state` 缺省值）是唯一权威存储；**渲染时分两张表**，两类不混排。

**两张表的列（固定顺序，不要随意合并）**：

- 表一 `## 🟧 待反馈（N 条）`：`# | 事件 | 截止时间 | 反馈对象 | 来源`
- 表二 `## 🟦 会议（N 条）`：`# | 会议 | 会议时间 | 地点 | 参加状态 | 会议来源`

「来源 / 会议来源」列按来源类型统一成属性式，目前两类，后续酌情增加：

- **邮件**（换行给两个属性）：`发件人：{邮箱账号}` 换行 `时间：{YYYY-MM-DD}`，例如 `发件人：pm@example.com<br>时间：2026-11-16`。
- **日程**（给一个时间属性）：`{YYYY-MM-DD}`（年月日用 `-` 隔开），让用户能按日期去日历里定位该日程。

某一类为空时该表写「（暂无）」，不要省略整节。

**两类标签与颜色**（渲染时固定带色块，不要改写）：

- 🟧 `待反馈`：单位发的待办类邮件，需要在截止时间前完成并反馈给某人/某部门。
  每条必须带：事件是什么（**根据正文自行整理总结成一句话**，不是照抄主题；优先抽要求句，抽不到取正文首句，正文为空才退回主题）、截止时间（直接写 `YYYY-MM-DD`，含具体时刻时追加 ` HH:MM`，并保留正文紧跟的截止限定词如「前 / 下班前 / 上午 / 下午」；抽不到绝对日期时直接抄邮件原文的截止描述）、反馈对象（从正文摘人名或处室，同时把原文出现的邮箱都复制出来；正文写「反馈我 / 反馈给我」等第一人称时，反馈对象直接写来源里的发件人邮箱；没有邮箱时至少给一个可回复的邮箱账号）、来源（属性式：`发件人：{邮箱}` 换行 `时间：{YYYY-MM-DD}`）。摘要抽不出时退回主题，并在 `summary_from` 里标 `body`/`subject`。
- 🟦 `会议`：别人通知我/邀请我，或我发起（已定、待对方确认），以及日历里的事件。
  每条必须带会议时间；有地点的带地点。表二的「会议」列用邮件主题（会议名），时间/地点/参加状态各自成列，不重复写进标题。
  「会议时间」列规范：**第一行写日期、第二行写时刻**（表格单元格内用 `<br>` 换行）。日期写 `YYYY-MM-DD`，在本周/下周时追加「（本周五）」「（下周二）」这类相对提示；时刻能确认时写成「上午 HH:MM / 下午 HH:MM」（`hour < 12` 为上午，其余为下午），全天会议日期行不变、第二行写「全天」。
  「地点」列不照抄邮件原文，归一化到既定办公地点类型：`闹市口/总部 807`（含「闹市口」「总部」）、`东环 707`（含「东环」）、`Ploymeet 2233`（含「ploymeet」）、`腾讯会议 {会议号}`（含「腾讯会议」或 `meeting.tencent` 链接，号取 9–12 位数字，取不到默认 `128282037307`）；其余无法归类的地点统一写 `外部会议`；地点缺失写 `-`。

**会议属性 `meeting_role` 三分**：

- `他人通知我`：邀请或通知来自他人 → 需要我确认是否参加（`needs_decision=true`）。
- `我发起·待确认`：我发出的邀请，口气是「看您是否方便/时间待定」→ 我不用确认，但要等对方。
- `我发起·已定`：我发出的定档通知（定于/召开/请准时参加）→ 直接进清单，不问我。

**参会确认入口（必须给用户）**：会议表的「角色」与「是否参加」已合并为单列「参加状态」，取值由角色与状态推导，不要手写死：

- `确认参加（本人发起）`：我发起的邀约（`我发起·待确认`/`我发起·已定`）、我自己建的日历，以及手动添加的会——我必定参加。
- `待确认`：别人发来、且我还没点选（`needs_decision=true` 且 `pending`）。
- `已确认参加`：别人发来、我已点「参加」或回执说参加（`accepted`）。
- 已点「不参加」（`declined`）的会从表单移除，不显示（只在 `declined_keys` 留痕防复活）。

**未来换企业邮箱的口径（提前定，别到现场再想）**：别人发起的会议可能「自动进我日历 + 同时发邮件让我确认」，此时按邮件正文的确认状态判断：

- 我还没点选 → `待确认`。
- 我在邮件页面点了「参加」→ `已确认参加`。
- 我点了「不参加」→ 从最终表单移除。
- 若日历与邮件同场会议状态不一致，以邮件里我的最新选择为准；日历只是补时间/地点/参与人。

**回执识别（必须遍历发件箱）**：用户可能没在原邀请邮件上点选，而是**回复了一封邮件**表态，扫描时必须把回执也算进去：

- 对每场「他人通知我」的会议，去发件箱找我发给邀请人的回复：先按 `In-Reply-To` 对上原邮件 `Message-ID`，对不上再按「去 Re:/回复: 前缀的归一化主题相等 + 收件人含邀请发件人邮箱」匹配。
- 用 `parse_rsvp_reply` 只分析我自己写的那段（引用原邮件之前的部分），排除原邀请里的「请准时参加」干扰：命中参加词 → `accepted`；命中不参加词 → `declined`；含糊不清 → 保持 `待确认`。
- 我的回执邮件本身**不算会议**，不放进会议表（发件箱里带 Re:/回复: 前缀的邮件不入表）。
- 结果体现在「参加状态」列：回执说参加 → `已确认参加`；回执说不参加 → 从表单移除并记 `declined_keys` 防复活。

除列之外，对每场待确认会议必须给可执行的入口（对话表格是纯文本，点不了按钮，别承诺"点一下就生效"）：

- 用户在对话里点选：用提问卡片（`interaction_ask`）把该会议的两个选项摆出来，用户点完立刻执行，别让他再打一遍字。
- 用户直接打字：回「`<编号> 参加`」→ `todo-accept --id <编号>`，该列变为「确认参加」；回「`<编号> 不参加`」→ `todo-decline --id <编号>`，从表单移除并写入 `declined_keys`，后续重扫不会复活。
- 用户说某条办完了 → `todo-done`；待反馈办完即从 active 视图消失。
- 改完状态要立刻重渲染清单给用户看结果，不要只说"已更新"。
- 【待优化】后续把 skill 与前端服务结合后，参会确认升级为前端 HTML 看板 + 真正的「参加/不参加」按钮，点选后实时改本地状态并刷新；当前对话表格出不了真按钮，先按上面两条（提问卡片 / 回编号）执行。

**编号**：每条 5 位短编号（key 的 sha1 前 5 位），支持短编号、唯一前缀或完整 key 定位。

**扫描范围**：收件箱 + 已发送（识别我发起的会议）+ 日历（含他人发来的日程），邮件默认回溯 7 天、日历向未来 14 天。QQ 头部拉取通常不带正文预览，候选数不超过 `--max-mails` 时直接全量读全文；超过才按关键词预筛，避免误杀「我发起的会」这类主题。

**去重**：同一场会议同时出现在邮件和日历里时按「标题归一化相似度 ≥0.75 + 同一天」合并为一条（优先保留邮件条目，用日历补时间/地点/参与人）。

**告知用户时**：先给清单本身，再说「哪几场需要你确认」，不要只丢一句「已扫描完成」。清单为空要说明扫了多少封/多少个日程、以及为什么没命中。

## Output Notes

- 成功统一返回 `{"success": true, ...}`；失败返回 `{"success": false, "error": "..."}` 且退出码 1。
- `folders` 返回文件夹 id、显示名、逻辑类型、总数、未读数。
- `search` 返回 `items`，每项含 UID、主题、收发件人、时间、已读/附件/重要级别、预览、文件夹。
- `detail` 返回完整 `item`（含正文、附件元数据）。
- `pending-important` / `person-unhandled` 基于下文启发式判断“是否已回复”。
- `calendars` 返回日历列表（显示名、路径、支持的组件）；`list-events` 返回 `events`（标题、起止时间、是否全天、地点、提醒、uid）；`event-detail` 返回完整 `event`；`event-from-mail` 的描述自动带来源邮件头与正文。
- `todo-scan` 返回 `items`（新识别条目，每条含 `key`/`short_id`/`tag`/`title`/`deadline`/`feedback_to`/`meeting_start`/`meeting_role`/`source`）、`stats`（`mail_scanned`/`mail_detail_fetched`/`calendar_scanned`/`skipped`）、`merge`（`added`/`updated`/`kept_done`/`skipped_declined`）、`counts`；不传 `--no-save` 时同时写盘。
- `todo-list` 返回当前清单的 Markdown 表格（含 🟧/🟦 色块、逾期 🔴、待确认区块）与统计行；`--format json` 返回条目数组。
- 面向用户默认用 Markdown 表格，不要直接把原始 JSON 丢给用户。

## Current Limits（QQ 与 Exchange 的差异，均已真机验证）

- **发信自动归档「已发送」**：QQ 裸 SMTP 发送后不会自动进已发送，脚本在 `send/reply/forward` 成功后自动用 IMAP APPEND 到「Sent Messages」（标记已读）；返回字段 `saved_to_sent` 表示是否归档成功。
- **不支持自定义分类标签**：QQ 的 IMAP 不保存自定义 keyword——中文标签（IMAP keyword 仅允许 ASCII 字母/数字/`_.-`）会直接报错；英文标签即使命令返回成功也会被服务器静默丢弃。`batch-add-category` 会如实返回失败，归类请改用「移动到同名文件夹」或「加星标」；`search --category` 在 QQ 上同样无结果。
- **星标 / 已读 / 删除**：星标对应 `\Flagged`、已读对应 `\Seen`，均支持；删除默认移入「已删除」，对已删除邮件再执行删除（或 `--delete-type HardDelete`）才永久删除。
- **中文文件夹名**：QQ 自定义中文文件夹按 IMAP modified UTF-7（RFC 3501）返回，脚本已自动编解码，可直接用中文 `--display-name` / `--target-folder`。
- **移动后搜索延迟**：`batch-move` 后邮件在目标文件夹可立即 `detail`，但服务端 SEARCH 索引可能有数秒到数十秒延迟，刚移动就 `search` 可能暂时搜不到，稍后即可恢复。
- **连接限流**：短时间高频新建 IMAP 连接会偶发空 SEARCH 或登录限流。遇到空结果先稍等几秒重试，不要据此判定失败、也不要重复发信；脚本已对登录做有限重试。
- **UID 与时间**：历史导入邮件的 UID 顺序与收件时间不完全一致，`search` 已改为「时间窗扫描 + 按时间倒序」，查更早邮件调大 `--max-pages`。
- **会话判断**：QQ 无 Exchange 的 ConversationId，“是否已回复”由脚本自建线程判断：优先匹配 `In-Reply-To`/`References` 与 `Message-ID`，再用“归一化主题 + 收件人含原发件人 + 时间更晚”兜底；该弱匹配仅在原发件人为**他人**时启用，因此自发自收（原发件人是自己）不会被已发送里的“发件原件”误判为已回复。注意自发自收时 QQ 会重写收件箱副本的 Message-ID。
- **高优先级的显示**：发信带 `--importance High` 会同时写入 `Importance: high`、`X-Priority: 1`、`X-MSMail-Priority: High`；QQ 网页版在邮件列表以**红色感叹号“!”+红色主题**明确提示（详情页不另标），`pending-important` 也据此识别。仅在主题/正文写“紧急”但未设优先级的邮件不算高优先级。
- 系统文件夹（收件箱/已发送/草稿/已删除/垃圾）QQ 不返回 SPECIAL-USE 标记，脚本按固定英文名 + 默认中文名双重兜底识别，最终以 `self-check` 实测为准。
- `lookup-recipient` 只覆盖最近往来邮件联系人，没有企业 HR 目录兜底。
- 主题/正文关键词在客户端过滤（不放进 IMAP SEARCH）以规避中文编码问题；时间与已读/未读在服务端下推。
- **日程读取方式（CalDAV）**：QQ 不支持对单个 `.ics` 资源发 GET（无论加什么 Accept 头都返回 404 页面），但 PROPFIND 目录、REPORT 可正常查到；读取单事件必须用 `calendar-multiget` REPORT（脚本内部已改用该方式）。
- **每个日程仅保留一个提醒**：QQ 服务器只存事件的第一个 VALARM，多个提醒会被丢弃；脚本在创建/更新/邮件转日程时只发送第一个，并在返回 `note` 中明确提示。
- **日程的 UID 与外壳**：QQ 会规范化 UID（`@` 等特殊字符转成 `_`）、重写 VCALENDAR 外壳（VERSION/CALSCALE/METHOD）与 PRODID 为腾讯的值；脚本生成的 uid 改用纯 uuid（不含 `@`），避免被改写、保证后续能定位。
- **日程时间**：定时事件统一转 UTC（`Z`）存储，全天事件用 DATE；参与人写为 `mailto:`。
- **CalDAV 限流**：高频操作偶发 HTTP 503（与 IMAP 类似），稍等重试；**503 或空输出不代表事件没创建**，需 `list-events` 核对真实状态后再决定是否重发，避免重复建日程。
- **QQ 的 SEARCH 不能按主题精确筛**：`UID SEARCH SUBJECT "xxx"` 实测返回全量 UID（等于没过滤），定位测试/特定邮件不要依赖它；用 `search`（客户端精筛）或按 UID 顺序回读。
- **QQ 头部拉取不带正文预览**：`search` 结果的 `preview` 常为空，`--body-keyword` 因此命中不到正文；需要按正文内容判断时直接 `detail`/批量取全文。
- **清单里的「参加/不参加」只改本地状态**：不会自动给对方回信或改日历 RSVP；用户明确要求回执时，用 `reply` 并先按 Confirmation Rule 二次确认。

## References

完整命令样例、过滤配方、组合套路、启发式规则与排错，见 [references/query-recipes.md](references/query-recipes.md)。
