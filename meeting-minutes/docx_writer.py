#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""标准可编辑 docx 渲染（Python 标准库 zipfile + OOXML，无第三方依赖）。

七类纪要共用统一字体、字号、页边距、标题/正文/列表/表格样式；仅章节与表格字段
随模板类型变化。Markdown 与 Word 基于同一份统一 JSON 渲染，内容一致。
"""

from __future__ import annotations

import html
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

from templates import get_type

# ---- 全局排版规范 ----
BODY_FONT_EA = "宋体"
BODY_FONT_LATIN = "Calibri"
BODY_SIZE = "21"          # 五号 = 10.5pt（half-points）
TITLE_SIZE = "32"         # 16pt
H1_SIZE = "26"            # 13pt
H2_SIZE = "23"            # 11.5pt
MARGIN = "1440"           # 1 英寸 = 1440 twips（上下左右统一）


def _esc(text: Any) -> str:
    return html.escape(str(text if text is not None else ""), quote=False)


class Document:
    """收集段落/表格，最终打包为 docx。"""

    def __init__(self) -> None:
        self.body_xml: list[str] = []
        self.paragraphs = 0
        self.tables = 0

    # ---- 基础构件 ----
    def add_title(self, text: str) -> None:
        self.body_xml.append(
            f'<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr>'
            f'<w:r><w:rPr><w:b/><w:sz w:val="{TITLE_SIZE}"/><w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
            f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r></w:p>'
        )
        self.paragraphs += 1

    def add_meta(self, lines: list[str]) -> None:
        for line in lines:
            if not line:
                continue
            self.body_xml.append(
                f'<w:p><w:pPr><w:spacing w:after="60"/></w:pPr>'
                f'<w:r><w:rPr><w:sz w:val="{BODY_SIZE}"/><w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
                f'<w:t xml:space="preserve">{_esc(line)}</w:t></w:r></w:p>'
            )
            self.paragraphs += 1

    def add_h1(self, text: str) -> None:
        self.body_xml.append(
            f'<w:p><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>'
            f'<w:r><w:rPr><w:b/><w:sz w:val="{H1_SIZE}"/><w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
            f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r></w:p>'
        )
        self.paragraphs += 1

    def add_h2(self, text: str) -> None:
        self.body_xml.append(
            f'<w:p><w:pPr><w:spacing w:before="120" w:after="80"/></w:pPr>'
            f'<w:r><w:rPr><w:b/><w:sz w:val="{H2_SIZE}"/><w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
            f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r></w:p>'
        )
        self.paragraphs += 1

    def add_paragraph(self, text: str) -> None:
        if not text:
            return
        self.body_xml.append(
            f'<w:p><w:pPr><w:spacing w:after="80" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr><w:sz w:val="{BODY_SIZE}"/><w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
            f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r></w:p>'
        )
        self.paragraphs += 1

    def add_bullets(self, items: list[str], ordered: bool = False) -> None:
        for idx, item in enumerate(items, start=1):
            if not item:
                continue
            prefix = f"{idx}. " if ordered else "• "
            self.body_xml.append(
                f'<w:p><w:pPr><w:ind w:left="360"/><w:spacing w:after="60"/></w:pPr>'
                f'<w:r><w:rPr><w:sz w:val="{BODY_SIZE}"/><w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
                f'<w:t xml:space="preserve">{_esc(prefix + item)}</w:t></w:r></w:p>'
            )
            self.paragraphs += 1

    def add_table(self, headers: list[str], rows: list[list[str]]) -> None:
        border = (
            '<w:tblBorders>'
            '<w:top w:val="single" w:sz="4" w:color="999999"/>'
            '<w:left w:val="single" w:sz="4" w:color="999999"/>'
            '<w:bottom w:val="single" w:sz="4" w:color="999999"/>'
            '<w:right w:val="single" w:sz="4" w:color="999999"/>'
            '<w:insideH w:val="single" w:sz="4" w:color="999999"/>'
            '<w:insideV w:val="single" w:sz="4" w:color="999999"/>'
            '</w:tblBorders>'
        )
        xml = [f'<w:tbl><w:tblPr>{border}<w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>']
        for _ in headers:
            xml.append('<w:gridCol/>')
        xml.append('</w:tblGrid>')

        def _cell(text: str, bold: bool) -> str:
            run = (
                f'<w:r><w:rPr>{"<w:b/>" if bold else ""}<w:sz w:val="{BODY_SIZE}"/>'
                f'<w:rFonts w:eastAsia="{BODY_FONT_EA}"/></w:rPr>'
                f'<w:t xml:space="preserve">{_esc(text)}</w:t></w:r>'
            )
            return f'<w:tc><w:tcPr><w:tcBorders>{border}</w:tcBorders></w:tcPr><w:p>{run}</w:p></w:tc>'

        xml.append('<w:tr>')
        for h in headers:
            xml.append(_cell(h, True))
        xml.append('</w:tr>')

        if not rows:
            rows = [["—" for _ in headers]]
        for row in rows:
            xml.append('<w:tr>')
            for i, h in enumerate(headers):
                xml.append(_cell(row[i] if i < len(row) else "—", False))
            xml.append('</w:tr>')
        xml.append('</w:tbl>')
        # 表格后补一个空段落，避免与下一段粘连
        xml.append('<w:p><w:pPr><w:spacing w:after="80"/></w:pPr></w:p>')

        self.body_xml.append("".join(xml))
        self.tables += 1

    # ---- 打包 ----
    def write(self, out_path: str) -> None:
        document_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f'<w:body>{"".join(self.body_xml)}'
            '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
            f'<w:pgMar w:top="{MARGIN}" w:right="{MARGIN}" w:bottom="{MARGIN}" w:left="{MARGIN}"/>'
            '</w:sectPr></w:body></w:document>'
        )
        styles_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:docDefaults><w:rPrDefault><w:rPr>'
            f'<w:rFonts w:ascii="{BODY_FONT_LATIN}" w:hAnsi="{BODY_FONT_LATIN}" w:eastAsia="{BODY_FONT_EA}"/>'
            f'<w:sz w:val="{BODY_SIZE}"/>'
            '</w:rPr></w:rPrDefault></w:docDefaults></w:styles>'
        )
        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            '<Override PartName="/word/styles.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
            '</Types>'
        )
        rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '</Relationships>'
        )
        doc_rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
            '</Relationships>'
        )
        Path(out_path).parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("[Content_Types].xml", content_types)
            zf.writestr("_rels/.rels", rels)
            zf.writestr("word/document.xml", document_xml)
            zf.writestr("word/styles.xml", styles_xml)
            zf.writestr("word/_rels/document.xml.rels", doc_rels)


# ---- 各类型章节装配 ----

def _summary(doc: Document, minutes: dict[str, Any], review: bool) -> None:
    s = minutes.get("executive_summary", {})
    doc.add_h1("会议摘要")
    if review and s.get("review_result"):
        doc.add_paragraph(f"评审结果：{s['review_result']}")
    doc.add_paragraph(f"会议主题：{s.get('meeting_topic') or '—'}")
    if s.get("key_issues"):
        doc.add_bullets(s["key_issues"])
    doc.add_paragraph(f"主要共识：{s.get('consensus') or '—'}")
    doc.add_paragraph(f"下一步重点：{s.get('next_focus') or '—'}")


def _meta_lines(minutes: dict[str, Any], type_name: str) -> list[str]:
    meta = minutes.get("meta", {})
    lines = [
        f"会议类型：{type_name}",
        f"会议时间：{meta.get('meeting_time') or '【时间待确认】'}",
        f"参会人员：{'、'.join(meta.get('participants') or []) or '【需人工确认】'}",
        f"记录人：{meta.get('recorder') or 'AI生成（建议人工确认）'}",
        f"文档版本：{meta.get('version') or 'v1.0'}",
    ]
    if meta.get("project"):
        lines.append(f"关联项目：{meta['project']}")
    return lines


def _common_decisions(doc: Document, minutes: dict[str, Any]) -> None:
    rows = [[d.get("id", ""), d.get("content", ""), d.get("basis", ""),
             d.get("impact", ""), d.get("decision_maker", "")] for d in minutes.get("decisions", [])]
    if rows:
        doc.add_h1("决策事项")
        doc.add_table(["序号", "决策内容", "决策依据", "影响范围", "决策人"], rows)


def _common_action_items(doc: Document, minutes: dict[str, Any]) -> None:
    rows = [[a.get("id", ""), a.get("task", ""), a.get("owner", ""),
             a.get("deadline", ""), a.get("priority", "")] for a in minutes.get("action_items", [])]
    if rows:
        doc.add_h1("待办事项")
        doc.add_table(["序号", "任务描述", "负责人", "截止日期", "优先级"], rows)


def _common_risks(doc: Document, minutes: dict[str, Any], columns: list[str] | None = None) -> None:
    rows = [[r.get("risk", ""), r.get("severity", ""), r.get("impact", ""),
             r.get("mitigation", ""), r.get("owner", ""), r.get("status", "")] for r in minutes.get("risks", [])]
    if rows:
        doc.add_h1("风险与问题")
        doc.add_table(columns or ["风险/问题", "严重程度", "影响范围", "缓解措施", "负责人", "状态"], rows)


def _common_open(doc: Document, minutes: dict[str, Any]) -> None:
    if minutes.get("open_issues"):
        doc.add_h1("遗留问题")
        doc.add_bullets(minutes["open_issues"], ordered=True)


def _common_mapping(doc: Document, minutes: dict[str, Any]) -> None:
    rows = [[m.get("stage", ""), "、".join(m.get("topic_ids", []) or []),
             m.get("content", ""), m.get("doc_type", "")] for m in minutes.get("downstream_mapping", [])]
    if rows:
        doc.add_h1("成果应用指引")
        doc.add_table(["工作环节", "引用章节", "关键输入内容", "文档类型"], rows)


def _common_attachments(doc: Document, minutes: dict[str, Any]) -> None:
    if minutes.get("attachments"):
        doc.add_h1("附件")
        doc.add_bullets(minutes["attachments"], ordered=True)


def _topics(doc: Document, minutes: dict[str, Any]) -> None:
    topics = minutes.get("topics", [])
    if not topics:
        return
    doc.add_h1("核心议题与讨论")
    for t in topics:
        doc.add_h2(f"议题 {t.get('id', '') or ''}：{t.get('title', '') or '—'}")
        doc.add_paragraph(f"讨论要点：{t.get('discussion', '') or '—'}")
        decisions = t.get("decisions")
        if isinstance(decisions, list):
            decisions = "、".join(str(x).strip() for x in decisions if str(x).strip())
        if decisions:
            doc.add_paragraph(f"相关决策：{decisions}")
        if t.get("pending"):
            doc.add_paragraph(f"待确认：{t['pending']}")


def render(minutes: dict[str, Any], template_code: str, out_path: str) -> dict[str, Any]:
    entry = get_type(template_code)
    if not entry:
        raise ValueError(f"未知模板类型：{template_code}")

    doc = Document()
    doc.add_title(minutes.get("document_title") or entry["name"])
    doc.add_meta(_meta_lines(minutes, entry["name"]))
    _summary(doc, minutes, entry["review"])

    code = entry["code"]
    if code == "DISC":
        if minutes.get("background"):
            doc.add_h1("一、会议背景与目标")
            doc.add_paragraph(minutes["background"])
        scenarios = minutes.get("scenarios", [])
        if scenarios:
            doc.add_h1("二、业务场景梳理")
            for sc in scenarios:
                doc.add_h2(sc.get("name", "场景"))
                doc.add_bullets([
                    f"涉及角色：{sc.get('roles', '—')}",
                    f"当前痛点：{sc.get('pain', '—')}",
                    f"期望目标：{sc.get('goal', '—')}",
                    f"关键业务流程：{sc.get('flow', '—')}",
                ])
        req = minutes.get("requirements", [])
        if req:
            doc.add_h1("三、核心需求点（业务需求）")
            doc.add_table(["序号", "需求描述", "业务价值", "优先级", "涉及系统/模块", "备注"],
                          [[r.get("id", ""), r.get("desc", ""), r.get("value", ""),
                            r.get("priority", ""), r.get("system", ""), r.get("note", "")] for r in req])
        if minutes.get("rules"):
            doc.add_h1("四、业务规则与约束")
            doc.add_bullets(minutes["rules"])
        clar = minutes.get("clarifications", [])
        if clar:
            doc.add_h1("五、待澄清问题")
            doc.add_table(["序号", "问题描述", "负责确认人", "计划确认时间", "影响范围"],
                          [[c.get("id", ""), c.get("issue", ""), c.get("owner", ""),
                            c.get("due", ""), c.get("scope", "")] for c in clar])
        plan = minutes.get("action_plan", [])
        if plan:
            doc.add_h1("六、下一步计划")
            doc.add_table(["序号", "任务", "负责人", "截止日期", "产出物"],
                          [[a.get("id", ""), a.get("task", ""), a.get("owner", ""),
                            a.get("deadline", ""), a.get("deliverable", "")] for a in plan])
        _common_decisions(doc, minutes)
        _common_action_items(doc, minutes)
        _common_risks(doc, minutes)
        _common_open(doc, minutes)
        _common_mapping(doc, minutes)

    elif code == "REQ":
        if minutes.get("background"):
            doc.add_h1("一、评审背景")
            doc.add_paragraph(minutes["background"])
        fr = minutes.get("functional_review", [])
        if fr:
            doc.add_h1("二、功能需求评审")
            doc.add_table(["需求编号", "需求描述", "评审结论", "修改意见", "责任人"],
                          [[f.get("id", ""), f.get("desc", ""), f.get("conclusion", ""),
                            f.get("comment", ""), f.get("owner", "")] for f in fr])
        nfr = minutes.get("nonfunctional_review", [])
        if nfr:
            doc.add_h1("三、非功能需求评审（技术需求）")
            doc.add_table(["需求编号", "需求类型", "需求描述", "评审结论", "技术可行性", "责任人"],
                          [[n.get("id", ""), n.get("kind", ""), n.get("desc", ""),
                            n.get("conclusion", ""), n.get("feasibility", ""), n.get("owner", "")] for n in nfr])
        acc = minutes.get("acceptance", [])
        if acc:
            doc.add_h1("四、验收标准确认")
            doc.add_table(["需求编号", "验收标准", "可验证性", "测试方式", "备注"],
                          [[a.get("id", ""), a.get("criteria", ""), a.get("verifiable", ""),
                            a.get("test_method", ""), a.get("note", "")] for a in acc])
        _common_decisions(doc, minutes)
        _common_action_items(doc, minutes)
        _common_risks(doc, minutes)
        _common_open(doc, minutes)
        _common_mapping(doc, minutes)

    elif code == "ARCH":
        if minutes.get("background"):
            doc.add_h1("一、评审背景")
            doc.add_paragraph(minutes["background"])
        if minutes.get("recommended_solution"):
            doc.add_h1("二、架构方案概述")
            doc.add_paragraph(minutes["recommended_solution"])
        fr = minutes.get("functional_review", [])
        if fr:
            doc.add_h1("三、功能需求支撑评审")
            doc.add_table(["需求编号", "功能需求", "架构支撑方案", "评审结论", "备注"],
                          [[f.get("id", ""), f.get("desc", ""), f.get("comment", ""),
                            f.get("conclusion", ""), f.get("note", "")] for f in fr])
        nfr = minutes.get("nonfunctional_review", [])
        if nfr:
            doc.add_h1("四、非功能需求支撑评审（技术需求）")
            doc.add_table(["需求编号", "非功能需求类型", "指标要求", "架构支撑方案", "评审结论", "风险"],
                          [[n.get("id", ""), n.get("kind", ""), n.get("desc", ""),
                            n.get("feasibility", ""), n.get("conclusion", ""), n.get("comment", "")] for n in nfr])
        acc = minutes.get("acceptance", [])
        if acc:
            doc.add_h1("五、接口与数据设计评审")
            doc.add_table(["接口/数据项", "设计要点", "评审结论", "修改意见"],
                          [[a.get("id", ""), a.get("criteria", ""), a.get("verifiable", ""), a.get("note", "")] for a in acc])
        _common_decisions(doc, minutes)
        _common_action_items(doc, minutes)
        _common_risks(doc, minutes)
        _common_open(doc, minutes)
        _common_mapping(doc, minutes)

    elif code == "WEEK":
        progress = minutes.get("progress", [])
        if progress:
            doc.add_h1("一、项目进展")
            doc.add_table(["任务", "负责人", "计划完成", "实际完成", "状态", "备注"],
                          [[p.get("task", ""), p.get("owner", ""), p.get("planned", ""),
                            p.get("actual", ""), p.get("status", ""), p.get("note", "")] for p in progress])
        _topics(doc, minutes)
        _common_decisions(doc, minutes)
        _common_action_items(doc, minutes)
        _common_risks(doc, minutes)
        _common_open(doc, minutes)
        _common_mapping(doc, minutes)

    elif code == "TECH":
        if minutes.get("background"):
            doc.add_h1("一、讨论背景")
            doc.add_paragraph(minutes["background"])
        compare = minutes.get("solution_compare", [])
        if compare:
            doc.add_h1("二、方案对比")
            doc.add_table(["方案", "描述", "优点", "缺点", "适用场景", "评估结论"],
                          [[c.get("option", ""), c.get("desc", ""), c.get("pros", ""),
                            c.get("cons", ""), c.get("scenario", ""), c.get("conclusion", "")] for c in compare])
        if minutes.get("recommended_solution"):
            doc.add_h1("三、推荐方案")
            doc.add_paragraph(minutes["recommended_solution"])
        tech = minutes.get("tech_risks", [])
        if tech:
            doc.add_h1("四、技术风险与应对")
            doc.add_table(["风险", "影响", "应对措施", "负责人"],
                          [[t.get("risk", ""), t.get("impact", ""), t.get("mitigation", ""), t.get("owner", "")] for t in tech])
        _common_decisions(doc, minutes)
        _common_action_items(doc, minutes)
        _common_risks(doc, minutes)
        _common_open(doc, minutes)
        _common_mapping(doc, minutes)

    elif code == "RPT":
        if minutes.get("agreements"):
            doc.add_h1("一、主要共识或结论")
            doc.add_bullets(minutes["agreements"], ordered=True)
        plan = minutes.get("action_plan", [])
        if plan:
            doc.add_h1("二、下一步行动计划")
            doc.add_table(["编号", "任务", "负责人", "截止日期", "优先级", "产出物"],
                          [[a.get("id", ""), a.get("task", ""), a.get("owner", ""),
                            a.get("deadline", ""), a.get("priority", ""), a.get("deliverable", "")] for a in plan])
        questions = minutes.get("questions", [])
        if questions:
            doc.add_h1("三、遗留待确认问题")
            doc.add_table(["编号", "问题", "确认方", "计划确认时间", "影响范围"],
                          [[q.get("id", ""), q.get("issue", ""), q.get("owner", ""),
                            q.get("due", ""), q.get("scope", "")] for q in questions])

    else:  # MTG
        if minutes.get("background"):
            doc.add_h1("一、会议背景与目标")
            doc.add_paragraph(minutes["background"])
        _topics(doc, minutes)
        _common_decisions(doc, minutes)
        _common_action_items(doc, minutes)
        _common_risks(doc, minutes, columns=["风险/问题", "严重程度", "缓解措施", "负责人", "跟进时间"])
        _common_open(doc, minutes)
        _common_mapping(doc, minutes)

    _common_attachments(doc, minutes)
    doc.write(out_path)

    return {
        "paragraphs": doc.paragraphs,
        "tables": doc.tables,
        "written_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
    }
