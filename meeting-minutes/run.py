#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""会议纪要引擎统一入口（Node 插件通过子进程调用）。

子命令：
    classify   依据转写稿 + 会议主题做确定性分类推荐
    transcribe 调用真实 ASR 提供者转写音视频（依赖缺失报可操作错误）
    validate   校验统一 JSON 并输出归一化结果
    render     基于统一 JSON 渲染标准可编辑 docx
    self-check 运行时依赖自检

所有成功/失败均以 JSON 输出到 stdout：
    {"ok": true, "data": {...}} / {"ok": false, "error": "...", "error_code": "..."}
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

from classify import classify, resolve_type  # noqa: E402
from docx_writer import render  # noqa: E402
from minutes_schema import validate_minutes  # noqa: E402
from transcribe import MinutesEngineError, iter_transcription, offline_enabled, transcribe  # noqa: E402


def _emit(payload: dict, code: int = 0) -> None:
    print(json.dumps(payload, ensure_ascii=False))
    sys.exit(code)


def _fail(message: str, code: str = "ENGINE_ERROR") -> None:
    _emit({"ok": False, "error": message, "error_code": code}, 1)


def _read_json_file(path: str) -> object:
    raw = Path(path).read_text(encoding="utf-8")
    return json.loads(raw)


def cmd_classify(args: argparse.Namespace) -> None:
    transcript = Path(args.transcript_file).read_text(encoding="utf-8") if args.transcript_file else ""
    title = args.title or ""
    result = classify(
        transcript,
        title=title,
        description=args.description or "",
        agenda=args.agenda or "",
        raw=args.raw or "",
    )
    _emit({"ok": True, "data": result})


def cmd_transcribe(args: argparse.Namespace) -> None:
    result = transcribe(args.audio, args.language)
    _emit({"ok": True, "data": result})


def cmd_transcribe_stream(args: argparse.Namespace) -> None:
    """逐段 JSONL 输出：start/segment/done 事件一行一条；失败输出 error 事件并以非零退出。

    完整转写 JSON 契约仍由 `transcribe` 子命令保留；本子命令只负责实时分段暴露。
    """
    def _error_event(message: str, code: str) -> None:
        print(json.dumps({"event": "error", "error": message, "error_code": code}, ensure_ascii=False))
        sys.exit(1)

    try:
        for event in iter_transcription(args.audio, args.language):
            print(json.dumps(event, ensure_ascii=False))
            sys.stdout.flush()
    except MinutesEngineError as exc:
        _error_event(str(exc), exc.code)
    except FileNotFoundError as exc:
        _error_event(f"文件不存在：{exc.filename}", "FILE_NOT_FOUND")
    except json.JSONDecodeError as exc:
        _error_event(f"JSON 解析失败：{exc}", "JSON_INVALID")
    except Exception as exc:  # noqa: BLE001
        _error_event(f"引擎异常：{exc}", "ENGINE_ERROR")


def cmd_validate(args: argparse.Namespace) -> None:
    raw = _read_json_file(args.minutes_file)
    normalized, errors = validate_minutes(raw, args.template_type)
    if errors:
        _emit({"ok": False, "error": "；".join(errors), "error_code": "MINUTES_SCHEMA_INVALID",
               "data": {"errors": errors}}, 1)
    _emit({"ok": True, "data": {"minutes": normalized}})


def cmd_render(args: argparse.Namespace) -> None:
    raw = _read_json_file(args.minutes_file)
    normalized, errors = validate_minutes(raw, args.template_type)
    if errors:
        _emit({"ok": False, "error": "；".join(errors), "error_code": "MINUTES_SCHEMA_INVALID",
               "data": {"errors": errors}}, 1)
    entry = resolve_type(args.template_type, {"type": None})
    stats = render(normalized, entry["code"] if entry else args.template_type, args.out)
    out = Path(args.out)
    _emit({"ok": True, "data": {"filename": out.name, **stats}})


def cmd_self_check(_args: argparse.Namespace) -> None:
    info: dict[str, object] = {
        "python": sys.version.split()[0],
        "offline_stub": offline_enabled(),
        "stdlib_docx": True,
    }
    try:
        import faster_whisper  # type: ignore  # noqa: F401
        info["faster_whisper"] = True
    except ImportError:
        info["faster_whisper"] = False
    _emit({"ok": True, "data": info})


def main() -> None:
    parser = argparse.ArgumentParser(description="TidyWorky 会议纪要引擎")
    sub = parser.add_subparsers(dest="command", required=True)

    p_class = sub.add_parser("classify")
    p_class.add_argument("--transcript-file")
    p_class.add_argument("--title", default="")
    p_class.add_argument("--description", default="")
    p_class.add_argument("--agenda", default="")
    p_class.add_argument("--raw", default="")
    p_class.set_defaults(func=cmd_classify)

    p_tr = sub.add_parser("transcribe")
    p_tr.add_argument("--audio", required=True)
    p_tr.add_argument("--language", default=None)
    p_tr.set_defaults(func=cmd_transcribe)

    p_trs = sub.add_parser("transcribe-stream")
    p_trs.add_argument("--audio", required=True)
    p_trs.add_argument("--language", default=None)
    p_trs.set_defaults(func=cmd_transcribe_stream)

    p_val = sub.add_parser("validate")
    p_val.add_argument("--minutes-file", required=True)
    p_val.add_argument("--template-type", default=None)
    p_val.set_defaults(func=cmd_validate)

    p_render = sub.add_parser("render")
    p_render.add_argument("--minutes-file", required=True)
    p_render.add_argument("--out", required=True)
    p_render.add_argument("--template-type", default=None)
    p_render.set_defaults(func=cmd_render)

    p_check = sub.add_parser("self-check")
    p_check.set_defaults(func=cmd_self_check)

    args = parser.parse_args()
    try:
        args.func(args)
    except MinutesEngineError as exc:
        _fail(str(exc), exc.code)
    except FileNotFoundError as exc:
        _fail(f"文件不存在：{exc.filename}", "FILE_NOT_FOUND")
    except json.JSONDecodeError as exc:
        _fail(f"JSON 解析失败：{exc}", "JSON_INVALID")
    except Exception as exc:  # noqa: BLE001
        _fail(f"引擎异常：{exc}", "ENGINE_ERROR")


if __name__ == "__main__":
    main()
