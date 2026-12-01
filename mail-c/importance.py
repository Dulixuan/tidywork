#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TidyWorky 邮箱 C 阶段 · 自定义重要性 / 重要联系人机制（独立模块）。

不依赖 engine / dsh-plugin，用纯标准库。数据文件独立存放：
- important_contacts.json：重要联系人（邮箱 → 等级 + 备注）
- importance_rules.json：自定义重要性规则（发件人/域名/主题关键词 → 加分）

评分模型（可后续优化）：
  基础分 1 + 发件人匹配 + 发件人域名匹配 + 主题关键词匹配
  重要联系人等级：high=+10 / medium=+5 / low=+2
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
CONTACTS_FILE = HERE / "important_contacts.json"
RULES_FILE = HERE / "importance_rules.json"

LEVEL_SCORE = {"high": 10, "medium": 5, "low": 2}


def _load(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    if path.exists():
        try:
            return json.loads(path.read_text("utf-8"))
        except json.JSONDecodeError:
            pass
    return default


def _save(path: Path, data: dict[str, Any]) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")


def load_contacts() -> dict[str, Any]:
    return _load(CONTACTS_FILE, {"version": 1, "contacts": []})


def load_rules() -> dict[str, Any]:
    return _load(RULES_FILE, {"version": 1, "rules": []})


# ---------------------------------------------------------------------------
# 重要联系人
# ---------------------------------------------------------------------------

def add_contact(email: str, level: str = "medium", name: str = "", note: str = "") -> str:
    if level not in LEVEL_SCORE:
        raise ValueError(f"level 必须是 high/medium/low 之一，收到 {level!r}")
    data = load_contacts()
    contacts = data.setdefault("contacts", [])
    for c in contacts:
        if c.get("email", "").lower() == email.lower():
            c.update({"level": level, "name": name or c.get("name", ""),
                      "note": note or c.get("note", "")})
            _save(CONTACTS_FILE, data)
            return f"已更新重要联系人：{email}（{level}）"
    contacts.append({"email": email, "name": name, "level": level, "note": note})
    _save(CONTACTS_FILE, data)
    return f"已添加重要联系人：{email}（{level}）"


def list_contacts() -> list[dict[str, Any]]:
    return load_contacts().get("contacts", [])


# ---------------------------------------------------------------------------
# 重要性规则
# ---------------------------------------------------------------------------

def add_rule(kind: str, pattern: str, score: int) -> str:
    """kind: sender（发件人邮箱）/ domain（发件人域名）/ subject（主题关键词）。"""
    if kind not in ("sender", "domain", "subject"):
        raise ValueError(f"rule 类型必须是 sender/domain/subject 之一，收到 {kind!r}")
    data = load_rules()
    data.setdefault("rules", []).append({"kind": kind, "pattern": pattern, "score": int(score)})
    _save(RULES_FILE, data)
    return f"已添加规则：{kind}={pattern}（+{score}）"


def list_rules() -> list[dict[str, Any]]:
    return load_rules().get("rules", [])


# ---------------------------------------------------------------------------
# 评分
# ---------------------------------------------------------------------------

def _domain_of(email: str) -> str:
    email = (email or "").strip().lower()
    if "@" not in email:
        return ""
    return email.rsplit("@", 1)[1]


def score_mail(subject: str, sender_email: str) -> dict[str, Any]:
    """给一封邮件打重要性分，返回明细。"""
    sender = (sender_email or "").strip().lower()
    domain = _domain_of(sender)
    subj = (subject or "").lower()

    score = 1.0
    reasons: list[str] = ["基础分 1"]

    contacts = {c.get("email", "").lower(): c for c in list_contacts()}
    if sender in contacts:
        c = contacts[sender]
        lv = c.get("level", "medium")
        gain = LEVEL_SCORE.get(lv, 5)
        score += gain
        reasons.append(f"重要联系人 {c.get('name') or sender}（{lv}）+{gain}")

    for rule in list_rules():
        kind, pattern, gain = rule.get("kind"), (rule.get("pattern") or "").lower(), int(rule.get("score", 0))
        hit = False
        if kind == "sender" and pattern == sender:
            hit = True
        elif kind == "domain" and pattern and pattern == domain:
            hit = True
        elif kind == "subject" and pattern and pattern in subj:
            hit = True
        if hit:
            score += gain
            reasons.append(f"规则 {kind}={rule.get('pattern')} +{gain}")

    return {"score": round(score, 1), "reasons": reasons}


if __name__ == "__main__":
    import sys
    if len(sys.argv) >= 3 and sys.argv[1] == "score":
        print(score_mail(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else ""))
    else:
        print("用法：python importance.py score <subject> [sender_email]")
