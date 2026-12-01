# TidyWorky 夜间任务 · 四件事完成说明

> 完成时间：2026-11-24 凌晨。四件事的方案与工具均**独立于现有 `engine/`、`dsh-plugin/` 包**，
> 未污染现有功能；仅对现有引擎的「邮件/日历会议去重」做了一次必要增强（用户明确要求）。

---

## 第一件事：工具注册诊断收尾（tidywork 工作区工具持久可用）

**结论：已定位并修复，工具全量保留，换会话可加载。**

- 根因：`apply()` 里 8 个工具 `ctx.tools.register(...)` 本身全部成功，但紧接着的
  `ctx.effect(() => { dispose... })` 把 dispose 函数**直接写在了 execute 函数体里**。
  cordis 的 `ctx.effect(execute)` 语义是 execute 立即执行、它「返回」的函数才留到卸载时调用，
  于是等于「注册完立刻卸载」，新会话自然拿不到工具。
- 修复：改为 `ctx.effect(() => () => { dispose... })`（execute 返回清理函数）。
  8 个工具（3 导航 + 5 邮箱）全部保留在全局层，`TOOLS_OK(8)` 验证通过。
- 已同步两处安装位置、MD5 一致、重启 DSH；本轮复核修复形态仍在，无回退。
- 工具是**全局注册**（apply 的 ctx 无 dsh.scope tag），对 tidywork 工作区及任何新会话均可见，
  新增待办/会议的体验可跨会话维持。

## 第二件事：腾讯会议真实约会议（独立初始化工具 + 方案）

**结论：能打通，走「腾讯会议 MCP」，个人版已开放。** 调研 + 初始化工具 + 方案 + 卡点均已产出。

- 路径结论：
  - ❌ REST API：创建会议接口要求专业版/商业版/企业版，个人免费版不支持。
  - ✅ 腾讯会议 MCP：个人版/专业版已开放，Token 鉴权，`schedule_meeting` 支持创建会议并带受邀人。
- 独立包 `tencent-meeting/`：
  - `tencent_meeting.py`：`init` / `contact add|list`（常用联系人表单）/ `schedule`（真实创建会议）/
    `invite-mail`（按参会人邮箱发会议邀请，独立 SMTP，复用主项目 QQ 邮箱凭据只读）/ `status`。
  - `mcp_client.py`：腾讯会议 MCP 的 HTTP JSON-RPC 适配层。
  - `contacts.json`：预置 4 个常用联系人（后续可接前端表单）。
  - `plan.md`：完整集成方案 + 卡点清单。
- 已验证：`contact list`、`status` 正常运行（邮件凭据 smtp.qq.com:465 可用）。
- **卡点（诚实收集）**：
  1. **Token 需你本人获取**（硬卡点）：访问 `https://meeting.tencent.com/ai-skill` 登录个人账号复制 Token，
     我无法代取；拿不到 Token 就无法真实建会。
  2. MCP 精确 HTTP path 与 `schedule_meeting` 完整字段表未公开，`mcp_client.py` 按 MCP 规范 + 帮助文档推断，
     拿到 Token 后需跑一次 `status` 实测校准。
  3. 个人版企业受邀人能力有限，故采用降级方案：腾讯会议负责「建会、拿会议号/链接」，参会人邀请走**邮件**，两者解耦更稳。

## 第三件事：邮箱 C 阶段工具初版（独立包）

**结论：已按理解完成初版，独立包 `mail-c/`，后续再优化集成。**

- `importance.py`：自定义重要性 / 重要联系人机制（重要联系人等级 + 规则加分，评分模型见 README）。
- `archive.py`：邮件本地归档（.eml 导出 + index.json 索引 + 增量 state），标准库 imaplib，复用主项目 IMAP 凭据只读。
- `mail_c.py`：CLI 入口，整合 `important-contact` / `rule` / `score` / `archive` / `archive-search`。
- `important_contacts.json`：预置 4 个重要联系人。
- 已验证：py_compile 通过；`important-contact list`、`score` 正常（李经理 high +10 → 11 分）。

## 第四件事：日历信息 + 邮箱工具自测（含去重增强）

**结论：日历扫描本就在引擎里；去重逻辑按你的口径增强并自测通过。**

- 日历：CalDAV 连接正常（3 个日历），`todo-scan` 默认同时扫邮件 + 日历（`include_calendar=True`）。
  当前 QQ 邮箱日历近 30 天**确实没有日程**（不是扫不到），所以本轮扫描显示「日历 0 个事件」是正确结果。
- 邮箱工具自测：`self-check`（IMAP/SMTP/CalDAV 全正常）、`todo-scan`（3 会议 + 4 待办）均正常。
- **去重增强（本次重点）**：把原来的「同一天 + 标题相似」升级为：
  1. **硬冲突强拆**：时间冲突（同天但时间差超 60 分钟/不同天）、地点冲突（两边都有但不一致）、
     参会人冲突（两边都有但交集为空）→ 判为两场；
  2. **多要素一致才合并**：无冲突时，统计「出现且可比」的维度（时间/地点/参会人/标题/收发件人）里一致的数量，
     **≥2 个不同要素都一致才判为同一场；单个要素一致不作数**（这是你要的「度」）；
  3. **收发件人链路**：邀请↔回复（发件人↔收件人互换）或同一发件人反复发，作为语义链路强信号参与计数。
- 为支持收发件人判断，给邮件来源补了 `to_emails` 字段。
- 自测：`selfcheck/dedupe_selfcheck.py` 单元 14/14 + 集成 5/5 全部通过。

---

## 产物清单（均独立，未动现有包）

| 目录/文件 | 用途 |
| --- | --- |
| `tencent-meeting/` | 腾讯会议独立工具 + 方案（第二件事） |
| `mail-c/` | 邮箱 C 阶段独立包（第三件事） |
| `selfcheck/dedupe_selfcheck.py` | 去重逻辑自测脚本（可复现） |
| `engine/qqmail_agenda.py` | 仅增强会议去重 + 补 `to_emails`（第四件事，现有引擎内必要修复） |

## 明早你自测时的注意点

1. 新开会话测试新增待办/会议导航是否直接可用（第一件事）。
2. 腾讯会议真实建会：先去 `https://meeting.tencent.com/ai-skill` 拿 Token，
   设 `TENCENT_MEETING_TOKEN` 或写进 `tencent-meeting/config.ini`，再 `python tencent_meeting.py status`。
3. 去重效果：可先在 QQ 邮箱日历里建一场会 + 收一封对应通知/回复邮件，跑 `todo-scan` 看是否只出一条会议。

---

## 深夜续做（继续独立，未接进插件）

按你「不要接、继续独立做下去」的要求，又补了几块，全部在独立目录内，`dsh-plugin` 未动：

### 腾讯会议工具补全（`tencent-meeting/`）
- `mcp_client.py` 新增：`convert_timestamp`、`get_meeting_by_code`（会议号→ID）、`get_meeting`、
  `cancel_meeting`、`get_user_meetings`。
- `tencent_meeting.py` 新增 `now` 命令；`schedule`/`invite-mail` 的时间支持**自然语言相对时间**
  （`明天 15:00` / `今天 15:00` / `15:00`），拿到 Token 即可自然语言式建会。
- `schedule` 建会结果稳健提取会议号/入会链接展示。

### C 阶段工具补全（`mail-c/`）
- `archive.py` 新增 `export_mbox`：邮件合并导出为单个 mbox 文件（Thunderbird/mutt 可导入）。
- `archive.py` 新增 `learn_contacts`：从近 N 天往来邮件统计发件人频次，输出「建议重要联系人」（只读）。
- `mail_c.py` 新增 `export-mbox`、`learn`（`--apply` 可把 high/medium 建议写入重要联系人）。

### 验证结果
- 两个独立包 py_compile 全部通过；`--help` 命令注册齐全；
  相对时间解析实测正确（绝对/明天/今天/纯时间）。

