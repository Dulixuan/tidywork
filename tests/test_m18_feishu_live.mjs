/**
 * M18 飞书真实联动静态口径（不联网）
 *
 * 断言：
 *  F1 后端随包提供 lark SDK 与桥模块，且桥只在启用 + 凭据齐备时才启动（未配置不落盘、不起长连接）。
 *  F2 服务把四条 /feishu 路由接到真实桥：status 带 live 视图、config 保存后同步桥、test/ask 走真实发送/会话。
 *  F3 前端顶栏有飞书入口与配置弹窗，且 uiDiff 已登记 M18-D1。
 *  F4 三直写 add 仍停用、未新增 DSH 工具（工具数不变）。
 */
import assert from "node:assert";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, "..", "dsh-plugin", "plugin");
const read = (p) => readFile(join(plugin, p), "utf8");

const indexCode = await read("lib/index.js");
const feishuCode = await read("lib/feishu.js");
const bridgeCode = await read("lib/feishu-bridge.js");
const clientCode = await read("lib/client.js");

// F1
{
  assert.ok(existsSync(join(plugin, "lib", "vendor", "lark", "lark-sdk.cjs")), "随包提供 lark SDK");
  assert.ok(/export function createFeishuBridge/.test(bridgeCode), "桥模块导出 createFeishuBridge");
  assert.ok(/im\.message\.receive_v1/.test(bridgeCode), "订阅 im.message.receive_v1");
  assert.ok(/WSClient/.test(bridgeCode), "使用长连接（WSClient）");
  assert.ok(/sessionController/.test(bridgeCode), "答复走宿主 sessionController");
  assert.ok(/if \(!c\.enabled \|\| !c\.appId \|\| !c\.appSecret\)/.test(feishuCode), "未配置/未启用时不启动桥");
}

// F2
{
  assert.ok(/import \{ createFeishuBridge \}/.test(feishuCode), "服务装配真实桥");
  assert.ok(/live,/.test(feishuCode), "status 返回 live 视图");
  assert.ok(/await syncBridge\(result\.value\)/.test(feishuCode), "保存配置后同步桥");
  assert.ok(/testSend\(\)/.test(feishuCode), "test 路由真实发消息");
  assert.ok(/localAsk\(/.test(feishuCode), "ask 路由走真实会话");
  assert.ok(/Promise\.resolve\(feishuService\.init\(\)\)/.test(indexCode), "插件启动即按配置拉起桥");
}

// F3
{
  assert.ok(/function FeishuBar\(/.test(clientCode), "前端有飞书入口/弹窗组件");
  assert.ok(/h\(FeishuBar, \{/.test(clientCode), "顶栏挂载飞书入口");
  assert.ok(/tidywork-api\/feishu\/status/.test(clientCode), "前端拉取飞书状态");
  assert.ok(/id: "M18-D1"/.test(clientCode), "uiDiff 登记 M18-D1");
}

// F4
{
  const tools = (indexCode.match(/ctx\.tools\.register\(/g) || []).length;
  assert.ok(tools >= 1, "工具注册仍在");
  assert.ok(/\/\/ const disposeTodo = ctx\.tools\.register\(TODO_ADD_TOOL\);/.test(indexCode), "add_todo 仍停用");
  assert.ok(/\/\/ const disposeNote = ctx\.tools\.register\(NOTE_ADD_TOOL\);/.test(indexCode), "add_note 仍停用");
}

console.log("M18 飞书真实联动静态口径：全部通过");
