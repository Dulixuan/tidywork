#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""音视频转写提供者。

真实路径：faster-whisper（CTranslate2 后端，本地推理，不使用云端 ASR）。依赖或模型未就绪时
抛出可操作错误，绝不返回固定假转写。模型尺寸默认 small，可用 TIDYWORK_WHISPER_MODEL
覆盖（如首次下载用 tiny 降低体积）；模型需首次联网下载缓存，离线环境会明确报错。
离线确定性替身仅在显式环境变量 TIDYWORK_MINUTES_OFFLINE=1 时启用，且结果中明确标记
offline=true，供隔离测试使用；生产默认关闭。
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any


class MinutesEngineError(Exception):
    """引擎可操作错误：error_code 供前端/工具直接展示配置方法。"""

    def __init__(self, message: str, code: str = "ENGINE_ERROR"):
        super().__init__(message)
        self.code = code


AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".mp4", ".mov", ".avi", ".mkv", ".flac", ".aac", ".ogg", ".webm"}


def offline_enabled() -> bool:
    return os.environ.get("TIDYWORK_MINUTES_OFFLINE", "").strip().lower() in {"1", "true", "yes", "on"}


def _offline_stub(audio_path: str, language: str) -> dict[str, Any]:
    """测试替身：不读取音频内容，仅生成可断言的占位转写。"""
    name = Path(audio_path).stem
    lines = [
        f"[离线替身转写] 源文件：{name}",
        "讲话人A：这是测试环境下的确定性占位转写，未调用真实语音识别模型。",
        "讲话人B：请在生产环境配置 faster-whisper 后重新转写。",
    ]
    segments = [
        {"start": 0.0, "end": 3.0, "speaker": "讲话人A", "text": lines[1]},
        {"start": 3.0, "end": 6.0, "speaker": "讲话人B", "text": lines[2]},
    ]
    return {
        "transcript": "\n".join(lines),
        "segments": segments,
        "provider": "offline-stub",
        "language": language or "zh",
        "offline": True,
    }


def transcribe(audio_path: str, language: str | None = None) -> dict[str, Any]:
    path = Path(audio_path)
    if not path.exists():
        raise MinutesEngineError(f"音频文件不存在：{audio_path}", "FILE_NOT_FOUND")
    if path.suffix.lower() not in AUDIO_EXTS:
        raise MinutesEngineError(
            f"不支持的音频格式：{path.suffix}；支持 {', '.join(sorted(AUDIO_EXTS))}",
            "UNSUPPORTED_FORMAT",
        )

    if offline_enabled():
        return _offline_stub(str(path), language)

    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError:
        raise MinutesEngineError(
            "未安装语音识别依赖 faster-whisper。纪要引擎解释器优先取 TIDYWORK_MINUTES_PYTHON、"
            "其次主项目隔离虚拟环境 .venv，最后回退系统 Python；请在该解释器所在环境执行："
            " pip install faster-whisper；首次运行会自动下载 Whisper 模型，"
            "也可通过环境变量 TIDYWORK_WHISPER_MODEL 指定模型尺寸（默认 small，首测可用 tiny）。",
            "ASR_DEPENDENCY_MISSING",
        )

    model_size = os.environ.get("TIDYWORK_WHISPER_MODEL", "small")
    try:
        model = WhisperModel(model_size, device="cpu", compute_type="int8")
    except Exception as exc:  # 模型下载/初始化失败
        raise MinutesEngineError(
            f"Whisper 模型加载失败（{model_size}）：{exc}。模型需首次联网下载并缓存；"
            "离线环境请预置本地模型路径，或设置 TIDYWORK_WHISPER_MODEL 为已下载的本地模型目录，"
            "网络恢复后重试。",
            "ASR_MODEL_UNAVAILABLE",
        )

    try:
        segments_iter, info = model.transcribe(
            str(path),
            language=language or None,
            vad_filter=True,
            beam_size=5,
        )
    except Exception as exc:
        raise MinutesEngineError(
            f"转写失败（{type(exc).__name__}）。请检查音频/视频文件是否完整、编码是否受支持，"
            "必要时重新导出为 WAV/MP3；并核对 faster-whisper 依赖、"
            "TIDYWORK_WHISPER_MODEL / TIDYWORK_WHISPER_MODEL_PATH 模型配置、"
            "本地模型缓存与网络后重试。",
            "ASR_RUNTIME_ERROR",
        )

    segments: list[dict[str, Any]] = []
    texts: list[str] = []
    try:
        for seg in segments_iter:
            text = (seg.text or "").strip()
            if not text:
                continue
            segments.append({
                "start": round(float(seg.start), 2),
                "end": round(float(seg.end), 2),
                "speaker": None,
                "text": text,
            })
            texts.append(text)
    except Exception as exc:
        raise MinutesEngineError(
            f"转写结果解析失败（{type(exc).__name__}）。请检查音频/视频文件是否完整、编码是否受支持，"
            "必要时重新导出为 WAV/MP3；并核对 faster-whisper 依赖、"
            "TIDYWORK_WHISPER_MODEL / TIDYWORK_WHISPER_MODEL_PATH 模型配置、"
            "本地模型缓存与网络后重试。",
            "ASR_RUNTIME_ERROR",
        )

    if not texts:
        raise MinutesEngineError("未识别到有效语音内容，请检查音频质量或人工校对后重试。", "ASR_EMPTY")

    return {
        "transcript": "\n".join(texts),
        "segments": segments,
        "provider": "faster-whisper",
        "language": getattr(info, "language", language or "zh"),
        "offline": False,
    }


def iter_transcription(audio_path: str, language: str | None = None):
    """逐段产出转写事件（生成器），供 `run.py transcribe-stream` 以 JSONL 实时输出。

    事件契约（每行一个 JSON）：
      {"event": "start",   "provider": str, "language": str, "offline": bool}
      {"event": "segment", "start": float, "end": float, "speaker": str|None, "text": str}
      {"event": "done",    "transcript": str, "segments": list, "provider": str,
       "language": str, "offline": bool}

    失败直接抛 MinutesEngineError（与 :func:`transcribe` 同一套错误码），由 CLI 包装成 error 事件；
    不返回固定假转写。segment 事件来自 faster-whisper segments_iter 的真实迭代，不是完稿后补发。
    """
    path = Path(audio_path)
    if not path.exists():
        raise MinutesEngineError(f"音频文件不存在：{audio_path}", "FILE_NOT_FOUND")
    if path.suffix.lower() not in AUDIO_EXTS:
        raise MinutesEngineError(
            f"不支持的音频格式：{path.suffix}；支持 {', '.join(sorted(AUDIO_EXTS))}",
            "UNSUPPORTED_FORMAT",
        )

    if offline_enabled():
        stub = _offline_stub(str(path), language)
        yield {"event": "start", "provider": stub["provider"], "language": stub["language"], "offline": True}
        for seg in stub["segments"]:
            yield {"event": "segment", "start": seg["start"], "end": seg["end"],
                   "speaker": seg["speaker"], "text": seg["text"]}
        yield {"event": "done", "transcript": stub["transcript"], "segments": stub["segments"],
               "provider": stub["provider"], "language": stub["language"], "offline": True}
        return

    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError:
        raise MinutesEngineError(
            "未安装语音识别依赖 faster-whisper。纪要引擎解释器优先取 TIDYWORK_MINUTES_PYTHON、"
            "其次主项目隔离虚拟环境 .venv，最后回退系统 Python；请在该解释器所在环境执行："
            " pip install faster-whisper；首次运行会自动下载 Whisper 模型，"
            "也可通过环境变量 TIDYWORK_WHISPER_MODEL 指定模型尺寸（默认 small，首测可用 tiny）。",
            "ASR_DEPENDENCY_MISSING",
        )

    model_size = os.environ.get("TIDYWORK_WHISPER_MODEL", "small")
    try:
        model = WhisperModel(model_size, device="cpu", compute_type="int8")
    except Exception as exc:  # 模型下载/初始化失败
        raise MinutesEngineError(
            f"Whisper 模型加载失败（{model_size}）：{exc}。模型需首次联网下载并缓存；"
            "离线环境请预置本地模型路径，或设置 TIDYWORK_WHISPER_MODEL 为已下载的本地模型目录，"
            "网络恢复后重试。",
            "ASR_MODEL_UNAVAILABLE",
        )

    try:
        segments_iter, info = model.transcribe(
            str(path),
            language=language or None,
            vad_filter=True,
            beam_size=5,
        )
    except Exception as exc:
        raise MinutesEngineError(
            f"转写失败（{type(exc).__name__}）。请检查音频/视频文件是否完整、编码是否受支持，"
            "必要时重新导出为 WAV/MP3；并核对 faster-whisper 依赖、"
            "TIDYWORK_WHISPER_MODEL / TIDYWORK_WHISPER_MODEL_PATH 模型配置、"
            "本地模型缓存与网络后重试。",
            "ASR_RUNTIME_ERROR",
        )

    detected_language = getattr(info, "language", language or "zh")
    yield {"event": "start", "provider": "faster-whisper", "language": detected_language, "offline": False}

    segments: list[dict[str, Any]] = []
    texts: list[str] = []
    try:
        for seg in segments_iter:
            text = (seg.text or "").strip()
            if not text:
                continue
            seg_doc = {
                "start": round(float(seg.start), 2),
                "end": round(float(seg.end), 2),
                "speaker": None,
                "text": text,
            }
            segments.append(seg_doc)
            texts.append(text)
            # 真实分段：每识别出一段立即向上游暴露一段，不等待整段音频转完。
            yield {"event": "segment", **seg_doc}
    except Exception as exc:
        raise MinutesEngineError(
            f"转写结果解析失败（{type(exc).__name__}）。请检查音频/视频文件是否完整、编码是否受支持，"
            "必要时重新导出为 WAV/MP3；并核对 faster-whisper 依赖、"
            "TIDYWORK_WHISPER_MODEL / TIDYWORK_WHISPER_MODEL_PATH 模型配置、"
            "本地模型缓存与网络后重试。",
            "ASR_RUNTIME_ERROR",
        )

    if not texts:
        raise MinutesEngineError("未识别到有效语音内容，请检查音频质量或人工校对后重试。", "ASR_EMPTY")

    transcript = "\n".join(texts)
    yield {"event": "done", "transcript": transcript, "segments": segments,
           "provider": "faster-whisper", "language": detected_language, "offline": False}
