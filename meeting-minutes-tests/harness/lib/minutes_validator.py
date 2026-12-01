"""统一 minutes JSON 校验器（纯标准库，离线可运行）。

与 contract/minutes-schema.json 同口径；生产 Python 引擎应对照本实现完成同一套校验。
只支持本套件用到的 Schema 子集：type / required / properties / enum / pattern /
minLength / minItems / items。
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

SCHEMA_PATH = Path(__file__).resolve().parent.parent.parent / "contract" / "minutes-schema.json"


def load_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def _check(value: Any, schema: dict[str, Any], path: str, errors: list[str]) -> None:
    expected = schema.get("type")
    if expected:
        if expected == "object":
            if not isinstance(value, dict):
                errors.append(f"{path}: 期望对象，实际 {type(value).__name__}")
                return
            for req in schema.get("required", []):
                if req not in value:
                    errors.append(f"{path}.{req}: 缺失必填字段")
            for key, sub in schema.get("properties", {}).items():
                if key in value:
                    _check(value[key], sub, f"{path}.{key}", errors)
            return
        if expected == "array":
            if not isinstance(value, list):
                errors.append(f"{path}: 期望数组，实际 {type(value).__name__}")
                return
            if "minItems" in schema and len(value) < schema["minItems"]:
                errors.append(f"{path}: 元素少于 {schema['minItems']}")
            item_schema = schema.get("items")
            if item_schema:
                for idx, item in enumerate(value):
                    _check(item, item_schema, f"{path}[{idx}]", errors)
            return
        if expected == "string":
            if not isinstance(value, str):
                errors.append(f"{path}: 期望字符串，实际 {type(value).__name__}")
                return
            if "minLength" in schema and len(value.strip()) < schema["minLength"]:
                errors.append(f"{path}: 字符串过短")
            if "enum" in schema and value not in schema["enum"]:
                errors.append(f"{path}: 值 {value!r} 不在枚举 {schema['enum']} 内")
            if "pattern" in schema and not re.search(schema["pattern"], value):
                errors.append(f"{path}: 不符合格式 {schema['pattern']}")
            return
        if expected == "integer" and not isinstance(value, int):
            errors.append(f"{path}: 期望整数")
            return
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: 值 {value!r} 不在枚举 {schema['enum']} 内")


def validate_minutes(payload: Any, schema: dict[str, Any] | None = None) -> list[str]:
    """返回错误列表；空列表表示通过。"""
    schema = schema or load_schema()
    errors: list[str] = []
    _check(payload, schema, "minutes", errors)
    return errors


def validate_file(path: str | Path) -> dict[str, Any]:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    errors = validate_minutes(payload)
    return {"ok": not errors, "errors": errors, "minutes": payload}


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("用法: python minutes_validator.py <minutes.json>")
        sys.exit(2)
    result = validate_file(sys.argv[1])
    print(json.dumps(result, ensure_ascii=False, indent=2))
    sys.exit(0 if result["ok"] else 1)
