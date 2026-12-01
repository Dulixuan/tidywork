#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TidyWorky 邮件/日历会议去重自测。

验证 engine/qqmail_agenda._same_meeting 完善后的判断：
时间（含窗口）+ 标题 + 地点 + 参会人重叠，缺省字段不误判。
"""

import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent.parent / "engine"
sys.path.insert(0, str(ENGINE))

from qqmail_agenda import _same_meeting, _dedupe, TAG_MEETING  # noqa: E402


def M(title, start, location="", attendees=None, source=None):
    d = {
        "tag": "meeting",
        "title": title,
        "meeting_start": start,
        "location": location,
        "attendees": attendees or [],
    }
    if source is not None:
        d["source"] = source
    return d


CASES = [
    (
        "同一会议：日历 vs 邮件通知（标题带 Re: 前缀，地点/参会人一致）",
        True,
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议 128282037307", ["mailto:a@x.com", "b@x.com"]),
        M("Re: 产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
    ),
    (
        "同一会议：开始时间差 30 分钟（窗口内）",
        True,
        M("产品评审会", "2026-11-25T15:00:00+08:00", "", []),
        M("产品评审会", "2026-11-25T15:30:00+08:00", "", []),
    ),
    (
        "不同会议：同一天但时间相差 5 小时",
        False,
        M("产品评审会", "2026-11-25T10:00:00+08:00", "", []),
        M("产品评审会", "2026-11-25T15:00:00+08:00", "", []),
    ),
    (
        "不同会议：标题相似但地点不同",
        False,
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议 128282037307", []),
        M("产品评审会", "2026-11-25T15:00:00+08:00", "北京总部 3F 会议室", []),
    ),
    (
        "不同会议：标题相似但参会人完全不重叠",
        False,
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["c@y.com"]),
    ),
    (
        "同一会议：标题模糊相似（相似度≥0.75），其余一致",
        True,
        M("产品评审会议", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
    ),
    (
        "缺省不误判：邮件缺地点/参会人，日历有 → 仍判同一场",
        True,
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
        M("产品评审会", "2026-11-25T15:00:00+08:00", "", []),
    ),
    (
        "不同会议：参会人交集为空 + 标题相似",
        False,
        M("周会", "2026-11-25T09:00:00+08:00", "腾讯会议", ["team-a@x.com"]),
        M("周会", "2026-11-25T09:00:00+08:00", "腾讯会议", ["team-b@y.com"]),
    ),
    (
        "弱匹配：标题完全不同，但时间+地点+参会人一致 → 同一会（不强求标题）",
        True,
        M("周三下午开会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
        M("产品评审会", "2026-11-25T15:00:00+08:00", "腾讯会议", ["a@x.com"]),
    ),
    (
        "邀请↔回复：时间/地点/参会人缺失，标题相似 + 收发件人互换 → 同一会",
        True,
        M("产品评审会", "", "", [], source={"kind": "mail", "from_email": "zhangsan@x.com", "to_emails": ["me@x.com"]}),
        M("Re: 产品评审会", "", "", [], source={"kind": "mail", "from_email": "me@x.com", "to_emails": ["zhangsan@x.com"]}),
    ),
    (
        "同一发件人反复发（提醒/追问），时间缺失 → 同一会",
        True,
        M("产品评审会", "", "", [], source={"kind": "mail", "from_email": "zhangsan@x.com", "to_emails": ["me@x.com"]}),
        M("产品评审会提醒", "", "", [], source={"kind": "mail", "from_email": "zhangsan@x.com", "to_emails": ["me@x.com"]}),
    ),
    (
        "标题相似但时间缺失且收发件人无关 → 不是同一会（兜底不成立）",
        False,
        M("产品评审会", "", "", [], source={"kind": "mail", "from_email": "a@x.com", "to_emails": ["c1@x.com"]}),
        M("产品评审会", "", "", [], source={"kind": "mail", "from_email": "b@y.com", "to_emails": ["c2@y.com"]}),
    ),
    (
        "单要素一致不作数：仅时间一致、标题不同、地点参会人缺失 → 不是同一会",
        False,
        M("产品评审会", "2026-11-25T15:00:00+08:00", "", []),
        M("项目周会", "2026-11-25T15:00:00+08:00", "", []),
    ),
    (
        "单要素一致不作数：仅标题相似、时间缺失、无收发件人 → 不是同一会",
        False,
        M("产品评审会", "", "", []),
        M("产品评审会", "", "", []),
    ),
]


def test_dedupe_integration():
    """_dedupe 集成：日历 + 邮件同一会议应合并为一条，邮件优先、日历补字段。"""
    cal = {
        "tag": TAG_MEETING,
        "key": "cal:cal-1",
        "title": "产品评审会",
        "meeting_start": "2026-11-25T15:00:00+08:00",
        "meeting_end": "2026-11-25T16:00:00+08:00",
        "location": "腾讯会议 128282037307",
        "attendees": ["a@x.com", "b@x.com"],
        "source": {"kind": "calendar", "uid": "cal-uid-1"},
    }
    mail = {
        "tag": TAG_MEETING,
        "key": "mail:inbox:1",
        "title": "产品评审会",
        "meeting_start": "2026-11-25T15:00:00+08:00",
        "meeting_end": "",
        "location": "",
        "attendees": [],
        "source": {"kind": "mail", "folder": "inbox", "uid": "mail-uid-1"},
    }
    other = {
        "tag": TAG_MEETING,
        "key": "mail:inbox:2",
        "title": "项目周会",
        "meeting_start": "2026-12-02T10:00:00+08:00",
        "meeting_end": "",
        "location": "外部会议",
        "attendees": [],
        "source": {"kind": "mail", "folder": "inbox", "uid": "mail-uid-2"},
    }
    result = _dedupe([cal, mail, other])
    ok = True
    checks = []
    checks.append(("合并后条目数=2", len(result) == 2))
    main_item = result[0]
    checks.append(("邮件优先作为主来源", main_item["source"]["kind"] == "mail"))
    checks.append(("日历 uid 已补入", main_item.get("calendar_uid") == "cal-uid-1"))
    checks.append(("地点已从日历补入", main_item.get("location") == "腾讯会议 128282037307"))
    checks.append(("参会人已从日历补入", set(main_item.get("attendees", [])) == {"a@x.com", "b@x.com"}))
    for desc, passed in checks:
        print(f"[{'PASS' if passed else 'FAIL'}] 集成·{desc}")
        ok = ok and passed
    return ok


def main():
    unit_passed = 0
    for desc, expected, a, b in CASES:
        got = _same_meeting(a, b)
        ok = got == expected
        unit_passed += ok
        mark = "PASS" if ok else "FAIL"
        print(f"[{mark}] {desc}")
        print(f"       期望={expected} 实际={got}")
    print(f"\n单元：{unit_passed}/{len(CASES)} 通过")
    integ_ok = test_dedupe_integration()
    print(f"集成：{'PASS' if integ_ok else 'FAIL'}")
    all_ok = unit_passed == len(CASES) and integ_ok
    print(f"\n总结果：{'全部通过' if all_ok else '存在失败'}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
