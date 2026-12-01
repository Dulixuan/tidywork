"""确定性模型替身（离线，不消耗真实模型额度）。

仅在显式环境变量启用替身时由测试装配；生产默认调用 deepseek-flash（高思考档）。
CLI:
  python mock_model.py extract --template-type WEEK [--transcript-file f]
      [--payload-file f] [--mode complete|missing|bad|nonjson]

输出 minutes 统一中间态 JSON；missing/bad 用于校验拒绝路径，nonjson 模拟模型未按约定输出。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

FIXTURE_DIR = Path(__file__).resolve().parent.parent / "fixtures" / "minutes-payloads"

CODE_FILE = {
    "DISC": "disc-complete.json",
    "REQ": "req-complete.json",
    "ARCH": "arch-complete.json",
    "WEEK": "week-complete.json",
    "TECH": "tech-complete.json",
    "RPT": "rpt-complete.json",
    "MTG": "mtg-complete.json",
}


def option(args: list[str], name: str, default: str = "") -> str:
    try:
        return args[args.index(name) + 1]
    except (ValueError, IndexError):
        return default


def main() -> int:
    args = sys.argv[1:]
    mode = option(args, "--mode", "complete")
    payload_file = option(args, "--payload-file")
    code = option(args, "--template-type", "MTG").upper()

    if mode == "nonjson":
        print("这不是统一 JSON，模型没有按约定结构输出。")
        return 0

    if payload_file:
        data = json.loads(Path(payload_file).read_text(encoding="utf-8"))
    elif mode == "missing":
        data = json.loads((FIXTURE_DIR / "missing-fields.json").read_text(encoding="utf-8"))
    elif mode == "bad":
        data = json.loads((FIXTURE_DIR / "bad-types.json").read_text(encoding="utf-8"))
    else:
        name = CODE_FILE.get(code, CODE_FILE["MTG"])
        data = json.loads((FIXTURE_DIR / name).read_text(encoding="utf-8"))

    print(json.dumps({"ok": True, "model": "mock-deterministic", "minutes": data}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
