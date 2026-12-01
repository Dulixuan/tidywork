"""MM-UPL-005 边界替身复核：驱动生产 meeting-minutes/transcribe.py 的真实 ASR 解析循环。

不调用真实 faster-whisper / 不联网下载模型：在 sys.modules 注入确定性 faster_whisper 替身，
替身只产出 start/end/text（不带 speaker 字段），由生产 transcribe() 循环装配 segments。
断言：真实 ASR 路径无说话人信息时 speaker=null（生产代码显式赋值 None），不得伪造说话人标签；
offline=False、provider=faster-whisper、transcript 非空。
"""
from __future__ import annotations

import json
import os
import sys
import time
import types
from pathlib import Path

HARNESS = Path(__file__).resolve().parent.parent
ROOT = HARNESS.parent
CONTRACT = ROOT / "contract"
PROJECT = ROOT.parent
PRODUCTION_DIR = PROJECT / "meeting-minutes"
WORK = ROOT / "results" / "work" / "asr-speaker"


class _Segment:
    def __init__(self, start: float, end: float, text: str):
        self.start = start
        self.end = end
        self.text = text


class _Info:
    language = "zh"


class _StubModel:
    def transcribe(self, audio_path: str, **kwargs):
        return [
            _Segment(0.0, 2.0, "第一段发言：需求评审通过。"),
            _Segment(2.0, 4.0, "第二段发言：下周完成文档沉淀。"),
        ], _Info()


class _StubWhisperModel:
    def __init__(self, *args, **kwargs):
        pass

    def transcribe(self, audio_path: str, **kwargs):
        return _StubModel().transcribe(audio_path, **kwargs)


def install_stub() -> None:
    stub = types.ModuleType("faster_whisper")
    stub.WhisperModel = _StubWhisperModel
    sys.modules["faster_whisper"] = stub


def main() -> int:
    scenarios = json.loads((CONTRACT / "scenarios.json").read_text(encoding="utf-8"))
    case = next((c for c in scenarios["cases"] if c["id"] == "MM-UPL-005"), None)
    started = time.perf_counter()
    errors: list[str] = []
    actual: dict = {"boundary_stub": "faster_whisper sys.modules 替身；未联网、未调用真实模型"}

    if case is None:
        errors.append("scenarios.json 缺少 MM-UPL-005")
    elif not PRODUCTION_DIR.exists():
        errors.append("生产 meeting-minutes/ 目录不存在")
    else:
        # 关闭离线替身，确保走生产真实解析分支。
        os.environ.pop("TIDYWORK_MINUTES_OFFLINE", None)
        install_stub()
        sys.path.insert(0, str(PRODUCTION_DIR))
        try:
            import transcribe  # type: ignore
        except Exception as exc:  # noqa: BLE001
            errors.append(f"生产 transcribe.py 导入失败: {exc}")
            transcribe = None

        if transcribe is not None:
            WORK.mkdir(parents=True, exist_ok=True)
            audio = WORK / "clip.m4a"
            audio.write_bytes(b"placeholder-audio-bytes")
            try:
                result = transcribe.transcribe(str(audio), "zh")
                actual.update({
                    "offline": result.get("offline"),
                    "provider": result.get("provider"),
                    "segment_count": len(result.get("segments", [])),
                    "transcript_nonempty": bool(result.get("transcript")),
                })
                if result.get("offline") is not False:
                    errors.append("边界替身驱动下应走真实 ASR 解析分支（offline=False）")
                if result.get("provider") != "faster-whisper":
                    errors.append(f"provider 应为 faster-whisper，实际 {result.get('provider')}")
                segments = result.get("segments") or []
                if not segments:
                    errors.append("缺少 segments，无法校验 speaker 规则")
                else:
                    null_count = sum(1 for s in segments if s.get("speaker") is None)
                    actual["speaker_null_count"] = null_count
                    if any(s.get("speaker") is not None for s in segments):
                        errors.append("无说话人信息时 speaker 必须为 null，存在伪造说话人")
                if not result.get("transcript"):
                    errors.append("成功转写应返回非空 transcript")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"生产 transcribe() 执行失败: {exc}")

    status = "failed" if errors else "passed"
    results = [{
        "id": "MM-UPL-005",
        "title": case["title"] if case else "无说话人信息时 segments.speaker=null",
        "group": "upload",
        "priority": case["priority"] if case else "P1",
        "tags": case["tags"] if case else ["upload", "audio", "speaker-null"],
        "status": status,
        "errors": errors,
        "expected": case["expect"] if case else {},
        "actual": actual,
        "duration_ms": round((time.perf_counter() - started) * 1000),
    }]
    counts = {"passed": 0, "failed": 0, "pending-integration": 0, "skipped": 0}
    counts[status] += 1
    print(json.dumps({"check": "check-asr-speaker", "counts": counts, "total": len(results), "cases": results},
                     ensure_ascii=False, indent=2))
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
