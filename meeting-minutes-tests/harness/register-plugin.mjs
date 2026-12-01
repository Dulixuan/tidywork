// 以隔离 ctx 桩加载生产插件 index.js，收集注册工具与 HTTP 路由；不复制工具实现。
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..");
export const PROJECT = join(ROOT, "..");

export function pluginEntry() {
  return process.env.TIDYWORK_PLUGIN_ENTRY
    ? pathToFileURL(process.env.TIDYWORK_PLUGIN_ENTRY).href
    : pathToFileURL(join(PROJECT, "dsh-plugin", "plugin", "lib", "index.js")).href;
}

export async function registerTools() {
  const pluginUrl = pluginEntry();
  const { apply: plugin } = await import(pluginUrl);

  if (!process.env.DSH_HOME) {
    process.env.DSH_HOME = join(ROOT, "results", "registry-home");
  }
  if (!process.env.DSH_PROFILE) process.env.DSH_PROFILE = "minutes-test";

  const tools = new Map();
  const subscriptions = [];
  const routes = [];
  const workspaces = [];
  const ctx = {
    console,
    tools: {
      register(tool) {
        if (tools.has(tool.name)) throw new Error("Duplicate tool: " + tool.name);
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === "function") subscriptions.push(dispose);
    },
    get() { return null; },
    on() {},
    webServer: {
      register(route) { routes.push(route); return () => {}; },
      getOrigin() { return ""; },
    },
    workspaceRegistry: {
      async create(dir, displayName) {
        const workspace = { id: "minutes-test-workspace", dir, displayName };
        workspaces.push(workspace);
        return workspace;
      },
    },
    systemPrompt: { section() { return () => {}; } },
  };
  await plugin(ctx);
  return { tools, subscriptions, routes, workspaces, pluginUrl };
}

/** 探测生产实现是否已落地：标记出现在插件源码（入口及其同目录 JS 模块）中。 */
export function sourceHas(marker) {
  const entryPath = fileURLToPath(pluginEntry());
  const libDir = dirname(entryPath);
  const files = [entryPath];
  try {
    for (const f of readdirSync(libDir)) {
      if (f.endsWith(".js") && join(libDir, f) !== entryPath) files.push(join(libDir, f));
    }
  } catch { /* 目录不可读时仅检查入口 */ }
  try {
    return files.some((f) => readFileSync(f, "utf8").includes(marker));
  } catch {
    return false;
  }
}
