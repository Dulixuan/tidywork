#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""会议类型自动分类（确定性关键词规则，作为推荐结果供模型/人工复核）。

证据优先级（从高到低）：会议主题(title) > 描述/议程(description/agenda) > 原始邮件正文(raw)
> 转写稿(transcript)。各层命中按权重计入总分：主题 ×3，描述/议程/原始正文 ×2，转写稿 ×1。
- 类型优先级：DISC > REQ > ARCH > WEEK > TECH > RPT，无法识别兜底 MTG；
- `types` 返回全部七类可选模板，MTG score=0 且不参与自动打分胜出；
- 主题与下方证据（描述/议程/原始正文/转写稿）指向不同类型且都有命中时，标记 conflict=true；
- 无任何命中时 type=MTG、confidence=low。
"""

from __future__ import annotations

from typing import Any

from templates import TYPES, CLASSIFY_ORDER, get_type


def _hits(text: str, keywords: list[str]) -> list[str]:
    return [kw for kw in keywords if kw and kw in text]


def _winner(scored: list[dict[str, Any]], attr: str) -> str | None:
    ranked = [item for item in scored if item[attr]]
    if not ranked:
        return None
    ranked.sort(key=lambda item: (-len(item[attr]), CLASSIFY_ORDER.index(item["type"])))
    return ranked[0]["type"]


def classify(
    transcript: str,
    title: str = "",
    description: str = "",
    agenda: str = "",
    raw: str = "",
) -> dict[str, Any]:
    body = (transcript or "").lower()
    head = (title or "").lower()
    meta = " ".join([description or "", agenda or "", raw or ""]).lower()

    scored: list[dict[str, Any]] = []
    for code in CLASSIFY_ORDER:
        entry = TYPES[code]
        title_kw = _hits(head, entry["keywords"])
        meta_kw = _hits(meta, entry["keywords"])
        body_kw = _hits(body, entry["keywords"])
        score = 3 * len(title_kw) + 2 * len(meta_kw) + 1 * len(body_kw)
        scored.append({
            "type": code,
            "type_name": entry["name"],
            "score": score,
            "template_title": entry["title"],
            "title_hits": title_kw,
            "meta_hits": meta_kw,
            "body_hits": body_kw,
        })

    scored.sort(key=lambda item: (-item["score"], CLASSIFY_ORDER.index(item["type"])))
    title_winner = _winner(scored, "title_hits")
    meta_winner = _winner(scored, "meta_hits")
    body_winner = _winner(scored, "body_hits")

    # 硬优先级：标题 > 描述/议程/原始正文 > 转写稿；上层命中即定类，不被下层数量盖过。
    if title_winner:
        top_type = title_winner
    elif meta_winner:
        top_type = meta_winner
    elif body_winner:
        top_type = body_winner
    else:
        top_type = None
    top = next(item for item in scored if item["type"] == top_type) if top_type else None

    # 正文侧 = 描述/议程/原始正文 + 转写稿合并判断。
    lower_winner = meta_winner or body_winner

    conflict = False
    conflict_message = ""
    if title_winner and lower_winner and title_winner != lower_winner:
        conflict = True
        conflict_message = (
            f"会议主题指向「{TYPES[title_winner]['name']}」，描述/议程/转写稿关键词指向「"
            f"{TYPES[lower_winner]['name']}」，存在冲突，请人工确认分类。"
        )

    if top is None or top["score"] <= 0:
        recommendation: dict[str, Any] = {
            "type": "MTG",
            "type_name": TYPES["MTG"]["name"],
            "confidence": "low",
            "reasons": ["主题、描述/议程与转写稿均未命中明确会议类型关键词，兜底使用通用会议模板。"],
            "conflict": conflict,
            "conflict_message": conflict_message or "类型不确定，请人工确认。",
            "template_title": TYPES["MTG"]["title"],
        }
    else:
        if title_winner == top["type"]:
            confidence = "high"
        elif top["meta_hits"] or top["body_hits"]:
            confidence = "medium"
        else:
            confidence = "low"
        reasons: list[str] = []
        if top["title_hits"]:
            reasons.append("会议主题命中关键词：" + "、".join(top["title_hits"]))
        if top["meta_hits"]:
            reasons.append("描述/议程命中关键词：" + "、".join(top["meta_hits"]))
        if top["body_hits"]:
            reasons.append("转写稿命中关键词：" + "、".join(top["body_hits"]))
        if conflict:
            reasons.append(conflict_message)
        recommendation = {
            "type": top["type"],
            "type_name": top["type_name"],
            "confidence": confidence,
            "reasons": reasons or ["按规则命中关键词归类。"],
            "conflict": conflict,
            "conflict_message": conflict_message,
            "template_title": top["template_title"],
        }

    # types 枚举全部七类可选模板；前六类按打分排序，MTG 作为兜底选项列在末尾，
    # score=0、无关键词命中，不参与自动打分与胜出（自动胜出只在 CLASSIFY_ORDER 六类内）。
    types = [
        {
            "type": item["type"],
            "type_name": item["type_name"],
            "score": item["score"],
            "template_title": item["template_title"],
        }
        for item in scored
    ]
    types.append(
        {
            "type": "MTG",
            "type_name": TYPES["MTG"]["name"],
            "score": 0,
            "template_title": TYPES["MTG"]["title"],
        }
    )
    return {"recommendation": recommendation, "types": types}


def resolve_type(manual: str | None, recommendation: dict[str, Any]) -> dict:
    """人工选择优先；非法/空值回退推荐结果。"""
    entry = get_type(manual)
    if entry:
        return entry
    code = recommendation.get("type") or "MTG"
    return get_type(code) or TYPES["MTG"]
