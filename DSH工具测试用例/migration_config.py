"""可迁移测试配置：配置文件 < 环境变量 < 命令行参数。"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _path(value: str | Path, base: Path = ROOT) -> Path:
    text = os.path.expandvars(str(value)).strip()
    path = Path(text).expanduser()
    return (base / path).resolve() if not path.is_absolute() else path.resolve()


def _discover_exe() -> Path | None:
    candidates = []
    if os.name == "nt":
        local = os.environ.get("LOCALAPPDATA")
        if local:
            candidates.append(Path(local) / "Programs" / "DeepSeek Harness" / "DeepSeek Harness.exe")
        candidates.append(Path.home() / "AppData" / "Local" / "Programs" / "DeepSeek Harness" / "DeepSeek Harness.exe")
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    return None


def _derive_bin(exe: Path | None) -> Path | None:
    if not exe:
        return None
    return exe.parent / "resources" / "app.asar" / "dsh" / "node_modules" / "@deepseek-ai" / "dsh" / "lib" / "bin.js"


@dataclass(frozen=True)
class Settings:
    root: Path
    config_path: Path
    workspace: Path
    plugin_entry: Path
    dsh_exe: Path | None
    dsh_bin: Path | None
    patch_path: Path
    test_profile: str
    headless_profile: str
    target_model: str
    node: str
    python: str

    def plugin_env(self) -> dict[str, str]:
        return {"TIDYWORK_PLUGIN_ENTRY": str(self.plugin_entry)}

    def public_dict(self) -> dict:
        return {
            "config_path": str(self.config_path), "workspace": str(self.workspace),
            "plugin_entry": str(self.plugin_entry), "dsh_exe": str(self.dsh_exe) if self.dsh_exe else None,
            "dsh_bin": str(self.dsh_bin) if self.dsh_bin else None,
            "patch_path": str(self.patch_path), "test_profile": self.test_profile,
            "headless_profile": self.headless_profile, "target_model": self.target_model,
            "node": self.node, "python": self.python,
        }


def load_settings(config_path: str | None = None, overrides: dict | None = None) -> Settings:
    overrides = overrides or {}
    if config_path:
        candidate = _path(config_path, Path.cwd())
        if not candidate.is_file():
            candidate = _path(config_path, ROOT)
    else:
        candidate = ROOT / "migration.config.json"
    config = {}
    if candidate.is_file():
        import json
        config = json.loads(candidate.read_text(encoding="utf-8"))

    dsh = config.get("dsh", {})
    plugin = config.get("plugin", {})
    model = config.get("model", {})
    runtime = config.get("runtime", {})

    def choose(key: str, env_name: str, *values: str | None) -> str:
        if overrides.get(key):
            return str(overrides[key])
        if os.environ.get(env_name):
            return os.environ[env_name]
        for value in values:
            if value:
                return str(value)
        return ""

    workspace_value = choose("workspace", "TIDYWORK_TEST_WORKSPACE", config.get("workspace"), "..")
    plugin_value = choose("plugin_entry", "TIDYWORK_PLUGIN_ENTRY", plugin.get("entry"), "../dsh-plugin/plugin/lib/index.js")
    patch_value = choose("patch_path", "TIDYWORK_TEST_PATCH", model.get("patch"), "harness/flash.patch.yml")
    exe_value = choose("dsh_exe", "DSH_EXE", dsh.get("exe"))
    bin_value = choose("dsh_bin", "DSH_BIN_PATH", dsh.get("bin"))
    exe = _path(exe_value) if exe_value else _discover_exe()
    bin_path = _path(bin_value) if bin_value else _derive_bin(exe)
    return Settings(
        root=ROOT, config_path=candidate,
        workspace=_path(workspace_value), plugin_entry=_path(plugin_value),
        dsh_exe=exe, dsh_bin=bin_path, patch_path=_path(patch_value),
        test_profile=choose("test_profile", "TIDYWORK_TEST_PROFILE", dsh.get("test_profile"), "tidywork-test"),
        headless_profile=overrides.get("headless_profile") or dsh.get("headless_profile") or "headless",
        target_model=overrides.get("target_model") or model.get("target") or "deepseek-flash",
        node=choose("node", "TIDYWORK_NODE", runtime.get("node"), "node"),
        python=choose("python", "TIDYWORK_PYTHON", runtime.get("python"), "python"),
    )
