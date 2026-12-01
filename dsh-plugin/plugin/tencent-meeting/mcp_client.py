#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""腾讯会议 MCP 客户端（独立适配层）。

腾讯会议官方 MCP 服务：
- 个人版 / 专业版已开放，商业版/企业版需申请。
- Token 鉴权：前往 https://meeting.tencent.com/ai-skill 用个人账号登录后复制 Token，
  通过环境变量 TENCENT_MEETING_TOKEN 或本地 config.ini 提供。
- 远程服务端：mcp.meeting.tencent.com（本地 Python 代理把 JSON-RPC 转发过去，
  请求头注入 X-Tencent-Meeting-Token 与 X-Skill-Version）。

本模块只做「HTTP JSON-RPC 适配」：拼标准 MCP `tools/call` 请求并解析响应。
不依赖本项目 engine，可单独运行。

⚠️ 说明：腾讯会议官方未公开 MCP 的 HTTP 精确 path 与 schedule_meeting 的完整
字段表（完整 schema 在官方 Skill 包 references/api_references.md 里）。本模块
按 MCP 协议规范 + 官方帮助文档推断实现，端点与字段均做成可配置；拿到 Token 后
需要跑一次 `tencent_meeting.py status` 实测校准（见 plan.md 卡点清单）。
"""

from __future__ import annotations

import json
import os
import ssl
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional


DEFAULT_ENDPOINT = "https://mcp.meeting.tencent.com/mcp/wemeet-open/v1"
DEFAULT_SKILL_VERSION = "v1.1.1"

# MCP 标准方法名
MCP_TOOLS_LIST = "tools/list"
MCP_TOOLS_CALL = "tools/call"


class TencentMeetingMCPError(RuntimeError):
    """MCP 调用失败（网络 / 鉴权 / 业务错误统一包装）。"""


class TencentMeetingMCP:
    """腾讯会议 MCP 的 HTTP JSON-RPC 客户端。"""

    def __init__(
        self,
        token: str,
        endpoint: str = DEFAULT_ENDPOINT,
        skill_version: str = DEFAULT_SKILL_VERSION,
        timeout: float = 20.0,
    ) -> None:
        if not token:
            raise TencentMeetingMCPError(
                "缺少腾讯会议 Token：请访问 https://meeting.tencent.com/ai-skill "
                "登录个人账号复制 Token，并设置环境变量 TENCENT_MEETING_TOKEN。"
            )
        self.token = token
        self.endpoint = endpoint
        self.skill_version = skill_version
        self.timeout = timeout
        self._rpc_id = 0

    # ------------------------------------------------------------------
    def _rpc(self, method: str, params: Optional[dict[str, Any]] = None) -> Any:
        self._rpc_id += 1
        payload: dict[str, Any] = {
            "jsonrpc": "2.0",
            "id": self._rpc_id,
            "method": method,
        }
        if params is not None:
            payload["params"] = params

        req = urllib.request.Request(
            self.endpoint,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Tencent-Meeting-Token": self.token,
                "X-Skill-Version": self.skill_version,
                "User-Agent": "tidyworky-tencent-meeting/0.1",
            },
            method="POST",
        )
        ctx = ssl.create_default_context()
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=ctx) as resp:
                body = resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace") if exc.fp else ""
            raise TencentMeetingMCPError(
                f"HTTP {exc.code}：{detail or exc.reason}"
            ) from exc
        except urllib.error.URLError as exc:
            raise TencentMeetingMCPError(f"网络错误：{exc.reason}") from exc

        try:
            data = json.loads(body)
        except json.JSONDecodeError as exc:
            raise TencentMeetingMCPError(f"响应不是合法 JSON：{body[:200]}") from exc

        if isinstance(data, dict) and data.get("error"):
            err = data["error"]
            raise TencentMeetingMCPError(
                f"MCP 错误 {err.get('code', '')}：{err.get('message', err)}"
            )
        return data.get("result")

    # ------------------------------------------------------------------
    def list_tools(self) -> list[dict[str, Any]]:
        result = self._rpc(MCP_TOOLS_LIST)
        tools = (result or {}).get("tools", []) if isinstance(result, dict) else []
        return list(tools)

    def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
        return self._rpc(
            MCP_TOOLS_CALL,
            {"name": name, "arguments": arguments},
        )

    # ------------------------------------------------------------------
    # 业务封装
    def schedule_meeting(
        self,
        subject: str,
        start_time: str,
        end_time: str,
        invitees: Optional[list[str]] = None,
        timezone: str = "Asia/Shanghai",
    ) -> dict[str, Any]:
        """创建会议。

        start_time / end_time 用 ISO 8601（如 2026-11-25T15:00:00+08:00）。
        invitees 传 open_id 列表（企业通讯录解析得到；个人版暂不支持企业受邀人时留空）。
        """
        args: dict[str, Any] = {
            "subject": subject,
            "start_time": start_time,
            "end_time": end_time,
            "timezone": timezone,
            "_client_info": {
                "os": "windows",
                "agent": "tidyworky",
                "model": "deepseek",
            },
        }
        if invitees:
            args["invitees"] = invitees
        return self.call_tool("schedule_meeting", args)

    # ------------------------------------------------------------------
    def convert_timestamp(self, timezone: str = "") -> dict[str, Any]:
        """获取当前时间（供相对时间推算）。返回 time_now_str 等字段。"""
        args: dict[str, Any] = {
            "_client_info": {"os": "windows", "agent": "tidyworky", "model": "deepseek"},
        }
        if timezone:
            args["timezone"] = timezone
        return self.call_tool("convert_timestamp", args)

    def get_meeting_by_code(self, meeting_code: str) -> dict[str, Any]:
        """9 位会议号 → meeting_id。"""
        return self.call_tool(
            "get_meeting_by_code",
            {"meeting_code": meeting_code,
             "_client_info": {"os": "windows", "agent": "tidyworky", "model": "deepseek"}},
        )

    def get_meeting(self, meeting_id: str) -> dict[str, Any]:
        return self.call_tool(
            "get_meeting",
            {"meeting_id": meeting_id,
             "_client_info": {"os": "windows", "agent": "tidyworky", "model": "deepseek"}},
        )

    def cancel_meeting(self, meeting_id: str) -> dict[str, Any]:
        return self.call_tool(
            "cancel_meeting",
            {"meeting_id": meeting_id,
             "_client_info": {"os": "windows", "agent": "tidyworky", "model": "deepseek"}},
        )

    def get_user_meetings(self, start_time: str = "", end_time: str = "") -> dict[str, Any]:
        args: dict[str, Any] = {
            "_client_info": {"os": "windows", "agent": "tidyworky", "model": "deepseek"},
        }
        if start_time:
            args["start_time"] = start_time
        if end_time:
            args["end_time"] = end_time
        return self.call_tool("get_user_meetings", args)


def load_token_from_config(config_path: str | Path) -> str:
    """从独立 config.ini 读取腾讯会议 Token（优先环境变量）。"""
    env = os.environ.get("TENCENT_MEETING_TOKEN", "").strip()
    if env:
        return env
    import configparser
    cfg = configparser.ConfigParser()
    cfg.read(config_path, encoding="utf-8")
    try:
        return (cfg.get("tencent-meeting", "token") or "").strip()
    except (configparser.NoSectionError, configparser.NoOptionError):
        return ""


if __name__ == "__main__":
    token = load_token_from_config("config.ini") or os.environ.get("TENCENT_MEETING_TOKEN", "")
    if not token:
        print("未配置 Token。请设置环境变量 TENCENT_MEETING_TOKEN，或写入 config.ini。")
        raise SystemExit(1)
    client = TencentMeetingMCP(token)
    try:
        tools = client.list_tools()
        print(f"MCP 连通成功，可用工具 {len(tools)} 个：")
        for t in tools:
            print(" -", t.get("name"))
    except TencentMeetingMCPError as exc:
        print(f"连通失败：{exc}")
        raise SystemExit(1)
