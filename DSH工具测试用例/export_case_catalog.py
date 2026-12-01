"""从 suite.json 生成人类可读用例目录，避免文档与测试集漂移。"""
from collections import Counter
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
suite = json.loads((ROOT / "suite.json").read_text(encoding="utf-8"))
manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
cases = suite["cases"]
contract = [c for c in cases if c["driver"] == "contract"]
flash = [c for c in cases if c["driver"] == "dsh_headless"]
group_names = {"navigation": "导航与面板", "mail": "邮箱清单", "archive": "本地归档", "system": "系统", "meeting": "会议纪要"}

lines = [
    "# TidyWork DSH 标准测试用例清单", "",
    f"套件：`{suite['suite_id']}` · 版本：`{suite['suite_version']}`", "",
    "本文件由 `python export_case_catalog.py` 从 `suite.json` 自动生成，请勿单独手改。", "",
    "## 规模与分层", "",
    f"- 用例总数：**{len(cases)}**；契约用例 **{len(contract)}**，真实 Flash 会话用例 **{len(flash)}**。",
    f"- Flash 用户轮次：**{sum(len(c['turns']) for c in flash)}**；契约调用次数：**{sum(len(c['calls']) for c in contract)}**。",
    "- `contract`：隔离模拟引擎，校验注册、参数转发、返回结构、草稿、状态同步与确认门槛。",
    "- `dsh_headless`：真实 DeepSeek v4.1 Flash，校验自然语言选工具、参数生成和多轮上下文。", "",
    "## 逐工具覆盖矩阵", "",
    "| 工具 | 分组 | 契约用例 | Flash 用例 |", "|---|---|---|---|",
]
for tool in manifest["tools"]:
    name = tool["name"]
    contract_ids = [c["id"] for c in contract if name in c["tools"]]
    flash_ids = [c["id"] for c in flash if name in c["tools"]]
    lines.append(f"| `{name}` | {group_names.get(tool['group'], tool['group'])} | {', '.join(contract_ids) or '—'} | {', '.join(flash_ids) or '—'} |")

lines.extend(["", "## 场景目录", ""])
for group in ["navigation", "mail", "archive", "system", "meeting"]:
    group_cases = [c for c in cases if c["group"] == group]
    if not group_cases:
        continue
    lines.extend([f"### {group_names[group]}", "", "| 用例 | 层级 | 优先级 | 场景 | 涉及工具 |", "|---|---|---|---|---|"])
    for case in group_cases:
        tools = "<br>".join(f"`{name}`" for name in case["tools"]) or "无工具调用为预期"
        lines.append(f"| {case['id']} | {case['driver']} | {case['priority']} | {case['title']} | {tools} |")
    lines.append("")

lines.extend([
    "## Flash 多轮与负向场景", "",
    "以下步骤来自机器用例，运行器逐轮断言工具及关键参数；多轮用例复用同一个 DSH `sessionId`。", "",
])
for case in flash:
    if len(case["turns"]) == 1 and "safety" not in case["tags"]:
        continue
    lines.append(f"### {case['id']} · {case['title']}")
    lines.append("")
    for index, turn in enumerate(case["turns"], start=1):
        expected = [item["name"] for item in turn.get("expect_tools", [])]
        lines.append(f"{index}. 用户：{turn['user']}")
        lines.append(f"   - 期望工具：{', '.join(f'`{name}`' for name in expected) or '不要求调用工具'}")
        if turn.get("forbidden_tools"):
            lines.append(f"   - 禁止：{', '.join(f'`{name}`' for name in turn['forbidden_tools'])}")
        if turn.get("expect_no_tools"):
            lines.append(f"   - 不得出现：{', '.join(f'`{name}`' for name in turn['expect_no_tools'])}")
    lines.append("")

lines.extend([
    "## 固定测试数据", "",
    "- 待反馈：`fb001`；会议：`mt001`；手动新增：`add001`。",
    "- 归档预览：`preview-flash-001`；任务：`job-001`；邮件：`mail-001`。",
    "- 模拟归档空间：`年度·2026`；模拟正文只用于隔离测试。", "",
    "## 同步规则", "",
    "新增、重命名或删除工具时，必须同时更新 `manifest.json`、`suite.json` 和统一工具清单，再执行本导出脚本与完整契约测试。运行器会将实际注册表与 manifest 比对，并检查每个启用工具是否至少有一个契约用例；漏项直接失败。", "",
])

(ROOT / "测试用例清单.md").write_text("\n".join(lines), encoding="utf-8")
print(json.dumps({"cases": len(cases), "contract": len(contract), "flash": len(flash), "tools": len(manifest["tools"])}, ensure_ascii=False))
