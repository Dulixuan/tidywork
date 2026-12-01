"""确定性转写替身（离线，不访问任何音频云服务）。

仅在显式环境变量启用替身时由测试装配；生产默认绝不启用。
CLI: python mock_transcriber.py <file_path> [--meeting-id ID] [--language zh]

输出（stdout, JSON）:
  成功: {"ok": true, "transcript": str, "segments": [{start,end,speaker,text}]}
  失败: 退出码 1，{"ok": false, "error": str, "config_hint": str}

夹具约定（按文件名前缀分流，便于复现）:
  fail-*        转写提供者报错 / 依赖缺失
  nospeaker-*  有 segments 但无说话人信息，speaker 必须为 null（禁止伪造）
  其他音视频     固定 transcript + 带说话人 segments
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    args = sys.argv[1:]
    if not args:
        print(json.dumps({"ok": False, "error": "缺少音频文件路径", "config_hint": "请通过 file_path 传入音视频文件"}, ensure_ascii=False))
        return 1
    file_path = Path(args[0])
    stem = file_path.stem.lower()

    if stem.startswith("fail"):
        print(json.dumps({
            "ok": False,
            "error": "转写提供者不可用：未配置转写服务或缺少本地转写依赖",
            "config_hint": "请在配置中启用转写提供者，或安装离线转写依赖后重试；当前为离线替身场景。",
        }, ensure_ascii=False))
        return 1

    transcript = (
        "张总：今天过一下系统建设进度，一个是文档抽取，一个是接口对接。\n"
        "李经理：抽取准确率目前百分之九十二，比预期百分之九十五还有差距。\n"
        "王工：建议先做格式归一化，再重新抽样验证。\n"
        "张总：接口文档先出框架版，字段等客户确认后再补。"
    )

    if stem.startswith("nospeaker"):
        segments = [
            {"start": 0.0, "end": 8.0, "speaker": None, "text": "今天过一下系统建设进度。"},
            {"start": 8.0, "end": 20.0, "speaker": None, "text": "抽取准确率目前百分之九十二。"},
        ]
    else:
        segments = [
            {"start": 0.0, "end": 8.0, "speaker": "张总", "text": "今天过一下系统建设进度。"},
            {"start": 8.0, "end": 20.0, "speaker": "李经理", "text": "抽取准确率目前百分之九十二。"},
            {"start": 20.0, "end": 32.0, "speaker": "王工", "text": "建议先做格式归一化再重新抽样验证。"},
        ]

    print(json.dumps({"ok": True, "transcript": transcript, "segments": segments}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
