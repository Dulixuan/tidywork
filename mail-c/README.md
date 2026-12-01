# TidyWorky 邮箱 C 阶段工具（独立包）

> 独立于 `engine/` 与 `dsh-plugin/`，不污染现有功能；只读复用主项目 `config.ini` 的
> IMAP/SMTP 凭据，产出物写在本目录下。后续再与前端/工作台集成。

## 能力

| 模块 | 命令 | 说明 |
| --- | --- | --- |
| 自定义重要性 | `python mail_c.py important-contact add <email> --level high` | 维护重要联系人（high/medium/low 等级） |
| 自定义重要性 | `python mail_c.py rule add subject 周报 5` | 维护重要性规则（发件人/域名/主题关键词 → 加分） |
| 自定义重要性 | `python mail_c.py score "主题" 发件人邮箱` | 给一封邮件打重要性分 |
| 本地归档 | `python mail_c.py archive --folder INBOX --days 30` | 邮件导出 .eml + 建索引，支持增量 |
| 本地归档 | `python mail_c.py archive-search 关键词` | 在归档索引里检索 |

## 数据文件

- `important_contacts.json`：重要联系人（已预置 4 个示例）
- `importance_rules.json`：重要性规则（首次 add 时创建）
- `archive/index.json`：归档索引（subject/from/date/uid/eml）
- `archive/archive_state.json`：增量状态（已归档 uid）
- `archive/*.eml`：归档的原始邮件

## 重要性评分模型（初版）

```
基础分 1
+ 发件人命中重要联系人：high=+10 / medium=+5 / low=+2
+ 规则命中（sender/domain/subject）：+score
```

## 说明

- 归档的 IMAP 凭据读取主项目 `config.ini`（只读、不回显 auth_code）。
- 初版聚焦「机制打通」，评分权重、归档策略（mbox 合并、自动增量任务）后续再优化。
