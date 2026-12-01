#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TidyWorky 腾讯会议初始化工具（独立，不依赖本项目 engine）。

能力：
  1. 联系人管理（常用联系人表单，本地 contacts.json，后续可前端维护）
  2. 在腾讯会议真实创建会议（走腾讯会议 MCP，个人版可用）
  3. 按参会人邮箱发会议邀请邮件（独立 SMTP 实现，复用主项目 QQ 邮箱凭据）

用法：
  python tencent_meeting.py init
  python tencent_meeting.py contact add 李经理 lilei@example.com
  python tencent_meeting.py contact list
  python tencent_meeting.py schedule "产品评审会" "2026-11-25 15:00" "2026-11-25 16:00" --invite 李经理 王主管
  python tencent_meeting.py invite-mail "产品评审会" "2026-11-25 15:00" "2026-11-25 16:00" --to lilei@example.com wang@example.com
  python tencent_meeting.py status
"""

from __future__ import annotations

import argparse
import json
import re
import smtplib
import ssl
import sys
from datetime import datetime, timedelta
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from pathlib import Path
from typing import Any, Optional

from mcp_client import (
    TencentMeetingMCP,
    TencentMeetingMCPError,
    load_token_from_config,
)

HERE = Path(__file__).resolve().parent
CONTACTS_FILE = HERE / "contacts.json"
CONFIG_FILE = HERE / "config.ini"
# 主项目 config.ini（只读复用 QQ 邮箱 SMTP 凭据，不修改、不复制敏感信息）
MAIN_CONFIG = HERE.parent / "config.ini"


# ---------------------------------------------------------------------------
# 联系人
# ---------------------------------------------------------------------------

def _load_contacts() -> dict[str, Any]:
    if CONTACTS_FILE.exists():
        try:
            return json.loads(CONTACTS_FILE.read_text("utf-8"))
        except json.JSONDecodeError:
            pass
    return {"version": 1, "contacts": []}


def _save_contacts(data: dict[str, Any]) -> None:
    CONTACTS_FILE.write_text(
        json.dumps(data, ensure_ascii=False, indent=2), "utf-8"
    )


def cmd_contact_add(args: argparse.Namespace) -> None:
    data = _load_contacts()
    contacts = data.setdefault("contacts", [])
    if any(c.get("email", "").lower() == args.email.lower() for c in contacts):
        print(f"联系人已存在：{args.email}")
        return
    contacts.append({"name": args.name, "email": args.email, "phone": args.phone or ""})
    _save_contacts(data)
    print(f"已添加联系人：{args.name} <{args.email}>")


def cmd_contact_list(args: argparse.Namespace) -> None:
    data = _load_contacts()
    contacts = data.get("contacts", [])
    if not contacts:
        print("暂无联系人。用 `contact add <姓名> <邮箱>` 添加。")
        return
    print(f"# 常用联系人（共 {len(contacts)} 人）\n")
    for i, c in enumerate(contacts, 1):
        phone = f" / {c.get('phone')}" if c.get("phone") else ""
        print(f"{i}. {c.get('name')} <{c.get('email')}>{phone}")


def _resolve_contact(identifier: str) -> Optional[dict[str, Any]]:
    """按邮箱或姓名解析联系人。"""
    data = _load_contacts()
    ident = identifier.strip().lower()
    for c in data.get("contacts", []):
        if c.get("email", "").lower() == ident or c.get("name", "").lower() == ident:
            return c
    return None


# ---------------------------------------------------------------------------
# 邮件邀请（独立 SMTP，复用主项目 QQ 邮箱凭据）
# ---------------------------------------------------------------------------

def _read_main_smtp() -> tuple[str, str, str, int, bool]:
    import configparser
    cfg = configparser.ConfigParser()
    cfg.read(MAIN_CONFIG, encoding="utf-8")
    try:
        email = cfg.get("account", "email").strip()
        auth = cfg.get("account", "auth_code").strip()
        display = cfg.get("account", "display_name", fallback="").strip()
        host = cfg.get("smtp", "host", fallback="smtp.qq.com").strip()
        port = cfg.getint("smtp", "port", fallback=465)
        ssl_on = cfg.getboolean("smtp", "ssl", fallback=True)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"读取主项目 config.ini 失败：{exc}") from exc
    if not email or not auth:
        raise RuntimeError("主项目 config.ini 缺少 account.email / auth_code。")
    return email, auth, display, host, port, ssl_on


def _send_invite_mail(
    to_email: str,
    to_name: str,
    subject: str,
    body_text: str,
    body_html: str,
) -> None:
    email, auth, display, host, port, ssl_on = _read_main_smtp()
    from_name = display or email.split("@")[0]
    msg = MIMEMultipart("alternative")
    msg["Subject"] = Header(subject, "utf-8")
    msg["From"] = f"{from_name} <{email}>"
    msg["To"] = f"{to_name} <{to_email}>" if to_name else to_email
    msg.attach(MIMEText(body_text, "plain", "utf-8"))
    msg.attach(MIMEText(body_html, "html", "utf-8"))

    context = ssl.create_default_context()
    if ssl_on:
        with smtplib.SMTP_SSL(host, port, context=context, timeout=30) as server:
            server.login(email, auth)
            server.sendmail(email, [to_email], msg.as_string())
    else:
        with smtplib.SMTP(host, port, timeout=30) as server:
            server.starttls(context=context)
            server.login(email, auth)
            server.sendmail(email, [to_email], msg.as_string())


def cmd_invite_mail(args: argparse.Namespace) -> None:
    to_list = []
    for ident in args.to:
        c = _resolve_contact(ident)
        if c and c.get("email"):
            to_list.append((c.get("name", ""), c["email"]))
        elif "@" in ident:
            to_list.append(("", ident))
        else:
            print(f"未找到联系人：{ident}（跳过）")
    if not to_list:
        print("没有可发送的收件人。")
        return

    start, end = args.start, args.end
    meeting_link = args.link or ""
    subject = f"会议邀请：{args.subject}"
    link_line = f"\n腾讯会议入会链接：{meeting_link}" if meeting_link else ""
    body_text = (
        f"您好：\n\n"
        f"诚邀您参加「{args.subject}」。\n"
        f"时间：{start} ~ {end}\n"
        f"地点：腾讯会议（线上）{link_line}\n\n"
        f"请准时参加。\n"
    )
    body_html = (
        f"<p>您好：</p>"
        f"<p>诚邀您参加 <b>{args.subject}</b>。</p>"
        f"<p>时间：{start} ~ {end}<br>地点：腾讯会议（线上）"
        + (f"<br>入会链接：<a href='{meeting_link}'>{meeting_link}</a>" if meeting_link else "")
        + "</p><p>请准时参加。</p>"
    )
    for name, addr in to_list:
        try:
            _send_invite_mail(addr, name, subject, body_text, body_html)
            print(f"已发送邀请邮件 → {name} <{addr}>")
        except Exception as exc:  # noqa: BLE001
            print(f"发送失败 → {name} <{addr}>：{exc}")


# ---------------------------------------------------------------------------
# 创建会议（腾讯会议 MCP）
# ---------------------------------------------------------------------------

def _parse_dt(expr: str, ref: Optional[datetime] = None) -> datetime:
    """解析时间表达式：'YYYY-MM-DD HH:MM' / '明天 15:00' / '今天 15:00' / '15:00'。

    相对日期基于本机当前时间（ref）推算，用于建会时的自然语言时间输入。
    """
    expr = (expr or "").strip()
    ref = ref or datetime.now()
    if re.match(r"^\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}$", expr):
        return datetime.strptime(expr, "%Y-%m-%d %H:%M")
    m = re.match(r"^(今天|明天|后天|大后天)?\s*(\d{1,2}):(\d{2})$", expr)
    if m:
        day_word, hh, mm = m.groups()
        delta = {"今天": 0, "明天": 1, "后天": 2, "大后天": 3}.get(day_word, 0)
        d = ref.date() + timedelta(days=delta)
        return datetime(d.year, d.month, d.day, int(hh), int(mm))
    m = re.match(r"^(\d{1,2}):(\d{2})$", expr)
    if m:
        return datetime(ref.year, ref.month, ref.day, int(m.group(1)), int(m.group(2)))
    raise ValueError(f"无法解析时间：{expr!r}（支持 'YYYY-MM-DD HH:MM' / '明天 15:00' / '15:00'）")


def _iso(ts: str) -> str:
    """把时间表达式转成 ISO 8601（Asia/Shanghai）。"""
    dt = _parse_dt(ts)
    return dt.strftime("%Y-%m-%dT%H:%M:%S+08:00")


def _extract_meeting_fields(result: dict[str, Any]) -> dict[str, str]:
    """从建会返回里稳健提取会议号 / 入会链接 / 会议 ID。

    腾讯会议 MCP 的 tools/call 返回是 MCP 标准结构：
        {content: [{type:"text", text:"<外层JSON>"}]}
    外层 JSON 通常是 {"status_code":200, "body":"<业务JSON>"}，业务 JSON 的
    meeting_info_list[0] 才有 meeting_code / join_url / meeting_id。
    这里做多层 JSON 字符串解包 + 深搜，兼容各种嵌套层级。
    """

    def _to_dict(v: Any) -> Optional[dict[str, Any]]:
        if isinstance(v, dict):
            return v
        if isinstance(v, str):
            try:
                parsed = json.loads(v)
            except (json.JSONDecodeError, TypeError):
                return None
            if isinstance(parsed, dict):
                return parsed
        return None

    root = _to_dict(result) or (result if isinstance(result, dict) else {})
    nodes: list[dict[str, Any]] = []
    stack: list[Any] = [root]
    seen = 0
    while stack and seen < 200:
        node = stack.pop()
        if not isinstance(node, dict):
            continue
        seen += 1
        nodes.append(node)
        content = node.get("content")
        if isinstance(content, list):
            for item in content:
                if isinstance(item, dict):
                    text = item.get("text")
                    d = _to_dict(text)
                    if d is not None:
                        stack.append(d)
        for key in ("body", "data", "meeting", "meeting_info", "meeting_info_list", "result"):
            v = node.get(key)
            if isinstance(v, dict):
                stack.append(v)
            elif isinstance(v, list):
                for item in v:
                    if isinstance(item, dict):
                        stack.append(item)
                    else:
                        d = _to_dict(item)
                        if d is not None:
                            stack.append(d)
            else:
                d = _to_dict(v)
                if d is not None:
                    stack.append(d)

    fields = {"meeting_code": "", "join_url": "", "meeting_id": ""}
    for node in nodes:
        if not isinstance(node, dict):
            continue
        if not fields["meeting_code"]:
            for key in ("meeting_code", "code"):
                val = node.get(key)
                if val:
                    s = str(val)
                    # meeting_code 是无条件的权威字段；code 只接受纯数字兜底，避免误匹配
                    if key == "meeting_code" or (s.isdigit() and 6 <= len(s) <= 20):
                        fields["meeting_code"] = s
                        break
        if not fields["join_url"]:
            for key in ("join_url", "join_link", "url"):
                if node.get(key):
                    fields["join_url"] = str(node[key])
                    break
        if not fields["meeting_id"]:
            for key in ("meeting_id", "id"):
                if node.get(key):
                    fields["meeting_id"] = str(node[key])
                    break
    return fields


def cmd_schedule(args: argparse.Namespace) -> None:
    token = load_token_from_config(CONFIG_FILE)
    client = TencentMeetingMCP(token)
    # 解析受邀人 open_id：个人版暂不支持企业受邀人，先记录邮箱用于后续邮件邀请。
    invitees = []
    invite_names = []
    for ident in args.invite or []:
        c = _resolve_contact(ident)
        if c:
            invite_names.append(c.get("name", ident))
        else:
            invite_names.append(ident)
    try:
        result = client.schedule_meeting(
            subject=args.subject,
            start_time=_iso(args.start),
            end_time=_iso(args.end),
            invitees=invitees or None,
        )
    except TencentMeetingMCPError as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
            sys.exit(1)
        print(f"创建会议失败：{exc}")
        print("提示：请先 `python tencent_meeting.py status` 确认 Token 与 MCP 连通。")
        sys.exit(1)

    if getattr(args, "json", False):
        fields = _extract_meeting_fields(result)
        out = {
            "ok": True,
            "subject": args.subject,
            "start": args.start,
            "end": args.end,
            "meeting_code": fields["meeting_code"],
            "join_url": fields["join_url"],
            "meeting_id": fields["meeting_id"],
        }
        print(json.dumps(out, ensure_ascii=False))
        return

    print("会议已创建：")
    print(f"  主题：{args.subject}")
    print(f"  时间：{args.start} ~ {args.end}")
    _print_meeting_result(result)
    if invite_names:
        print(f"  待邮件邀请：{', '.join(invite_names)}")
        print("  （提示：可再执行 invite-mail 给参会人发会议链接）")


def _print_meeting_result(result: dict[str, Any]) -> None:
    """稳健展示建会结果：优先提取会议号/入会链接，其余回退原始 JSON。"""
    flat = result if isinstance(result, dict) else {}
    found: dict[str, str] = {}
    for scope in (flat, flat.get("data") or {}, flat.get("meeting") or {}):
        if not isinstance(scope, dict):
            continue
        for key, label in (("meeting_code", "会议号"), ("meeting_number", "会议号"),
                           ("code", "会议号"), ("join_url", "入会链接"),
                           ("join_link", "入会链接"), ("url", "入会链接")):
            if key in scope and label not in found and scope.get(key):
                found[label] = str(scope[key])
    if found:
        for label, val in found.items():
            print(f"  {label}：{val}")
    else:
        print(f"  原始返回：{json.dumps(result, ensure_ascii=False)}")


def cmd_now(args: argparse.Namespace) -> None:
    """获取腾讯会议 MCP 当前时间（供相对时间换算）。"""
    token = load_token_from_config(CONFIG_FILE)
    client = TencentMeetingMCP(token)
    try:
        res = client.convert_timestamp()
        print(json.dumps(res, ensure_ascii=False, indent=2))
    except TencentMeetingMCPError as exc:
        print(f"获取时间失败：{exc}")
        sys.exit(1)


def cmd_status(args: argparse.Namespace) -> None:
    token = load_token_from_config(CONFIG_FILE)
    print(f"Token：{'已配置' if token else '未配置'}")
    if not token:
        print("  获取方式：访问 https://meeting.tencent.com/ai-skill 登录个人账号复制 Token，")
        print("  设置环境变量 TENCENT_MEETING_TOKEN，或写入 tencent-meeting/config.ini。")
    contacts = _load_contacts().get("contacts", [])
    print(f"联系人：{len(contacts)} 人")
    try:
        email, _, _, host, port, ssl_on = _read_main_smtp()
        print(f"邮件凭据：{email} via {host}:{port} ({'SSL' if ssl_on else 'STARTTLS'})")
    except Exception as exc:  # noqa: BLE001
        print(f"邮件凭据：不可用（{exc}）")
    if token:
        client = TencentMeetingMCP(token)
        try:
            tools = client.list_tools()
            names = [t.get("name") for t in tools]
            print(f"MCP 连通：成功，可用工具 {len(tools)} 个")
            if "schedule_meeting" in names:
                print("  schedule_meeting：可用")
            else:
                print("  schedule_meeting：未在工具列表（端点/schema 可能需要校准）")
        except TencentMeetingMCPError as exc:
            print(f"MCP 连通：失败（{exc}）")


def cmd_init(args: argparse.Namespace) -> None:
    if not CONTACTS_FILE.exists():
        _save_contacts({"version": 1, "contacts": []})
        print(f"已创建 {CONTACTS_FILE}")
    else:
        print(f"{CONTACTS_FILE} 已存在，跳过")
    if not CONFIG_FILE.exists():
        CONFIG_FILE.write_text(
            "[tencent-meeting]\n"
            "# 腾讯会议个人账号 Token：https://meeting.tencent.com/ai-skill\n"
            "token =\n\n"
            "[mcp]\n"
            "# 腾讯会议 MCP 远程服务端点（默认，待实测校准）\n"
            "endpoint = https://mcp.meeting.tencent.com/mcp\n"
            "skill_version = 1.0.16\n",
            "utf-8",
        )
        print(f"已创建 {CONFIG_FILE}（请填写 token）")
    else:
        print(f"{CONFIG_FILE} 已存在，跳过")
    print("初始化完成。")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="TidyWorky 腾讯会议初始化工具（独立）")
    sub = p.add_subparsers(dest="cmd")

    sub.add_parser("init", help="初始化 contacts.json 与 config.ini")

    c = sub.add_parser("contact", help="联系人管理")
    csub = c.add_subparsers(dest="contact_cmd")
    ca = csub.add_parser("add", help="添加联系人")
    ca.add_argument("name")
    ca.add_argument("email")
    ca.add_argument("phone", nargs="?", default="")
    csub.add_parser("list", help="列出联系人")

    s = sub.add_parser("schedule", help="在腾讯会议创建会议")
    s.add_argument("subject")
    s.add_argument("start", help="开始时间：'YYYY-MM-DD HH:MM' / '明天 15:00' / '今天 15:00'")
    s.add_argument("end", help="结束时间：'YYYY-MM-DD HH:MM' / '明天 16:00' / '今天 16:00'")
    s.add_argument("--invite", nargs="*", default=[], help="参会人姓名或邮箱")
    s.add_argument("--json", action="store_true", help="以 JSON 输出（供服务端调用）")

    m = sub.add_parser("invite-mail", help="给参会人发邮件邀请")
    m.add_argument("subject")
    m.add_argument("start", help="开始时间：'YYYY-MM-DD HH:MM' / '明天 15:00' / '今天 15:00'")
    m.add_argument("end", help="结束时间：'YYYY-MM-DD HH:00' / '明天 16:00' / '今天 16:00'")
    m.add_argument("--to", nargs="+", required=True, help="收件人邮箱或联系人姓名")
    m.add_argument("--link", default="", help="腾讯会议入会链接")

    sub.add_parser("now", help="获取腾讯会议 MCP 当前时间（供相对时间换算）")
    sub.add_parser("status", help="检查 Token / 邮件凭据 / MCP 连通性")
    return p


def main() -> None:
    args = build_parser().parse_args()
    if args.cmd == "init":
        cmd_init(args)
    elif args.cmd == "contact":
        if args.contact_cmd == "add":
            cmd_contact_add(args)
        elif args.contact_cmd == "list":
            cmd_contact_list(args)
        else:
            build_parser().parse_args(["contact", "--help"])
    elif args.cmd == "schedule":
        cmd_schedule(args)
    elif args.cmd == "invite-mail":
        cmd_invite_mail(args)
    elif args.cmd == "now":
        cmd_now(args)
    elif args.cmd == "status":
        cmd_status(args)
    else:
        build_parser().print_help()


if __name__ == "__main__":
    main()
