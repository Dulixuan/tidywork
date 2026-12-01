"""离线参考 docx 渲染器（纯标准库）。

用途：在生产 Python 引擎（主项目 meeting-minutes/）尚未落地前，验证本套件的
ZIP/XML 可打开性检查器、命名规则与夹具数据本身可用；**不替代生产渲染**。
生产实现必须基于同一套 minutes 中间态渲染标准 Word 样式，本参考件只生成最小合法 OOXML。
"""
from __future__ import annotations

import json
import re
import zipfile
from html import escape
from pathlib import Path
from typing import Any

SECTIONS_BY_TYPE = {
    "DISC": ["会议背景与目标", "业务场景梳理", "核心需求点（业务需求）", "业务规则与约束", "待澄清问题", "下一步计划", "决策事项", "待办事项", "风险与问题", "遗留问题", "成果应用指引"],
    "REQ": ["评审背景", "功能需求评审", "非功能需求评审（技术需求）", "验收标准确认", "决策事项", "待办事项", "风险与问题", "遗留问题", "成果应用指引"],
    "ARCH": ["评审背景", "架构方案概述", "功能需求支撑评审", "非功能需求支撑评审（技术需求）", "接口与数据设计评审", "决策事项", "待办事项", "风险与问题", "遗留问题", "成果应用指引"],
    "WEEK": ["项目进展", "核心议题与讨论", "决策事项", "待办事项", "风险与问题", "遗留问题", "成果应用指引"],
    "TECH": ["讨论背景", "方案对比", "推荐方案", "技术风险与应对", "决策事项", "待办事项", "风险与问题", "遗留问题", "成果应用指引"],
    "RPT": ["主要共识或结论", "下一步行动计划", "遗留待确认问题"],
    "MTG": ["会议背景与目标", "核心议题与讨论", "决策事项", "待办事项", "风险与问题", "遗留问题", "成果应用指引"],
}


def _para(text: str, style: str | None = None) -> str:
    style_xml = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    return f"<w:p>{style_xml}<w:r><w:t xml:space=\"preserve\">{escape(str(text))}</w:t></w:r></w:p>"


def _table(headers: list[str], rows: list[list[str]]) -> str:
    def cell(text: str) -> str:
        return f"<w:tc><w:p><w:r><w:t xml:space=\"preserve\">{escape(str(text))}</w:t></w:r></w:p></w:tc>"
    head = "<w:tr>" + "".join(cell(h) for h in headers) + "</w:tr>"
    body = "".join("<w:tr>" + "".join(cell(c) for c in row) + "</w:tr>" for row in rows)
    return f"<w:tbl><w:tblGrid>{''.join('<w:gridCol/>' for _ in headers)}</w:tblGrid>{head}{body}</w:tbl>"


# 文件名前缀 -> 内部模板类型代码（REG 为项目例会新前缀，内部兼容码 WEEK）
PREFIX_TO_CODE = {"REG": "WEEK"}


def build_document_xml(minutes: dict[str, Any]) -> str:
    prefix = minutes["filename"]["prefix"]
    code = PREFIX_TO_CODE.get(prefix, prefix)
    sections = SECTIONS_BY_TYPE.get(code, SECTIONS_BY_TYPE["MTG"])
    parts: list[str] = [_para(minutes["document_title"], "Heading1")]
    meta = minutes["meta"]
    parts.append(_para(f"会议类型：{meta['meeting_type']}"))
    parts.append(_para(f"会议时间：{meta['meeting_time']}"))
    parts.append(_para(f"参会人员：{('、'.join(meta['participants']))}"))
    parts.append(_para(f"记录人：{meta['recorder']}"))

    summary = minutes["executive_summary"]
    parts.append(_para("会议摘要", "Heading2"))
    parts.append(_para("会议主题：" + summary["meeting_topic"]))
    for issue in summary["key_issues"]:
        parts.append(_para("- " + issue))
    parts.append(_para("主要共识：" + summary["consensus"]))
    parts.append(_para("下一步重点：" + summary["next_focus"]))

    for topic in minutes.get("topics", []):
        parts.append(_para(f"议题 {topic['id']}：{topic['title']}", "Heading3"))
        parts.append(_para("讨论要点：" + topic["discussion"]))

    if minutes.get("decisions"):
        parts.append(_para("决策事项", "Heading2"))
        parts.append(_table(["序号", "决策内容", "决策依据", "影响范围", "决策人"],
                            [[d["id"], d["content"], d["basis"], d["impact"], d["decision_maker"]] for d in minutes["decisions"]]))
    if minutes.get("action_items"):
        parts.append(_para("待办事项", "Heading2"))
        parts.append(_table(["序号", "任务描述", "负责人", "截止日期", "优先级"],
                            [[a["id"], a["task"], a["owner"], a["deadline"], a["priority"]] for a in minutes["action_items"]]))
    if minutes.get("risks"):
        parts.append(_para("风险与问题", "Heading2"))
        parts.append(_table(["风险/问题", "严重程度", "影响范围", "缓解措施", "负责人", "状态"],
                            [[r["risk"], r["severity"], r["impact"], r["mitigation"], r["owner"], r["status"]] for r in minutes["risks"]]))
    if minutes.get("open_issues"):
        parts.append(_para("遗留问题", "Heading2"))
        for issue in minutes["open_issues"]:
            parts.append(_para("- " + issue))

    for section in sections:
        if section not in {"会议摘要"}:
            parts.append(_para(section, "Heading2"))

    body = "".join(parts)
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body}</w:body></w:document>"
    )


CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    "</Types>"
)

RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    "</Relationships>"
)


def render(minutes: dict[str, Any], out_path: str | Path) -> Path:
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", CONTENT_TYPES)
        zf.writestr("_rels/.rels", RELS)
        zf.writestr("word/document.xml", build_document_xml(minutes))
    return out_path


def safe_filename(minutes: dict[str, Any]) -> str:
    """清理非法文件名字符；不覆盖由调用方保证。"""
    topic = re.sub(r'[\\/:*?"<>|]', "", minutes["filename"]["topic"]).strip()
    return minutes["filename"]["full"].replace(minutes["filename"]["topic"], topic)


if __name__ == "__main__":
    import sys

    payload_file, out_file = sys.argv[1], sys.argv[2]
    data = json.loads(Path(payload_file).read_text(encoding="utf-8"))
    render(data, out_file)
    print(json.dumps({"ok": True, "file": out_file}, ensure_ascii=False))
