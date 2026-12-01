import { fileURLToPath, pathToFileURL } from "node:url";

const pluginUrl = process.env.TIDYWORK_PLUGIN_ENTRY
  ? pathToFileURL(process.env.TIDYWORK_PLUGIN_ENTRY).href
  : new URL("../../dsh-plugin/plugin/lib/index.js", import.meta.url).href;
const { apply: plugin } = await import(pluginUrl);

if (!process.env.DSH_HOME) {
  process.env.DSH_HOME = fileURLToPath(new URL("../results/registry-home", import.meta.url));
}
if (!process.env.DSH_PROFILE) process.env.DSH_PROFILE = "registry";

export async function registerTools() {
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
        const workspace = { id: "tidywork-contract-test", dir, displayName };
        workspaces.push(workspace);
        return workspace;
      },
    },
    systemPrompt: { section() { return () => {}; } },
  };
  await plugin(ctx);
  return { tools, subscriptions, routes, workspaces };
}

