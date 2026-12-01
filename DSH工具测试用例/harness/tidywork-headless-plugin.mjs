// 测试专用：把正式 TidyWork 插件挂载到 DSH headless，不复制工具实现。
// webServer / workspaceRegistry 只提供最小无副作用替身；系统提示与 16 个工具仍走正式源码。
import { pathToFileURL } from "node:url";

const pluginUrl = process.env.TIDYWORK_PLUGIN_ENTRY
  ? pathToFileURL(process.env.TIDYWORK_PLUGIN_ENTRY).href
  : new URL("../../dsh-plugin/plugin/lib/index.js", import.meta.url).href;
const {
  apply: tidyworkApply,
  inject: tidyworkInject,
  name: tidyworkName
} = await import(pluginUrl);

export const name = "tidywork-headless-test";

export async function apply(ctx) {
  ctx.provide("webServer", {
    register() { return () => {}; },
    getOrigin() { return ""; }
  });
  ctx.provide("workspaceRegistry", {
    async create() { return { id: "tidywork-headless-test" }; }
  });
  await ctx.plugin({
    apply: tidyworkApply,
    inject: tidyworkInject,
    name: tidyworkName
  });
}
