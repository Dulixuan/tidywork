from __future__ import annotations

import copy
import sys
import tempfile
import unittest
from contextlib import contextmanager
from email.message import EmailMessage
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))

import qqmail_archive as archive
import qqmail_common as common
import qqmail_mime as mime
from qqmail_core import QQMailClient


def make_message(uid: str = "42", subject: str = "项目报价与合同",
                 body: str = "请查收甲乙丙项目报价。", attachment: bytes = b"test-pdf",
                 filename: str = "报价.pdf", message_id: str = "<archive-test@example.com>") -> bytes:
    msg = EmailMessage()
    msg["From"] = "甲方 <sender@example.com>"
    msg["To"] = "测试用户 <owner@qq.com>"
    msg["Subject"] = subject
    msg["Date"] = "Wed, 25 Nov 2026 10:30:00 +0800"
    msg["Message-ID"] = message_id
    msg.set_content(body)
    if attachment is not None:
        msg.add_attachment(attachment, maintype="application", subtype="pdf", filename=filename)
    return msg.as_bytes()


def parsed_item(raw: bytes, uid: str, folder: str = "INBOX") -> dict:
    return mime.item_from_full_bytes(
        raw, uid, folder, flag_info=mime.parse_imap_flags(["\\Seen", "\\Flagged"]),
        internaldate=mime.parse_date_header("Wed, 25 Nov 2026 10:30:00 +0800"),
    )


class MockConn:
    def __init__(self, folder: str = "INBOX"):
        self.folder = folder

    def response(self, name: str):
        return ("OK", [b"9001"]) if name == "UIDVALIDITY" else ("OK", [None])


class MockMailClient:
    """内存模拟 IMAP：不连接真实邮箱；messages[folder][uid] = {raw, item}。"""

    def __init__(self, cfg: common.Config, messages: dict[str, dict[str, dict]]):
        self.cfg = cfg
        self.messages = messages
        self.deleted: list[tuple[str, str]] = []

    @contextmanager
    def imap(self):
        yield MockConn()

    @contextmanager
    def _selected(self, conn, folder: str, readonly: bool = True):
        conn.folder = self.resolve_folder(folder)
        yield conn

    def resolve_folder(self, folder: str) -> str:
        return {"inbox": "INBOX", "INBOX": "INBOX"}.get(folder, folder)

    def _load_folders(self, conn):
        return [{"name": "INBOX", "attrs": set(), "display": "INBOX"}]

    def apply_filters(self, item, filters, after, before):
        return True

    def _item_sort_key(self, item):
        return QQMailClient._item_sort_key(item)

    def _server_search_uids(self, conn, mailbox, filters, after, before):
        return list(self.messages.get(mailbox, {}).keys())

    def _fetch_meta_batch(self, conn, uids, folder):
        return [self.messages[folder][u]["item"] for u in uids]

    def _fetch_full(self, conn, uid, folder):
        return copy.deepcopy(self.messages[folder][uid]["item"])

    def fetch_raw_message(self, conn, uid, folder):
        m = self.messages[folder][uid]
        return m["raw"], copy.deepcopy(m["item"])

    def fetch_identity(self, conn, uid, folder):
        m = self.messages.get(folder, {}).get(uid)
        return copy.deepcopy(m["item"]) if m else None

    def uid_exists(self, conn, uid, folder=""):
        return uid in self.messages.get(conn.folder, {})

    def hard_delete_uids(self, conn, uidset: str):
        for uid in uidset.split(","):
            if self.messages[conn.folder].pop(uid, None) is not None:
                self.deleted.append((conn.folder, uid))


def build_client(cfg, raw_by_uid: dict[str, bytes], folder: str = "INBOX") -> MockMailClient:
    messages: dict[str, dict[str, dict]] = {folder: {}}
    for uid, raw in raw_by_uid.items():
        messages[folder][uid] = {"raw": raw, "item": parsed_item(raw, uid, folder)}
    return MockMailClient(cfg, messages)


class ArchiveStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="tidywork-archive-test-")
        self.root = Path(self.temp.name)
        self.store = archive.ArchiveStore(self.root)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_reopen_existing_store_does_not_rewrite_database(self) -> None:
        """只读命令也会构造 Store；同值 schema_version 不得造成数据库文件漂移。"""
        def checkpoint() -> None:
            with self.store.connect() as conn:
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")

        checkpoint()
        before = (self.root / "archive.db").read_bytes()
        reopened = archive.ArchiveStore(self.root)
        checkpoint()
        after = (self.root / "archive.db").read_bytes()
        self.assertEqual(after, before, "重复初始化同版本数据库不应改写任何字节")
        with reopened.connect() as conn:
            row = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
        self.assertEqual(row["value"], str(archive.SCHEMA_VERSION))

    def save(self, space: str, uid: str = "42", raw: bytes | None = None):
        raw = raw if raw is not None else make_message(uid=uid)
        parsed = parsed_item(raw, uid)
        return self.store.save_message(raw, uid, "INBOX", "9001", space, "owner@qq.com", parsed)

    def test_each_archive_is_independent_instance_no_dedup(self) -> None:
        raw = make_message()
        first = self.save("项目·甲乙丙", raw=raw)
        second = self.save("项目·甲乙丙", raw=raw)
        # 不按 UID/SHA 跳过：两次都是独立实例
        self.assertTrue(first["added"])
        self.assertTrue(second["added"])
        self.assertNotEqual(first["item_id"], second["item_id"])
        self.assertNotEqual(Path(first["path"]), Path(second["path"]))
        # 两份物理 .eml 都存在且内容一致（独立拷贝，非硬链接共享）
        self.assertTrue(Path(first["path"]).is_file())
        self.assertTrue(Path(second["path"]).is_file())
        self.assertFalse(Path(first["path"]).samefile(Path(second["path"])))
        stats = self.store.stats()
        self.assertEqual(stats["items"], 2)
        self.assertEqual(stats["spaces"], 1)

    def test_attachment_saved_and_verified(self) -> None:
        payload = b"fiction-attachment-body-123456"
        raw = make_message(attachment=payload, filename="合同.pdf")
        saved = self.save("项目·甲乙丙", raw=raw)
        self.assertEqual(saved["attachment_count"], 1)
        att = saved["attachments"][0]
        att_path = self.root / att["path"]
        self.assertTrue(att_path.is_file())
        self.assertEqual(att_path.read_bytes(), payload)
        self.assertEqual(att["size"], len(payload))
        detail = self.store.detail(saved["item_id"])
        self.assertEqual(detail["attachment_count"], 1)
        self.assertEqual(detail["attachments"][0]["name"], "合同.pdf")
        meta = self.store.attachment(saved["item_id"], 0)
        self.assertEqual(meta["size"], len(payload))

    def test_chinese_search_detail_and_spaces(self) -> None:
        saved = self.save("项目·甲乙丙")
        result = self.store.search(q="报价")
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["spaces"], ["项目·甲乙丙"])
        self.assertNotIn("body_text", result[0])
        detail = self.store.detail(saved["item_id"])
        self.assertIn("甲乙丙", detail["body_text"])
        self.assertTrue(detail["is_read"])
        self.assertTrue(detail["is_flagged"])
        spaces = self.store.list_spaces()
        self.assertEqual(spaces[0]["item_count"], 1)

    def test_space_filter_detail_two_spaces(self) -> None:
        """两个空间合计 5 封：逐空间检索各归各的实例，详情可按新实例 ID 打开。"""
        space_a, space_b = "示例－项目例会", "示例－客户沟通"
        ids_a, ids_b = [], []
        for k in range(3):
            raw = make_message(uid=f"proj-{k}", subject=f"项目邮件{k}", body="项目例会内容")
            ids_a.append(self.save(space_a, uid=f"proj-{k}", raw=raw)["item_id"])
        for k in range(2):
            raw = make_message(uid=f"cust-{k}", subject=f"客户邮件{k}", body="客户沟通内容")
            ids_b.append(self.save(space_b, uid=f"cust-{k}", raw=raw)["item_id"])

        self.assertEqual(len(self.store.search()), 5)
        a_items = self.store.search(space=space_a)
        b_items = self.store.search(space=space_b)
        self.assertEqual(len(a_items), 3)
        self.assertEqual(len(b_items), 2)
        self.assertEqual(sorted(x["id"] for x in a_items), sorted(ids_a))
        self.assertEqual(sorted(x["id"] for x in b_items), sorted(ids_b))
        for iid in ids_a + ids_b:
            detail = self.store.detail(iid)
            self.assertIsNotNone(detail)
            self.assertEqual(detail["id"], iid)
        self.assertEqual(self.store.search(space="不存在的空间"), [])
        counts = {s["name"]: s["item_count"] for s in self.store.list_spaces()}
        self.assertEqual(counts[space_a], 3)
        self.assertEqual(counts[space_b], 2)

    def test_stale_item_spaces_fk_repaired_on_open(self) -> None:
        """遗留库 item_spaces 外键指向已删除的 items_old：重开时重建为引用 items，关联行保留。"""
        saved = self.save("项目·甲乙丙")
        iid = saved["item_id"]
        with self.store.connect() as con:
            con.execute("PRAGMA foreign_keys=OFF")
            row = con.execute("SELECT item_id, space_id, eml_path, created_at FROM item_spaces").fetchone()
            con.execute("DROP TABLE item_spaces")
            con.execute(
                """CREATE TABLE item_spaces (
                  item_id TEXT NOT NULL, space_id TEXT NOT NULL, eml_path TEXT NOT NULL,
                  created_at TEXT NOT NULL, PRIMARY KEY(item_id, space_id),
                  FOREIGN KEY(item_id) REFERENCES items_old(id) ON DELETE CASCADE,
                  FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE)"""
            )
            con.execute(
                "INSERT INTO item_spaces(item_id, space_id, eml_path, created_at) VALUES(?,?,?,?)",
                tuple(row),
            )
            con.commit()
        reopened = archive.ArchiveStore(self.root)
        with reopened.connect() as con:
            fk_tables = [r[2] for r in con.execute("PRAGMA foreign_key_list(item_spaces)")]
        self.assertIn("items", fk_tables)
        self.assertNotIn("items_old", fk_tables)
        self.assertEqual(len(reopened.search(space="项目·甲乙丙")), 1)
        self.assertEqual(reopened.detail(iid)["id"], iid)

    def test_preview_token_is_single_use(self) -> None:
        query = archive.normalize_query({"after": "2026-01-01", "before": "2026-12-31"})
        token = self.store.create_preview(query, "年度·2026", {"matched": 0})
        preview = self.store.consume_preview(token)
        self.assertEqual(preview["space"], "年度·2026")
        with self.assertRaises(common.QQMailError):
            self.store.consume_preview(token)

    def test_safe_component_blocks_traversal(self) -> None:
        value = archive.safe_component("../项目/甲公司")
        self.assertNotIn("/", value)
        self.assertNotIn("\\", value)
        self.assertFalse(value.startswith(".."))


class ArchiveFlowTests(unittest.TestCase):
    def test_duplicate_archive_creates_two_instances(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-archive-flow-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            raw = make_message()
            client = build_client(cfg, {"42": raw})
            svc = archive.ArchiveService(cfg, temp, client=client)
            query = {"source": ["inbox"], "after": "2026-01-01", "before": "2026-12-31", "keyword": "报价"}
            first = svc.preview(query, "项目·甲乙丙")
            self.assertEqual(first["summary"]["matched"], 1)
            report1 = svc.run(first["preview_token"])
            self.assertEqual(report1["local"]["saved"], 1)
            self.assertEqual(report1["local"]["failed"], 0)

            # 模拟服务器又出现一封相同邮件（另一收件副本），重复归档应生成第二个独立实例
            client.messages["INBOX"]["42"] = {"raw": raw, "item": parsed_item(raw, "42", "INBOX")}
            second = svc.preview(query, "项目·甲乙丙")
            report2 = svc.run(second["preview_token"])
            # 再次归档仍是独立实例，不跳过
            self.assertEqual(report2["local"]["saved"], 1)
            self.assertEqual(report2["local"]["failed"], 0)
            self.assertEqual(svc.store.stats()["items"], 2)

    def test_preview_reports_existing_vs_new_space(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-archive-flow-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_client(cfg, {"42": make_message()})
            svc = archive.ArchiveService(cfg, temp, client=client)
            query = {"source": ["inbox"], "after": "2026-01-01", "before": "2026-12-31"}
            first = svc.preview(query, "项目·甲乙丙")
            self.assertEqual(first["space_kind"], "new")
            svc.store.ensure_space("项目·甲乙丙")
            again = svc.preview(query, "项目·甲乙丙")
            self.assertEqual(again["space_kind"], "existing")
            self.assertIn("项目·甲乙丙", again["existing_spaces"])

    def test_local_failure_skips_server_delete(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-archive-flow-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            raw = make_message(uid="99", subject="坏附件邮件")
            client = build_client(cfg, {"99": raw})

            class FailingStore(archive.ArchiveStore):
                def save_message(self, raw, uid, folder, uid_validity, space, account, parsed_item=None):
                    raise common.QQMailError("附件写入失败：模拟本地校验失败")

            svc = archive.ArchiveService(cfg, temp, client=client)
            svc.store = FailingStore(svc.store.root)
            query = {"source": ["inbox"], "after": "2026-01-01", "before": "2026-12-31"}
            preview = svc.preview(query, "项目·甲乙丙")
            report = svc.run(preview["preview_token"])
            self.assertEqual(report["local"]["saved"], 0)
            self.assertEqual(report["local"]["failed"], 1)
            # 本地失败：服务器本轮不删除，模拟邮件仍在
            self.assertTrue(report["server"]["skipped"])
            self.assertEqual(client.deleted, [])
            self.assertIn("99", client.messages["INBOX"])

    def test_all_success_then_mock_permanent_delete_and_recheck(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-archive-flow-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            raw1 = make_message(uid="42", subject="第一封", message_id="<m1@example.com>")
            raw2 = make_message(uid="43", subject="第二封", message_id="<m2@example.com>")
            client = build_client(cfg, {"42": raw1, "43": raw2})
            svc = archive.ArchiveService(cfg, temp, client=client)
            query = {"source": ["inbox"], "after": "2026-01-01", "before": "2026-12-31"}
            preview = svc.preview(query, "项目·甲乙丙")
            report = svc.run(preview["preview_token"])
            self.assertEqual(report["local"]["saved"], 2)
            self.assertEqual(report["local"]["failed"], 0)
            self.assertEqual(report["server"]["deleted"], 2)
            self.assertEqual(report["server"]["still_present"], [])
            self.assertEqual(report["server"]["mismatches"], [])
            # 复查：模拟服务器上两封都已不存在
            self.assertEqual(client.messages["INBOX"], {})
            # 本地仍可检索、详情、读附件；服务器删除未清理本地
            self.assertEqual(svc.store.stats()["items"], 2)
            items = svc.store.search(q="项目")
            self.assertEqual(len(items), 2)
            for item in items:
                detail = svc.store.detail(item["id"])
                self.assertTrue(Path(detail["eml_path"]).is_file())
                if detail["attachments"]:
                    meta = svc.store.attachment(detail["id"], 0)
                    self.assertTrue((Path(meta["root"]) / meta["path"]).is_file())

    def test_identity_mismatch_not_deleted(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-archive-flow-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            raw = make_message(uid="42", message_id="<orig@example.com>")
            client = build_client(cfg, {"42": raw})
            # 服务器在执行前把同一 UID 换成另一封邮件（Message-ID 变化）
            def identity(_conn, uid, folder):
                other = parsed_item(make_message(message_id="<swapped@example.com>"), uid, folder)
                return other
            client.fetch_identity = identity  # type: ignore[assignment]
            svc = archive.ArchiveService(cfg, temp, client=client)
            query = {"source": ["inbox"], "after": "2026-01-01", "before": "2026-12-31"}
            preview = svc.preview(query, "项目·甲乙丙")
            report = svc.run(preview["preview_token"])
            self.assertEqual(report["local"]["saved"], 1)
            self.assertEqual(len(report["server"]["mismatches"]), 1)
            self.assertEqual(report["server"]["deleted"], 0)
            self.assertIn("42", client.messages["INBOX"])


class TrackedMock(MockMailClient):
    """可统计全文/原文拉取次数的内存 Mock，覆盖收件箱与发件箱。"""

    def __init__(self, cfg: common.Config, messages: dict[str, dict[str, dict]]):
        super().__init__(cfg, messages)
        self.full_calls: list[tuple[str, str]] = []
        self.raw_calls: list[tuple[str, str]] = []

    def resolve_folder(self, folder: str) -> str:
        return {"inbox": "INBOX", "sentitems": "Sent Items", "INBOX": "INBOX",
                "Sent Items": "Sent Items"}.get(folder, folder)

    def _fetch_meta_batch(self, conn, uids, folder):
        return [copy.deepcopy(self.messages[folder][u]["item"]) for u in uids]

    def _fetch_full(self, conn, uid, folder):
        self.full_calls.append((folder, str(uid)))
        return copy.deepcopy(self.messages[folder][uid]["item"])

    def fetch_raw_message(self, conn, uid, folder):
        self.raw_calls.append((folder, str(uid)))
        m = self.messages[folder][uid]
        return m["raw"], copy.deepcopy(m["item"])


def build_tracked(cfg, by_folder: dict[str, dict[str, bytes]]) -> TrackedMock:
    messages: dict[str, dict[str, dict]] = {}
    for folder, raw_by_uid in by_folder.items():
        messages[folder] = {}
        for uid, raw in raw_by_uid.items():
            messages[folder][uid] = {"raw": raw, "item": parsed_item(raw, uid, folder)}
    return TrackedMock(cfg, messages)


def make_many(count: int, prefix: str = "m") -> dict[str, bytes]:
    return {
        f"{prefix}{k:03d}": make_message(
            uid=f"{prefix}{k:03d}", subject=f"主题{prefix}{k:03d}",
            message_id=f"<{prefix}{k:03d}@example.com>")
        for k in range(count)
    }


class ArchiveBatchTests(unittest.TestCase):
    """任务72：默认条件、元数据预览、批次冻结、排除集合、边界与隔离。"""

    def _service(self, client: TrackedMock, temp: str) -> archive.ArchiveService:
        cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
        return archive.ArchiveService(cfg, temp, client=client)

    def test_default_query_inbox_sentitems_last_30_days(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            client = build_tracked(common.Config(email="owner@qq.com"), {"INBOX": {}, "Sent Items": {}})
            svc = self._service(client, temp)
            preview = svc.preview({"raw_text": "我要归档"}, "测试·空间")
            query = preview["query"]
            self.assertEqual(query["source"], ["inbox", "sentitems"])
            self.assertTrue(query["after"])
            self.assertTrue(query["before"])
            # 宽泛 raw_text 不反推额外筛选条件
            self.assertEqual(query["keyword"], "")
            self.assertEqual(query["sender"], "")
            self.assertEqual(query["has_attachment"], None)

    def test_zero_match_preview_no_space_no_job_no_delete(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            client = build_tracked(common.Config(email="owner@qq.com"), {"INBOX": {}, "Sent Items": {}})
            svc = self._service(client, temp)
            preview = svc.preview({}, "测试·空间")
            self.assertEqual(preview["total"], 0)
            self.assertEqual(preview["batch_total"], 0)
            self.assertEqual(preview["overflow"], 0)
            self.assertEqual(preview["items"], [])
            self.assertEqual(preview["remaining_count"], 0)
            self.assertEqual(preview["excluded"], [])

            report = svc.run(preview["preview_token"])
            self.assertEqual(report["status"], "skipped_empty")
            self.assertEqual(report["job_id"], "")
            self.assertEqual(report["local"]["saved"], 0)
            self.assertEqual(report["local"]["failed"], 0)
            self.assertEqual(report["server"]["deleted"], 0)
            self.assertEqual(client.deleted, [])
            self.assertEqual(svc.store.stats()["items"], 0)
            self.assertEqual(svc.store.list_spaces(), [])

    def test_query_failure_is_not_reported_as_zero(self) -> None:
        class FailingSearch(TrackedMock):
            def _server_search_uids(self, conn, mailbox, filters, after, before):
                raise common.QQMailError("模拟 IMAP 查询失败")

        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = FailingSearch(cfg, {"INBOX": {}})
            svc = self._service(client, temp)
            with self.assertRaises(common.QQMailError):
                svc.preview({}, "测试·空间")

    def test_preview_reads_metadata_only_no_full_or_attachment_fetch(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(3)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "测试·空间")
            self.assertEqual(preview["total"], 3)
            # 预览阶段：不拉正文全文、不拉附件、不按 UID 取原文落盘
            self.assertEqual(client.full_calls, [])
            self.assertEqual(client.raw_calls, [])
            for item in preview["items"]:
                for field in ("exclusion_key", "account", "folder", "folder_name", "uid",
                              "uid_validity", "message_id", "subject", "from", "date",
                              "date_received", "has_attachments", "attachment_count"):
                    self.assertIn(field, item)
                self.assertTrue(item["exclusion_key"])

    def test_over_100_freezes_100_with_overflow(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(120)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "测试·空间")
            self.assertEqual(preview["total"], 120)
            self.assertEqual(preview["batch_total"], 100)
            self.assertEqual(preview["overflow"], 20)
            self.assertEqual(len(preview["items"]), 100)
            self.assertEqual(preview["remaining_count"], 100)
            keys = [item["exclusion_key"] for item in preview["items"]]
            self.assertEqual(len(set(keys)), 100)

    def test_new_message_after_preview_is_not_included_by_old_token(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(3)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "测试·空间")
            # 预览后服务器新增一封邮件；旧快照执行时不得把它纳入
            new_raw = make_message(uid="m999", subject="后到邮件", message_id="<m999@example.com>")
            client.messages["INBOX"]["m999"] = {"raw": new_raw, "item": parsed_item(new_raw, "m999")}
            report = svc.run(preview["preview_token"])
            self.assertEqual(report["local"]["saved"], 3)
            self.assertEqual(report["server"]["deleted"], 3)
            self.assertIn("m999", client.messages["INBOX"])
            self.assertNotIn(("INBOX", "m999"), client.deleted)

    def test_exclude_some_executes_only_remaining(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(3)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "测试·空间")
            excluded = [preview["items"][0]["exclusion_key"]]
            report = svc.run(preview["preview_token"], excluded=excluded)
            self.assertEqual(report["excluded_count"], 1)
            self.assertEqual(report["remaining"], 2)
            self.assertEqual(report["local"]["saved"], 2)
            self.assertEqual(report["server"]["deleted"], 2)
            remaining_uids = {r["uid"] for r in report["server"]["results"] if r["status"] == "deleted"}
            self.assertEqual(remaining_uids, {preview["items"][1]["uid"], preview["items"][2]["uid"]})

    def test_exclude_all_is_skipped_empty(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(3)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "测试·空间")
            keys = [item["exclusion_key"] for item in preview["items"]]
            report = svc.run(preview["preview_token"], excluded=keys)
            self.assertEqual(report["status"], "skipped_empty")
            self.assertEqual(report["job_id"], "")
            self.assertEqual(report["local"]["saved"], 0)
            self.assertEqual(report["server"]["deleted"], 0)
            self.assertEqual(client.deleted, [])
            self.assertEqual(svc.store.stats()["items"], 0)

    def test_invalid_exclusion_key_fails(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-batch-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(3)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "测试·空间")
            with self.assertRaises(common.QQMailError):
                svc.run(preview["preview_token"], excluded=["not-a-real-key"])
            # 非法排除未造成任何归档或删除
            self.assertEqual(client.deleted, [])
            self.assertEqual(svc.store.stats()["items"], 0)


class ArchiveFinalSpaceTests(unittest.TestCase):
    """任务76：执行阶段最终确认空间。空间只是二次确认去向，不重新扫描、不使快照失效。"""

    def _service(self, client: TrackedMock, temp: str) -> archive.ArchiveService:
        cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
        return archive.ArchiveService(cfg, temp, client=client)

    def test_final_space_overrides_existing_space_without_rescan(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-final-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(3)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "项目·甲")
            self.assertEqual(preview["batch_total"], 3)
            # 已有空间 B；最终去向改为 B，覆盖预览空间 A
            svc.store.ensure_space("客户·乙")
            excluded = [preview["items"][0]["exclusion_key"]]
            excluded_uid = preview["items"][0]["uid"]
            remaining_uids = sorted(item["uid"] for item in preview["items"][1:])

            report = svc.run(preview["preview_token"], excluded=excluded, final_space="客户·乙")

            self.assertEqual(report["status"], "done")
            self.assertEqual(report["space"], "客户·乙")
            self.assertEqual(report["batch_total"], 3)
            self.assertEqual(report["excluded_count"], 1)
            self.assertEqual(report["remaining"], 2)
            self.assertEqual(report["local"]["saved"], 2)
            self.assertEqual(report["server"]["deleted"], 2)
            # job 绑定最终空间；邮件只保存到最终空间，预览空间 A 不落任何条目
            job = svc.store.get_job(report["job_id"])
            self.assertEqual(job["space_name"], "客户·乙")
            self.assertEqual(len(svc.store.search(space="客户·乙")), 2)
            self.assertEqual(svc.store.search(space="项目·甲"), [])
            # 引擎只看到剩余 UID：被排除邮件不取原文、不删除；执行阶段没有重新元数据扫描
            fetched_uids = sorted(uid for _folder, uid in client.raw_calls)
            self.assertEqual(fetched_uids, remaining_uids)
            self.assertNotIn(excluded_uid, fetched_uids)
            self.assertEqual(len(client.raw_calls), 2)
            self.assertEqual(client.full_calls, [])

    def test_final_space_new_space_is_created(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-final-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(2)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "项目·甲")

            report = svc.run(preview["preview_token"], final_space="项目·丙")

            self.assertEqual(report["space"], "项目·丙")
            self.assertEqual(report["local"]["saved"], 2)
            self.assertEqual(len(svc.store.search(space="项目·丙")), 2)
            self.assertEqual(svc.store.search(space="项目·甲"), [])
            self.assertIn("项目·丙", svc.store.existing_space_names())

    def test_invalid_or_blank_space_fails_without_consuming_token(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-final-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(2)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "项目·甲")
            token = preview["preview_token"]

            for bad in ["../穿越目录", "   ", "a:b*c"]:
                with self.assertRaises(common.QQMailError):
                    svc.run(token, final_space=bad)

            # 非法空间未吞掉有效 token：令牌仍未被消费，可再次取到同一快照
            retained = svc.store.consume_preview(token)
            self.assertEqual(retained["token"], token)
            self.assertEqual(len(retained["batch"]), 2)
            # 未建 job、未保存、未删服务器邮件
            self.assertEqual(client.deleted, [])
            self.assertEqual(svc.store.stats()["items"], 0)
            self.assertEqual(svc.store.get_job(""), None)

    def test_invalidated_preview_token_cannot_run(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-final-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(2)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "项目·甲")
            token = preview["preview_token"]

            result = svc.cancel_preview(token)
            self.assertTrue(result["invalidated"])

            # 后端已显式作废：旧令牌既不能执行，也不能再次取快照；不建 job/不保存/不删信
            with self.assertRaises(common.QQMailError):
                svc.run(token, final_space="项目·甲")
            with self.assertRaises(common.QQMailError):
                svc.store.consume_preview(token)
            self.assertEqual(client.deleted, [])
            self.assertEqual(svc.store.stats()["items"], 0)
            self.assertEqual(svc.store.get_job(""), None)

            # 不存在/已作废的令牌重复作废不报错
            self.assertFalse(svc.cancel_preview(token)["invalidated"])
            self.assertFalse(svc.cancel_preview("no-such-token")["invalidated"])

    def test_space_change_keeps_frozen_snapshot(self) -> None:
        with tempfile.TemporaryDirectory(prefix="tidywork-final-") as temp:
            cfg = common.Config(email="owner@qq.com", auth_code="abcdefghijklmnop")
            client = build_tracked(cfg, {"INBOX": make_many(4)})
            svc = self._service(client, temp)
            preview = svc.preview({"source": ["inbox"]}, "项目·甲")
            before = [item["uid"] for item in preview["items"]]

            report = svc.run(preview["preview_token"], final_space="客户·乙")

            # 快照条目与数量不变；空间改变不触发快照失效，也不纳入预览后新增邮件
            self.assertEqual(report["batch_total"], 4)
            self.assertEqual(report["remaining"], 4)
            self.assertEqual(report["space"], "客户·乙")
            after_uids = [r["uid"] for r in report["server"]["results"]]
            self.assertEqual(sorted(after_uids), sorted(before))


class ArchivePlanTests(unittest.TestCase):
    def test_date_only_never_infers_project(self) -> None:
        plan = archive.plan_from_text("把2026年收件箱和发件箱归档")
        self.assertEqual(plan["space"], "年度·2026")
        self.assertFalse(plan["needs_space"])

    def test_related_name_does_not_automatically_become_project(self) -> None:
        plan = archive.plan_from_text("把与“甲乙丙”有关的邮件归档")
        self.assertTrue(plan["needs_space"])
        self.assertEqual(plan["space"], "")
        self.assertEqual(plan["query"]["keyword"], "甲乙丙")

    def test_explicit_space_and_filters(self) -> None:
        plan = archive.plan_from_text("把近7天有附件的未读邮件归档到「事务·合同」")
        self.assertEqual(plan["space"], "事务·合同")
        self.assertEqual(plan["query"]["days"], 7)
        self.assertTrue(plan["query"]["has_attachment"])
        self.assertTrue(plan["query"]["unread"])


if __name__ == "__main__":
    unittest.main()
