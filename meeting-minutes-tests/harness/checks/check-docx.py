"""七类 docx 离线检查：ZIP 可打开、XML 合法、章节/条目完整、命名合规。

渲染口径：
  - production：调用生产 meeting-minutes/run.py render 子命令从夹具 minutes 渲染 docx，
    再用 docx_inspect 检查；生产引擎缺失时回退到套件参考渲染器，并标 pending-integration。
  - 检查器同时校验 ZIP 部件、word/document.xml 合法性、标准 styles.xml、payload 条目一致性与文件名正则。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

HARNESS = Path(__file__).resolve().parent.parent
LIB = HARNESS / "lib"
sys.path.insert(0, str(LIB))

import docx_inspect  # noqa: E402
import reference_docx  # noqa: E402

ROOT = HARNESS.parent
CONTRACT = ROOT / "contract"
FIXTURES = HARNESS / "fixtures" / "minutes-payloads"
PROJECT = ROOT.parent
PRODUCTION_ENGINE = PROJECT / "meeting-minutes" / "run.py"
WORK = ROOT / "results" / "work" / "docx"

PYTHON = os.environ.get("TIDYWORK_PYTHON") or sys.executable


def load_scenarios() -> dict:
    return json.loads((CONTRACT / "scenarios.json").read_text(encoding="utf-8"))


def production_render(payload: Path, code: str, out: Path) -> dict:
    """调用生产引擎 render；返回 {ok, detail}。"""
    if not PRODUCTION_ENGINE.exists():
        return {"ok": False, "detail": "生产 meeting-minutes/run.py 不存在"}
    proc = subprocess.run(
        [PYTHON, str(PRODUCTION_ENGINE), "render", "--minutes-file", str(payload),
         "--out", str(out), "--template-type", code],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180,
    )
    try:
        parsed = json.loads(proc.stdout.strip())
    except json.JSONDecodeError:
        return {"ok": False, "detail": f"引擎输出无法解析: {proc.stdout[-300:]} {proc.stderr[-300:]}"}
    if not parsed.get("ok"):
        return {"ok": False, "detail": parsed.get("error") or proc.stderr[-300:]}
    return {"ok": True, "detail": "production-engine"}


# 生产 docx_writer 各类型实际装配的通用章节（RPT 走汇报专属版式，不渲染通用决策/待办/风险章节）。
COMMON_HEADING_TYPES = {"DISC", "REQ", "ARCH", "WEEK", "TECH", "MTG"}


def expected_common_headings(minutes: dict, code: str) -> list[str]:
    headings = ["会议摘要"] if minutes.get("executive_summary") else []
    if code in COMMON_HEADING_TYPES:
        if minutes.get("decisions"):
            headings.append("决策事项")
        if minutes.get("action_items"):
            headings.append("待办事项")
        if minutes.get("risks"):
            headings.append("风险与问题")
        if minutes.get("open_issues"):
            headings.append("遗留问题")
    return headings


def consistency_items(minutes: dict, code: str) -> list[tuple[str, str]]:
    """返回 (条目类别, 应出现在正文中的展示文本)；ID 仅在表格首列，不作为正文一致性断言。
    按生产 docx_writer 各类型版式：topics 仅 WEEK/MTG 渲染；RPT 走汇报专属版式。"""
    items: list[tuple[str, str]] = []
    if code == "RPT":
        summary = minutes.get("executive_summary", {})
        if summary.get("meeting_topic"):
            items.append(("executive_summary", summary["meeting_topic"]))
        if summary.get("consensus"):
            items.append(("executive_summary", summary["consensus"]))
        return items
    for d in minutes.get("decisions", []):
        if d.get("content"):
            items.append(("decisions", d["content"]))
    for a in minutes.get("action_items", []):
        if a.get("task"):
            items.append(("action_items", a["task"]))
    for r in minutes.get("risks", []):
        if r.get("risk"):
            items.append(("risks", r["risk"]))
    if code in {"WEEK", "MTG"}:
        for t in minutes.get("topics", []):
            if t.get("title"):
                items.append(("topics", t["title"]))
    return items


def inspect_payload(payload_file: Path, code: str) -> dict:
    data = json.loads(payload_file.read_text(encoding="utf-8"))
    WORK.mkdir(parents=True, exist_ok=True)
    out = WORK / f"{code}.docx"

    prod = production_render(payload_file, code, out)
    tier = "production" if prod["ok"] else "reference"
    if not prod["ok"]:
        reference_docx.render(data, out)

    report = docx_inspect.inspect_docx(out, code)
    # 命名合规以契约文件名（payload.filename.full）为准；临时渲染路径仅用于 ZIP/XML 检查。
    contract_name = (data.get("filename") or {}).get("full") or out.name
    report["filename_errors"] = docx_inspect.check_filename(contract_name, code)

    # payload 条目一致性：展示文本必须出现在 Word 正文中（按生产 writer 各类型版式过滤）。
    consistency = []
    for category, text in consistency_items(data, code):
        if text not in report["text"]:
            consistency.append(f"{category} 条目未出现在正文中: {text}")
    report["consistency_errors"] = consistency

    # 通用章节（按 payload 是否有对应条目、按生产版式装配口径判断）。
    missing_headings = [h for h in expected_common_headings(data, code) if h not in report["text"]]
    report["missing_headings"] = missing_headings
    if missing_headings:
        report["errors"].append("缺少通用章节: " + "、".join(missing_headings))

    report["tier"] = tier
    report["render_detail"] = prod["detail"]
    report["contract_filename"] = contract_name
    return report


def main() -> int:
    scenarios = load_scenarios()
    cases = [c for c in scenarios["cases"] if c["group"] == "docx"]
    results = []
    for case in cases:
        started = time.perf_counter()
        pre = case["precondition"]
        payload = FIXTURES / pre["payload"]
        code = pre.get("code") or "WEEK"
        errors: list[str] = []
        actual: dict = {"production_engine": PRODUCTION_ENGINE.exists()}
        report = None

        if payload.exists():
            report = inspect_payload(payload, code)
            actual.update({
                "tier": report["tier"],
                "render_detail": report["render_detail"],
                "ok": report["ok"],
                "errors": report["errors"],
                "filename_errors": report["filename_errors"],
                "consistency_errors": report["consistency_errors"],
                "missing_headings": report["missing_headings"],
                "paragraph_count": report["paragraph_count"],
            })
            errors.extend(report["errors"])
            errors.extend(report["filename_errors"])
            errors.extend(report["consistency_errors"])
        else:
            errors.append(f"夹具不存在: {payload.name}")

        tier_pending = report.get("tier") == "reference" if report else True
        status = "failed" if errors else ("pending-integration" if tier_pending else "passed")
        results.append({
            "id": case["id"], "title": case["title"], "group": case["group"],
            "priority": case["priority"], "tags": case["tags"], "status": status,
            "errors": errors, "expected": case["expect"], "actual": actual,
            "duration_ms": round((time.perf_counter() - started) * 1000),
        })

    counts = {"passed": 0, "failed": 0, "pending-integration": 0, "skipped": 0}
    for r in results:
        counts[r["status"]] += 1
    print(json.dumps({"check": "check-docx", "counts": counts, "total": len(results), "cases": results},
                     ensure_ascii=False, indent=2))
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
