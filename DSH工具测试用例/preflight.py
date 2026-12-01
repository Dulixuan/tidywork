"""迁移后的环境预检；不连接 QQ 邮箱，不执行真实归档。"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys

from migration_config import load_settings
from run_contract_tests import ROOT, load_json, run_registered_tools, validate_suite


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["contract", "flash"], default="contract")
    parser.add_argument("--config")
    parser.add_argument("--plugin-entry")
    parser.add_argument("--workspace")
    parser.add_argument("--dsh-exe")
    parser.add_argument("--dsh-bin")
    args = parser.parse_args()
    settings = load_settings(args.config, {
        "plugin_entry": args.plugin_entry, "workspace": args.workspace,
        "dsh_exe": args.dsh_exe, "dsh_bin": args.dsh_bin,
    })
    checks = []
    warnings = []

    def check(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "status": "passed" if ok else "failed", "detail": detail})

    check("plugin_entry", settings.plugin_entry.is_file(), str(settings.plugin_entry))
    check("workspace", settings.workspace.is_dir(), str(settings.workspace))
    check("node", shutil.which(settings.node) is not None, settings.node)
    check("python", shutil.which(settings.python) is not None, settings.python)
    if settings.node and shutil.which(settings.node):
        proc = subprocess.run([settings.node, "--version"], capture_output=True, text=True, timeout=20)
        check("node_execution", proc.returncode == 0, proc.stdout.strip() or proc.stderr.strip())
    if args.mode == "flash":
        check("dsh_exe", bool(settings.dsh_exe and settings.dsh_exe.is_file()), str(settings.dsh_exe))
        check("dsh_bin_configured", settings.dsh_bin is not None, str(settings.dsh_bin))
        check("model_patch", settings.patch_path.is_file(), str(settings.patch_path))
        check("run_wrapper", (ROOT / "harness" / "run-dsh.mjs").is_file(), "run-dsh.mjs")
        check("headless_plugin", (ROOT / "harness" / "tidywork-headless-plugin.mjs").is_file(), "tidywork-headless-plugin.mjs")
        warnings.append("账号登录和 deepseek-flash 可用性需通过 FLASH-NAV-001 冒烟会话最终确认。")
        warnings.append("bin.js 可位于 app.asar 内，预检只检查配置，不要求 Windows 文件系统直接可见。")

    registry_error = None
    try:
        registry = run_registered_tools(settings)
        suite = load_json(ROOT / "suite.json")
        manifest = load_json(ROOT / "manifest.json")
        sync_errors = validate_suite(suite, manifest, registry["tools"])
        check("tool_registry_and_coverage", not sync_errors, "；".join(sync_errors) or f"{len(registry['tools'])} 个工具，{len(suite['cases'])} 个用例")
    except Exception as exc:
        registry_error = str(exc)
        check("tool_registry_and_coverage", False, registry_error)

    failed = sum(item["status"] == "failed" for item in checks)
    result = {
        "schema_version": "1.0", "mode": args.mode,
        "status": "passed" if failed == 0 else "failed",
        "settings": settings.public_dict(), "checks": checks, "warnings": warnings,
        "next": "python run_contract_tests.py" if args.mode == "contract" else "python run_flash_tests.py --case FLASH-NAV-001 --report-name migration-flash-smoke",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
