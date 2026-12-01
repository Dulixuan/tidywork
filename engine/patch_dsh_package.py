"""可选维护工具：把当前用户的 DSH desktop profile 关联到 TidyWork 插件。

正常安装直接使用仓库根目录 install.ps1，无需运行本脚本。
"""
import json
import os
from pathlib import Path

home = Path(os.environ.get("TIDYWORK_USER_HOME", str(Path.home())))
pkg_path = home / ".dsh" / "profiles" / "desktop" / "package.json"
plugin_dir = home / ".dsh" / "plugins" / "tidywork-plugin"

if not pkg_path.is_file():
    raise SystemExit(f"未找到 DSH desktop 配置：{pkg_path}；请先安装并启动一次 DSH。")

with pkg_path.open("r", encoding="utf-8") as f:
    j = json.load(f)

j.setdefault("dependencies", {})["@tidywork/dsh-plugin"] = "file:" + plugin_dir.as_posix()
j.setdefault("dsh", {}).setdefault("profile", {}).setdefault("bundles", [])
bundles = j["dsh"]["profile"]["bundles"]
if "@tidywork/dsh-plugin" not in bundles:
    bundles.append("@tidywork/dsh-plugin")

with pkg_path.open("w", encoding="utf-8") as f:
    json.dump(j, f, ensure_ascii=False, indent=2)
    f.write("\n")

print("OK")
