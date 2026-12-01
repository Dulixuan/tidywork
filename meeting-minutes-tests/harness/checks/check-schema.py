# -*- coding: utf-8 -*-
"""统一 minutes JSON 校验基线（离线严格 Schema）。

- 七类完整夹具必须通过 contract/minutes-schema.json 严格校验；
- 缺字段 / 类型非法夹具必须被拒绝；
- 生产 Python 引擎的校验口径见 check-generation 的 GEN-004/005（真实 validate 子命令）。
本脚本只跑离线严格基线，不调用模型、不写真实数据。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = HERE.parent / "lib"
sys.path.insert(0, str(LIB))

import minutes_validator  # noqa: E402

FIXTURES = HERE.parent / "fixtures" / "minutes-payloads"

COMPLETE = [
    ("MM-SCH-001", "DISC 完整 minutes 通过统一 JSON 校验", "disc-complete.json", "DISC"),
    ("MM-SCH-002", "REQ 完整 minutes 通过统一 JSON 校验", "req-complete.json", "REQ"),
    ("MM-SCH-003", "ARCH 完整 minutes 通过统一 JSON 校验", "arch-complete.json", "ARCH"),
    ("MM-SCH-004", "WEEK 完整 minutes 通过统一 JSON 校验", "week-complete.json", "WEEK"),
    ("MM-SCH-005", "TECH 完整 minutes 通过统一 JSON 校验", "tech-complete.json", "TECH"),
    ("MM-SCH-006", "RPT 完整 minutes 通过统一 JSON 校验", "rpt-complete.json", "RPT"),
    ("MM-SCH-007", "MTG 完整 minutes 通过统一 JSON 校验", "mtg-complete.json", "MTG"),
]
INVALID = [
    ("MM-SCH-008", "缺字段 minutes 必须被严格校验拒绝", "missing-fields.json", "missing-fields"),
    ("MM-SCH-009", "列表字段类型非法必须被严格校验拒绝", "bad-types.json", "bad-types"),
]


def make_case(case_id: str, title: str, group: str) -> dict:
    return {
        "id": case_id,
        "title": title,
        "group": group,
        "priority": "P1",
        "tags": ["schema", "validation"],
        "probe": {"available": True, "detail": "离线严格 Schema 基线"},
        "status": "active",
        "errors": [],
        "expected": None,
        "actual": None,
        "duration_ms": 0,
    }


def main() -> int:
    cases: list[dict] = []

    for case_id, title, file_name, code in COMPLETE:
        started = time.perf_counter()
        case = make_case(case_id, title, "schema")
        result = minutes_validator.validate_file(FIXTURES / file_name)
        case["actual"] = {"fixture": file_name, "tier": "schema-baseline",
                          "ok": result["ok"], "errors": result["errors"]}
        case["expected"] = {"ok": True}
        if not result["ok"]:
            case["errors"].append("完整夹具未通过严格 Schema: " + "；".join(result["errors"]))
        case["status"] = "failed" if case["errors"] else "passed"
        case["duration_ms"] = round((time.perf_counter() - started) * 1000)
        cases.append(case)

    for case_id, title, file_name, _label in INVALID:
        started = time.perf_counter()
        case = make_case(case_id, title, "schema")
        result = minutes_validator.validate_file(FIXTURES / file_name)
        case["actual"] = {"fixture": file_name, "tier": "schema-baseline",
                          "ok": result["ok"], "errors": result["errors"]}
        case["expected"] = {"ok": False}
        if result["ok"]:
            case["errors"].append("非法夹具被严格 Schema 放行，校验存在漏洞")
        case["status"] = "failed" if case["errors"] else "passed"
        case["duration_ms"] = round((time.perf_counter() - started) * 1000)
        cases.append(case)

    counts = {"passed": 0, "failed": 0, "pending-integration": 0, "skipped": 0}
    for c in cases:
        counts[c["status"]] += 1

    report = {"check": "check-schema", "counts": counts, "total": len(cases), "cases": cases}
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
