"""校验测试资产与真实插件注册表；可选使用 jsonschema 做完整 Schema 校验。"""
import argparse
import json

from migration_config import load_settings
from run_contract_tests import ROOT, load_json, run_registered_tools, validate_suite


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", help="迁移配置文件")
    parser.add_argument("--plugin-entry", help="对方 DSH 中的 TidyWork 插件 index.js")
    parser.add_argument("--workspace", help="DSH 工作目录")
    args = parser.parse_args()
    settings = load_settings(args.config, {"plugin_entry": args.plugin_entry, "workspace": args.workspace})
    suite = load_json(ROOT / "suite.json")
    manifest = load_json(ROOT / "manifest.json")
    schema = load_json(ROOT / "case-schema.json")
    registry = run_registered_tools(settings)
    errors = validate_suite(suite, manifest, registry["tools"])
    schema_mode = "basic"
    try:
        import jsonschema
    except ImportError:
        pass
    else:
        try:
            jsonschema.validate(suite, schema)
            schema_mode = "jsonschema"
        except jsonschema.ValidationError as exc:
            errors.append("JSON Schema: " + exc.message)
            schema_mode = "failed"
    result = {
        "status": "passed" if not errors else "failed",
        "tools": len(registry["tools"]), "cases": len(suite["cases"]),
        "plugin_entry": str(settings.plugin_entry), "workspace": str(settings.workspace),
        "migration_config": str(settings.config_path),
        "schema_validation": schema_mode, "errors": errors,
        "note": "basic 表示内置结构与覆盖校验；安装 jsonschema 后会额外执行完整 Schema 校验。",
    }
    print(json.dumps(result, ensure_ascii=False))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
