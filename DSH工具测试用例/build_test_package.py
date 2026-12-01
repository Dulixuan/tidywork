"""生成可分享的测试 ZIP 和 SHA-256 清单；不包含测试结果或个人数据。"""
from __future__ import annotations

import argparse
import hashlib
import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EXCLUDED_DIRS = {"results", "__pycache__"}
EXCLUDED_FILES = {
    "harness/debug.patch.yml", "harness/headless-debug-plugin.mjs",
    "harness/argv.mjs", "harness/flash-model-only.patch.yml",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def package_files() -> list[Path]:
    files = []
    for path in ROOT.rglob("*"):
        if not path.is_file() or any(part in EXCLUDED_DIRS for part in path.relative_to(ROOT).parts):
            continue
        relative = path.relative_to(ROOT).as_posix()
        if path.suffix == ".pyc" or relative in EXCLUDED_FILES or path.name in {"package-manifest.json", "migration-sandbox.json"}:
            continue
        files.append(path)
    return sorted(files, key=lambda item: item.relative_to(ROOT).as_posix())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(ROOT.parent / "TidyWork-DSH-回归测试包.zip"))
    args = parser.parse_args()
    suite = json.loads((ROOT / "suite.json").read_text(encoding="utf-8"))
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    files = package_files()
    package_manifest = {
        "schema_version": "1.0", "package_id": "tidywork-dsh-regression",
        "suite_version": suite["suite_version"], "created_at": datetime.now(timezone.utc).isoformat(),
        "tool_count": manifest["tool_count"], "case_count": len(suite["cases"]),
        "target_model": suite["default_target_model"],
        "includes_plugin_source": False,
        "plugin_entry_required": "对方实际集成的 dsh-plugin/plugin/lib/index.js 及同目录依赖",
        "files": [{"path": path.relative_to(ROOT).as_posix(), "sha256": sha256(path), "bytes": path.stat().st_size} for path in files],
    }
    manifest_path = ROOT / "package-manifest.json"
    manifest_path.write_text(json.dumps(package_manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    files.append(manifest_path)
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in files:
            archive.write(path, Path(ROOT.name) / path.relative_to(ROOT))
    with zipfile.ZipFile(output) as archive:
        bad = archive.testzip()
        names = archive.namelist()
        if bad:
            raise RuntimeError("ZIP CRC 校验失败: " + bad)
        if any("/results/" in name or "__pycache__" in name for name in names):
            raise RuntimeError("ZIP 不应包含运行结果或缓存")
    print(json.dumps({"status": "passed", "output": str(output), "files": len(files), "cases": len(suite["cases"]), "tools": manifest["tool_count"], "sha256": sha256(output)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
