#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TidyWorky 邮箱 C 阶段 · 邮件本地归档（.eml + 索引，独立模块）。

不依赖 engine / dsh-plugin，用标准库 imaplib/email。只读复用主项目 config.ini
的 IMAP 凭据，归档产物写进 mail-c 自己的 archive/ 目录，不碰现有包。

- 每封邮件导出为 .eml（保留 RFC822 原文）
- index.json 记录 subject / from / date / folder / uid / eml 路径
- archive_state.json 记录已归档 (folder, uid)，支持增量
"""

from __future__ import annotations

import configparser
import email
import email.utils
import imaplib
import json
import re
import ssl
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
ARCHIVE_DIR = HERE / "archive"
INDEX_FILE = ARCHIVE_DIR / "index.json"
STATE_FILE = ARCHIVE_DIR / "archive_state.json"
MAIN_CONFIG = HERE.parent / "config.ini"


def _read_imap_cfg() -> tuple[str, str, str, int, bool]:
    cfg = configparser.ConfigParser()
    cfg.read(MAIN_CONFIG, encoding="utf-8")
    try:
        user = cfg.get("account", "email").strip()
        auth = cfg.get("account", "auth_code").strip()
        host = cfg.get("imap", "host", fallback="imap.qq.com").strip()
        port = cfg.getint("imap", "port", fallback=993)
        ssl_on = cfg.getboolean("imap", "ssl", fallback=True)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"读取主项目 config.ini 失败：{exc}") from exc
    if not user or not auth:
        raise RuntimeError("主项目 config.ini 缺少 account.email / auth_code。")
    return user, auth, host, port, ssl_on


def _load_json(path: Path, default: Any) -> Any:
    if path.exists():
        try:
            return json.loads(path.read_text("utf-8"))
        except json.JSONDecodeError:
            pass
    return default


def _save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")


def _sanitize(subject: str, uid: str) -> str:
    safe = re.sub(r"[\\/:*?\"<>|\s]+", "_", (subject or "").strip())
    safe = safe[:60] or "无主题"
    return f"{uid}_{safe}.eml"


def _connect() -> imaplib.IMAP4_SSL:
    user, auth, host, port, ssl_on = _read_imap_cfg()
    ctx = ssl.create_default_context()
    if ssl_on:
        imap = imaplib.IMAP4_SSL(host, port, ssl_context=ctx)
    else:
        imap = imaplib.IMAP4(host, port)
        imap.starttls(ctx)
    imap.login(user, auth)
    return imap


def archive(folder: str = "INBOX", days: Optional[int] = None,
            limit: int = 200, dry_run: bool = False) -> dict[str, Any]:
    """归档邮件到 .eml + 更新索引。返回统计。"""
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    index = _load_json(INDEX_FILE, [])
    state = _load_json(STATE_FILE, {"archived": {}})
    archived = state.setdefault("archived", {}).setdefault(folder, [])

    imap = _connect()
    try:
        typ, _ = imap.select(folder)
        if typ != "OK":
            raise RuntimeError(f"无法打开文件夹 {folder}")

        criteria = ["ALL"]
        if days is not None:
            since = (datetime.now() - timedelta(days=days)).strftime("%d-%b-%Y")
            criteria = [f"SINCE", since]
        typ, data = imap.uid("search", None, *criteria)
        if typ != "OK":
            raise RuntimeError("搜索邮件失败")
        uids = [u for u in data[0].split() if u.decode("ascii", "ignore")][:limit]

        added = 0
        skipped = 0
        for uid_b in uids:
            uid = uid_b.decode("ascii", "ignore")
            if uid in archived:
                skipped += 1
                continue
            typ, msg_data = imap.uid("fetch", uid_b, "(RFC822)")
            if typ != "OK" or not msg_data or msg_data[0] is None:
                skipped += 1
                continue
            raw = msg_data[0][1]
            msg = email.message_from_bytes(raw)
            subject = email.header.decode_header(msg.get("Subject", "") or "")[0]
            if isinstance(subject, bytes):
                subject = subject.decode("utf-8", "replace")
            elif isinstance(subject, str):
                pass
            else:
                subject = str(subject)
            fname = _sanitize(subject or "", uid)
            fpath = ARCHIVE_DIR / fname
            if not dry_run:
                fpath.write_bytes(raw)
                record = {
                    "uid": uid,
                    "folder": folder,
                    "subject": subject,
                    "from": msg.get("From", ""),
                    "date": msg.get("Date", ""),
                    "eml": fname,
                    "archived_at": datetime.now().isoformat(timespec="seconds"),
                }
                index.append(record)
                archived.append(uid)
            added += 1

        if not dry_run:
            _save_json(INDEX_FILE, index)
            _save_json(STATE_FILE, state)
        return {"folder": folder, "total": len(uids), "added": added,
                "skipped": skipped, "index_total": len(index), "dry_run": dry_run}
    finally:
        try:
            imap.logout()
        except Exception:  # noqa: BLE001
            pass


def search_index(query: str = "") -> list[dict[str, Any]]:
    """在归档索引里按主题/发件人关键词检索。"""
    index = _load_json(INDEX_FILE, [])
    q = (query or "").lower()
    if not q:
        return index
    out = []
    for r in index:
        hay = f"{r.get('subject', '')} {r.get('from', '')}".lower()
        if q in hay:
            out.append(r)
    return out


def export_mbox(folder: str = "INBOX", days: Optional[int] = None,
                limit: int = 500, output: Optional[str] = None) -> dict[str, Any]:
    """把邮件合并导出为单个 mbox 文件（Thunderbird/mutt 等可导入）。"""
    if output is None:
        safe_folder = re.sub(r"[\\/:*?\"<>|\s]+", "_", folder)
        output = str(HERE / f"archive_{safe_folder}.mbox")
    imap = _connect()
    try:
        typ, _ = imap.select(folder)
        if typ != "OK":
            raise RuntimeError(f"无法打开文件夹 {folder}")
        criteria = ["ALL"]
        if days is not None:
            since = (datetime.now() - timedelta(days=days)).strftime("%d-%b-%Y")
            criteria = [f"SINCE", since]
        typ, data = imap.uid("search", None, *criteria)
        if typ != "OK":
            raise RuntimeError("搜索邮件失败")
        uids = [u for u in data[0].split() if u.decode("ascii", "ignore")][:limit]

        count = 0
        with open(output, "wb") as f:
            for uid_b in uids:
                typ, msg_data = imap.uid("fetch", uid_b, "(RFC822)")
                if typ != "OK" or not msg_data or msg_data[0] is None:
                    continue
                raw = msg_data[0][1]
                msg = email.message_from_bytes(raw)
                sender = msg.get("From", "unknown@localhost")
                date_str = msg.get("Date", "")
                f.write(b"From " + sender.encode("utf-8", "replace")
                        + b" " + date_str.encode("utf-8", "replace") + b"\n")
                f.write(raw)
                if not raw.endswith(b"\n"):
                    f.write(b"\n")
                f.write(b"\n")
                count += 1
        return {"folder": folder, "count": count, "output": output}
    finally:
        try:
            imap.logout()
        except Exception:  # noqa: BLE001
            pass


def learn_contacts(folder: str = "INBOX", days: Optional[int] = 30,
                   limit: int = 300, min_count: int = 2) -> list[dict[str, Any]]:
    """统计近 N 天发件人往来频率，返回「建议重要联系人」列表（只读，不自动写入）。

    按往来频次粗排：count>=5 建议 high、>=3 建议 medium、其余 low。
    后续可叠加「回复及时性 / 是否我主动发出」等信号做更准的权重。
    """
    from collections import Counter

    user, _, _, _, _ = _read_imap_cfg()
    self_email = user.lower()
    imap = _connect()
    try:
        typ, _ = imap.select(folder)
        if typ != "OK":
            raise RuntimeError(f"无法打开文件夹 {folder}")
        criteria = ["ALL"]
        if days is not None:
            since = (datetime.now() - timedelta(days=days)).strftime("%d-%b-%Y")
            criteria = ["SINCE", since]
        typ, data = imap.uid("search", None, *criteria)
        if typ != "OK":
            raise RuntimeError("搜索邮件失败")
        uids = [u for u in data[0].split() if u.decode("ascii", "ignore")][:limit]

        counter = Counter()
        names: dict[str, str] = {}
        for uid_b in uids:
            typ, hdr = imap.uid("fetch", uid_b, "(BODY[HEADER.FIELDS (FROM)])")
            if typ != "OK" or not hdr or hdr[0] is None:
                continue
            raw = hdr[0][1] if isinstance(hdr[0], tuple) else b""
            msg = email.message_from_bytes(raw)
            name, addr = email.utils.parseaddr(msg.get("From", ""))
            addr = (addr or "").lower()
            if not addr or addr == self_email:
                continue
            counter[addr] += 1
            if name and addr not in names:
                names[addr] = name

        out = []
        for addr, cnt in counter.most_common():
            if cnt < min_count:
                continue
            level = "high" if cnt >= 5 else ("medium" if cnt >= 3 else "low")
            out.append({"email": addr, "name": names.get(addr, ""),
                        "count": cnt, "suggested_level": level})
        return out
    finally:
        try:
            imap.logout()
        except Exception:  # noqa: BLE001
            pass


if __name__ == "__main__":
    import sys
    if len(sys.argv) >= 2 and sys.argv[1] == "archive":
        folder = sys.argv[2] if len(sys.argv) > 2 else "INBOX"
        days = int(sys.argv[3]) if len(sys.argv) > 3 else None
        print(archive(folder=folder, days=days))
    elif len(sys.argv) >= 2 and sys.argv[1] == "search":
        q = sys.argv[2] if len(sys.argv) > 2 else ""
        for r in search_index(q):
            print(f"{r.get('date', '')[:16]}  {r.get('subject', '')}  ({r.get('from', '')})")
    else:
        print("用法：python archive.py archive [folder] [days] | search [keyword]")
