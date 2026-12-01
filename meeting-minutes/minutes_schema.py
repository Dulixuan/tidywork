#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""会议纪要统一 JSON 校验与归一化。

生产流程：宿主模型（deepseek-flash / high）按模板抽取结构化结果 -> 本模块校验
统一 JSON -> docx 渲染。校验只做结构、类型与封闭枚举检查，不替模型补写语义内容；
缺失的可选字段渲染时以占位符呈现，必填核心项缺失或结构/枚举非法则返回明确错误，
不生成文档。

口径说明（与 meeting-minutes-tests/contract/minutes-schema.json 的取舍）：
- 本模块校验的是“模型抽取后的中间态 minutes”，文件名由渲染环节按会议类型/议题/
  日期推导，因此不在本模块把 filename 作为必填对象，也不校验其日期/全名正则；
- 可选章节列表允许缺省或为空（离线替身、内容稀少的合法纪要不应被 minItems 拒绝）；
- 封闭枚举（待办优先级、风险严重程度、评审结果）取值非法即报错，不做静默改写；
- 条目内可选字段缺失以占位符兜底，不阻断生成；类型错误（对象写成标量、列表写成
  字符串）才收集为结构错误。
"""

from __future__ import annotations

from typing import Any

from templates import get_type

# 各条目列表的标准字段（缺失补占位符，不报错）
_LIST_FIELDS: dict[str, list[str]] = {
    "progress": ["task", "owner", "planned", "actual", "status", "note"],
    "topics": ["id", "title", "discussion", "decisions", "pending"],
    "requirements": ["id", "desc", "value", "priority", "system", "note"],
    "clarifications": ["id", "issue", "owner", "due", "scope"],
    "scenarios": ["name", "roles", "pain", "goal", "flow"],
    "functional_review": ["id", "module", "desc", "conclusion", "comment", "owner"],
    "nonfunctional_review": ["id", "kind", "desc", "conclusion", "feasibility", "owner"],
    "acceptance": ["id", "criteria", "verifiable", "test_method", "note"],
    "solution_compare": ["option", "desc", "pros", "cons", "scenario", "conclusion"],
    "tech_risks": ["risk", "impact", "mitigation", "owner"],
    "decisions": ["id", "content", "basis", "impact", "decision_maker"],
    "action_items": ["id", "task", "owner", "deadline", "priority"],
    "risks": ["risk", "severity", "impact", "mitigation", "owner", "status"],
    "downstream_mapping": ["stage", "topic_ids", "content", "doc_type"],
    "action_plan": ["id", "task", "owner", "deadline", "priority", "deliverable"],
    "questions": ["id", "issue", "owner", "due", "scope"],
}

# 条目内属于字符串数组的字段（其余字段按字符串归一化）
_ITEM_LIST_FIELDS: dict[str, set[str]] = {
    "topics": {"decisions"},
    "downstream_mapping": {"topic_ids"},
}

# 纯字符串列表
_PLAIN_LISTS = ("rules", "open_issues", "agreements", "attachments", "key_issues")

# 顶层可选列表键（dict 条目）
_DICT_LISTS = tuple(_LIST_FIELDS.keys())

# 封闭枚举：条目字段 -> 合法取值集合
_PRIORITY_VALUES = {"高", "中", "低"}
_SEVERITY_VALUES = {"高", "中", "低"}
_REVIEW_RESULTS = {"通过", "有条件通过", "不通过"}
_ENUM_FIELDS: dict[str, dict[str, set[str]]] = {
    "action_items": {"priority": _PRIORITY_VALUES},
    "risks": {"severity": _SEVERITY_VALUES},
}

PLACEHOLDER = "—"
PENDING = "待确认"


def _s(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    return str(value).strip()


def _as_str_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    if isinstance(value, list):
        return [_s(v) for v in value if _s(v)]
    return [_s(value)]


def _normalize_dict_item(item: Any, fields: list[str], list_fields: set[str]) -> dict[str, Any]:
    if isinstance(item, dict):
        out: dict[str, Any] = {}
        for field in fields:
            if field in list_fields:
                value = item.get(field)
                out[field] = value if isinstance(value, list) else _as_str_list(value)
            else:
                out[field] = _s(item.get(field)) or PLACEHOLDER
        return out
    # 非 dict 条目：整体放入第一个字段（结构错误已在校验阶段收集）
    out = {field: PLACEHOLDER for field in fields}
    out[fields[0]] = _s(item) or PLACEHOLDER
    return out


def validate_minutes(raw: Any, template_type: str | None = None) -> tuple[dict, list[str]]:
    """校验并归一化 minutes 对象。

    返回 (normalized, errors)；errors 为空表示通过。
    """
    errors: list[str] = []

    if raw is None:
        return {}, ["minutes 为空：缺少模型按模板提取的结构化纪要对象。"]
    if not isinstance(raw, dict):
        return {}, ["minutes 必须是 JSON 对象。"]

    minutes: dict[str, Any] = {}

    # ---- meta ----
    meta_raw = raw.get("meta")
    if meta_raw is not None and not isinstance(meta_raw, dict):
        errors.append("meta 必须是对象。")
    meta = meta_raw if isinstance(meta_raw, dict) else {}

    participants = meta.get("participants")
    if participants is not None and not isinstance(participants, list):
        errors.append("meta.participants 必须是字符串数组。")

    minutes["meta"] = {
        "meeting_type": _s(meta.get("meeting_type")),
        "meeting_time": _s(meta.get("meeting_time")),
        "participants": _as_str_list(participants),
        "recorder": _s(meta.get("recorder")) or "AI生成（建议人工确认）",
        "version": _s(meta.get("version")) or "v1.0",
        "project": _s(meta.get("project")),
    }

    # ---- 标题 ----
    document_title = _s(raw.get("document_title"))
    if not document_title:
        errors.append("document_title 缺失：纪要文档标题不能为空。")
    minutes["document_title"] = document_title

    # ---- 摘要 ----
    summary_raw = raw.get("executive_summary")
    if summary_raw is not None and not isinstance(summary_raw, dict):
        errors.append("executive_summary 必须是对象。")
    summary = summary_raw if isinstance(summary_raw, dict) else {}

    key_issues = summary.get("key_issues")
    if key_issues is not None and not isinstance(key_issues, list):
        errors.append("executive_summary.key_issues 必须是字符串数组。")

    review_result = _s(summary.get("review_result"))
    if review_result and review_result not in _REVIEW_RESULTS:
        errors.append(
            f"executive_summary.review_result 非法取值 {review_result!r}，"
            f"应为：{'/'.join(sorted(_REVIEW_RESULTS))}。"
        )

    minutes["executive_summary"] = {
        "meeting_topic": _s(summary.get("meeting_topic")),
        "key_issues": _as_str_list(key_issues),
        "consensus": _s(summary.get("consensus")),
        "next_focus": _s(summary.get("next_focus")),
        "review_result": review_result or None,
    }
    if not minutes["executive_summary"]["meeting_topic"]:
        errors.append("executive_summary.meeting_topic 缺失：摘要会议主题不能为空。")

    minutes["background"] = _s(raw.get("background"))
    minutes["recommended_solution"] = _s(raw.get("recommended_solution"))

    # ---- 纯字符串列表 ----
    for key in _PLAIN_LISTS:
        value = raw.get(key)
        if value is not None and not isinstance(value, list):
            errors.append(f"{key} 必须是字符串数组。")
        minutes[key] = _as_str_list(value)

    # ---- dict 条目列表 ----
    for key in _DICT_LISTS:
        value = raw.get(key)
        if value is None:
            minutes[key] = []
            continue
        if not isinstance(value, list):
            errors.append(f"{key} 必须是列表。")
            minutes[key] = []
            continue

        list_fields = _ITEM_LIST_FIELDS.get(key, set())
        enum_fields = _ENUM_FIELDS.get(key, {})
        normalized_items: list[dict[str, Any]] = []
        for idx, item in enumerate(value):
            if not isinstance(item, dict):
                errors.append(f"{key}[{idx}] 必须是对象。")
            if isinstance(item, dict):
                for field, allowed in enum_fields.items():
                    enum_value = _s(item.get(field))
                    if enum_value and enum_value not in allowed:
                        errors.append(
                            f"{key}[{idx}].{field} 非法取值 {enum_value!r}，"
                            f"应为：{'/'.join(sorted(allowed))}。"
                        )
            normalized_items.append(
                _normalize_dict_item(item, _LIST_FIELDS[key], list_fields)
            )
        minutes[key] = normalized_items

    # ---- 类型一致性提示（不阻断：人工选择类型优先）----
    entry = get_type(template_type)
    if entry:
        minutes["meta"]["meeting_type"] = minutes["meta"]["meeting_type"] or entry["name"]

    # ---- 实质性内容兜底校验：任何章节都为空时视为提取失败 ----
    substantive = (
        minutes["topics"] or minutes["decisions"] or minutes["action_items"]
        or minutes["open_issues"] or minutes["progress"] or minutes["requirements"]
        or minutes["risks"] or minutes["rules"] or minutes["agreements"]
        or minutes["solution_compare"] or minutes["functional_review"]
        or minutes["nonfunctional_review"]
    )
    if not substantive:
        errors.append("纪要正文为空：未提取到任何议题、决策、待办、风险或遗留问题。")

    return minutes, errors
