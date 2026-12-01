"""会议纪要 Python 引擎替身（离线）。

对标生产引擎入口（主项目 meeting-minutes/run.py）：
  validate --payload-file f   统一 JSON 校验
  render   --payload-file f --out path   渲染 docx（参考 OOXML 渲染器）

每次调用追加一行 JSON 到 TIDYWORK_MINUTES_CALLS_LOG（若设置），供断言调用次数与参数。
生产引擎落地后，测试通过 TIDYWORK_MINUTES_ENGINE_DIR 切到真实引擎目录，本替身不再参与。
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

HARNESS_LIB = Path(__file__).resolve().parent.parent / "lib"
sys.path.insert(0, str(HARNESS_LIB))

import minutes_validator  # noqa: E402
import reference_docx  # noqa: E402


def option(args: list[str], name: str, default: str = "") -> str:
    try:
        return args[args.index(name) + 1]
    except (ValueError, IndexError):
        return default


def log_call(args: list[str]) -> None:
    log_path = os.environ.get("TIDYWORK_MINUTES_CALLS_LOG")
    if not log_path:
        return
    Path(log_path).parent.mkdir(parents=True, exist_ok=True)
    with Path(log_path).open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(args, ensure_ascii=False) + "\n")


def main() -> int:
    args = sys.argv[1:]
    log_call(args)
    command = args[0] if args else ""

    if command == "validate":
        payload_file = option(args, "--payload-file")
        result = minutes_validator.validate_file(payload_file)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result["ok"] else 1

    if command == "render":
        payload_file = option(args, "--payload-file")
        out_file = option(args, "--out")
        data = json.loads(Path(payload_file).read_text(encoding="utf-8"))
        out = reference_docx.render(data, out_file)
        print(json.dumps({"ok": True, "file": str(out), "filename": Path(out).name}, ensure_ascii=False))
        return 0

    print(json.dumps({"ok": False, "error": f"未知引擎命令: {command}"}, ensure_ascii=False))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
