#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""会议纪要第一阶段离线测试运行器（一命令执行）。

用法:
    python run_minutes_tests.py                # 全部离线检查
    python run_minutes_tests.py --group upload # 按分组过滤
    python run_minutes_tests.py --case MM-ELIG-001
    python run_minutes_tests.py --strict-pending   # 待联调也算失败（联调收尾阶段用）
    python run_minutes_tests.py --with-legacy       # 额外执行既有 DSH 契约回归套件

隔离策略:
  - 所有写入落在 results/work/<run>/ 下的隔离 TIDYWORK_DATA_DIR；
  - 模型/转写：成功路径由生产离线替身（TIDYWORK_MINUTES_OFFLINE=1，按需开启）覆盖；
    harness/stubs/* 为兜底对照参考；失败路径保持替身关闭，走真实依赖/配置缺失分支；
  - 不访问真实模型额度、音频云服务、建会、邮件或真实 notes.json/meetings.json。

退出码: 0 无 failed；1 存在 failed（或 --strict-pending 下存在 pending-integration）；2 环境/资产错误。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HARNESS = ROOT / "harness"
CHECKS = HARNESS / "checks"
RESULTS = ROOT / "results"
CONTRACT = ROOT / "contract"
PROJECT = ROOT.parent

# 既有回归基线（来自 DSH工具测试用例 manifest/suite，只读引用，不在本套件内修改）。
BASELINE_TOOL_COUNT = 16
LEGACY_CONTRACT_CASES = 26
LEGACY_UI_CHECKS = 67


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def validate_catalog(scenarios: dict) -> list[str]:
    errors = []
    ids = [c["id"] for c in scenarios["cases"]]
    if len(ids) != len(set(ids)):
        errors.append("用例 ID 重复")
    valid_groups = {"eligibility", "upload", "confirm", "classification", "templates",
                    "generation", "docx", "persistence", "download", "idempotency",
                    "reload", "cleanup", "client-state", "regression", "e2e", "tools", "schema",
                    "project-weekly", "incremental"}
    for c in scenarios["cases"]:
        if c["group"] not in valid_groups:
            errors.append(f"{c['id']} 分组非法: {c['group']}")
        probe = c.get("probe", {})
        if probe.get("kind") not in {"none", "tool", "route", "engine", "client"}:
            errors.append(f"{c['id']} 探针类型非法: {probe.get('kind')}")
    return errors


def build_env(work_dir: Path) -> dict[str, str]:
    env = os.environ.copy()
    data_dir = work_dir / "data"
    env["TIDYWORK_DATA_DIR"] = str(data_dir)
    env["DSH_HOME"] = str(work_dir / "dsh-home")
    env["DSH_PROFILE"] = "minutes-test"
    # 生产离线替身开关（TIDYWORK_MINUTES_OFFLINE）默认关闭：
    # 转写成功/模型抽取类用例由对应检查脚本按需开启；
    # 失败路径（依赖缺失、模型不可用）保持关闭，走真实可操作错误分支。
    env["TIDYWORK_MINUTES_OFFLINE"] = os.environ.get("TIDYWORK_MINUTES_OFFLINE", "")
    env["TIDYWORK_PLUGIN_ENTRY"] = str(PROJECT / "dsh-plugin" / "plugin" / "lib" / "index.js")
    # 引擎目录固定为源码项目，避免继承用户环境中已安装插件目录的旧 Python 副本。
    env["TIDYWORK_ENGINE_DIR"] = str(PROJECT / "engine")
    env["TIDYWORK_MINUTES_DIR"] = str(PROJECT / "meeting-minutes")
    # 纪要引擎解释器固定为本测试系统 Python（未装 faster-whisper）：
    # 离线失败路径确定性走 ASR_DEPENDENCY_MISSING，避免误用装有真实 ASR 的项目 .venv 触发模型下载/推理挂起。
    # classify/validate/render 仅用标准库，系统 Python 可正常执行。
    env["TIDYWORK_MINUTES_PYTHON"] = sys.executable
    env["PYTHONUTF8"] = "1"
    return env


def run_check(script: Path, env: dict[str, str], node: str, python: str) -> dict:
    started = time.perf_counter()
    if script.suffix == ".mjs":
        cmd = [node, str(script)]
    else:
        cmd = [python, str(script)]
    try:
        proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=180, env=env)
    except subprocess.TimeoutExpired:
        return {"check": script.stem, "status": "failed", "error": "执行超时", "cases": []}
    # 取 stdout 中第一个 '{' 到最后一个 '}' 之间的 JSON（脚本前置日志行不是 JSON）。
    payload = None
    text = proc.stdout
    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        try:
            payload = json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            payload = None
    if payload is None:
        return {"check": script.stem, "status": "failed", "error": "无法解析输出",
                "stdout": proc.stdout[-2000:], "stderr": proc.stderr[-2000:], "cases": []}
    if isinstance(payload, str):
        payload = {"text": payload}
    if not isinstance(payload, dict):
        payload = {"value": payload}
    payload["returncode"] = proc.returncode
    payload["stderr"] = proc.stderr[-2000:]
    payload["duration_s"] = round(time.perf_counter() - started, 3)
    return payload


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--group", action="append", help="只执行指定分组，可重复")
    parser.add_argument("--case", action="append", help="只执行指定用例 ID，可重复")
    parser.add_argument("--strict-pending", action="store_true", help="pending-integration 计为失败")
    parser.add_argument("--with-legacy", action="store_true", help="额外执行既有 DSH 契约回归套件")
    parser.add_argument("--node", default=os.environ.get("TIDYWORK_NODE", "node"))
    parser.add_argument("--python", default=os.environ.get("TIDYWORK_PYTHON", "python"))
    parser.add_argument("--report-name", default="minutes-report")
    args = parser.parse_args()

    scenarios = load_json(CONTRACT / "scenarios.json")
    catalog_errors = validate_catalog(scenarios)

    run_id = datetime.now(timezone.utc).astimezone().strftime("%Y%m%d-%H%M%S")
    work_dir = RESULTS / "work" / run_id
    work_dir.mkdir(parents=True, exist_ok=True)
    env = build_env(work_dir)

    check_scripts = sorted(CHECKS.glob("check-*.mjs")) + sorted(CHECKS.glob("check-*.py"))
    check_reports = []
    all_cases = []

    for script in check_scripts:
        report = run_check(script, env, args.node, args.python)
        cases = report.get("cases", [])
        if args.group:
            cases = [c for c in cases if c.get("group") in args.group]
        if args.case:
            cases = [c for c in cases if c.get("id") in args.case]
        if args.group or args.case:
            report["cases"] = cases
            report["counts"] = {k: sum(1 for c in cases if c["status"] == k) for k in
                                ["passed", "failed", "pending-integration", "skipped"]}
        check_reports.append(report)
        all_cases.extend(cases)

    legacy = None
    if args.with_legacy:
        legacy_runner = PROJECT / "DSH工具测试用例" / "run_contract_tests.py"
        if legacy_runner.is_file():
            proc = subprocess.run([args.python, str(legacy_runner)], cwd=str(PROJECT / "DSH工具测试用例"),
                                  capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300, env=env)
            legacy = {"returncode": proc.returncode, "tail": proc.stdout[-1500:], "stderr": proc.stderr[-1000:]}
        else:
            legacy = {"error": "既有契约套件不存在"}

    counts = {"passed": 0, "failed": 0, "pending-integration": 0, "skipped": 0}
    for c in all_cases:
        counts[c["status"]] = counts.get(c["status"], 0) + 1

    report = {
        "schema_version": "1.0",
        "suite_id": scenarios["suite_id"],
        "suite_version": scenarios["suite_version"],
        "started_at": datetime.now(timezone.utc).astimezone().isoformat(),
        "work_dir": str(work_dir),
        "offline": True,
        "offline_stub": {
            "enabled": env["TIDYWORK_MINUTES_OFFLINE"] == "1",
            "engine_dir": env.get("TIDYWORK_ENGINE_DIR", ""),
            "note": "生产离线替身由 TIDYWORK_MINUTES_OFFLINE 控制；harness/stubs/* 仅作兜底对照参考，不替代生产 stub。",
        },
        "target_model": scenarios["target_model"],
        "reasoning_effort": scenarios["reasoning_effort"],
        "catalog_errors": catalog_errors,
        "summary": {
            "total": len(all_cases),
            **counts,
            "duration_s": None,
        },
        "checks": [{"check": r.get("check", script.stem), "status": r.get("status", "ok"), "counts": r.get("counts", {}),
                     "cases": r.get("cases", []), "error": r.get("error"), "stderr": r.get("stderr")}
                    for r, script in zip(check_reports, check_scripts)],
        "cases": all_cases,
        "legacy": legacy,
        "safety": "所有邮件、清单、归档、会议写入均指向隔离临时目录；未连接 QQ 邮箱，未调用真实模型/音频云服务，未建会、未发邮件，未读写真实 notes.json/meetings.json。",
        "baseline": {"legacy_contract_cases": LEGACY_CONTRACT_CASES, "legacy_ui_checks": LEGACY_UI_CHECKS,
                     "baseline_tools": BASELINE_TOOL_COUNT},
    }

    RESULTS.mkdir(exist_ok=True)
    (RESULTS / f"{args.report_name}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    # Markdown 摘要
    lines = [
        "# 会议纪要离线测试报告", "",
        f"- 时间：{report['started_at']}",
        f"- 工作目录：`{work_dir}`",
        f"- 离线替身：{'启用' if report['offline_stub']['enabled'] else '未启用（按用例按需开启）'}",
        f"- 目标模型：`{report['target_model']}`（{report['reasoning_effort']}）",
        f"- 结果：**{counts['passed']} 通过 / {counts['failed']} 失败 / {counts['pending-integration']} 待联调 / {counts['skipped']} 跳过 / {len(all_cases)} 总计**",
        "", "| 用例 | 分组 | 结果 | 说明 |", "|---|---|---|---|",
    ]
    for c in all_cases:
        note = "；".join(c.get("errors", [])) if c.get("errors") else "通过"
        lines.append(f"| {c['id']} {c['title']} | {c['group']} | {c['status']} | {note} |")
    if catalog_errors:
        lines.extend(["", "## 目录校验错误", ""] + ["- " + e for e in catalog_errors])
    (RESULTS / f"{args.report_name}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(json.dumps({"total": len(all_cases), **counts}, ensure_ascii=False))
    if catalog_errors:
        for e in catalog_errors:
            print("CATALOG:", e, file=sys.stderr)
    failed = counts["failed"] > 0
    pending = counts["pending-integration"] > 0
    if catalog_errors:
        return 2
    if failed or (args.strict_pending and pending):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
