#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地归档 CLI 子命令；由 qqmail_cli.build_parser 挂载。"""

from __future__ import annotations

import argparse
import json
from typing import Any

import qqmail_common as common
import qqmail_archive as archive


def output(payload: dict[str, Any], fmt: str = "json") -> None:
    if fmt == "markdown":
        print(payload.get("markdown") or payload.get("error") or json.dumps(payload, ensure_ascii=False))
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=2))


def service(args: argparse.Namespace) -> archive.ArchiveService:
    cfg = common.load_config(getattr(args, "config", ""))
    return archive.ArchiveService(cfg, getattr(args, "root", ""))


def cmd_plan(args: argparse.Namespace) -> None:
    result = archive.plan_from_text(args.text)
    result.update({"success": True, "markdown": result["reason"] + (
        "\n\n目标空间：**" + result["space"] + "**" if result["space"] else ""
    ) + ("\n\n建议空间：**" + result["suggested_space"] + "**（需你确认）" if result["suggested_space"] else "")})
    output(result, args.format)


def _query_from_args(args: argparse.Namespace) -> tuple[dict[str, Any], str]:
    # 预览只使用明确传入的结构化条件；raw_text 原样留痕，不再由文本反推筛选条件。
    query: dict[str, Any] = {}
    space = ""
    if getattr(args, "text", ""):
        query["raw_text"] = args.text
    fields = ("after", "before", "sender", "recipient", "domain", "subject_kw", "body_kw",
              "keyword", "keyword_aliases", "att_ext", "importance")
    for field in fields:
        value = getattr(args, field, "")
        if value not in (None, ""):
            query[field] = value
    if getattr(args, "source", ""):
        query["source"] = args.source
    if getattr(args, "days", 0):
        query["days"] = args.days
        query["after"] = ""
        query["before"] = ""
    if getattr(args, "limit", 0):
        query["limit"] = args.limit
    for field in ("has_attachment", "unread", "flagged"):
        value = getattr(args, field, "")
        if value not in (None, ""):
            query[field] = archive.optional_bool(value)
    if getattr(args, "space_mode", ""):
        query["space_mode"] = args.space_mode
    if getattr(args, "space", ""):
        space = archive.normalize_space_name(args.space)
    return query, archive.normalize_space_name(space)


def _default_space(query: dict[str, Any]) -> str:
    non_date = any(query.get(key) not in (None, "", []) for key in (
        "sender", "recipient", "domain", "subject_kw", "body_kw", "keyword",
        "att_ext", "importance", "has_attachment", "unread", "flagged",
    ))
    if non_date:
        return ""
    after = query.get("after", "")
    parsed = common.parse_date_boundary(after) if after else None
    return f"年度·{(parsed or common.local_now()).year}"


def cmd_preview(args: argparse.Namespace) -> None:
    query, space = _query_from_args(args)
    if not space:
        space = _default_space(query)
    svc = service(args)
    result = svc.preview(query, space)
    result["success"] = True
    output(result, args.format)


def cmd_cancel_preview(args: argparse.Namespace) -> None:
    result = service(args).cancel_preview(args.preview_token)
    output(result, args.format)


def cmd_run(args: argparse.Namespace) -> None:
    excluded = [x.strip() for x in (args.excluded or "").split(",") if x.strip()]
    raw_space = getattr(args, "space", "") or ""
    final_space = raw_space.strip() or None
    result = service(args).run(args.preview_token, excluded=excluded, final_space=final_space)
    result["success"] = result.get("status") not in ("failed",)
    output(result, args.format)


def cmd_job(args: argparse.Namespace) -> None:
    result = service(args).store.get_job(args.id)
    if not result:
        raise common.QQMailError("没有找到归档任务。")
    result["success"] = True
    if result.get("report"):
        result["markdown"] = archive.render_report(result["report"])
    else:
        result["markdown"] = (f"归档任务 `{result['id']}`：{result['status']}；"
                              f"进度 {result['current']}/{result['total']}；新增 {result['new_count']}；"
                              f"跳过 {result['skipped_count']}；失败 {result['failed_count']}。")
    output(result, args.format)


def cmd_spaces(args: argparse.Namespace) -> None:
    svc = service(args)
    spaces = svc.store.list_spaces()
    stats = svc.store.stats()
    lines = [f"### 归档空间（{len(spaces)} 个）", "", f"本地库：`{stats['root']}`", ""]
    if spaces:
        lines.extend(["| 空间 | 邮件数 | 逻辑占用 | 类型 |", "|---|---:|---:|---|"])
        for space in spaces:
            lines.append(f"| {space['name']} | {space['item_count']} | {archive.human_size(space['logical_size'])} | {space['kind']} |")
    else:
        lines.append("尚无空间；先在 DSH 会话里发起一次归档预览。")
    lines.extend(["", f"本地实例 {stats['items']} 封；物理占用 {archive.human_size(stats['physical_size'])}。"])
    output({"success": True, "spaces": spaces, "stats": stats, "markdown": "\n".join(lines)}, args.format)


def cmd_attachment(args: argparse.Namespace) -> None:
    svc = service(args)
    index = max(0, int(args.index or 0))
    att = svc.store.attachment(args.id, index)
    if not att:
        raise common.QQMailError("未找到该归档附件。")
    output({"success": True, "attachment": att,
            "markdown": f"附件：{att.get('name', 'attachment')}（{archive.human_size(att.get('size', 0))}）`{att.get('path', '')}`"},
            args.format)


def cmd_search(args: argparse.Namespace) -> None:
    svc = service(args)
    items = svc.store.search(
        q=args.q, space=args.space, after=args.after, before=args.before, sender=args.sender,
        unread=archive.optional_bool(args.unread),
        has_attachment=archive.optional_bool(args.has_attachment), limit=args.limit,
    )
    output({"success": True, "items": items, "count": len(items),
            "markdown": archive.render_items(items)}, args.format)


def cmd_detail(args: argparse.Namespace) -> None:
    item = service(args).store.detail(args.id, args.folder, args.space)
    if not item:
        raise common.QQMailError("本地归档中未找到该邮件。")
    output({"success": True, "item": item, "markdown": archive.render_detail(item)}, args.format)


def _format(p: argparse.ArgumentParser) -> None:
    p.add_argument("--format", choices=["json", "markdown"], default="json")
    p.add_argument("--root", default="", help="归档库目录；默认读取 config.ini 的 storage.archive_root")


def register_archive_commands(sub: Any) -> None:
    plan = sub.add_parser("archive-plan", help="把自然语言归档需求解析为查询与空间")
    plan.add_argument("--text", required=True)
    _format(plan)
    plan.set_defaults(func=cmd_plan)

    preview = sub.add_parser("archive-preview", help="只读扫描并生成限时预览令牌")
    preview.add_argument("--text", default="")
    preview.add_argument("--space", default="")
    preview.add_argument("--source", default="", help="inbox,sentitems 或 all")
    preview.add_argument("--days", type=int, default=0)
    preview.add_argument("--after", default="")
    preview.add_argument("--before", default="")
    preview.add_argument("--sender", default="")
    preview.add_argument("--recipient", default="")
    preview.add_argument("--domain", default="")
    preview.add_argument("--subject-kw", default="")
    preview.add_argument("--body-kw", default="")
    preview.add_argument("--keyword", default="")
    preview.add_argument("--keyword-aliases", default="", help="受限附加别名，逗号/空格分隔，与主关键词 OR 命中")
    preview.add_argument("--has-attachment", choices=["true", "false"], default="")
    preview.add_argument("--att-ext", default="")
    preview.add_argument("--importance", default="")
    preview.add_argument("--unread", choices=["true", "false"], default="")
    preview.add_argument("--flagged", choices=["true", "false"], default="")
    preview.add_argument("--limit", type=int, default=0)
    preview.add_argument("--space-mode", choices=["new", "existing"], default="")
    _format(preview)
    preview.set_defaults(func=cmd_preview)

    cancel = sub.add_parser("archive-preview-cancel", help="作废未执行的预览令牌；重置或改条件时调用")
    cancel.add_argument("--preview-token", required=True)
    _format(cancel)
    cancel.set_defaults(func=cmd_cancel_preview)

    run = sub.add_parser("archive-run", help="执行已预览且未过期的归档；必须提供预览令牌")
    run.add_argument("--preview-token", required=True)
    run.add_argument("--excluded", default="", help="逗号分隔的排除 exclusion_key，仅作用于当前批次")
    run.add_argument("--space", default="", help="执行阶段最终归档空间；覆盖预览空间，只二次确认去向，不重新扫描")
    _format(run)
    run.set_defaults(func=cmd_run)

    job = sub.add_parser("archive-job", help="查看归档任务进度与报告")
    job.add_argument("--id", default="")
    _format(job)
    job.set_defaults(func=cmd_job)

    spaces = sub.add_parser("archive-space-list", help="列出本地归档空间")
    _format(spaces)
    spaces.set_defaults(func=cmd_spaces)

    search = sub.add_parser("archive-search", help="检索本地归档，不连接邮箱")
    search.add_argument("--q", default="")
    search.add_argument("--space", default="")
    search.add_argument("--after", default="")
    search.add_argument("--before", default="")
    search.add_argument("--sender", default="")
    search.add_argument("--unread", choices=["true", "false"], default="")
    search.add_argument("--has-attachment", choices=["true", "false"], default="")
    search.add_argument("--limit", type=int, default=50)
    _format(search)
    search.set_defaults(func=cmd_search)

    detail = sub.add_parser("archive-detail", help="读取本地归档邮件详情，不连接邮箱")
    detail.add_argument("--id", required=True, help="归档编号；数字时按 UID 查询")
    detail.add_argument("--folder", default="")
    detail.add_argument("--space", default="")
    _format(detail)
    detail.set_defaults(func=cmd_detail)

    attachment = sub.add_parser("archive-attachment", help="读取本地归档附件元数据与路径，不连接邮箱")
    attachment.add_argument("--id", required=True, help="归档编号")
    attachment.add_argument("--index", type=int, default=0, help="附件序号，从 0 开始")
    _format(attachment)
    attachment.set_defaults(func=cmd_attachment)
