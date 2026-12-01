#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TidyWork 邮箱本地归档（真归档，任务 69）。

设计要点（与旧版“只读本地副本 + SHA 去重”的区别）：
  * 不做业务去重：不按 UID / SHA 跳过，不共享物理 blob；每一次归档都生成独立
    本地实例（独立 .eml、独立附件目录、独立主键与空间关联），文件名带实例后缀避免覆盖。
  * 预览只读：只扫描并给出「已有空间 / 将新建空间」结论，不提前创建空间；空间调整后
    旧确认失效，必须重新预览，执行只使用最终确认的空间。
  * 两阶段提交：先把 .eml 原文、SQLite 索引、空间关联、全部附件落盘并逐项校验完整，
    本地全部成功后才按 账号 / 文件夹 / UIDVALIDITY / UID 复核身份并永久删除服务器邮件，
    删除后复查不存在；任何一步本地失败都不删除服务器邮件。本地库不随服务器清理。
  * 开发测试只允许接模拟 IMAP；真实永久删除必须另行确认，本轮不执行。

所有时间均使用本地时区；所有输出字段均为可 JSON 序列化值。
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Iterable, Optional

import qqmail_common as common
import qqmail_mime as mime
from qqmail_core import QQMailClient

SCHEMA_VERSION = 2
PREVIEW_TTL_SECONDS = 30 * 60
DEFAULT_LIMIT = 500
DEFAULT_DAYS = 30
PREVIEW_BATCH_LIMIT = 100


def exclusion_key(account: str, folder: str, uid_validity: str, uid: str, message_id: str) -> str:
    """批次内稳定身份键：账号/文件夹/UIDVALIDITY/UID/Message-ID 五元组哈希，供排除与快照比对。"""
    parts = [str(account or ""), str(folder or ""), str(uid_validity or ""),
             str(uid or ""), str(message_id or "")]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:16]


def preview_meta(item: dict[str, Any], account: str) -> dict[str, Any]:
    """只读预览元数据投影：不含正文、不含附件内容。"""
    folder = item.get("folder") or item.get("folder_name") or ""
    uid_validity = str(item.get("uid_validity") or "0")
    uid = str(item.get("uid") or "")
    message_id = str(item.get("message_id") or "")
    return {
        "exclusion_key": exclusion_key(account, folder, uid_validity, uid, message_id),
        "account": account,
        "folder": folder,
        "folder_name": folder,
        "uid": uid,
        "uid_validity": uid_validity,
        "message_id": message_id,
        "subject": item.get("subject") or "（无主题）",
        "from": item.get("from") or {},
        "date": item.get("date_time_received") or item.get("date_time_sent") or "",
        "date_received": item.get("date_time_received") or item.get("date_time_sent") or "",
        "has_attachments": bool(item.get("has_attachments")),
        "attachment_count": len(item.get("attachments") or []),
        "is_read": bool(item.get("is_read")),
        "is_flagged": bool(item.get("is_flagged")),
    }


def now_iso() -> str:
    return common.local_iso(common.local_now())


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def safe_component(value: str, fallback: str = "未命名", max_length: int = 64) -> str:
    """空间/主题/附件名进入路径前清洗；分隔符替换为全角字符，阻止路径穿越。"""
    text = " ".join((value or "").split()).strip()
    text = re.sub(r"[\\/:*?\"<>|\x00-\x1f]", "／", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if text in ("", ".", ".."):
        text = fallback
    return text[:max_length].rstrip(" .") or fallback


def optional_bool(value: Any) -> Optional[bool]:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "on", "y", "是")


def _date_or_none(value: Any) -> Optional[datetime]:
    return common.parse_date_boundary(str(value or ""))


def _date_end_or_none(value: Any) -> Optional[datetime]:
    return common.parse_date_boundary(str(value or ""), end_of_day=True)


def _iso_or_empty(value: Optional[datetime]) -> str:
    return common.local_iso(value) if value else ""


def normalize_space_name(value: str) -> str:
    text = " ".join((value or "").split()).strip(" ，,。；;")
    text = re.sub(r"\s*[·•]\s*", "·", text)
    return text[:100]


_FORBIDDEN_SPACE_CHARS = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def validate_final_space(value: str) -> str:
    """执行阶段最终去向空间：必填、按现有规则归一；空/非法/超限明确失败。

    仅做名称校验，不触发任何邮箱查询或重新预览。
    """
    clean = normalize_space_name(value)
    if not clean:
        raise common.QQMailError("缺少最终归档空间；请确认归入的已有或新建空间。")
    if clean in (".", ".."):
        raise common.QQMailError("归档空间名称非法。")
    if _FORBIDDEN_SPACE_CHARS.search(clean):
        raise common.QQMailError("归档空间名称包含非法字符（\\ / : * ? \" < > | 或控制符）。")
    if len(clean) > 100:
        raise common.QQMailError("归档空间名称超过 100 字上限。")
    return clean


def plan_from_text(text: str) -> dict[str, Any]:
    """把常见中文归档诉求转为确定性查询，不用模型猜项目归属。

    项目名只有在用户明确说“项目”时才形成建议；只按日期时进入年度空间。
    无法确定空间时返回 needs_space，让 DSH 追问，而不是硬分类。
    """
    raw = (text or "").strip()
    query: dict[str, Any] = {
        "source": ["inbox", "sentitems"],
        "days": 0,
        "after": "",
        "before": "",
        "sender": "",
        "recipient": "",
        "domain": "",
        "subject_kw": "",
        "body_kw": "",
        "keyword": "",
        "has_attachment": None,
        "att_ext": "",
        "importance": "",
        "unread": None,
        "flagged": None,
        "limit": DEFAULT_LIMIT,
        "extract_attachments": False,
    }
    if "收件箱" in raw and not any(x in raw for x in ("发件箱", "已发送", "全部邮箱", "所有邮件")):
        query["source"] = ["inbox"]
    elif any(x in raw for x in ("发件箱", "已发送")) and "收件箱" not in raw:
        query["source"] = ["sentitems"]
    elif any(x in raw for x in ("全部邮箱", "所有文件夹", "所有邮箱")):
        query["source"] = ["all"]

    dates = re.findall(r"(?<!\d)(20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})(?!\d)", raw)
    if len(dates) >= 2:
        query["after"] = dates[0].replace("/", "-").replace(".", "-")
        query["before"] = dates[1].replace("/", "-").replace(".", "-")
    else:
        month_match = re.search(r"(20\d{2})\s*年\s*(\d{1,2})\s*月", raw)
        year_match = re.search(r"(?<!\d)(20\d{2})\s*年", raw)
        days_match = re.search(r"(?:近|最近|过去)\s*(\d{1,4})\s*天", raw)
        if month_match:
            year, month = int(month_match.group(1)), int(month_match.group(2))
            start = datetime(year, month, 1, tzinfo=common.effective_local_tz())
            end = datetime(year + (month == 12), 1 if month == 12 else month + 1, 1,
                           tzinfo=common.effective_local_tz()) - timedelta(microseconds=1)
            query["after"], query["before"] = _iso_or_empty(start), _iso_or_empty(end)
        elif year_match:
            year = int(year_match.group(1))
            query["after"] = f"{year:04d}-01-01"
            query["before"] = f"{year:04d}-12-31"
        elif days_match:
            query["days"] = max(1, min(3650, int(days_match.group(1))))
        elif len(dates) == 1:
            query["after"] = query["before"] = dates[0].replace("/", "-").replace(".", "-")

    for pattern, field in (
        (r"主题(?:里|中)?(?:包含|含有|有)\s*[“\"']?([^”\"'，,。；;]+)", "subject_kw"),
        (r"正文(?:里|中)?(?:包含|含有|有)\s*[“\"']?([^”\"'，,。；;]+)", "body_kw"),
        (r"发件人(?:为|是|包含)?\s*[“\"']?([^”\"'，,。；;]+)", "sender"),
        (r"收件人(?:为|是|包含)?\s*[“\"']?([^”\"'，,。；;]+)", "recipient"),
        (r"(?:域名|邮箱域名)(?:为|是|包含)?\s*[“\"']?([^”\"'，,。；;]+)", "domain"),
    ):
        match = re.search(pattern, raw)
        if match:
            query[field] = match.group(1).strip()
    related = re.search(r"与\s*[“\"']([^”\"']+)[”\"']\s*有关", raw)
    if related and not query["subject_kw"] and not query["body_kw"]:
        query["keyword"] = related.group(1).strip()
    if "有附件" in raw or "含附件" in raw or "带附件" in raw:
        query["has_attachment"] = True
    if "无附件" in raw:
        query["has_attachment"] = False
    if "未读" in raw:
        query["unread"] = True
    if "已读" in raw and "未读" not in raw:
        query["unread"] = False
    if "星标" in raw or "旗标" in raw:
        query["flagged"] = True
    importance_match = re.search(r"(高|普通|低)重要(?:级|度)?", raw)
    if importance_match:
        query["importance"] = {"高": "High", "普通": "Normal", "低": "Low"}[importance_match.group(1)]

    space = ""
    space_match = re.search(r"(?:归档到|归入|放到|存到)\s*[「“\"']?([^」”\"'，,。；;]+)", raw)
    if space_match:
        space = normalize_space_name(space_match.group(1))
    suggested_space = ""
    project = re.search(r"[“\"']([^”\"']+)[”\"']\s*项目", raw)
    if project:
        suggested_space = "项目·" + normalize_space_name(project.group(1))

    has_non_date_filter = any((
        query["sender"], query["recipient"], query["domain"], query["subject_kw"],
        query["body_kw"], query["keyword"], query["has_attachment"] is not None,
        query["importance"], query["unread"] is not None, query["flagged"] is not None,
    ))
    if not space and not has_non_date_filter and not suggested_space:
        year = common.local_now().year
        if query["after"]:
            parsed = _date_or_none(query["after"])
            if parsed:
                year = parsed.year
        space = f"年度·{year}"
    needs_space = not bool(space)
    return {
        "query": query,
        "space": space,
        "suggested_space": suggested_space,
        "needs_space": needs_space,
        "reason": "只按日期归档，使用年度空间，不推断项目。" if space.startswith("年度·") else (
            "还缺归档空间；可按项目、客户、事务、个人等明确指定。" if needs_space else "使用用户明确指定的空间。"
        ),
    }


def normalize_query(data: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    source_in = (data or {}).get("source", ["inbox", "sentitems"])
    if isinstance(source_in, str):
        source_in = [x for x in re.split(r"[,，+]", source_in) if x.strip()]
    sources = []
    for source in source_in or ["inbox", "sentitems"]:
        value = str(source).strip()
        key = common.normalize_logical_folder(value.lower())
        if value in ("发件箱", "已发送", "已发送邮件"):
            key = "sentitems"
        elif value == "收件箱":
            key = "inbox"
        elif value.lower() in ("both", "all"):
            key = value.lower()
        if key == "both":
            for item in ("inbox", "sentitems"):
                if item not in sources:
                    sources.append(item)
        elif key and key not in sources:
            sources.append(key)
    if not sources:
        sources = ["inbox", "sentitems"]

    days = int((data or {}).get("days") or 0)
    after = str((data or {}).get("after") or "").strip()
    before = str((data or {}).get("before") or "").strip()
    if days > 0 and not after and not before:
        days = min(days, 3650)
        before_dt = common.local_now()
        after_dt = before_dt - timedelta(days=days)
        after, before = _iso_or_empty(after_dt), _iso_or_empty(before_dt)
    if not after and not before and days == 0:
        days = DEFAULT_DAYS
        before_dt = common.local_now()
        after = _iso_or_empty(before_dt - timedelta(days=DEFAULT_DAYS))
        before = _iso_or_empty(before_dt)
    if after and not _date_or_none(after):
        raise common.QQMailError("归档起始日期格式不正确，请使用 YYYY-MM-DD。")
    if before and not _date_end_or_none(before):
        raise common.QQMailError("归档结束日期格式不正确，请使用 YYYY-MM-DD。")
    limit = max(1, min(5000, int((data or {}).get("limit") or DEFAULT_LIMIT)))
    space_mode = str((data or {}).get("space_mode") or "").strip().lower()
    if space_mode not in ("new", "existing"):
        space_mode = ""
    return {
        "source": sources,
        "days": days,
        "after": after,
        "before": before,
        "sender": str((data or {}).get("sender") or "").strip(),
        "recipient": str((data or {}).get("recipient") or "").strip(),
        "domain": str((data or {}).get("domain") or "").strip().lower().lstrip("@"),
        "subject_kw": str((data or {}).get("subject_kw") or "").strip(),
        "body_kw": str((data or {}).get("body_kw") or "").strip(),
        "keyword": str((data or {}).get("keyword") or "").strip(),
        "keyword_aliases": str((data or {}).get("keyword_aliases") or "").strip(),
        "has_attachment": optional_bool((data or {}).get("has_attachment")),
        "att_ext": str((data or {}).get("att_ext") or "").strip().lower().lstrip("."),
        "importance": str((data or {}).get("importance") or "").strip(),
        "unread": optional_bool((data or {}).get("unread")),
        "flagged": optional_bool((data or {}).get("flagged")),
        "limit": limit,
        "extract_attachments": bool((data or {}).get("extract_attachments", False)),
        "raw_text": str((data or {}).get("raw_text") or "").strip(),
        "space_mode": space_mode,
    }


_ITEMS_COLUMNS = [
    "id", "account", "folder", "folder_name", "uid", "uid_validity", "message_id",
    "conversation_id", "in_reply_to", "ref_list", "subject", "from_name", "from_email",
    "to_json", "cc_json", "date_sent", "date_received", "importance", "is_read", "is_flagged",
    "has_attachments", "attachment_count", "attachment_json", "body_text", "body_html",
    "sha256", "size", "eml_path", "created_at", "updated_at",
]

_ITEMS_SCHEMA = """
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, folder TEXT NOT NULL, folder_name TEXT NOT NULL,
  uid TEXT NOT NULL, uid_validity TEXT NOT NULL, message_id TEXT NOT NULL DEFAULT '',
  conversation_id TEXT NOT NULL DEFAULT '', in_reply_to TEXT NOT NULL DEFAULT '',
  ref_list TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '',
  to_json TEXT NOT NULL DEFAULT '[]', cc_json TEXT NOT NULL DEFAULT '[]',
  date_sent TEXT NOT NULL DEFAULT '', date_received TEXT NOT NULL DEFAULT '',
  importance TEXT NOT NULL DEFAULT 'Normal', is_read INTEGER NOT NULL DEFAULT 0,
  is_flagged INTEGER NOT NULL DEFAULT 0, has_attachments INTEGER NOT NULL DEFAULT 0,
  attachment_count INTEGER NOT NULL DEFAULT 0, attachment_json TEXT NOT NULL DEFAULT '[]',
  body_text TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL, size INTEGER NOT NULL, eml_path TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
"""


class ArchiveStore:
    """SQLite 与本地 .eml / 附件的唯一写入入口。"""

    def __init__(self, root: Path | str):
        self.root = Path(root).expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        for name in ("mail", "attachments", "exports"):
            (self.root / name).mkdir(parents=True, exist_ok=True)
        self.db_path = self.root / "archive.db"
        self._write_lock = threading.RLock()
        self._init_db()

    @contextlib.contextmanager
    def connect(self):
        conn = sqlite3.connect(str(self.db_path), timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=30000")
        try:
            yield conn
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._write_lock, self.connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript("""
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, kind TEXT NOT NULL DEFAULT 'custom',
  parent_id TEXT, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS blobs (
  sha256 TEXT PRIMARY KEY, path TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL
);
""" + _ITEMS_SCHEMA + """
CREATE TABLE IF NOT EXISTS item_spaces (
  item_id TEXT NOT NULL, space_id TEXT NOT NULL, eml_path TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY(item_id, space_id),
  FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_item_spaces_space ON item_spaces(space_id);
CREATE TABLE IF NOT EXISTS previews (
  token TEXT PRIMARY KEY, query_json TEXT NOT NULL, space_name TEXT NOT NULL,
  stats_json TEXT NOT NULL, batch_json TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT NOT NULL, used_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, preview_token TEXT UNIQUE NOT NULL, query_json TEXT NOT NULL,
  space_name TEXT NOT NULL, status TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0,
  current INTEGER NOT NULL DEFAULT 0, new_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0,
  failed_json TEXT NOT NULL DEFAULT '[]', report_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, started_at TEXT NOT NULL DEFAULT '',
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  subject, body_text, from_name, from_email, content='items', content_rowid='rowid',
  tokenize='unicode61'
);
CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid,subject,body_text,from_name,from_email)
  VALUES (new.rowid,new.subject,new.body_text,new.from_name,new.from_email);
END;
CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts,rowid,subject,body_text,from_name,from_email)
  VALUES ('delete',old.rowid,old.subject,old.body_text,old.from_name,old.from_email);
END;
CREATE TRIGGER IF NOT EXISTS items_au AFTER UPDATE ON items BEGIN
  INSERT INTO items_fts(items_fts,rowid,subject,body_text,from_name,from_email)
  VALUES ('delete',old.rowid,old.subject,old.body_text,old.from_name,old.from_email);
  INSERT INTO items_fts(rowid,subject,body_text,from_name,from_email)
  VALUES (new.rowid,new.subject,new.body_text,new.from_name,new.from_email);
END;
""")
            self._migrate_legacy_items(conn)
            self._repair_item_spaces_fk(conn)
            self._ensure_preview_columns(conn)
            # 只读命令也会初始化 Store；同版本重复打开不得用 REPLACE 重写同一行。
            # 新版本仍允许条件更新 schema_version，既保留升级能力，也避免 GET 引发同值写入。
            version = str(SCHEMA_VERSION)
            conn.execute("INSERT OR IGNORE INTO meta(key,value) VALUES('schema_version',?)", (version,))
            conn.execute("UPDATE meta SET value=? WHERE key='schema_version' AND value<>?", (version, version))
            conn.commit()

    def _migrate_legacy_items(self, conn: sqlite3.Connection) -> None:
        """旧版 items 带身份 UNIQUE 约束与 blobs 外键；重建为独立实例 schema，保留历史行与空间关联。"""
        row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='items'").fetchone()
        sql = (row["sql"] or "").upper() if row and row["sql"] else ""
        if "UNIQUE(ACCOUNT" not in sql and "REFERENCES BLOBS" not in sql:
            return
        old_cols = [r[1] for r in conn.execute("PRAGMA table_info(items)")]
        common_cols = [c for c in old_cols if c in _ITEMS_COLUMNS]
        # 先取出旧的 item→空间关联（旧 item_id 在新表中保持不变），重建表后原样回写，避免逐空间检索归零。
        old_assocs = conn.execute(
            "SELECT item_id, space_id, eml_path, created_at FROM item_spaces"
        ).fetchall()
        conn.execute("ALTER TABLE items RENAME TO items_old")
        conn.executescript(_ITEMS_SCHEMA)
        if common_cols:
            conn.execute(
                f"INSERT INTO items ({','.join(common_cols)}) SELECT {','.join(common_cols)} FROM items_old"
            )
        for assoc in old_assocs:
            conn.execute(
                "INSERT OR IGNORE INTO item_spaces(item_id, space_id, eml_path, created_at) VALUES(?,?,?,?)",
                tuple(assoc),
            )
        conn.execute("DROP TABLE items_old")

    def _repair_item_spaces_fk(self, conn: sqlite3.Connection) -> None:
        """遗留库的 item_spaces 外键可能仍指向已删除的 items_old；重建为引用 items，保留关联行。"""
        fks = conn.execute("PRAGMA foreign_key_list(item_spaces)").fetchall()
        stale = any((row[2] or "") == "items_old" for row in fks)
        if not stale:
            return
        conn.execute("""CREATE TABLE IF NOT EXISTS item_spaces_fix (
          item_id TEXT NOT NULL, space_id TEXT NOT NULL, eml_path TEXT NOT NULL,
          created_at TEXT NOT NULL, PRIMARY KEY(item_id, space_id),
          FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE,
          FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE)""")
        conn.execute(
            "INSERT OR IGNORE INTO item_spaces_fix(item_id, space_id, eml_path, created_at) "
            "SELECT item_id, space_id, eml_path, created_at FROM item_spaces"
        )
        conn.execute("DROP TABLE item_spaces")
        conn.execute("ALTER TABLE item_spaces_fix RENAME TO item_spaces")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_item_spaces_space ON item_spaces(space_id)")

    def _ensure_preview_columns(self, conn: sqlite3.Connection) -> None:
        """旧库 previews 表缺少批次快照/作废列时补齐，不删历史预览行。"""
        cols = {r[1] for r in conn.execute("PRAGMA table_info(previews)")}
        if "batch_json" not in cols:
            conn.execute("ALTER TABLE previews ADD COLUMN batch_json TEXT NOT NULL DEFAULT '[]'")
        if "invalidated_at" not in cols:
            conn.execute("ALTER TABLE previews ADD COLUMN invalidated_at TEXT NOT NULL DEFAULT ''")

    @staticmethod
    def space_id(name: str) -> str:
        return hashlib.sha256(normalize_space_name(name).encode("utf-8")).hexdigest()[:20]

    def ensure_space(self, name: str, kind: str = "custom", description: str = "") -> str:
        clean = normalize_space_name(name)
        if not clean:
            raise common.QQMailError("归档空间不能为空。")
        sid = self.space_id(clean)
        with self._write_lock, self.connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO spaces(id,name,kind,description,created_at) VALUES(?,?,?,?,?)",
                (sid, clean, kind, description, now_iso()),
            )
            conn.commit()
        return sid

    def existing_space_names(self) -> list[str]:
        with self.connect() as conn:
            return [r["name"] for r in conn.execute("SELECT name FROM spaces ORDER BY name")]

    def create_preview(self, query: dict[str, Any], space: str, stats: dict[str, Any],
                       snapshot: Optional[list[dict[str, Any]]] = None) -> str:
        token = secrets.token_urlsafe(18)
        created = common.local_now()
        expires = created + timedelta(seconds=PREVIEW_TTL_SECONDS)
        with self._write_lock, self.connect() as conn:
            conn.execute("DELETE FROM previews WHERE expires_at < ?", (_iso_or_empty(created),))
            conn.execute(
                """INSERT INTO previews(token,query_json,space_name,stats_json,batch_json,expires_at,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (token, canonical_json(query), normalize_space_name(space), canonical_json(stats),
                 canonical_json(snapshot or []), _iso_or_empty(expires), _iso_or_empty(created)),
            )
            conn.commit()
        return token

    def consume_preview(self, token: str) -> dict[str, Any]:
        raw = (token or "").strip()
        if not raw:
            raise common.QQMailError("缺少预览令牌；请先执行归档预览。")
        with self._write_lock, self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM previews WHERE token=?", (raw,)).fetchone()
            if not row:
                raise common.QQMailError("预览令牌不存在；请重新预览。")
            if row["invalidated_at"]:
                raise common.QQMailError("该预览已被重置或作废；如需归档请重新预览。")
            if row["used_at"]:
                raise common.QQMailError("该预览已执行；如需再次归档请重新预览。")
            expires = _date_or_none(row["expires_at"])
            if expires and expires < common.local_now():
                raise common.QQMailError("预览已过期；请重新预览后再确认。")
            used_at = now_iso()
            conn.execute("UPDATE previews SET used_at=? WHERE token=?", (used_at, raw))
            conn.commit()
            batch = []
            try:
                batch = json.loads(row["batch_json"] or "[]")
            except (TypeError, ValueError):
                batch = []
            return {
                "token": raw,
                "query": json.loads(row["query_json"]),
                "space": row["space_name"],
                "stats": json.loads(row["stats_json"]),
                "batch": batch,
                "confirmed_at": used_at,
            }

    def invalidate_preview(self, token: str) -> bool:
        """显式作废未执行的预览令牌；已执行/已作废/不存在的令牌不重复处理。"""
        raw = (token or "").strip()
        if not raw:
            return False
        with self._write_lock, self.connect() as conn:
            row = conn.execute(
                "SELECT used_at, invalidated_at FROM previews WHERE token=?", (raw,)
            ).fetchone()
            if not row or row["used_at"] or row["invalidated_at"]:
                return False
            conn.execute("UPDATE previews SET invalidated_at=? WHERE token=?",
                         (now_iso(), raw))
            conn.commit()
        return True

    def start_job(self, preview: dict[str, Any], space: str = "") -> str:
        job_id = "job_" + secrets.token_hex(8)
        job_space = space or preview["space"]
        with self._write_lock, self.connect() as conn:
            conn.execute(
                """INSERT INTO jobs(id,preview_token,query_json,space_name,status,total,created_at,started_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (job_id, preview["token"], canonical_json(preview["query"]), job_space,
                 "running", int(preview["stats"].get("matched", 0)), now_iso(), now_iso()),
            )
            conn.commit()
        return job_id

    def update_job(self, job_id: str, **fields: Any) -> None:
        allowed = {"status", "total", "current", "new_count", "skipped_count", "failed_count",
                   "failed_json", "report_json", "error", "finished_at"}
        values = {key: value for key, value in fields.items() if key in allowed}
        if not values:
            return
        for key in ("failed_json", "report_json"):
            if key in values and not isinstance(values[key], str):
                values[key] = canonical_json(values[key])
        with self._write_lock, self.connect() as conn:
            conn.execute(f"UPDATE jobs SET {','.join(k + '=?' for k in values)} WHERE id=?",
                         (*values.values(), job_id))
            conn.commit()

    @staticmethod
    def _job_dict(row: sqlite3.Row) -> dict[str, Any]:
        result = dict(row)
        result["failed"] = json.loads(result.pop("failed_json") or "[]")
        result["report"] = json.loads(result.pop("report_json") or "{}")
        result["query"] = json.loads(result.pop("query_json") or "{}")
        return result

    def get_job(self, job_id: str = "") -> Optional[dict[str, Any]]:
        with self.connect() as conn:
            if job_id:
                row = conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
            else:
                row = conn.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 1").fetchone()
            return self._job_dict(row) if row else None

    # ------------------------------------------------------------------
    # 本地实例落盘（独立 .eml + 独立附件目录 + 独立主键；不共享 blob、不按身份跳过）
    # ------------------------------------------------------------------

    def _write_unique_file(self, target: Path, payload: bytes) -> Path:
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            target = target.with_name(target.stem + "-" + secrets.token_hex(4) + target.suffix)
        temp = target.with_suffix(".tmp-" + secrets.token_hex(4))
        temp.write_bytes(payload)
        os.replace(temp, target)
        return target

    def save_message(self, raw: bytes, uid: str, folder: str, uid_validity: str,
                     space: str, account: str, parsed_item: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        if not raw:
            raise common.QQMailError("邮件原文为空，未写入归档。")
        clean_space = normalize_space_name(space)
        sid = self.ensure_space(clean_space)
        item = parsed_item or mime.item_from_full_bytes(raw, str(uid), folder, include_payload=True)
        digest = hashlib.sha256(raw).hexdigest()
        instance = secrets.token_hex(8)
        item_id = "it_" + secrets.token_hex(16)

        received = item.get("date_time_received") or item.get("date_time_sent") or ""
        date = _date_or_none(received) or common.local_now()
        subject = safe_component(item.get("subject") or "无主题", "无主题", 48)
        filename = f"{date:%Y-%m-%d}_{subject}_UID-{safe_component(str(uid), '0', 20)}_{instance}.eml"
        display_rel = Path("mail") / safe_component(clean_space) / f"{date:%Y}" / f"{date:%m}" / filename
        display_path = self._write_unique_file(self.root / display_rel, raw)
        display_rel = display_path.relative_to(self.root)

        # 回读校验原文完整一致
        if display_path.read_bytes() != raw:
            raise common.QQMailError(f"邮件原文回读校验失败：UID {uid}")

        attachments: list[dict[str, Any]] = []
        for idx, att in enumerate(item.get("attachments", []), start=1):
            public = {k: v for k, v in att.items() if k != "_payload"}
            payload = att.get("_payload")
            name = safe_component(att.get("name") or f"attachment-{idx}", f"attachment-{idx}", 60)
            if payload is not None:
                arel = Path("attachments") / item_id / f"{idx:02d}_{name}"
                atarget = self._write_unique_file(self.root / arel, payload)
                arel = atarget.relative_to(self.root)
                if atarget.stat().st_size != len(payload):
                    raise common.QQMailError(f"附件 {name} 写入校验失败：UID {uid}")
                public["path"] = str(arel)
                public["size"] = len(payload)
            else:
                public["path"] = ""
                public["size"] = int(public.get("size") or 0)
            attachments.append(public)

        timestamp = now_iso()
        values = (
            item_id, account, folder, folder, str(uid), str(uid_validity),
            item.get("message_id", ""), item.get("conversation_id", ""), item.get("in_reply_to", ""),
            item.get("references", ""), item.get("subject", ""),
            (item.get("from") or {}).get("name", ""), (item.get("from") or {}).get("email", ""),
            canonical_json(item.get("to_recipients", [])), canonical_json(item.get("cc_recipients", [])),
            item.get("date_time_sent", ""), received, item.get("importance", "Normal"),
            int(bool(item.get("is_read"))), int(bool(item.get("is_flagged"))),
            int(bool(item.get("has_attachments"))), len(attachments), canonical_json(attachments),
            item.get("body_text", ""), item.get("body_html", ""), digest, len(raw), str(display_path),
            timestamp, timestamp,
        )
        with self._write_lock, self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                """INSERT INTO items(id,account,folder,folder_name,uid,uid_validity,message_id,conversation_id,
                   in_reply_to,ref_list,subject,from_name,from_email,to_json,cc_json,date_sent,date_received,
                   importance,is_read,is_flagged,has_attachments,attachment_count,attachment_json,body_text,
                   body_html,sha256,size,eml_path,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,
                          ?,?,?,?,?,?,?,?,?,?,
                          ?,?,?,?,?,?,?,?,?,?)""", values,
            )
            conn.execute(
                "INSERT OR IGNORE INTO item_spaces(item_id,space_id,eml_path,created_at) VALUES(?,?,?,?)",
                (item_id, sid, str(display_path), timestamp),
            )
            conn.commit()

        record = {
            "item_id": item_id, "added": True, "sha256": digest, "path": str(display_path),
            "attachment_count": len(attachments), "attachments": attachments, "verified": True,
        }
        self.verify_saved(record)
        return record

    def verify_saved(self, record: dict[str, Any]) -> None:
        """本地落盘后复核：原文存在且哈希一致；附件存在且大小一致；索引行存在。"""
        eml = Path(record["path"])
        if not eml.is_file():
            raise common.QQMailError("归档原文不存在：" + str(eml))
        if hashlib.sha256(eml.read_bytes()).hexdigest() != record["sha256"]:
            raise common.QQMailError("归档原文哈希不一致：" + str(eml))
        for att in record.get("attachments", []):
            rel = att.get("path") or ""
            if not rel:
                continue
            att_path = self.root / rel
            if not att_path.is_file():
                raise common.QQMailError("附件缺失：" + rel)
            if att_path.stat().st_size != int(att.get("size") or 0):
                raise common.QQMailError("附件大小不一致：" + rel)
        with self.connect() as conn:
            row = conn.execute("SELECT 1 FROM items WHERE id=?", (record["item_id"],)).fetchone()
            if not row:
                raise common.QQMailError("归档索引缺失：" + record["item_id"])

    def list_spaces(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """SELECT sp.id,sp.name,sp.kind,sp.description,sp.created_at,COUNT(s.item_id) AS item_count,
                   COALESCE(SUM(i.size),0) AS logical_size FROM spaces sp
                   LEFT JOIN item_spaces s ON s.space_id=sp.id LEFT JOIN items i ON i.id=s.item_id
                   GROUP BY sp.id ORDER BY sp.name"""
            ).fetchall()
            return [dict(row) for row in rows]

    def _select_sql(self) -> str:
        return """SELECT i.*,GROUP_CONCAT(sp.name,'；') AS space_names,
                  GROUP_CONCAT(s.eml_path,'；') AS space_paths FROM items i
                  LEFT JOIN item_spaces s ON s.item_id=i.id LEFT JOIN spaces sp ON sp.id=s.space_id """

    @staticmethod
    def _item_dict(row: sqlite3.Row, include_body: bool = False) -> dict[str, Any]:
        result = dict(row)
        for key in ("to_json", "cc_json", "attachment_json"):
            target = {"to_json": "to_recipients", "cc_json": "cc_recipients", "attachment_json": "attachments"}[key]
            result[target] = json.loads(result.pop(key) or "[]")
        result["is_read"] = bool(result["is_read"])
        result["is_flagged"] = bool(result["is_flagged"])
        result["has_attachments"] = bool(result["has_attachments"])
        result["spaces"] = (row["space_names"] or "").split("；") if row["space_names"] else []
        result.pop("space_names", None)
        result["space_paths"] = (row["space_paths"] or "").split("；") if row["space_paths"] else []
        if not include_body:
            result["preview"] = common.short_text(" ".join(result.get("body_text", "").split()), 160)
            result.pop("body_text", None)
            result.pop("body_html", None)
        return result

    def search(self, q: str = "", space: str = "", after: str = "", before: str = "",
               sender: str = "", unread: Optional[bool] = None,
               has_attachment: Optional[bool] = None, limit: int = 50) -> list[dict[str, Any]]:
        where: list[str] = []
        params: list[Any] = []
        if q.strip():
            like = "%" + q.strip() + "%"
            where.append("(i.subject LIKE ? OR i.body_text LIKE ? OR i.from_name LIKE ? OR i.from_email LIKE ? OR i.to_json LIKE ?)")
            params.extend([like] * 5)
        if space.strip():
            where.append("EXISTS(SELECT 1 FROM item_spaces sx JOIN spaces spx ON spx.id=sx.space_id WHERE sx.item_id=i.id AND spx.name=?)")
            params.append(normalize_space_name(space))
        if after:
            where.append("i.date_received>=?")
            params.append(_iso_or_empty(_date_or_none(after)))
        if before:
            where.append("i.date_received<=?")
            params.append(_iso_or_empty(_date_end_or_none(before)))
        if sender:
            like = "%" + sender.strip() + "%"
            where.append("(i.from_name LIKE ? OR i.from_email LIKE ?)")
            params.extend([like, like])
        if unread is not None:
            where.append("i.is_read=?")
            params.append(0 if unread else 1)
        if has_attachment is not None:
            where.append("i.has_attachments=?")
            params.append(1 if has_attachment else 0)
        sql = self._select_sql() + ("WHERE " + " AND ".join(where) if where else "")
        sql += " GROUP BY i.id ORDER BY i.date_received DESC LIMIT ?"
        params.append(max(1, min(500, int(limit or 50))))
        with self.connect() as conn:
            return [self._item_dict(row) for row in conn.execute(sql, params).fetchall()]

    def detail(self, item_id: str, folder: str = "", space: str = "") -> Optional[dict[str, Any]]:
        where = ["i.id=?"] if not item_id.isdigit() else ["i.uid=?"]
        params: list[Any] = [item_id]
        if folder:
            where.append("i.folder=?")
            params.append(folder)
        if space:
            where.append("EXISTS(SELECT 1 FROM item_spaces sx JOIN spaces spx ON spx.id=sx.space_id WHERE sx.item_id=i.id AND spx.name=?)")
            params.append(normalize_space_name(space))
        sql = self._select_sql() + "WHERE " + " AND ".join(where) + " GROUP BY i.id ORDER BY i.updated_at DESC LIMIT 1"
        with self.connect() as conn:
            row = conn.execute(sql, params).fetchone()
            return self._item_dict(row, include_body=True) if row else None

    def attachment(self, item_id: str, index: int) -> Optional[dict[str, Any]]:
        item = self.detail(item_id)
        if not item:
            return None
        attachments = item.get("attachments", [])
        if index < 0 or index >= len(attachments):
            return None
        att = dict(attachments[index])
        att["item_id"] = item_id
        att["root"] = str(self.root)
        return att

    def stats(self) -> dict[str, Any]:
        with self.connect() as conn:
            item_count = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]
            spaces = conn.execute("SELECT COUNT(*) FROM spaces").fetchone()[0]
            physical_size = conn.execute("SELECT COALESCE(SUM(size),0) FROM items").fetchone()[0]
        return {"items": item_count, "spaces": spaces, "instances": item_count,
                "physical_size": physical_size, "root": str(self.root)}


class ArchiveService:
    def __init__(self, cfg: common.Config, root: str = "", client: Optional[QQMailClient] = None):
        archive_root = root or cfg.archive_root or str(common.package_root() / "archive")
        self.cfg = cfg
        self.store = ArchiveStore(archive_root)
        self.client = client or QQMailClient(cfg)

    @staticmethod
    def _window(query: dict[str, Any]) -> tuple[datetime, datetime]:
        after = _date_or_none(query["after"]) or datetime(1970, 1, 1, tzinfo=common.effective_local_tz())
        before = _date_end_or_none(query["before"]) or common.local_now()
        if after > before:
            raise common.QQMailError("归档起始时间晚于结束时间。")
        return after, before

    def _sources(self) -> list[str]:
        requested = self._query["source"]
        if "all" not in requested:
            return requested
        result: list[str] = []
        with self.client.imap() as conn:
            for row in self.client._load_folders(conn):
                if "\\Noselect" not in row.get("attrs", set()) and row["name"] not in result:
                    result.append(row["name"])
        return result or ["inbox", "sentitems"]

    @staticmethod
    def _uid_validity(conn: Any) -> str:
        try:
            typ, value = conn.response("UIDVALIDITY")
            if value and value[0]:
                token = value[0][0] if isinstance(value[0], list) else value[0]
                return token.decode("ascii") if isinstance(token, bytes) else str(token)
        except Exception:
            pass
        return "0"

    @staticmethod
    def _meta_haystack(item: dict[str, Any]) -> str:
        sender = item.get("from") or {}
        return " ".join([
            str(item.get("subject") or ""), str(item.get("preview") or ""),
            str(sender.get("name") or ""), str(sender.get("email") or ""),
        ])

    def _match_extra_meta(self, item: dict[str, Any], query: dict[str, Any]) -> bool:
        """只依据头阶段元数据精筛；预览阶段绝不拉取正文或附件内容。"""
        if query["domain"]:
            email_addr = (item.get("from") or {}).get("email", "").lower()
            if not email_addr.endswith("@" + query["domain"]):
                return False
        if query["flagged"] is not None and bool(item.get("is_flagged")) != query["flagged"]:
            return False
        if query["has_attachment"] is not None and bool(item.get("has_attachments")) != query["has_attachment"]:
            return False
        haystack = self._meta_haystack(item)
        if query["body_kw"] and not common.contains(haystack, query["body_kw"]):
            return False
        if query["keyword"] or query["keyword_aliases"]:
            # 谓词：(base_keyword_match OR explicit_context_alias_match) AND sender AND 其他条件。
            # 别名仅由固定链路显式注入；全局不做二期等价，说明句不进入匹配。
            base_ok = not query["keyword"] or common.contains_semantic(haystack, query["keyword"])
            alias_ok = False
            if query["keyword_aliases"]:
                alias_ok = any(
                    common.contains(haystack, alias)
                    for alias in re.split(r"[,，、;；\s]+", query["keyword_aliases"]) if alias
                )
            if not (base_ok or alias_ok):
                return False
        if query["att_ext"]:
            suffix = "." + query["att_ext"]
            if not any(str(a.get("name", "")).lower().endswith(suffix) for a in item.get("attachments", [])):
                return False
        return True

    def collect(self, query: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        """只读收集命中元数据（UID/主题/发件人/时间/来源/附件标记），不下载 .eml 全文或附件。"""
        self._query = query
        after, before = self._window(query)
        matched: list[dict[str, Any]] = []
        scanned = 0
        candidates = 0
        truncated = False
        source_stats: dict[str, Any] = {}
        for requested_folder in self._sources():
            target = self.client.resolve_folder(requested_folder)
            folder_candidates = 0
            folder_scanned = 0
            folder_matched = 0
            try:
                with self.client.imap() as conn:
                    with self.client._selected(conn, target, readonly=True):
                        uid_validity = self._uid_validity(conn)
                        filters = common.MailSearchFilters(
                            sender=query["sender"], recipient=query["recipient"],
                            subject=query["subject_kw"], unread_only=query["unread"] is True,
                            read_only=query["unread"] is False,
                            has_attachments=False, importance=query["importance"],
                        )
                        uids = self.client._server_search_uids(conn, target, filters, after, before)
                        folder_candidates = len(uids)
                        candidates += folder_candidates
                        for start in range(0, len(uids), 100):
                            batch = uids[start:start + 100]
                            headers = self.client._fetch_meta_batch(conn, batch, target)
                            scanned += len(headers)
                            folder_scanned += len(headers)
                            for item in headers:
                                if not self.client.apply_filters(item, filters, after, before):
                                    continue
                                if not self._match_extra_meta(item, query):
                                    continue
                                item["uid_validity"] = uid_validity
                                item["folder"] = target
                                item["source_requested"] = requested_folder
                                matched.append(item)
                                folder_matched += 1
                        if folder_scanned < folder_candidates:
                            truncated = True
            except common.QQMailError:
                raise
            except Exception as exc:
                raise common.QQMailError(f"读取文件夹 {requested_folder} 失败：{exc}")
            source_stats[requested_folder] = {
                "folder": target, "candidates": folder_candidates,
                "scanned": folder_scanned, "matched": folder_matched,
            }
        matched.sort(key=self.client._item_sort_key, reverse=True)
        stats = {
            "scanned": scanned, "candidates": candidates, "matched": len(matched),
            "truncated": truncated, "sources": source_stats,
        }
        return matched, stats

    @staticmethod
    def preview_summary(items: list[dict[str, Any]], stats: dict[str, Any]) -> dict[str, Any]:
        years = Counter()
        senders = Counter()
        attachments = 0
        unread = 0
        for item in items:
            date = _date_or_none(item.get("date_time_received") or item.get("date_time_sent"))
            years[str(date.year) if date else "未知"] += 1
            sender = (item.get("from") or {}).get("email") or (item.get("from") or {}).get("name") or "未知"
            senders[sender] += 1
            attachments += int(bool(item.get("has_attachments")))
            unread += int(not bool(item.get("is_read")))
        return {
            **stats,
            "years": dict(years.most_common()),
            "senders": [{"sender": key, "count": value} for key, value in senders.most_common(8)],
            "attachments": attachments,
            "unread": unread,
            "samples": [{
                "uid": item.get("uid"), "folder": item.get("folder"),
                "subject": item.get("subject") or "（无主题）",
                "from": item.get("from") or {},
                "date": item.get("date_time_received") or item.get("date_time_sent"),
                "has_attachments": bool(item.get("has_attachments")),
            } for item in items[:10]],
        }

    def preview(self, query_data: dict[str, Any], space: str) -> dict[str, Any]:
        query = normalize_query(query_data)
        clean_space = normalize_space_name(space)
        if not clean_space:
            return {"needs_space": True, "markdown": "还缺归档空间。请明确说“归档到「项目·某某」/「客户·某某」/「个人」等”，我不会根据日期猜项目。"}
        items, stats = self.collect(query)
        total = len(items)
        batch = items[:PREVIEW_BATCH_LIMIT]
        batch_total = len(batch)
        overflow = max(total - batch_total, 0)
        snapshot = [preview_meta(item, self.cfg.email) for item in batch]
        summary = self.preview_summary(batch, stats)
        existing = self.store.existing_space_names()
        if query["space_mode"] in ("new", "existing"):
            space_kind = query["space_mode"]
        else:
            space_kind = "existing" if clean_space in existing else "new"
        token = self.store.create_preview(query, clean_space, summary, snapshot=snapshot)
        return {
            "preview_token": token,
            "space": clean_space,
            "space_kind": space_kind,
            "existing_spaces": existing,
            "query": query,
            "summary": summary,
            "root": str(self.store.root),
            "total": total,
            "batch_total": batch_total,
            "overflow": overflow,
            "items": snapshot,
            "excluded": [],
            "remaining_count": batch_total,
            "markdown": render_preview(token, clean_space, space_kind, query, summary,
                                      self.store.root, overflow=overflow),
        }

    def cancel_preview(self, preview_token: str) -> dict[str, Any]:
        """重置/改条件时显式作废后端旧令牌；作废后该令牌不能再执行归档。"""
        ok = self.store.invalidate_preview(preview_token)
        return {"success": True, "invalidated": ok}

    # ------------------------------------------------------------------
    # 执行：阶段 A 本地落盘校验；阶段 B 仅在本地全部成功后删除服务器邮件
    # ------------------------------------------------------------------

    def _phase_local(self, candidates: list[dict[str, Any]], space: str,
                     job_id: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
        """只处理冻结快照中的剩余身份；不重跑宽查询，执行阶段才按需拉取单封原文落盘。"""
        failed: list[dict[str, Any]] = []
        records: list[dict[str, Any]] = []
        self.store.update_job(job_id, total=len(candidates))
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for candidate in candidates:
            grouped[candidate.get("folder") or ""].append(candidate)
        processed = 0
        for folder, items in grouped.items():
            target = self.client.resolve_folder(folder)
            with self.client.imap() as conn:
                with self.client._selected(conn, target, readonly=True):
                    validity = self._uid_validity(conn)
                    for candidate in items:
                        uid = str(candidate["uid"])
                        v = str(candidate.get("uid_validity") or validity)
                        try:
                            raw, _item = self.client.fetch_raw_message(conn, uid, target)
                            saved = self.store.save_message(
                                raw, uid, target, v, space, self.cfg.email, parsed_item=_item)
                            records.append({
                                "item_id": saved["item_id"], "uid": uid, "folder": target,
                                "uid_validity": v, "account": self.cfg.email,
                                "message_id": _item.get("message_id", "") or candidate.get("message_id", ""),
                                "from_email": (_item.get("from") or {}).get("email", ""),
                                "local_path": saved["path"],
                                "attachment_count": saved["attachment_count"],
                                "sha256": saved["sha256"],
                            })
                        except Exception as exc:  # 单封本地失败：不进入删除名单
                            failed.append({"uid": uid, "folder": target, "uid_validity": v,
                                            "error": str(exc)[:300], "phase": "local"})
                        processed += 1
                        self.store.update_job(job_id, current=processed, new_count=len(records),
                                              skipped_count=0, failed_count=len(failed),
                                              failed_json=failed)
        stats = {"scanned": len(candidates), "candidates": len(candidates),
                 "matched": len(records) + len(failed), "truncated": False}
        return records, failed, stats

    def _phase_server(self, records: list[dict[str, Any]]) -> dict[str, Any]:
        """本地全部成功后：按身份复核 → 永久删除 → 复查不存在。失败绝不调用写操作。"""
        results: list[dict[str, Any]] = []
        mismatches: list[dict[str, Any]] = []
        still_present: list[dict[str, Any]] = []
        deleted = 0
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for record in records:
            grouped[record["folder"]].append(record)
        for folder, recs in grouped.items():
            target = self.client.resolve_folder(folder)
            with self.client.imap() as conn:
                with self.client._selected(conn, target, readonly=False):
                    eligible: list[dict[str, Any]] = []
                    for record in recs:
                        try:
                            identity = self.client.fetch_identity(conn, record["uid"], target)
                        except Exception as exc:
                            identity = None
                            record["verify_error"] = str(exc)[:200]
                        if identity is None:
                            mismatches.append({**record, "reason": "删除前复核：服务器上未找到该邮件"})
                            results.append({**record, "status": "verify_failed", "reason": "not_found"})
                            continue
                        if record.get("message_id") and identity.get("message_id") and \
                                identity["message_id"] != record["message_id"]:
                            mismatches.append({**record, "reason": "Message-ID 不一致，身份复核未通过"})
                            results.append({**record, "status": "verify_failed", "reason": "message_id_mismatch"})
                            continue
                        eligible.append(record)
                    if eligible:
                        uidset = ",".join(r["uid"] for r in eligible)
                        self.client.hard_delete_uids(conn, uidset)
                        for record in eligible:
                            if self.client.uid_exists(conn, record["uid"], target):
                                still_present.append(record)
                                results.append({**record, "status": "still_present"})
                            else:
                                deleted += 1
                                results.append({**record, "status": "deleted"})
        return {
            "attempted": len(records), "deleted": deleted,
            "still_present": [{"uid": r["uid"], "folder": r["folder"]} for r in still_present],
            "mismatches": [{"uid": r["uid"], "folder": r["folder"], "reason": r.get("reason", "")}
                           for r in mismatches],
            "results": results, "skipped": "",
        }

    def run(self, preview_token: str, excluded: Optional[list[str]] = None,
            final_space: Optional[str] = None) -> dict[str, Any]:
        # 最终去向空间是二次确认，不重新扫描；先校验空间，再消费令牌——
        # 非法/空空间不得吞掉有效 token。final_space=None 表示既有调用未显式给空间，
        # 消费令牌后沿用预览阶段确认的空间；显式传入空/非法值必须明确失败。
        space: Optional[str] = None
        if final_space is not None:
            raw_space = str(final_space).strip()
            if not raw_space:
                raise common.QQMailError("缺少最终归档空间；请确认归入的已有或新建空间。")
            space = validate_final_space(raw_space)
        preview = self.store.consume_preview(preview_token)
        if not space:
            # 兼容既有调用：未显式给最终空间时沿用预览阶段确认的空间。
            space = normalize_space_name(preview["space"])
        normalize_query(preview["query"])
        batch = preview.get("batch") or []
        valid_keys = {item.get("exclusion_key", "") for item in batch}
        excluded_keys = [str(k).strip() for k in (excluded or []) if str(k).strip()]
        unknown = [k for k in excluded_keys if k not in valid_keys]
        if unknown:
            raise common.QQMailError(f"排除项不属于当前预览批次：{', '.join(unknown[:5])}")
        excluded_set = set(excluded_keys)
        remaining = [item for item in batch if item.get("exclusion_key") not in excluded_set]
        if len(remaining) > PREVIEW_BATCH_LIMIT:
            raise common.QQMailError("单次执行批次超过 100 封上限，请缩小条件或分批确认。")

        total = len(batch)
        if not remaining:
            # 全排除 / 本批 0 封：不建空间、不建 job、不归档、不删服务器邮件；与查询失败严格区分。
            report = {
                "job_id": "", "status": "skipped_empty", "space": space,
                "total": total, "batch_total": total, "excluded_count": len(excluded_set),
                "remaining": 0,
                "local": {"saved": 0, "failed": 0, "errors": []},
                "server": {"attempted": 0, "deleted": 0, "still_present": [], "mismatches": [],
                           "results": [], "skipped": "本批已全部排除；未创建任务、未归档、未删除服务器邮件。"},
                "root": str(self.store.root), "finished_at": now_iso(),
            }
            report["markdown"] = render_report(report)
            return report

        job_id = self.store.start_job(preview, space)
        try:
            records, failed, stats = self._phase_local(remaining, space, job_id)
            server_report: dict[str, Any]
            if failed:
                # 任一本地环节失败：本轮不删除任何服务器邮件，失败邮件保留在服务器。
                server_report = {
                    "attempted": 0, "deleted": 0, "still_present": [], "mismatches": [],
                    "results": [{**r, "status": "kept_local_failed"} for r in records],
                    "skipped": "存在本地保存或校验失败的邮件；按安全策略本轮不删除服务器邮件。",
                }
            else:
                server_report = self._phase_server(records)

            if failed:
                status = "partial" if records else "failed"
            elif server_report["deleted"] == len(records) and not server_report["still_present"] \
                    and not server_report["mismatches"]:
                status = "done"
            else:
                status = "partial"

            report = {
                "job_id": job_id, "status": status, "space": space,
                "total": total, "batch_total": total, "excluded_count": len(excluded_set),
                "remaining": len(remaining),
                "scanned": stats["scanned"], "matched": len(records) + len(failed),
                "local": {"saved": len(records), "failed": len(failed), "errors": failed},
                "server": server_report,
                "root": str(self.store.root), "finished_at": now_iso(),
            }
            self.store.update_job(job_id, status=status, current=len(records) + len(failed),
                                  new_count=len(records), skipped_count=0,
                                  failed_count=len(failed), failed_json=failed,
                                  report_json=report, finished_at=now_iso())
            return {**report, "markdown": render_report(report)}
        except Exception as exc:
            report = {"job_id": job_id, "status": "failed", "space": space,
                      "local": {"saved": 0, "failed": 1, "errors": [{"error": str(exc)[:500]}]},
                      "server": {"attempted": 0, "deleted": 0, "skipped": "任务异常，未删除服务器邮件。"},
                      "root": str(self.store.root)}
            self.store.update_job(job_id, status="failed", error=str(exc)[:1000],
                                  failed_json=report["local"]["errors"], failed_count=1,
                                  report_json=report, finished_at=now_iso())
            if isinstance(exc, common.QQMailError):
                raise
            raise common.QQMailError(f"归档任务失败：{exc}")


def human_size(size: int) -> str:
    value = float(size or 0)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024 or unit == "TB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{int(value)} B"
        value /= 1024
    return f"{value:.1f} TB"


def render_preview(token: str, space: str, space_kind: str, query: dict[str, Any],
                   summary: dict[str, Any], root: Path, overflow: int = 0) -> str:
    conclusion = "已有本地空间" if space_kind == "existing" else "将新建空间（预览不会创建空间）"
    lines = ["### 归档预览（尚未执行）", "",
             f"- 目标空间：**{space}**（{conclusion}）", f"- 本地库：`{root}`",
             f"- 扫描：{summary['scanned']} / 候选 {summary['candidates']} 封；命中：**{summary['matched']} 封**",
             f"- 已读/未读：{summary['matched'] - summary['unread']} / {summary['unread']}；含附件：{summary['attachments']} 封",
             f"- 条件：来源 {', '.join(query['source'])}；时间 {query['after'][:10] or '不限'} 至 {query['before'][:10] or '现在'}",
             f"- 结果是否截断：**{'是，当前不是全量结果' if summary['truncated'] else '否'}**", ""]
    if overflow > 0:
        lines.extend([f"- 本批最多确认 **100** 封；另有 **{overflow}** 封未纳入本批。",
                      "请缩小条件或按批确认，不可一次性执行超过 100 封。", ""])
    if summary["years"]:
        lines.append("年份分布：" + "；".join(f"{k} 年 {v} 封" for k, v in summary["years"].items()))
        lines.append("")
    if summary["samples"]:
        lines.extend(["| 时间 | 来源 | 发件人 | 主题 |", "|---|---|---|---|"])
        for item in summary["samples"]:
            sender = item["from"].get("name") or item["from"].get("email") or "-"
            subject = item["subject"].replace("|", "\\|")
            lines.append(f"| {item['date'][:16] or '-'} | {item['folder']} | {sender} | {subject} |")
        lines.append("")
    lines.extend([
        "预览阶段不创建空间、不写本地归档、不改动服务器邮件。",
        "若改选已有空间或改为新建空间，旧预览与确认立即失效，需要重新预览；执行只使用最终确认的空间。",
        f"预览编号：`{token}`（30 分钟内有效）。确认无误后，请明确回复“确认归档”。",
    ])
    return "\n".join(lines)


def render_report(report: dict[str, Any]) -> str:
    status = {"done": "已完成", "partial": "部分完成", "failed": "失败",
              "skipped_empty": "本批未执行（已全部排除或无命中）"}.get(
        report.get("status"), report.get("status", ""))
    local = report.get("local", {})
    server = report.get("server", {})
    lines = ["### 本地归档报告", "", f"- 状态：**{status}**", f"- 空间：{report.get('space', '')}",
             f"- 本地：新增实例 {local.get('saved', 0)}；本地失败 {local.get('failed', 0)}",
             f"- 本地目录：`{report.get('root', '')}`", f"- 任务编号：`{report.get('job_id', '')}`", ""]
    if server.get("skipped"):
        lines.append(f"- 服务器：**本轮未删除**。{server['skipped']}")
    else:
        lines.append(f"- 服务器：永久删除 {server.get('deleted', 0)} / 计划 {server.get('attempted', 0)}；"
                     f"仍存在 {len(server.get('still_present', []))}；身份复核未通过 {len(server.get('mismatches', []))}。")
    if local.get("errors"):
        lines.append("- 本地失败明细：")
        for err in local["errors"]:
            lines.append(f"  - UID {err.get('uid', '-')}（{err.get('folder', '-')}）：{err.get('error', '')}")
    lines.extend(["", "邮件原文、索引、空间关联与附件均保存在本地；服务器删除不会清理本地归档。",
                  "可继续在 DSH 会话里检索本地归档、查看详情与附件。"])
    return "\n".join(lines)


def render_items(items: list[dict[str, Any]], title: str = "本地归档邮件") -> str:
    if not items:
        return f"### {title}\n\n没有找到符合条件的邮件。"
    lines = [f"### {title}（{len(items)} 封）", "", "| 编号 | 时间 | 空间 | 发件人 | 主题 |", "|---|---|---|---|---|"]
    for item in items:
        sender = item.get("from_name") or item.get("from_email") or "-"
        subject = (item.get("subject") or "（无主题）").replace("|", "\\|")
        spaces = "、".join(item.get("spaces", []))
        lines.append(f"| `{item['id']}` | {item.get('date_received', '')[:16]} | {spaces} | {sender} | {subject} |")
    return "\n".join(lines)


def render_detail(item: dict[str, Any]) -> str:
    recipients = "、".join(x.get("name") or x.get("email") for x in item.get("to_recipients", []))
    lines = [f"### {item.get('subject') or '（无主题）'}", "", f"- 归档编号：`{item['id']}`",
             f"- 空间：{'、'.join(item.get('spaces', []))}", f"- 发件人：{item.get('from_name') or item.get('from_email')}",
             f"- 收件人：{recipients or '-'}", f"- 时间：{item.get('date_received') or item.get('date_sent')}",
             f"- 附件：{item.get('attachment_count', 0)} 个；{'未读' if not item.get('is_read') else '已读'}",
             f"- 原文：`{item.get('eml_path', '')}`", "", "---", "", item.get("body_text") or "（无纯文本正文）"]
    if item.get("attachments"):
        lines.append("")
        for att in item["attachments"]:
            lines.append(f"- 附件：{att.get('name', 'attachment')}（{human_size(att.get('size', 0))}）`{att.get('path', '')}`")
    return "\n".join(lines)
