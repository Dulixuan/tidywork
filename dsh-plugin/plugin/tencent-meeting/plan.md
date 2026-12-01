# 腾讯会议集成方案（TidyWorky 邮箱模块 · 独立工具）

> 状态：**方案 + 初始化工具已完成**，真实约会的最后一步「Token 实测」待用户提供 Token。
> 本工具完全独立于 `engine/` 与 `dsh-plugin/`，不污染现有功能。

## 一、能不能打通：结论

**能。** 但要走对路径：

| 路径 | 是否可行 | 说明 |
| --- | --- | --- |
| 腾讯会议 REST API（AK/SK 或 OAuth） | ❌ 个人免费版不支持 | 创建会议接口要求**专业版 / 商业版 / 企业版**；免费版（个人）创建会议能力为空 |
| **腾讯会议 MCP（官方 Skill）** | ✅ **个人版 / 专业版已开放** | 通过 Token 鉴权，云端 MCP 服务端，本地 Python 代理转发 JSON-RPC |

结论：走 **腾讯会议 MCP**，个人账号即可。

## 二、MCP 接入要点（已确认）

- Token 获取：访问 `https://meeting.tencent.com/ai-skill`，用**个人账号**登录，复制 Token。
- 鉴权：请求头 `X-Tencent-Meeting-Token` + `X-Skill-Version`。
- 远程服务端：`mcp.meeting.tencent.com`。
- 关键工具：`schedule_meeting`（创建会议，支持普通/周期）、`update_meeting`、`cancel_meeting`、`get_meeting`、`contact_search` / `contact_lookup_by_email`（通讯录解析 open_id）、`meeting_invitees_add` 等。
- 默认时区 `Asia/Shanghai`，时间用 ISO 8601。

## 三、卡点清单（诚实收集，非阻塞）

1. **Token 必须由你本人获取**（硬卡点）：需要你登录腾讯会议个人账号复制 Token，我无法代拿。拿不到 Token，就无法真实创建会议。
2. **MCP 精确 HTTP path 与 schedule_meeting 完整字段表未公开**：官方完整 schema 在官方 Skill 包 `references/api_references.md` 里，需要安装官方 Skill 包才能拿到。当前 `mcp_client.py` 按 MCP 规范 + 帮助文档推断，端点默认 `https://mcp.meeting.tencent.com/mcp`，**拿到 Token 后需跑一次 `status` 实测校准**。
3. **个人版的企业受邀人（invitees）能力有限**：REST API 文档明确「仅商业版和企业版可邀请参会者」；MCP 个人版的 `schedule_meeting` 传 invitees 需要 open_id（企业通讯录解析）。因此本工具采用**降级方案**：腾讯会议负责「创建会议、拿到会议号/入会链接」，参会人邀请用**邮件**完成（独立 SMTP），两者解耦、更稳。
4. **REST API 作为备选**：若后续升级专业版/企业版，可切回 REST API（`POST https://api.meeting.qq.com/v1/meetings`），此时支持 `invitees` 原生邀请同企业成员。

## 四、本工具做了什么

- `contacts.json`：常用联系人表单（已预置 4 个示例联系人，后续可前端维护）。
- `tencent_meeting.py`：
  - `init`：初始化 contacts.json / config.ini。
  - `contact add/list`：联系人管理。
  - `schedule`：调用腾讯会议 MCP 真实创建会议。
  - `invite-mail`：按参会人邮箱发会议邀请邮件（独立 SMTP，复用主项目 QQ 邮箱凭据，只读）。
  - `status`：检查 Token / 邮件凭据 / MCP 连通性。
- `mcp_client.py`：腾讯会议 MCP 的 HTTP JSON-RPC 适配层（独立，不依赖 engine）。

## 五、下一步（拿到 Token 后）

1. 你访问 `https://meeting.tencent.com/ai-skill` 复制 Token；
2. 设环境变量 `TENCENT_MEETING_TOKEN`，或写进 `tencent-meeting/config.ini`；
3. 跑 `python tencent_meeting.py status`，我根据真实返回校准 MCP 端点与字段；
4. 跑 `python tencent_meeting.py schedule ...` 真实约一个会，再 `invite-mail` 给参会人发邀请；
5. 前端「常用联系人表单」做好后，把 `contacts.json` 接过去。

## 六、隐私与安全

- Token 等于你的身份，只存本地 `config.ini` / 环境变量，切勿提交到仓库或外发。
- 邮件凭据复用主项目 `config.ini` 的 `auth_code`，本工具**只读、不复制、不回显**。
