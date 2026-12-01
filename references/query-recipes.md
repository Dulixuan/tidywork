# QQ 邮箱查询与操作配方（query recipes）

本文件是 SKILL.md 的命令手册补充，给执行时查阅完整命令组合。所有命令统一从技能包根目录调用：

```bash
python scripts/run.py <子命令> [参数]
```

Windows 下也可用 `scripts\run.cmd <子命令> [参数]`。加 `--format json` 可拿原始 JSON，默认输出 Markdown。

## 一、基础能力映射

| 想做的事 | 命令 |
| --- | --- |
| 列文件夹 | `folders` |
| 新建文件夹 | `create-folder --display-name "项目归档"` |
| 查收件箱 | `search --folder inbox` |
| 查已发送 | `search --folder sentitems` |
| 查草稿箱 | `search --folder drafts` |
| 查已删除 | `search --folder deleteditems` |
| 查垃圾邮件 | `search --folder junkemail` |
| 查自定义文件夹 | 先 `folders` 看真实名字，再 `search --folder "<文件夹名>"` |
| 读邮件全文 | `detail --item-id <UID> --folder <文件夹>` |
| 查附件清单 | `attachment-check --item-id <UID> --folder <文件夹>` |
| 下载附件 | `download-attachment --item-id <UID> --attachment-index 1 --folder <文件夹>` |
| 发新邮件 | `send` |
| 回复 / 回复全部 | `reply [--reply-all]` |
| 转发 | `forward` |
| 按天统计 | `daily-stats --days 7` |
| 重要未回复 | `pending-important --days 1` |
| 某人未处理 | `person-unhandled --sender "xx@xx.com" --days 1` |
| 查联系人 | `lookup-recipient --condition "张三"` |
| 列日历 | `calendars` |
| 查日程 | `list-events --days 7` |
| 日程详情 | `event-detail --uid "<uid>"` |
| 建日程 | `create-event` |
| 改日程 | `update-event --uid "<uid>"` |
| 删日程 | `delete-event --uid "<uid>"` |
| 邮件转日程 | `event-from-mail --item-id <UID>` |
| 连接自检 | `self-check` |

逻辑文件夹名（`--folder` 取值）：`inbox`、`sentitems`、`drafts`、`deleteditems`、`junkemail`，或自定义文件夹的显示名。脚本会自动映射到 QQ 邮箱的真实文件夹名（如「已发送」「已删除」）。

## 二、常用过滤条件（search）

| 过滤维度 | 参数 |
| --- | --- |
| 发件人 | `--sender "zhangsan@qq.com"`（姓名或邮箱，模糊匹配） |
| 收件人/抄送人 | `--recipient "lisi@qq.com"` |
| 主题关键词 | `--subject "周报"` |
| 正文关键词 | `--body-keyword "上线时间"` |
| 时间范围 | `--after 2026-10-20 --before 2026-10-27`（可带时分秒） |
| 仅未读 | `--unread` |
| 仅已读 | `--read` |
| 仅含附件 | `--has-attachments` |
| 按标签 | `--category "FollowUp"`（QQ 不支持自定义标签，见第六、九节） |
| 按重要级别 | `--importance High`（High/Normal/Low） |
| 数量上限 | `--limit 50`（默认 50） |
| 扫描页数 | `--max-pages 10`（查更早邮件时调大） |

说明：IMAP 服务端只下推时间（SINCE/BEFORE）与已读/未读；发件人、主题、正文、附件、标签、重要级别等在客户端做大小写不敏感的精确过滤。中文主题/正文因此不会出现 IMAP 编码问题。

## 三、常用命令样例

```bash
# 邮箱目录（定位自定义文件夹）
python scripts/run.py folders

# 收件箱未读
python scripts/run.py search --folder inbox --unread --limit 20

# 某发件人 + 主题，近 7 天
python scripts/run.py search --folder inbox --sender "zhangsan@qq.com" --subject "周报" --after 2026-10-20

# 已发送里按主题查
python scripts/run.py search --folder sentitems --subject "项目评审"

# 自定义文件夹里带附件的邮件
python scripts/run.py search --folder "项目归档" --has-attachments --limit 30

# 读全文（UID 来自 search 结果的 item_id；务必带 --folder）
python scripts/run.py detail --item-id 12345 --folder inbox

# 附件清单 / 下载
python scripts/run.py attachment-check --item-id 12345 --folder inbox
python scripts/run.py download-attachment --item-id 12345 --attachment-index 1 --folder inbox

# 重要未回复（默认近 1 天）/ 拉到 7 天
python scripts/run.py pending-important --days 1
python scripts/run.py pending-important --days 7

# 某人发来的未处理邮件
python scripts/run.py person-unhandled --sender "zhangsan@qq.com" --days 14

# 按天统计
python scripts/run.py daily-stats --days 7
python scripts/run.py daily-stats --after 2026-10-20 --before 2026-10-27
```

## 四、总结与表格化

把搜索 JSON 管道给 `summarize`，生成含统计、总览表、建议优先处理、简要观察的 Markdown：

```bash
python scripts/run.py search --folder inbox --unread --limit 20 --format json | python scripts/run.py summarize
python scripts/run.py pending-important --days 7 --format json | python scripts/run.py summarize
```

用户说“总结 / 概括 / 梳理 / 表格 / 直观一点 / 给领导看 / 做个摘要”时，优先走 summarize，而不是直接抛原始 JSON。

> Windows PowerShell 管道传中文时若出现乱码，可改为先存文件再转发，或直接让命令输出 Markdown（默认即是）。

## 五、写操作（全部需要先向用户二次确认）

```bash
# 发新邮件
python scripts/run.py send --to "a@qq.com,b@qq.com" --cc "c@qq.com" \
  --subject "项目同步" --body "大家好，项目进展如下……" \
  --attachments "D:/docs/周报.pdf,D:/docs/排期.xlsx"

# 回复（默认带原文引用），回复全部加 --reply-all
python scripts/run.py reply --item-id 12345 --folder inbox --body "收到，我今天处理完给你反馈。"
python scripts/run.py reply --item-id 12345 --folder inbox --reply-all --body "同步各位，见下。"
python scripts/run.py reply --item-id 12345 --folder inbox --no-quote --body "（不带原文）"

# 转发
python scripts/run.py forward --item-id 12345 --folder inbox --to "a@qq.com" --body "请参考这封邮件。"
```

正文传入有三种方式，长正文 / 含大量标点换行的正文优先用后两种，避免命令行引号问题：

- `--body "直接文本"`（短文本）
- `--body "@D:/docs/reply.txt"`（从文件读取，UTF-8）
- `--body "-"`（从标准输入读取）

附件：`--attachments` 多个本地路径用英文逗号分隔。HTML 正文用 `--body-type H`，默认纯文本 `T`。密送人用 `--bcc`（只进信封、不写进邮件头）。

## 六、整理与批量操作（需要先确认）

```bash
python scripts/run.py batch-mark-read   --item-ids "101,102,103" --folder inbox
python scripts/run.py batch-mark-unread --item-ids "101,102,103" --folder inbox
# QQ 不保存自定义分类标签：中文标签直接报错、英文标签被静默丢弃；归类请改用移动/星标
python scripts/run.py batch-add-category --item-ids "101,102" --category "FollowUp" --folder inbox
python scripts/run.py flag    --item-id 101 --folder inbox
python scripts/run.py unflag  --item-id 101 --folder inbox
python scripts/run.py batch-flag   --item-ids "101,102" --folder inbox
python scripts/run.py batch-unflag --item-ids "101,102" --folder inbox
python scripts/run.py batch-move --item-ids "101,102" --target-folder "项目归档" --folder inbox
python scripts/run.py batch-delete --item-ids "101,102" --folder inbox                 # 默认移入已删除
python scripts/run.py batch-delete --item-ids "101,102" --folder inbox --delete-type HardDelete
```

注意：

- UID 只在单个文件夹内唯一，因此凡按 UID 定位的命令（detail/reply/forward/flag/各批量/附件）都要带对 `--folder`，默认 `inbox`。
- 「星标」对应 IMAP 旗标（`\Flagged`）。
- 「分类标签」对应 IMAP 自定义 keyword；**实测 QQ 不保存自定义 keyword**：中文标签（IMAP keyword 仅允许 ASCII）直接报错，英文标签即使返回成功也会被静默丢弃，脚本会如实返回失败。归类请改用移动到文件夹或加星标。
- 转发会自动携带原邮件的非内嵌附件；`forward` 也可再用 `--attachments` 追加本地文件。
- 删除默认 `MoveToDeletedItems`（移入「已删除」），`HardDelete` 才永久删除。已在已删除文件夹中的邮件再删会永久删除。

## 七、联系人查找（QQ 无企业通讯录）

`lookup-recipient` 只从最近约 30 天的收件箱/已发送往来邮件中提取联系人（按姓名/邮箱模糊匹配），没有 HR 接口兜底：

```bash
python scripts/run.py lookup-recipient --condition "张"
```

当用户给的不是完整邮箱地址、而是人名时，先查联系人、列出来让用户确认，再发送；若往来邮件里查不到，需要让用户补充完整邮箱地址，不要猜邮箱。

## 八、启发式规则（pending-important / person-unhandled）

QQ 邮箱没有 Exchange 的 ConversationId，“是否已回复”用脚本自建的线程判断：

- 强匹配：已发送邮件的 `In-Reply-To` 等于收件邮件的 `Message-ID`，或其 `References` 包含该 ID；
- 弱匹配：主题归一化（去掉 Re/Fw/Fwd/回复/转发 等前缀）后相同，且已发送收件人包含原邮件发件人，且时间晚于收件。弱匹配仅在原发件人为**他人**时启用——原发件人是自己的自发自收邮件，不会被已发送里的“发件原件”误判为已回复。

**pending-important**：近 N 天收件箱中，重要级别为 High，或分类标签含“重要/urgent/待办/vip/important”，且之后没有匹配到已发送回复。是否带附件、是否已读不作为判定条件（重要未读也会列出）。

**person-unhandled**：发件人匹配目标人、当前未读、且之后没有匹配到已发送回复。

**高优先级怎么发、怎么显示**：发信加 `--importance High`（脚本写入 `Importance: high`、`X-Priority: 1`、`X-MSMail-Priority: High`）；QQ 网页版邮件列表会以红色感叹号“!”+红色主题提示，详情页不另标。仅在主题/正文写“紧急”但未设优先级的邮件不算高优先级。

启发式刻意从简，后续可结合更明确的业务语义继续打磨。

## 九、日程与提醒（CalDAV）

通过 QQ CalDAV 管理日历日程。前置：网页版已开启 CalDAV/CardDAV 服务、`config.ini` 里 `[caldav] enabled=true`（认证同样用邮箱 + 授权码）。

```bash
# 列日历 / 查日程
python scripts/run.py calendars
python scripts/run.py list-events --days 7
python scripts/run.py list-events --start "2026-11-01" --end "2026-11-30"
python scripts/run.py event-detail --uid "<uid>"

# 定时事件（地点、描述、参与人、提醒）
python scripts/run.py create-event --title "项目评审" \
  --start "2026-11-06 14:00" --end "2026-11-06 15:00" \
  --location "会议室A" --description "评审Q3项目" \
  --attendees "a@qq.com,b@qq.com" --remind "15"

# 全天事件（提前 1 天提醒）
python scripts/run.py create-event --title "国庆" --start "2026-10-01" --all-day --remind "1440"

# 部分更新（未给字段保留）/ 删除
python scripts/run.py update-event --uid "<uid>" --title "新标题" --location "会议室B"
python scripts/run.py delete-event --uid "<uid>"

# 邮件转日程（描述自动带来源邮件头 + 正文前 1500 字）
python scripts/run.py event-from-mail --item-id 963 --start "2026-11-20 19:00" --remind "60"
```

- 时间格式：`--start/--end` 用 `YYYY-MM-DD HH:MM`（或 `YYYY-MM-DD`）；全天事件只给 `--start` 日期并加 `--all-day`。
- `--remind` 为提前分钟数（15、60、1440 等），多个用逗号分隔；参与人多个用逗号分隔。
- QQ CalDAV 真机验证的限制（脚本已处理，必要时在返回 `note` 提示）：
  - **不支持 GET 单资源**：单个 `.ics` 发 GET 一律 404，读取单事件走 `calendar-multiget` REPORT。
  - **每个日程仅保留一个提醒**：多个 VALARM 只存第一个，脚本只发送第一个并提示。
  - **UID 被规范化**：`@` 等特殊字符转 `_`、VCALENDAR 外壳与 PRODID 被重写，故 uid 用纯 uuid。
  - **偶发 503**：高频操作限流，稍等重试；503/空输出不代表没创建，先 `list-events` 核对，避免重复建日程。

## 九·五、待办/会议清单（C 阶段 18 项）

把「待反馈」和「会议」从收件箱、已发送、日历里抽成清单，分**两张表**渲染（表一 🟧 待反馈：编号/事件/截止日/反馈对象/原邮件；表二 🟦 会议：编号/会议/会议时间/地点/角色·状态/原邮件·日历），两类不混排；靠 A/B 已有原子能力组合（`search` + 批量读全文 + `query_events`），不另建协议。

```bash
# 扫描并写盘（默认近 7 天邮件 + 已发送 + 未来 14 天日历，最多读 40 封全文）
python scripts/run.py todo-scan --days 7

# 只预览，不动清单
python scripts/run.py todo-scan --days 7 --no-save

# 收窄范围（只收件箱 / 不扫日历 / 换日历）
python scripts/run.py todo-scan --days 3 --no-sent
python scripts/run.py todo-scan --days 7 --no-calendar
python scripts/run.py todo-scan --days 7 --calendar 2 --calendar-days 30

# 看清单
python scripts/run.py todo-list
python scripts/run.py todo-list --tag 会议 --include-past
python scripts/run.py todo-list --status all --format json

# 会议参会确认（编号来自清单 / 5 位短编号 / 唯一前缀）
python scripts/run.py todo-accept --id ce213
python scripts/run.py todo-decline --id 30760

# 待反馈办完后标记完成；手动补一条
python scripts/run.py todo-done --id 99c47
python scripts/run.py todo-add --tag 会议 --title "和财务对预算" --meeting-start "2026-11-18T10:00" --location "小会议室"
python scripts/run.py todo-add --tag 待反馈 --title "年度材料报送" --deadline 2026-11-20 --feedback-to "zhangsan@corp.com"
```

清单字段（`todo.json` 每条）：`key`（`mail:{folder}:{uid}` / `cal:{href}:{uid}` / `manual:{hash}`）、`short_id`、`tag`、`title`、`excerpt`、`deadline`/`deadline_time`、`feedback_to`/`feedback_names`、`meeting_start`/`meeting_end`/`location`/`meeting_role`/`needs_decision`、`source`、`status`。

状态机：`pending → accepted`（参加，保留）/ `declined`（不参加，移出并写入 `declined_keys` 防重扫复活）/ `done`（办完）；已 `done` 的条目若时间被改期会自动重开为 `pending`。

判定要点（想调参时改 `scripts/qqmail_todo.py` 的权重表）：

- 会议：强词（会议/例会/召开/邀请…）6 分、弱词 2 分、邀请口气 2 分、`.ics` 附件 8 分、有明确时刻 3 分、有地点 2 分；总分 ≥7 且高于待办分才判会议。
- 待反馈：待办强词 5 分、截止 4 分、反馈对象 2 分、弱词 1 分；总分 ≥6 判待反馈；截止日期本身还要 ≥3 分才采信（避免把“5 分钟内有效”当截止）。
- 噪声（验证码/账单/优惠/订阅/no-reply）：会议分 <8 时直接不入选。
- `meeting_role`：发件人是他人 → `他人通知我`（要确认）；发件人是我且口气是邀请/待定 → `我发起·待确认`；发件人是我且是定档通知 → `我发起·已定`。

QQ 上的两个坑（脚本已绕过，别照抄旧写法）：

- `UID SEARCH SUBJECT "xxx"` 实测返回全量 UID，不能用它定位邮件。
- 头部拉取 `preview` 常为空，`--body-keyword` 命中不到正文；候选不多时直接全量读全文最稳。

## 十、排错

- 先跑 `self-check`：验证 IMAP/SMTP 登录、列出系统文件夹；失败会给出中文原因。
- 报“尚未配置邮箱/授权码”：复制 `config.example.ini` 为 `config.ini` 并填写完整邮箱与 16 位授权码。
- 登录失败：确认用的是**16 位授权码**而非 QQ 登录密码，且已在 QQ 邮箱网页版开启 IMAP/SMTP 服务。
- 中文自定义文件夹名：按 IMAP modified UTF-7（RFC 3501）自动编解码，可直接用中文 `create-folder` / `batch-move`，无需手工转码。
- 分类标签：QQ 不保存自定义 keyword（见第六节），`batch-add-category` 会返回失败，属预期，改用移动文件夹/星标。
- 移动后立刻 `search` 搜不到：服务端 SEARCH 索引有数秒到数十秒延迟，而按 UID 的 `detail` 立即可见；稍后重试即可，不要据此重复移动或删除。
- 命令偶发空结果：短时间高频新建 IMAP 连接会触发 QQ 限流（空 SEARCH / 登录繁忙）。稍等几秒重试；不要把空结果直接判为失败，也不要重复发信。
- 移动能力：QQ 原生支持 UID MOVE（返回 `mode=MOVE`）；服务器不支持时脚本自动降级 COPY + 标记删除 + EXPUNGE。
- 发信后「已发送」：QQ 裸 SMTP 不自动归档，脚本在 `send/reply/forward` 成功后自动 IMAP APPEND 到「已发送」，返回 `saved_to_sent`；若为 false 多为短暂限流，可稍后手动归档。
- 移动 / 删除后 UID 会变：跨文件夹操作后，用 `search` 重新获取目标文件夹里的新 UID，不要沿用旧 UID。
- 日程报 503：高频操作限流，稍等几秒重试；务必先 `list-events` 核对事件是否其实已创建，避免重复。
- 日程报 404 / 读不到单事件：QQ 不支持 GET 单资源，脚本已用 `calendar-multiget` 读取；若提示找不到，先 `list-events` 确认 uid。
- 多个提醒只生效一个：QQ 每个事件只保留第一个 VALARM，`--remind` 给一个即可，脚本会在 note 中说明。
