#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""七类会议纪要模板注册表（与 meeting-minutes-contract.md 类型表一一对应）。

code        : 模板类型缩写，同时是文件名前缀与 minutes.template_type 合法值
name        : 中文类型名
title       : 笔记模板精确标题（标签导航后按此标题读取完整正文）
prefix      : 文件名前缀
review      : 是否评审类（摘要是否带“评审结果”）
keywords    : 分类关键词（按 SKILL.md 二节优先级排序，越靠前优先级越高）
file        : 原始 Markdown 模板文件名（templates/ 目录下）
"""

from __future__ import annotations

# 代码 -> 注册表条目
TYPES: dict[str, dict] = {
    "DISC": {
        "code": "DISC",
        "name": "需求讨论会",
        "title": "会议纪要模板－需求讨论会",
        "prefix": "DISC",
        "review": False,
        "file": "需求讨论会.md",
        "keywords": [
            "需求讨论", "业务场景", "用户故事", "流程梳理", "业务规则",
            "初步想法", "头脑风暴", "调研", "需求背景", "痛点",
        ],
    },
    "REQ": {
        "code": "REQ",
        "name": "需求评审会",
        "title": "会议纪要模板－需求评审会",
        "prefix": "REQ",
        "review": True,
        "file": "需求评审会.md",
        "keywords": [
            "需求评审", "PRD", "软件需求规格", "功能点", "验收标准",
            "原型确认", "需求确认", "需求规格", "评审需求",
        ],
    },
    "ARCH": {
        "code": "ARCH",
        "name": "架构评审会",
        "title": "会议纪要模板－架构评审会",
        "prefix": "ARCH",
        "review": True,
        "file": "架构评审会.md",
        "keywords": [
            "架构评审", "架构", "技术方案", "数据库", "接口", "部署",
            "性能", "安全", "技术评审", "微服务",
        ],
    },
    "WEEK": {
        "code": "WEEK",
        "name": "项目例会",
        "title": "会议纪要模板－项目例会",
        "prefix": "REG",
        "review": False,
        "file": "项目例会.md",
        "keywords": [
            # 新口径高优先级识别词（项目例会 / 例会 / 项目进展同步）
            "项目例会", "例会", "项目进展同步",
            "进度", "里程碑", "风险", "阻塞", "周报",
            "同步", "阶段汇报", "验证",
            # 旧“项目周会 / 周会 / 下周计划”仅作分类兼容关键词，不作为新显示名称
            "项目周会", "周会", "下周计划",
        ],
    },
    "TECH": {
        "code": "TECH",
        "name": "技术方案讨论",
        "title": "会议纪要模板－技术方案讨论",
        "prefix": "TECH",
        "review": False,
        "file": "技术方案讨论.md",
        "keywords": [
            "技术选型", "实现方案", "难点", "评估", "技术预研", "POC",
            "方案对比", "选型", "技术讨论",
        ],
    },
    "RPT": {
        "code": "RPT",
        "name": "汇报版",
        "title": "会议纪要模板－汇报版",
        "prefix": "RPT",
        "review": False,
        "file": "汇报版.md",
        "keywords": [
            "领导汇报", "汇报材料", "精简", "向上汇报", "给领导看",
            "进展汇报", "汇报",
        ],
    },
    "MTG": {
        "code": "MTG",
        "name": "通用会议",
        "title": "会议纪要模板－通用会议",
        "prefix": "MTG",
        "review": False,
        "file": "通用会议.md",
        "keywords": [],
    },
}

# 分类优先级（MTG 兜底，不参与打分）
CLASSIFY_ORDER = ["DISC", "REQ", "ARCH", "WEEK", "TECH", "RPT"]

TEMPLATE_TAG = "会议纪要模板"

# 合法模板类型集合（含兜底）
VALID_CODES = tuple(TYPES.keys())


def get_type(code: str) -> dict | None:
    """按 code 取注册表条目；非法 code 返回 None。"""
    if not code:
        return None
    return TYPES.get(str(code).strip().upper())


def title_for(code: str) -> str | None:
    entry = get_type(code)
    return entry["title"] if entry else None
