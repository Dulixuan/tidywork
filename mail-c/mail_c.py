#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TidyWorky 邮箱 C 阶段工具（独立 CLI 入口，不依赖 engine/dsh-plugin）。

能力：
  1. 自定义重要性 / 重要联系人（importance.py）
  2. 邮件本地归档 .eml + 索引（archive.py）

用法示例：
  python mail_c.py important-contact add lilei@example.com --level high --name 李经理
  python mail_c.py important-contact list
  python mail_c.py rule add subject 周报 5
  python mail_c.py rule list
  python mail_c.py score "产品评审会" lilei@example.com
  python mail_c.py archive --folder INBOX --days 30 --dry-run
  python mail_c.py archive-search 产品评审
"""

from __future__ import annotations

import argparse

import archive
import importance


def _cmd_important_contact(args: argparse.Namespace) -> None:
    if args.action == "add":
        print(importance.add_contact(
            args.email, level=args.level, name=args.name or "", note=args.note or ""))
    elif args.action == "list":
        contacts = importance.list_contacts()
        if not contacts:
            print("暂无重要联系人。")
            return
        for c in contacts:
            print(f"{c.get('level', 'medium'):6} {c.get('email')}  {c.get('name')}  {c.get('note')}")


def _cmd_rule(args: argparse.Namespace) -> None:
    if args.action == "add":
        print(importance.add_rule(args.kind, args.pattern, args.score))
    elif args.action == "list":
        rules = importance.list_rules()
        if not rules:
            print("暂无重要性规则。")
            return
        for r in rules:
            print(f"{r.get('kind')}={r.get('pattern')}  +{r.get('score')}")


def _cmd_score(args: argparse.Namespace) -> None:
    res = importance.score_mail(args.subject, args.sender or "")
    print(f"重要性得分：{res['score']}")
    for reason in res["reasons"]:
        print(f"  - {reason}")


def _cmd_archive(args: argparse.Namespace) -> None:
    res = archive.archive(
        folder=args.folder or "INBOX",
        days=args.days,
        limit=args.limit,
        dry_run=args.dry_run,
    )
    print(f"归档：{res}")


def _cmd_archive_search(args: argparse.Namespace) -> None:
    rows = archive.search_index(args.keyword or "")
    print(f"归档索引命中 {len(rows)} 条：")
    for r in rows:
        print(f"  {r.get('date', '')[:16]}  {r.get('subject', '')}  ({r.get('from', '')})  → {r.get('eml')}")


def _cmd_export_mbox(args: argparse.Namespace) -> None:
    res = archive.export_mbox(
        folder=args.folder or "INBOX",
        days=args.days,
        limit=args.limit,
        output=args.output or None,
    )
    print(f"导出 mbox：{res}")


def _cmd_learn(args: argparse.Namespace) -> None:
    rows = archive.learn_contacts(
        folder=args.folder or "INBOX",
        days=args.days,
        limit=args.limit,
        min_count=args.min_count,
    )
    if not rows:
        print("未发现足够的往来联系人。")
        return
    print(f"建议重要联系人（按往来频次，共 {len(rows)} 人）：")
    for r in rows:
        print(f"  [{r['suggested_level']:6}] {r['email']}  {r['name']}  (x{r['count']})")
    if args.apply:
        applied = 0
        for r in rows:
            if r["suggested_level"] in ("high", "medium"):
                print(importance.add_contact(
                    r["email"], level=r["suggested_level"],
                    name=r["name"], note=f"往来 x{r['count']}"))
                applied += 1
        print(f"已写入 {applied} 个重要联系人。")
    else:
        print("（提示：加 --apply 可把 high/medium 建议写入重要联系人）")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="mail_c", description="TidyWorky 邮箱 C 阶段工具")
    sub = p.add_subparsers(dest="cmd")

    ic = sub.add_parser("important-contact", help="重要联系人管理")
    icsub = ic.add_subparsers(dest="action")
    ica = icsub.add_parser("add", help="添加/更新重要联系人")
    ica.add_argument("email")
    ica.add_argument("--level", default="medium", choices=["high", "medium", "low"])
    ica.add_argument("--name", default="")
    ica.add_argument("--note", default="")
    icsub.add_parser("list", help="列出重要联系人")

    r = sub.add_parser("rule", help="重要性规则管理")
    rsub = r.add_subparsers(dest="action")
    ra = rsub.add_parser("add", help="添加规则")
    ra.add_argument("kind", choices=["sender", "domain", "subject"])
    ra.add_argument("pattern")
    ra.add_argument("score", type=int)
    rsub.add_parser("list", help="列出规则")

    s = sub.add_parser("score", help="给一封邮件打重要性分")
    s.add_argument("subject")
    s.add_argument("sender", nargs="?", default="")

    a = sub.add_parser("archive", help="归档邮件为 .eml + 索引")
    a.add_argument("--folder", default="INBOX")
    a.add_argument("--days", type=int, default=None)
    a.add_argument("--limit", type=int, default=200)
    a.add_argument("--dry-run", action="store_true")

    as_ = sub.add_parser("archive-search", help="在归档索引里检索")
    as_.add_argument("keyword", nargs="?", default="")

    am = sub.add_parser("export-mbox", help="把邮件合并导出为 mbox 文件")
    am.add_argument("--folder", default="INBOX")
    am.add_argument("--days", type=int, default=None)
    am.add_argument("--limit", type=int, default=500)
    am.add_argument("--output", default="")

    l = sub.add_parser("learn", help="从往来邮件学习建议重要联系人（只读）")
    l.add_argument("--folder", default="INBOX")
    l.add_argument("--days", type=int, default=30)
    l.add_argument("--limit", type=int, default=300)
    l.add_argument("--min-count", type=int, default=2)
    l.add_argument("--apply", action="store_true", help="把 high/medium 建议写入重要联系人")
    return p


def main() -> None:
    args = build_parser().parse_args()
    if args.cmd == "important-contact":
        _cmd_important_contact(args)
    elif args.cmd == "rule":
        _cmd_rule(args)
    elif args.cmd == "score":
        _cmd_score(args)
    elif args.cmd == "archive":
        _cmd_archive(args)
    elif args.cmd == "archive-search":
        _cmd_archive_search(args)
    elif args.cmd == "export-mbox":
        _cmd_export_mbox(args)
    elif args.cmd == "learn":
        _cmd_learn(args)
    else:
        build_parser().print_help()


if __name__ == "__main__":
    main()
