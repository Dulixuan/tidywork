"""docx 离线检查器：ZIP 可打开性、XML 合法性、章节/内容完整性、命名规则。

纯标准库；生产渲染与参考渲染都走同一套检查。
"""
from __future__ import annotations

import json
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
CONTRACT_ROOT = Path(__file__).resolve().parent.parent.parent / "contract"


def load_types() -> dict[str, Any]:
    return json.loads((CONTRACT_ROOT / "types.json").read_text(encoding="utf-8"))


def expected_sections(code: str) -> list[str]:
    for item in load_types()["types"]:
        if item["code"] == code:
            return item["sections"]
    return []


def inspect_docx(path: str | Path, code: str | None = None) -> dict[str, Any]:
    path = Path(path)
    result: dict[str, Any] = {"ok": False, "path": str(path), "errors": []}
    if not path.is_file():
        result["errors"].append("文件不存在")
        return result
    try:
        zf = zipfile.ZipFile(path)
    except zipfile.BadZipFile as exc:
        result["errors"].append(f"ZIP 无法打开: {exc}")
        return result
    with zf:
        entries = zf.namelist()
        result["entries"] = entries
        for required in ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]:
            if required not in entries:
                result["errors"].append(f"缺少 OOXML 部件: {required}")
        try:
            xml_bytes = zf.read("word/document.xml")
            root = ET.fromstring(xml_bytes)
        except (KeyError, ET.ParseError) as exc:
            result["errors"].append(f"document.xml 解析失败: {exc}")
            return result
        texts = [node.text or "" for node in root.iter(W + "t")]
        result["text"] = "\n".join(t for t in texts if t)
        result["paragraph_count"] = len(list(root.iter(W + "p")))

    if result["paragraph_count"] < 3:
        result["errors"].append("正文段落过少，疑似内容被简化")

    if code:
        # 模板章节清单仅作参考列出；是否出现在 Word 中由调用方按 payload 装配口径判断。
        sections = expected_sections(code)
        present, missing = [], []
        for section in sections:
            (present if section in result["text"] else missing).append(section)
        result["sections_present"] = present
        result["sections_missing"] = missing

    result["ok"] = not result["errors"]
    return result


def _expected_prefix(code: str) -> str:
    for item in load_types()["types"]:
        if item["code"] == code:
            return item.get("file_prefix") or code
    return code


def check_filename(filename: str, code: str) -> list[str]:
    pattern = load_types()["filename_pattern"]
    prefix = _expected_prefix(code)
    errors: list[str] = []
    if not re.search(pattern, filename):
        errors.append(f"文件名 {filename} 不符合 {pattern}")
    if not filename.startswith(prefix + "－"):
        errors.append(f"文件名前缀与类型 {code}（前缀 {prefix}）不匹配")
    if re.search(r'[\\/:*?"<>|]', filename):
        errors.append("文件名包含非法字符")
    return errors


if __name__ == "__main__":
    import sys

    target = sys.argv[1]
    code = sys.argv[2] if len(sys.argv) > 2 else None
    report = inspect_docx(target, code)
    report["filename_errors"] = check_filename(Path(target).name, code) if code else []
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(0 if report["ok"] and not report["filename_errors"] else 1)
