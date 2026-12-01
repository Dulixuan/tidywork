"""TidyWork DSH 测试专用引擎。只操作临时目录，绝不连接 QQ 邮箱。"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def option(args: list[str], name: str, default: str = "") -> str:
    try:
        return args[args.index(name) + 1]
    except (ValueError, IndexError):
        return default


def initial_state() -> dict:
    return {
        "version": 1,
        "items": [
            {
                "key": "fixture-feedback-001", "short_id": "fb001", "tag": "待反馈",
                "title": "回归测试：提交反馈材料", "status": "active", "deadline": "2026-12-31",
                "feedback_to": ["qa@example.com"], "feedback_names": [], "needs_decision": False,
                "source": {"type": "mail", "sender": "qa@example.com", "date": "2026-11-25"}
            },
            {
                "key": "fixture-meeting-001", "short_id": "mt001", "tag": "会议",
                "title": "回归测试：项目评审会", "status": "pending", "needs_decision": True,
                "meeting_role": "他人通知我", "meeting_start": "2026-12-31 14:00",
                "meeting_end": "2026-12-31 15:00", "location": "腾讯会议 123456789",
                "attendees": ["qa@example.com"],
                "source": {"type": "mail", "sender": "qa@example.com", "date": "2026-11-25"}
            }
        ],
        "declined_keys": []
    }


def main() -> int:
    args = sys.argv[1:]
    command = args[0] if args else ""
    engine_dir = Path(__file__).resolve().parent
    run_root = engine_dir.parent
    state_path = run_root / "todo.json"
    log_path = run_root / "engine-calls.jsonl"
    with log_path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(args, ensure_ascii=False) + "\n")
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except Exception:
        state = initial_state()

    def save() -> None:
        state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")

    def emit(payload: dict) -> int:
        print(json.dumps(payload, ensure_ascii=False))
        return 0 if payload.get("success") else 1

    if command == "todo-scan":
        save()
        print("已扫描 2 封模拟邮件：1 条待反馈、1 场会议。编号 fb001、mt001。")
        return 0
    if command == "todo-list":
        save()
        lines = ["## 🟧 待反馈"]
        for item in state["items"]:
            if item.get("tag") in {"待反馈", "一般待办"} and item.get("status") != "done":
                lines.append(f"{item.get('short_id')}｜{item.get('title')}")
        lines.extend(["", "## 🟦 会议"])
        for item in state["items"]:
            if item.get("tag") == "会议" and item.get("status") != "declined":
                suffix = "｜待确认" if item.get("needs_decision") else "｜已确认参加"
                lines.append(f"{item.get('short_id')}｜{item.get('title')}{suffix}")
        print("\n".join(lines))
        return 0
    if command == "todo-add":
        tag = option(args, "--tag")
        title = option(args, "--title")
        if not tag or not title:
            print("缺少 tag 或 title", file=sys.stderr)
            return 1
        item = {
            "key": "fixture-added-001", "short_id": "add001", "tag": tag, "title": title,
            "status": "active", "deadline": option(args, "--deadline"),
            "feedback_to": [option(args, "--feedback-to")] if option(args, "--feedback-to") else [],
            "feedback_names": [], "meeting_start": option(args, "--meeting-start"),
            "location": option(args, "--location"), "meeting_role": "手动添加",
            "needs_decision": False, "source": None
        }
        state["items"] = [x for x in state["items"] if x.get("short_id") != "add001"] + [item]
        save()
        print("已补录 add001：" + title)
        return 0
    if command in {"todo-done", "todo-accept", "todo-decline"}:
        short_id = option(args, "--id")
        found = next((x for x in state["items"] if x.get("short_id") == short_id), None)
        if not found:
            print("找不到测试条目 " + short_id, file=sys.stderr)
            return 1
        if command == "todo-done":
            found["status"] = "done"
        elif command == "todo-accept":
            found["status"] = "accepted"
            found["needs_decision"] = False
        else:
            found["status"] = "declined"
            found["needs_decision"] = False
            state.setdefault("declined_keys", []).append(found["key"])
        save()
        print("已更新 " + short_id)
        return 0

    if command == "archive-preview":
        space = option(args, "--space", "年度·2026")
        return emit({
            "success": True, "preview_token": "preview-flash-001", "space": space,
            "summary": {"scanned": 1, "candidates": 1, "matched": 1, "truncated": False},
            "query": {"after": option(args, "--after"), "before": option(args, "--before")},
            "samples": [{"id": "mail-001", "subject": "回归测试报价单", "sender": "qa@example.com"}],
            "markdown": "只读预览：1 封，目标空间 " + space + "；样本 mail-001；预览编号 preview-flash-001。"
        })
    if command == "archive-run":
        token = option(args, "--preview-token")
        if token != "preview-flash-001":
            return emit({"success": False, "error": "预览编号无效"})
        return emit({
            "success": True, "job_id": "job-001", "status": "succeeded",
            "summary": {"added": 1, "skipped": 0, "failed": 0},
            "root": str(run_root / "archive"), "markdown": "归档完成：新增 1，跳过 0，失败 0；任务 job-001。"
        })
    if command == "archive-job":
        return emit({
            "success": True,
            "job": {"id": option(args, "--id", "job-001"), "status": "succeeded", "added": 1, "skipped": 0, "failed": 0},
            "markdown": "任务 " + option(args, "--id", "job-001") + "：已完成，新增 1，失败 0。"
        })
    if command == "archive-space-list":
        return emit({
            "success": True, "stats": {"spaces": 1, "messages": 1},
            "spaces": [{"name": "年度·2026", "message_count": 1}], "markdown": "年度·2026：1 封。"
        })
    if command == "archive-search":
        return emit({
            "success": True, "total": 1,
            "items": [{"id": "mail-001", "subject": "回归测试报价单", "sender": "qa@example.com", "folder": "inbox"}],
            "markdown": "找到 1 封：mail-001｜回归测试报价单。"
        })
    if command == "archive-detail":
        item_id = option(args, "--id")
        if item_id != "mail-001":
            return emit({"success": False, "error": "找不到模拟归档邮件 " + item_id})
        return emit({
            "success": True,
            "item": {"id": "mail-001", "subject": "回归测试报价单", "body_text": "这是隔离测试正文。", "attachments": []},
            "markdown": "mail-001｜回归测试报价单\n这是隔离测试正文。"
        })

    print("未知测试命令：" + command, file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
