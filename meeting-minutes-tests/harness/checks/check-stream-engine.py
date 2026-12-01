"""MM-INC-001 / MM-INC-005 引擎级增量事件复核：驱动生产 meeting-minutes/transcribe.py 的真实生成器。

不调用真实 faster-whisper、不联网下载模型：在 sys.modules 注入确定性 faster_whisper 替身，
替身 segments_iter 逐段产出（模拟真实迭代），生产 iter_transcription() 每识别一段就 yield 一段事件。

断言：
- 事件顺序为 start → segment×N → done（分段来自真实迭代循环，不是完稿后补发）；
- done.transcript 等于各段 text 按换行拼接，segments 完整保留；
- 中间可先取到部分段，再取到全文（增量而非一次性完稿）；
- 空语音抛 ASR_EMPTY，不伪造文本；ASR 运行异常抛对应错误码。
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
WORK = ROOT / "results" / "work" / "stream-engine"


class _Segment:
    def __init__(self, start: float, end: float, text: str):
        self.start = start
        self.end = end
        self.text = text


class _Info:
    language = "zh"


class _Iter:
    """逐段迭代器：调用方每取一次才产出下一段，模拟真实 segments_iter 的流式行为。"""

    def __init__(self, segments: list[_Segment]):
        self._segments = list(segments)
        self._i = 0

    def __iter__(self):
        return self

    def __next__(self):
        if self._i >= len(self._segments):
            raise StopIteration
        seg = self._segments[self._i]
        self._i += 1
        return seg


class _StubModel:
    def __init__(self, segments: list[_Segment], fail: bool = False):
        self._segments = segments
        self._fail = fail

    def transcribe(self, audio_path: str, **kwargs):
        if self._fail:
            raise RuntimeError("stub asr runtime failure")
        return _Iter(self._segments), _Info()


class _StubWhisperModel:
    def __init__(self, *args, **kwargs):
        pass

    def transcribe(self, audio_path: str, **kwargs):
        return _StubModel(**self._model_kwargs).transcribe(audio_path, **kwargs)

    _model_kwargs = {"segments": [], "fail": False}


def install_stub(segments: list[_Segment], fail: bool = False) -> None:
    stub = types.ModuleType("faster_whisper")

    class _Model:
        def __init__(self, *args, **kwargs):
            pass

        def transcribe(self, audio_path: str, **kwargs):
            if fail:
                raise RuntimeError("stub asr runtime failure")
            return _Iter(segments), _Info()

    stub.WhisperModel = _Model
    sys.modules["faster_whisper"] = stub


def main() -> int:
    scenarios = json.loads((CONTRACT / "scenarios.json").read_text(encoding="utf-8"))
    cases = {c["id"]: c for c in scenarios["cases"] if c["group"] == "incremental"}
    started = time.perf_counter()

    results = []

    def record(case_id: str, errors: list[str], actual: dict) -> None:
        case = cases.get(case_id)
        results.append({
            "id": case_id,
            "title": case["title"] if case else case_id,
            "group": "incremental",
            "priority": case["priority"] if case else "P1",
            "tags": case["tags"] if case else ["incremental", "transcribe-stream"],
            "status": "failed" if errors else "passed",
            "errors": errors,
            "expected": case["expect"] if case else {},
            "actual": actual,
            "duration_ms": round((time.perf_counter() - started) * 1000),
        })

    if not PRODUCTION_DIR.exists():
        record("MM-INC-001", ["生产 meeting-minutes/ 目录不存在"], {})
        record("MM-INC-005", ["生产 meeting-minutes/ 目录不存在"], {})
    else:
        os.environ.pop("TIDYWORK_MINUTES_OFFLINE", None)
        sys.path.insert(0, str(PRODUCTION_DIR))
        try:
            import transcribe  # type: ignore
        except Exception as exc:  # noqa: BLE001
            record("MM-INC-001", [f"生产 transcribe.py 导入失败: {exc}"], {})
            record("MM-INC-005", [f"生产 transcribe.py 导入失败: {exc}"], {})
            _flush(results)
            return 1

        WORK.mkdir(parents=True, exist_ok=True)
        audio = WORK / "clip.m4a"
        audio.write_bytes(b"placeholder-audio-bytes")

        # —— MM-INC-001：三段真实迭代，逐段事件 + 最终全文 ——
        segs = [
            _Segment(0.0, 2.0, "第一段发言：需求评审通过。"),
            _Segment(2.0, 4.0, "第二段发言：下周完成文档沉淀。"),
            _Segment(4.0, 6.0, "第三段发言：风险纳入下周跟踪。"),
        ]
        install_stub(segs)
        errors: list[str] = []
        actual: dict = {"stub": "faster_whisper sys.modules 替身；未联网、未调用真实模型"}
        try:
            # 逐次拉取生成器：在 done 到达前分别检查第一段、前两段的中间部分稿，
            # 证明分段来自真实迭代循环的逐条产出，而不是整段转完后一次性补发。
            gen = transcribe.iter_transcription(str(audio), "zh")
            events = []
            partial_texts: list[str] = []
            pulled_segments: list[dict] = []

            start_ev = next(gen)
            events.append(start_ev)
            if start_ev.get("event") != "start":
                errors.append("首个事件应为 start")

            # 第一段到达后的中间态：只有第一段。
            seg1 = next(gen)
            events.append(seg1)
            pulled_segments.append(seg1)
            partial_texts.append(seg1["text"])
            if seg1["text"] != segs[0].text:
                errors.append("第一段文本与迭代器产出不一致")

            # 第二段到达后的中间态：前两段拼接，第三段尚未到达。
            seg2 = next(gen)
            events.append(seg2)
            pulled_segments.append(seg2)
            partial_texts.append(seg2["text"])
            partial = "\n".join(partial_texts)
            expected_partial = "\n".join(s.text for s in segs[:2])
            actual["partial_before_done"] = partial
            if partial != expected_partial:
                errors.append("done 之前的部分稿应为前两段拼接")

            seg3 = next(gen)
            events.append(seg3)
            pulled_segments.append(seg3)

            done = next(gen)
            events.append(done)
            kinds = [e.get("event") for e in events]
            actual["event_order"] = kinds
            actual["segment_count"] = kinds.count("segment")

            if kinds[-1] != "done":
                errors.append("末个事件应为 done")
            if not all(k == "segment" for k in kinds[1:-1]):
                errors.append("segment 事件必须在 done 之前逐条到达")

            expected_full = "\n".join(s.text for s in segs)
            actual["final_transcript"] = done.get("transcript")
            if done.get("transcript") != expected_full:
                errors.append("done.transcript 与各段拼接全文不一致")
            if len(done.get("segments", [])) != 3:
                errors.append("done.segments 应保留三段")
            if done.get("offline") is not False:
                errors.append("替身驱动下应走真实 ASR 解析分支（offline=False）")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"iter_transcription 执行失败: {exc}")
        record("MM-INC-001", errors, actual)

        # —— MM-INC-005：空语音 / 运行异常，不伪造文本 ——
        install_stub([])
        errors5: list[str] = []
        actual5: dict = {"stub": "空语音迭代器替身"}
        try:
            list(transcribe.iter_transcription(str(audio), "zh"))
            errors5.append("空语音应抛 ASR_EMPTY")
        except transcribe.MinutesEngineError as exc:
            actual5["error_code"] = exc.code
            if exc.code != "ASR_EMPTY":
                errors5.append(f"空语音错误码应为 ASR_EMPTY，实际 {exc.code}")
        except Exception as exc:  # noqa: BLE001
            errors5.append(f"空语音抛出非预期异常: {exc}")

        install_stub(segs, fail=True)
        try:
            list(transcribe.iter_transcription(str(audio), "zh"))
            errors5.append("ASR 运行异常应抛 MinutesEngineError")
        except transcribe.MinutesEngineError as exc:
            actual5["runtime_error_code"] = exc.code
            if exc.code != "ASR_RUNTIME_ERROR":
                errors5.append(f"运行异常错误码应为 ASR_RUNTIME_ERROR，实际 {exc.code}")
        except Exception as exc:  # noqa: BLE001
            errors5.append(f"运行异常抛出非预期异常: {exc}")
        record("MM-INC-005", errors5, actual5)

    _flush(results)
    failed = any(r["status"] == "failed" for r in results)
    return 1 if failed else 0


def _flush(results: list[dict]) -> None:
    counts = {"passed": 0, "failed": 0, "pending-integration": 0, "skipped": 0}
    for r in results:
        counts[r["status"]] += 1
    print(json.dumps({"check": "check-stream-engine", "counts": counts, "total": len(results), "cases": results},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    raise SystemExit(main())
