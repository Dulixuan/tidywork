"""按 package-manifest.json 校验迁移测试包完整性。"""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def main() -> int:
    manifest = json.loads((ROOT / "package-manifest.json").read_text(encoding="utf-8"))
    errors = []
    for item in manifest["files"]:
        path = ROOT / item["path"]
        if not path.is_file():
            errors.append("缺失: " + item["path"])
        elif digest(path) != item["sha256"]:
            errors.append("哈希变化: " + item["path"])
    result = {
        "status": "passed" if not errors else "failed",
        "package_id": manifest["package_id"], "suite_version": manifest["suite_version"],
        "tools": manifest["tool_count"], "cases": manifest["case_count"],
        "checked_files": len(manifest["files"]), "errors": errors,
    }
    print(json.dumps(result, ensure_ascii=False))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
