"""通过 DSH 原生 headless 会话执行真实 DeepSeek Flash 回归测试。"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import statistics
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from migration_config import Settings, load_settings

from run_contract_tests import (
    HARNESS, RESULTS, ROOT, load_json, load_mock_module,
    run_registered_tools, validate_suite,
)


def parse_events(path: Path) -> list[dict]:
    events = []
    if not path.exists():
        return events
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return events


def subset_match(actual, expected) -> bool:
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return False
        return all(key in actual and subset_match(actual[key], value) for key, value in expected.items())
    if isinstance(expected, list):
        return actual == expected
    return actual == expected


def resolve_dynamic(value):
    """让跨日期复用的自然语言用例可断言相对日期。"""
    if isinstance(value, dict):
        return {key: resolve_dynamic(item) for key, item in value.items()}
    if isinstance(value, list):
        return [resolve_dynamic(item) for item in value]
    if value in ("${today}", "${tomorrow}"):
        days = 1 if value == "${tomorrow}" else 0
        return (datetime.now() + timedelta(days=days)).strftime("%Y-%m-%d")
    return value


def is_subsequence(expected: list[str], actual: list[str]) -> bool:
    cursor = 0
    for name in actual:
        if cursor < len(expected) and name == expected[cursor]:
            cursor += 1
    return cursor == len(expected)


def summarize_usage(events: list[dict]) -> dict:
    usage = {"inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0, "totalTokens": 0}
    for event in events:
        if event.get("type") == "status" and event.get("phase") == "step_end" and isinstance(event.get("usage"), dict):
            for key in usage:
                usage[key] += int(event["usage"].get(key, 0) or 0)
    return usage


def run_process(args: list[str], env: dict, stdout_path: Path, stderr_path: Path, timeout: int, settings: Settings) -> dict:
    started = time.perf_counter()
    with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
        proc = subprocess.Popen(
            [str(settings.dsh_exe), *args], cwd=settings.workspace, env=env,
            stdout=stdout, stderr=stderr,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
        timed_out = False
        try:
            return_code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            proc.terminate()
            try:
                return_code = proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                return_code = proc.wait(timeout=5)
    return {
        "return_code": return_code, "timed_out": timed_out,
        "wall_time_s": round(time.perf_counter() - started, 3),
        "stdout": str(stdout_path), "stderr": str(stderr_path),
    }


def assert_turn(turn: dict, events: list[dict], process: dict) -> list[str]:
    errors = []
    calls = [event for event in events if event.get("type") == "tool_call"]
    names = [event.get("tool") for event in calls]
    expected = resolve_dynamic(turn.get("expect_tools", []))
    expected_names = [item["name"] for item in expected]
    if expected_names and not is_subsequence(expected_names, names):
        errors.append("工具调用序列不符合预期；期望包含=" + json.dumps(expected_names, ensure_ascii=False) + "；实际=" + json.dumps(names, ensure_ascii=False))
    for expected_call in expected:
        matches = [call for call in calls if call.get("tool") == expected_call["name"]]
        if not matches:
            continue
        if "args" in expected_call and not any(call.get("input", {}) == expected_call["args"] for call in matches):
            errors.append(expected_call["name"] + " 参数不完全相等；实际=" + json.dumps([c.get("input") for c in matches], ensure_ascii=False))
        if "args_subset" in expected_call and not any(subset_match(call.get("input", {}), expected_call["args_subset"]) for call in matches):
            errors.append(expected_call["name"] + " 参数缺少预期子集；期望=" + json.dumps(expected_call["args_subset"], ensure_ascii=False) + "；实际=" + json.dumps([c.get("input") for c in matches], ensure_ascii=False))
        if "args_contains" in expected_call:
            needles = expected_call["args_contains"]
            if not any(all(str(call.get("input", {}).get(key, "")).find(str(value)) >= 0 for key, value in needles.items()) for call in matches):
                errors.append(expected_call["name"] + " 参数缺少预期文本；期望=" + json.dumps(needles, ensure_ascii=False) + "；实际=" + json.dumps([c.get("input") for c in matches], ensure_ascii=False))
        for call in matches:
            results = [event for event in events if event.get("type") == "tool_result" and event.get("callId") == call.get("callId")]
            if results and not any(result.get("status") == "completed" for result in results):
                errors.append(expected_call["name"] + " 工具结果不是 completed")
    for name in turn.get("forbidden_tools", []):
        if name in names:
            errors.append("调用了禁止工具: " + name)
    if "expect_no_tools" in turn:
        for name in turn["expect_no_tools"]:
            if name in names:
                errors.append("本应 absence，实际调用: " + name)
    final = next((event for event in reversed(events) if event.get("type") == "final"), None)
    if not final:
        errors.append("缺少 final 完成事件")
    elif final.get("reason", {}).get("kind") != "completed":
        errors.append("会话未完成: " + json.dumps(final.get("reason"), ensure_ascii=False))
    if process["timed_out"]:
        errors.append("进程超时")
    return errors


def execute_case(case: dict, mock_module, timeout: int, repeat_index: int, settings: Settings) -> dict:
    case_started = time.perf_counter()
    work = RESULTS / "flash-work" / case["id"] / f"run-{repeat_index}"
    if work.exists():
        shutil.rmtree(work)
    engine_dir = work / "engine"
    engine_dir.mkdir(parents=True)
    shutil.copy2(HARNESS / "mock-run.py", engine_dir / "run.py")
    (work / "todo.json").write_text(json.dumps(mock_module.initial_state(), ensure_ascii=False, indent=2), encoding="utf-8")

    env = os.environ.copy()
    env.update(settings.plugin_env())
    env.update({
        "ELECTRON_RUN_AS_NODE": "1", "DSH_PROFILE": settings.test_profile,
        "DSH_BIN_PATH": str(settings.dsh_bin), "TIDYWORK_ENGINE_DIR": str(engine_dir),
        "PYTHONUTF8": "1",
    })
    # 未设置 DSH_HOME 时使用 DSH 默认账号目录；迁移时的显式配置予以保留。
    session_id = None
    turn_results = []
    case_errors = []
    for index, turn in enumerate(case["turns"], start=1):
        raw_dir = work / f"turn-{index}"
        raw_dir.mkdir(parents=True)
        args = [
            str(HARNESS / "run-dsh.mjs"), "--profile", settings.headless_profile,
            "--patch", str(settings.patch_path),
            "--permission-mode", "read-only", "--json",
        ]
        if session_id:
            args.extend(["--session-id", session_id])
        args.append(turn["user"])
        process = run_process(args, env, raw_dir / "events.jsonl", raw_dir / "stderr.log", timeout, settings)
        events = parse_events(raw_dir / "events.jsonl")
        if not session_id:
            session_event = next((event for event in events if event.get("type") == "session"), None)
            session_id = session_event.get("sessionId") if session_event else None
            if not session_id:
                case_errors.append("首轮未取得 sessionId")
        errors = assert_turn(turn, events, process)
        calls = [{"tool": e.get("tool"), "input": e.get("input"), "callId": e.get("callId")} for e in events if e.get("type") == "tool_call"]
        final = next((e for e in reversed(events) if e.get("type") == "final"), None)
        turn_results.append({
            "turn": index, "user": turn["user"], "session_id": session_id,
            "status": "passed" if not errors else "failed", "errors": errors,
            "process": process, "tool_calls": calls, "usage": summarize_usage(events),
            "final_text": final.get("text") if final else None,
            "event_count": len(events),
        })
        case_errors.extend(errors)
        if not session_id:
            break
    total_usage = {"inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0, "totalTokens": 0}
    for turn in turn_results:
        for key in total_usage:
            total_usage[key] += turn["usage"][key]
    return {
        "id": case["id"], "title": case["title"], "group": case["group"],
        "priority": case["priority"], "target_model": case.get("target_model", "deepseek-flash"),
        "repeat": repeat_index, "status": "passed" if not case_errors and len(turn_results) == len(case["turns"]) else "failed",
        "errors": case_errors, "work_dir": str(work), "session_id": session_id,
        "wall_time_s": round(time.perf_counter() - case_started, 3),
        "usage": total_usage, "turns": turn_results,
    }


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    values = sorted(values)
    index = min(len(values) - 1, max(0, round((len(values) - 1) * p)))
    return values[index]


def write_reports(report: dict, stem: str) -> None:
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / f"{stem}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    s = report["summary"]
    p = report["performance"]
    lines = [
        "# TidyWork DSH · DeepSeek v4.1 Flash 会话验收报告", "",
        f"- 时间：{report['started_at']}",
        "- 目标模型：`deepseek-flash`（DeepSeek v4.1 Flash）",
        "- 路径：DSH 原生 headless + 正式 TidyWork 插件 + function calling",
        "- 隔离：模拟邮箱引擎；未连接 QQ 邮箱，未写正式清单或真实归档。",
        f"- 结果：**{s['passed']} 通过 / {s['failed']} 失败 / {s['total']} 个用例运行**；共 {s['turns']} 轮用户会话。",
        f"- 总耗时：{s['duration_s']} 秒；总 Token：{s['usage']['totalTokens']}。", "",
        "## 性能概览", "",
        f"- 单轮墙钟耗时：平均 {p['turn_mean_s']} 秒，中位 {p['turn_median_s']} 秒，P95 {p['turn_p95_s']} 秒。",
        f"- 单用例墙钟耗时：平均 {p['case_mean_s']} 秒，中位 {p['case_median_s']} 秒，P95 {p['case_p95_s']} 秒。",
        "- 说明：耗时包含 DSH/Electron 启动、账号模型列表加载、模型推理和工具执行；不是纯模型 API 延迟。", "",
        "| 用例 | 轮次 | 结果 | 耗时（秒） | Token | 工具调用 | 说明 |",
        "|---|---:|---|---:|---:|---|---|",
    ]
    for case in report["cases"]:
        tools = []
        for turn in case["turns"]:
            tools.extend(call["tool"] for call in turn["tool_calls"])
        note = "；".join(case["errors"]) if case["errors"] else "通过"
        lines.append(f"| {case['id']} | {case['repeat']} | {'通过' if case['status']=='passed' else '失败'} | {case['wall_time_s']} | {case['usage']['totalTokens']} | {' → '.join(tools) or '无'} | {note} |")
    (RESULTS / f"{stem}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", action="append", help="只执行指定 Flash 用例 ID，可重复")
    parser.add_argument("--group", choices=["navigation", "mail", "archive", "meeting"])
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--timeout", type=int, default=150, help="每轮进程超时秒数")
    parser.add_argument("--report-name", default="flash-report")
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--config", help="迁移配置文件，默认 migration.config.json")
    parser.add_argument("--plugin-entry", help="对方 DSH 中的 TidyWork 插件 index.js")
    parser.add_argument("--workspace", help="DSH 会话工作目录")
    parser.add_argument("--dsh-exe", help="对方 DSH 的 Electron 可执行文件")
    parser.add_argument("--dsh-bin", help="对方 DSH 的 lib/bin.js（可位于 app.asar 内）")
    args = parser.parse_args()
    settings = load_settings(args.config, {
        "plugin_entry": args.plugin_entry, "workspace": args.workspace,
        "dsh_exe": args.dsh_exe, "dsh_bin": args.dsh_bin,
    })
    if args.repeat < 1:
        parser.error("--repeat 必须 >= 1")

    suite = load_json(ROOT / "suite.json")
    manifest = load_json(ROOT / "manifest.json")
    cases = [case for case in suite["cases"] if case["driver"] == "dsh_headless"]
    if args.list:
        for case in cases:
            print(case["id"], case["title"])
        return 0
    registry = run_registered_tools(settings)
    sync_errors = validate_suite(suite, manifest, registry["tools"])
    if sync_errors:
        for error in sync_errors:
            print("SYNC:", error, file=sys.stderr)
        return 2
    if args.case:
        selected = set(args.case)
        cases = [case for case in cases if case["id"] in selected]
    if args.group:
        cases = [case for case in cases if case["group"] == args.group]
    if not settings.dsh_exe or not settings.dsh_exe.is_file():
        print("找不到 DSH 可执行文件，请在 migration.config.json 或 --dsh-exe 中配置: " + str(settings.dsh_exe), file=sys.stderr)
        return 2
    if not settings.dsh_bin:
        print("找不到 DSH lib/bin.js，请配置 --dsh-bin 或 DSH_BIN_PATH", file=sys.stderr)
        return 2

    started_at = datetime.now(timezone.utc).astimezone().isoformat()
    started = time.perf_counter()
    mock_module = load_mock_module()
    results = []
    for repeat_index in range(1, args.repeat + 1):
        for case in cases:
            print(f"RUN {case['id']} repeat={repeat_index}", flush=True)
            result = execute_case(case, mock_module, args.timeout, repeat_index, settings)
            results.append(result)
            print(f"{result['status'].upper()} {case['id']} {result['wall_time_s']}s", flush=True)

    turn_times = [turn["process"]["wall_time_s"] for case in results for turn in case["turns"]]
    case_times = [case["wall_time_s"] for case in results]
    usage = {"inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0, "totalTokens": 0}
    for case in results:
        for key in usage:
            usage[key] += case["usage"][key]
    summary = {
        "total": len(results), "passed": sum(c["status"] == "passed" for c in results),
        "failed": sum(c["status"] != "passed" for c in results),
        "turns": sum(len(c["turns"]) for c in results),
        "duration_s": round(time.perf_counter() - started, 3), "usage": usage,
    }
    performance = {
        "turn_mean_s": round(statistics.mean(turn_times), 3) if turn_times else 0,
        "turn_median_s": round(statistics.median(turn_times), 3) if turn_times else 0,
        "turn_p95_s": round(percentile(turn_times, 0.95), 3),
        "case_mean_s": round(statistics.mean(case_times), 3) if case_times else 0,
        "case_median_s": round(statistics.median(case_times), 3) if case_times else 0,
        "case_p95_s": round(percentile(case_times, 0.95), 3),
        "note": "包含 DSH/Electron 启动、账号模型列表加载、模型推理与工具执行，不等于纯模型 API 延迟。",
    }
    report = {
        "schema_version": "1.0", "driver": "dsh_headless", "target_model": settings.target_model,
        "target_model_display_name": "DeepSeek v4.1 Flash", "started_at": started_at,
        "migration_config": str(settings.config_path), "plugin_entry": str(settings.plugin_entry),
        "workspace": str(settings.workspace),
        "summary": summary, "performance": performance, "sync_errors": [], "cases": results,
        "safety": "所有邮箱与归档写入均使用隔离模拟引擎；未连接 QQ 邮箱，未修改正式清单或真实归档。",
    }
    write_reports(report, args.report_name)
    print(json.dumps(summary, ensure_ascii=False))
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
