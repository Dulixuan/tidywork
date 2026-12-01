"""4.8.1「项目例会 / REG」docx 离线专项（MM-PW-008 / 009 / 010）。

渲染口径与 check-docx 一致：优先调用生产 meeting-minutes/run.py render 子命令，
生产引擎缺失时回退参考渲染器并标 pending-integration；全部为离线夹具，不调用真实模型。

覆盖：
  008 当前结构生成 Word：含 项目例会 / 一、项目进展 / 下一步重点；
      不含 本周进展 / 下周重点 / 项目周会 旧模板痕迹；契约文件名 REG 前缀。
  009 缺输入不虚构：负责人/截止日期/进度/决策/风险缺失时保留占位，
      不编造人名、额外日期、进度条目或决策。
  010 讨论要点、待办事项、风险、遗留问题在 Word 中完整呈现。
"""
from __future__ import annotations

import json
import os
import re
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

LEGACY_HEADINGS = ["本周进展", "下周重点", "项目周会"]
NEW_MARKERS_COMPLETE = ["项目例会", "一、项目进展", "下一步重点"]


def load_scenarios() -> dict:
    return json.loads((CONTRACT / "scenarios.json").read_text(encoding="utf-8"))


def production_render(payload: Path, code: str, out: Path) -> dict:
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


def render_inspect(payload: Path, code: str, out_name: str) -> tuple[dict, dict]:
    WORK.mkdir(parents=True, exist_ok=True)
    out = WORK / out_name
    prod = production_render(payload, code, out)
    data = json.loads(payload.read_text(encoding="utf-8"))
    tier = "production" if prod["ok"] else "reference"
    if not prod["ok"]:
        reference_docx.render(data, out)
    report = docx_inspect.inspect_docx(out, code)
    contract_name = (data.get("filename") or {}).get("full") or out.name
    report["filename_errors"] = docx_inspect.check_filename(contract_name, code)
    report["tier"] = tier
    report["render_detail"] = prod["detail"]
    report["contract_filename"] = contract_name
    return data, report


def case_result(case: dict, errors: list[str], actual: dict, tier: str) -> dict:
    status = "failed" if errors else ("pending-integration" if tier == "reference" else "passed")
    return {
        "id": case["id"], "title": case["title"], "group": case["group"],
        "priority": case["priority"], "tags": case["tags"], "status": status,
        "errors": errors, "expected": case["expect"], "actual": actual,
        "duration_ms": 0,
    }


def check_008(case: dict) -> dict:
    payload = FIXTURES / "week-complete.json"
    errors: list[str] = []
    data, report = render_inspect(payload, "WEEK", "pw-week-complete.docx")
    text = report.get("text", "")
    for marker in NEW_MARKERS_COMPLETE:
        if marker not in text:
            errors.append(f"新结构正文缺少标记: {marker}")
    for legacy in LEGACY_HEADINGS:
        if legacy in text:
            errors.append(f"正文残留旧模板痕迹: {legacy}")
    errors.extend(report["errors"])
    errors.extend(report["filename_errors"])
    filename = report["contract_filename"]
    if not filename.startswith("REG－"):
        errors.append(f"新文件名应为 REG 前缀，实际: {filename}")
    if "WEEK－" in filename:
        errors.append("新文件名不得沿用旧 WEEK 前缀")
    actual = {
        "tier": report["tier"], "render_detail": report["render_detail"],
        "ok": report["ok"], "filename": filename,
        "missing_markers": [m for m in NEW_MARKERS_COMPLETE if m not in text],
        "legacy_traces": [m for m in LEGACY_HEADINGS if m in text],
    }
    return case_result(case, errors, actual, report["tier"])


def check_009(case: dict) -> dict:
    payload = FIXTURES / "week-minimal.json"
    errors: list[str] = []
    data, report = render_inspect(payload, "WEEK", "pw-week-minimal.docx")
    text = report.get("text", "")
    # 占位语义必须保留，不得留空后被补全为虚构内容。
    if "待确认" not in text and "—" not in text:
        errors.append("缺输入时应保留待确认/—占位标记")
    # 不得出现夹具参会人之外的虚构负责人姓名。
    for fabricated in ["王工", "李经理", "张工", "赵总"]:
        if fabricated in text:
            errors.append(f"出现夹具之外的虚构负责人: {fabricated}")
    # 日期只能来自会议时间 2026-08-24，不得编造截止日期。
    dates = set(re.findall(r"\d{4}-\d{2}-\d{2}", text))
    unexpected_dates = sorted(d for d in dates if d != "2026-08-24")
    if unexpected_dates:
        errors.append(f"出现未在输入中给出的虚构日期: {unexpected_dates}")
    # 空列表章节不应被装配成虚构条目。
    for heading in ["决策事项", "待办事项", "风险与问题", "一、项目进展"]:
        if heading in text:
            errors.append(f"输入为空时不应渲染章节: {heading}")
    errors.extend(report["errors"])
    actual = {
        "tier": report["tier"], "render_detail": report["render_detail"],
        "ok": report["ok"], "dates": sorted(dates),
        "placeholders_present": ("待确认" in text or "—" in text),
    }
    return case_result(case, errors, actual, report["tier"])


def check_010(case: dict) -> dict:
    payload = FIXTURES / "week-complete.json"
    errors: list[str] = []
    data, report = render_inspect(payload, "WEEK", "pw-week-complete.docx")
    text = report.get("text", "")
    expected = {
        "讨论要点": "讨论要点",
        "待办事项": "待办事项",
        "待办任务": "输出文档格式归一化方案第一版",
        "风险与问题": "风险与问题",
        "风险条目": "客户未在月底前确认字段口径，导致接口联调延后",
        "遗留问题": "遗留问题",
        "遗留条目": "接口字段口径需客户方确认",
        "决策事项": "决策事项",
        "决策条目": "先做文档格式归一化，再重新抽样验证，目标准确率 95%",
    }
    for label, needle in expected.items():
        if needle not in text:
            errors.append(f"完整性断言缺失 {label}: {needle}")
    errors.extend(report["errors"])
    actual = {"tier": report["tier"], "render_detail": report["render_detail"], "ok": report["ok"]}
    return case_result(case, errors, actual, report["tier"])


def main() -> int:
    scenarios = load_scenarios()
    by_id = {c["id"]: c for c in scenarios["cases"] if c["group"] == "project-weekly"}
    results: list[dict] = []
    started_total = time.perf_counter()

    for case_id, checker in [("MM-PW-008", check_008), ("MM-PW-009", check_009), ("MM-PW-010", check_010)]:
        case = by_id[case_id]
        t0 = time.perf_counter()
        try:
            result = checker(case)
        except Exception as exc:  # noqa: BLE001
            result = case_result(case, [f"执行异常: {exc!r}"], {"exception": str(exc)}, "reference")
        result["duration_ms"] = round((time.perf_counter() - t0) * 1000)
        results.append(result)

    counts = {"passed": 0, "failed": 0, "pending-integration": 0, "skipped": 0}
    for r in results:
        counts[r["status"]] += 1
    print(json.dumps(
        {"check": "check-project-weekly-docx", "counts": counts, "total": len(results), "cases": results},
        ensure_ascii=False, indent=2))
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
