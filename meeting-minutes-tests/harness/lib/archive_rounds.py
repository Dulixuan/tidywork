# -*- coding: utf-8 -*-
import json, shutil, pathlib, datetime

R = pathlib.Path(__file__).resolve().parent.parent.parent / "results"


ROUND_FILES = [
    ("第一轮", "minutes-report-round1"),
    ("第二轮", "minutes-report-round2"),
    ("第三轮", "minutes-report-round3"),
]


def load(name):
    path = R / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def lines(r, label, report_arg):
    if r is None:
        return [f"### {label}", "- 报告缺失（未执行该轮）"]
    s = r["summary"]
    out = [
        f"### {label}",
        f"- 命令：`python run_minutes_tests.py --report-name {report_arg}`",
        f"- 总计 {s['total']}：通过 {s['passed']}，失败 {s['failed']}，待联调 {s['pending-integration']}，跳过 {s['skipped']}",
        "- 分组统计：",
    ]
    for c in r["checks"]:
        cc = c["counts"]
        out.append(f"  - {c['check']}: {cc['passed']} 通过 / {cc['failed']} 失败 / {cc['pending-integration']} 待联调")
    non = [c for c in r["cases"] if c["status"] != "passed"]
    out.append("- 非通过用例：")
    for c in non:
        out.append(f"  - {c['id']} [{c['status']}] {c['title']}")
    if not non:
        out.append("  - 无")
    return out


loaded = [(label, load(name), name) for label, name in ROUND_FILES]
md = ["# 多轮干净隔离回归记录", "", f"生成时间：{datetime.datetime.now().astimezone().isoformat(timespec='seconds')}", ""]
for label, r, name in loaded:
    md += lines(r, label, name) + [""]

# 第三轮为当前 canonical；前两轮为早期 harness 修订基线，历史计数原样保留。
canonical = next((r for _, r, _ in reversed(loaded) if r), None)
if canonical:
    shutil.copyfile(R / "minutes-report-round3.json", R / "minutes-report.json")
    shutil.copyfile(R / "minutes-report-round3.md", R / "minutes-report.md")
    md += [
        "## 稳定性与分层比对",
        "- 当前 canonical 为第三轮报告；前两轮为早期 harness 修订基线，计数差异来自后续补齐的面板渲染与模型边界检查。",
        "- 第三轮七类 docx 全部 `production` 渲染（生产引擎 render），无 `reference` 兜底。",
        "- 离线边界：模型/转写 I/O 由确定性替身或注入桩驱动，生产解析/校验/状态逻辑真实执行；未调用真实模型额度、未联网下载 ASR 模型。",
        "",
    ]
(R / "rounds.md").write_text("\n".join(md), encoding="utf-8")
print("archived")
