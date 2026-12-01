"""执行 TidyWork DSH 确定性契约测试；全程使用隔离模拟引擎。"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from migration_config import Settings, load_settings

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent  # 向后兼容；实际运行使用 Settings.workspace。
HARNESS = ROOT / "harness"
RESULTS = ROOT / "results"


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_mock_module():
    path = HARNESS / "mock-run.py"
    spec = importlib.util.spec_from_file_location("tidywork_mock_engine", path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(module)
    return module


def run_registered_tools(settings: Settings | None = None) -> dict:
    settings = settings or load_settings()
    env = os.environ.copy()
    env.update(settings.plugin_env())
    proc = subprocess.run(
        [settings.node, str(HARNESS / "list-tools.mjs")], cwd=settings.workspace,
        capture_output=True, text=True, encoding="utf-8", timeout=60, env=env
    )
    if proc.returncode != 0:
        raise RuntimeError("读取工具注册表失败: " + proc.stderr)
    return json.loads(proc.stdout.strip().splitlines()[-1])


def validate_suite(suite: dict, manifest: dict, registered: list[str]) -> list[str]:
    errors = []
    ids = [case.get("id") for case in suite.get("cases", [])]
    if len(ids) != len(set(ids)):
        errors.append("用例 ID 存在重复")
    manifest_tools = [item["name"] for item in manifest.get("tools", [])]
    if manifest.get("tool_count") != len(manifest_tools):
        errors.append("manifest.tool_count 与 tools 数量不一致")
    if set(manifest_tools) != set(registered):
        errors.append("manifest 与插件注册工具不一致: manifest-only=" + str(sorted(set(manifest_tools)-set(registered))) + "; registered-only=" + str(sorted(set(registered)-set(manifest_tools))))
    contract_tools = {tool for case in suite["cases"] if case["driver"] == "contract" for tool in case["tools"]}
    missing = set(registered) - contract_tools
    if missing:
        errors.append("以下启用工具缺少契约用例: " + ", ".join(sorted(missing)))
    unknown = contract_tools - set(registered)
    if unknown:
        errors.append("契约用例引用未注册工具: " + ", ".join(sorted(unknown)))
    for case in suite["cases"]:
        if case["driver"] == "contract" and not case.get("calls"):
            errors.append(case["id"] + " 缺少 calls")
        if case["driver"] == "dsh_headless" and not case.get("turns"):
            errors.append(case["id"] + " 缺少 turns")
    return errors


def contains_nested(value, needle: str) -> bool:
    return needle in json.dumps(value, ensure_ascii=False)


def subset_errors(actual, expected, path="draft.fields") -> list[str]:
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return [f"{path} 期望对象，实际={actual!r}"]
        errors = []
        for key, value in expected.items():
            if key not in actual:
                errors.append(f"{path}.{key} 缺失")
            else:
                errors.extend(subset_errors(actual[key], value, f"{path}.{key}"))
        return errors
    return [] if actual == expected else [f"{path} 期望={expected!r}，实际={actual!r}"]


def assert_call(call: dict, actual: dict) -> list[str]:
    errors = []
    expect = call.get("expect", {})
    response = actual.get("response", {})
    response_text = str(response.get("text", response.get("result", "")))
    if "ok" in expect and response.get("ok") is not expect["ok"]:
        errors.append(f"ok 期望 {expect['ok']}，实际 {response.get('ok')}；返回={response_text}")
    if expect.get("text_contains") and expect["text_contains"] not in response_text:
        errors.append("返回文本缺少: " + expect["text_contains"])
    if "engine_calls" in expect and actual.get("engine_calls_added") != expect["engine_calls"]:
        errors.append(f"引擎调用次数期望 {expect['engine_calls']}，实际 {actual.get('engine_calls_added')}")
    if "engine_args" in expect and actual.get("last_engine_args") != expect["engine_args"]:
        errors.append("引擎参数不一致；期望=" + json.dumps(expect["engine_args"], ensure_ascii=False) + "；实际=" + json.dumps(actual.get("last_engine_args"), ensure_ascii=False))
    draft = actual.get("draft") or {}
    if expect.get("draft_kind") and draft.get("kind") != expect["draft_kind"]:
        errors.append(f"草稿 kind 期望 {expect['draft_kind']}，实际 {draft.get('kind')}")
    if expect.get("draft_raw_text_contains") and expect["draft_raw_text_contains"] not in str(draft.get("raw_text", "")):
        errors.append("草稿 raw_text 缺少: " + expect["draft_raw_text_contains"])
    if "draft_fields" in expect:
        errors.extend(subset_errors(draft.get("fields"), expect["draft_fields"]))
    for key in expect.get("draft_fields_absent", []):
        if key in (draft.get("fields") or {}):
            errors.append(f"草稿 fields 不应包含 {key}")
    return errors


def execute_case(case: dict, mock_module, settings: Settings) -> dict:
    started = time.perf_counter()
    work = RESULTS / "contract-work" / case["id"]
    if work.exists():
        shutil.rmtree(work)
    engine_dir = work / "engine"
    data_dir = work / "workspace" / "data"
    engine_dir.mkdir(parents=True)
    data_dir.mkdir(parents=True)
    shutil.copy2(HARNESS / "mock-run.py", engine_dir / "run.py")
    (work / "todo.json").write_text(json.dumps(mock_module.initial_state(), ensure_ascii=False, indent=2), encoding="utf-8")

    env = os.environ.copy()
    env.update(settings.plugin_env())
    env["TIDYWORK_ENGINE_DIR"] = str(engine_dir)
    env["DSH_HOME"] = str(work / "dsh-home")
    env["DSH_PROFILE"] = "contract"
    env["TIDYWORK_DATA_DIR"] = str(data_dir)
    env["TIDYWORK_TEST_RUN_ROOT"] = str(work)
    env["PYTHONUTF8"] = "1"
    proc = subprocess.run(
        [settings.node, str(HARNESS / "run-contract-case.mjs")], cwd=settings.workspace,
        input=json.dumps({"calls": case["calls"]}, ensure_ascii=False),
        capture_output=True, text=True, encoding="utf-8", timeout=120, env=env
    )
    case_result = {
        "id": case["id"], "title": case["title"], "group": case["group"],
        "priority": case["priority"], "tools": case["tools"],
        "work_dir": str(work), "status": "failed", "errors": [], "calls": [],
    }
    if proc.returncode != 0:
        case_result["errors"].append("Node 执行失败: " + (proc.stderr or proc.stdout))
        case_result["duration_s"] = round(time.perf_counter() - started, 3)
        return case_result
    try:
        payload = json.loads(proc.stdout.strip().splitlines()[-1])
    except Exception as exc:
        case_result["errors"].append("无法解析执行结果: " + str(exc) + "; stdout=" + proc.stdout)
        case_result["duration_s"] = round(time.perf_counter() - started, 3)
        return case_result

    for call, actual in zip(case["calls"], payload.get("results", [])):
        errors = assert_call(call, actual)
        case_result["calls"].append({**actual, "status": "passed" if not errors else "failed", "errors": errors})
        case_result["errors"].extend(errors)
    if len(payload.get("results", [])) != len(case["calls"]):
        case_result["errors"].append("实际调用数量与用例不一致")
    for filename, needles in case.get("expect_files", {}).items():
        value = payload.get("files", {}).get(filename)
        if value is None:
            case_result["errors"].append("缺少同步文件: " + filename)
        for needle in needles:
            if not contains_nested(value, needle):
                case_result["errors"].append(f"{filename} 缺少 {needle}")
    case_result["files"] = payload.get("files", {})
    case_result["status"] = "passed" if not case_result["errors"] else "failed"
    case_result["duration_s"] = round(time.perf_counter() - started, 3)
    return case_result


def write_reports(report: dict, stem: str) -> None:
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / f"{stem}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = report["summary"]
    lines = [
        "# TidyWork DSH 契约测试报告", "",
        f"- 时间：{report['started_at']}",
        f"- 目标插件：`{report['plugin_entry']}`",
        f"- 隔离策略：模拟邮箱引擎 + 每用例独立工作目录；未连接 QQ 邮箱。",
        f"- 结果：**{summary['passed']} 通过 / {summary['failed']} 失败 / {summary['total']} 总计**",
        f"- 总耗时：{summary['duration_s']} 秒", "",
        "| 用例 | 分组 | 结果 | 耗时（秒） | 说明 |",
        "|---|---|---|---:|---|",
    ]
    for case in report["cases"]:
        note = "；".join(case["errors"]) if case["errors"] else "通过"
        lines.append(f"| {case['id']} {case['title']} | {case['group']} | {'通过' if case['status']=='passed' else '失败'} | {case['duration_s']} | {note} |")
    ui_contract = report.get("ui_contract", {})
    lines.extend(["", "## UI / 导航 / 会议 API 契约", "", f"- 状态：**{ui_contract.get('status', '未执行')}**"])
    for check_name in ui_contract.get("checks", []):
        lines.append(f"- 通过：{check_name}")
    if ui_contract.get("status") != "passed":
        lines.append(f"- 错误：`{ui_contract.get('stderr') or ui_contract.get('error') or ui_contract.get('stdout')}`")
    if report.get("sync_errors"):
        lines.extend(["", "## 同步校验错误", ""] + ["- " + item for item in report["sync_errors"]])
    (RESULTS / f"{stem}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def run_ui_contract_tests(settings: dict[str, Any]) -> dict[str, Any]:
    """校验主/子表单、日期边界和真实会议 API，随契约套件一起迁移。"""
    scripts = [ROOT / "harness" / "check-todo-date-filters.mjs", ROOT / "harness" / "check-meeting-api.mjs", ROOT / "harness" / "check-meeting-edit-render.mjs", ROOT / "harness" / "check-meeting-invitees.mjs"]
    checks: list[str] = []
    for script in scripts:
        env = os.environ.copy()
        env["TIDYWORK_PLUGIN_ENTRY"] = str(settings.plugin_entry)
        proc = subprocess.run([str(settings.node), str(script)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, env=env)
        if proc.returncode != 0:
            return {"status": "failed", "script": script.name, "returncode": proc.returncode, "stdout": proc.stdout[-4000:], "stderr": proc.stderr[-4000:]}
        json_start = proc.stdout.find('{\n  "status"')
        if json_start < 0:
            return {"status": "failed", "script": script.name, "stdout": proc.stdout[-4000:], "stderr": proc.stderr[-4000:]}
        result = json.loads(proc.stdout[json_start:])
        if result.get("status") != "passed":
            return result
        checks.extend(result.get("checks", []))
    return {"status": "passed", "checks": checks}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", action="append", help="只执行指定用例 ID，可重复")
    parser.add_argument("--group", choices=["navigation", "mail", "archive", "system", "meeting"])
    parser.add_argument("--report-name", default="contract-report")
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--config", help="迁移配置文件，默认 migration.config.json")
    parser.add_argument("--plugin-entry", help="对方 DSH 中的 TidyWork 插件 index.js")
    parser.add_argument("--workspace", help="DSH 会话工作目录")
    args = parser.parse_args()
    settings = load_settings(args.config, {"plugin_entry": args.plugin_entry, "workspace": args.workspace})

    suite = load_json(ROOT / "suite.json")
    manifest = load_json(ROOT / "manifest.json")
    if args.list:
        for case in suite["cases"]:
            if case["driver"] == "contract":
                print(case["id"], case["title"])
        return 0
    started_at = datetime.now(timezone.utc).astimezone().isoformat()
    started = time.perf_counter()
    registry = run_registered_tools(settings)
    sync_errors = validate_suite(suite, manifest, registry["tools"])
    cases = [case for case in suite["cases"] if case["driver"] == "contract"]
    if args.case:
        selected = set(args.case)
        cases = [case for case in cases if case["id"] in selected]
    if args.group:
        cases = [case for case in cases if case["group"] == args.group]
    mock_module = load_mock_module()
    case_results = [execute_case(case, mock_module, settings) for case in cases] if not sync_errors else []
    ui_contract = run_ui_contract_tests(settings) if not sync_errors else {"status": "failed", "error": "套件同步校验失败，未执行 UI 契约测试"}
    passed = sum(case["status"] == "passed" for case in case_results)
    failed = sum(case["status"] != "passed" for case in case_results)
    report = {
        "schema_version": "1.0", "driver": "contract", "started_at": started_at,
        "plugin_entry": str(settings.plugin_entry), "workspace": str(settings.workspace),
        "migration_config": str(settings.config_path), "registered_tools": registry["tools"],
        "sync_errors": sync_errors,
        "summary": {"total": len(case_results), "passed": passed, "failed": failed, "duration_s": round(time.perf_counter()-started, 3)},
        "cases": case_results,
        "ui_contract": ui_contract,
        "safety": "所有邮件与归档写入均指向隔离模拟引擎；未连接 QQ 邮箱，未操作正式清单或归档。",
    }
    write_reports(report, args.report_name)
    print(json.dumps(report["summary"], ensure_ascii=False))
    if sync_errors:
        for error in sync_errors:
            print("SYNC:", error, file=sys.stderr)
    return 1 if sync_errors or failed or ui_contract.get("status") != "passed" else 0


if __name__ == "__main__":
    raise SystemExit(main())
