"""从独立 ZIP 在异目录执行迁移模拟；可选跑一条真实 Flash 冒烟。"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RESULTS = ROOT / "results"


def run(command: list[str], cwd: Path, env: dict, timeout: int) -> dict:
    started = datetime.now(timezone.utc).isoformat()
    proc = subprocess.run(command, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", timeout=timeout)
    return {"command": command, "cwd": str(cwd), "started_at": started, "return_code": proc.returncode, "stdout": proc.stdout, "stderr": proc.stderr}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", default=str(ROOT.parent / "TidyWork-DSH-回归测试包.zip"))
    parser.add_argument("--plugin", default=str(ROOT.parent / "dsh-plugin" / "plugin"))
    parser.add_argument("--flash", action="store_true")
    parser.add_argument("--keep", action="store_true")
    args = parser.parse_args()
    sandbox = Path(tempfile.mkdtemp(prefix="tidywork-dsh-migration-"))
    steps = []
    success = False
    try:
        with zipfile.ZipFile(args.zip) as archive:
            for name in archive.namelist():
                target = (sandbox / name).resolve()
                if sandbox.resolve() not in target.parents and target != sandbox.resolve():
                    raise RuntimeError("ZIP 包含越界路径: " + name)
            archive.extractall(sandbox)
        copied_root = sandbox / ROOT.name
        shutil.copytree(args.plugin, sandbox / "dsh-plugin" / "plugin")
        env = os.environ.copy()
        for key in ["TIDYWORK_PLUGIN_ENTRY", "TIDYWORK_TEST_WORKSPACE", "DSH_EXE", "DSH_BIN_PATH", "DSH_PROFILE"]:
            env.pop(key, None)
        env["PYTHONUTF8"] = "1"

        def execute(label: str, command: list[str], timeout: int) -> None:
            result = run(command, copied_root, env, timeout)
            steps.append({"label": label, **result})
            print(f"{label}: return={result['return_code']}", flush=True)
            if result["return_code"] != 0:
                raise RuntimeError(label + " 失败: " + (result["stderr"] or result["stdout"]))

        execute("package_integrity", [sys.executable, "verify_package.py"], 60)
        execute("contract_preflight", [sys.executable, "preflight.py", "--mode", "contract"], 60)
        execute("contract_full", [sys.executable, "run_contract_tests.py", "--report-name", "migration-contract"], 240)
        if args.flash:
            execute("flash_preflight", [sys.executable, "preflight.py", "--mode", "flash"], 60)
            execute("flash_navigation_smoke", [sys.executable, "run_flash_tests.py", "--case", "FLASH-NAV-004", "--case", "FLASH-NAV-005", "--case", "FLASH-NAV-006", "--timeout", "120", "--report-name", "migration-flash-smoke"], 420)

        RESULTS.mkdir(exist_ok=True)
        for name in ["migration-contract.json", "migration-contract.md", "migration-flash-smoke.json", "migration-flash-smoke.md"]:
            source = copied_root / "results" / name
            if source.is_file():
                shutil.copy2(source, RESULTS / name)
        success = True
    except Exception as exc:
        steps.append({"label": "exception", "error": str(exc), "return_code": 1})
        print(str(exc), file=sys.stderr)
    report = {
        "schema_version": "1.0", "started_from": str(ROOT), "sandbox": str(sandbox),
        "zip": str(Path(args.zip).resolve()), "plugin_copy": str(sandbox / "dsh-plugin" / "plugin" / "lib" / "index.js"),
        "flash_requested": args.flash, "status": "passed" if success else "failed",
        "steps": steps, "sandbox_preserved": bool(args.keep or not success),
    }
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "migration-validation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = [
        "# 异目录迁移模拟验证", "",
        f"- 结果：**{'通过' if success else '失败'}**",
        f"- 测试 ZIP：`{report['zip']}`",
        f"- 临时目录：`{sandbox}`",
        f"- 实际加载插件：`{report['plugin_copy']}`",
        f"- 真实 Flash 冒烟：{'已执行' if args.flash else '未执行'}", "",
        "| 步骤 | 退出码 | 工作目录 |", "|---|---:|---|",
    ]
    for step in steps:
        lines.append(f"| {step['label']} | {step.get('return_code', 1)} | {step.get('cwd', '—')} |")
    lines.extend(["", "说明：测试从 ZIP 解压到新的临时目录，清除了插件、工作区和 DSH 路径环境变量，再使用相对配置运行。所有邮件与归档写入仍为隔离模拟数据。", ""])
    (RESULTS / "migration-validation.md").write_text("\n".join(lines), encoding="utf-8")
    if success and not args.keep:
        shutil.rmtree(sandbox, ignore_errors=True)
    print(json.dumps({"status": report["status"], "steps": len(steps), "report": str(RESULTS / "migration-validation.json")}, ensure_ascii=False))
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
