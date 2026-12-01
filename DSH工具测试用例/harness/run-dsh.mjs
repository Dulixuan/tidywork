// 通过 Electron 的 Node 模式加载 app.asar 内的 DSH CLI。
// 保持事件循环存活，收到 final/error 后释放，让 DSH 自行完成清理并退出。
import { pathToFileURL } from "node:url";

const bin = process.env.DSH_BIN_PATH;
if (!bin) throw new Error("请通过 DSH_BIN_PATH 指定 DSH 的 lib/bin.js");

const passiveFlags = new Set(["--help", "-h", "--version", "-V", "--dump-config", "--dump-config-schema", "--dump-default-config"]);
const keepAlive = process.argv.slice(2).some((arg) => passiveFlags.has(arg))
  ? null
  : setInterval(() => {}, 2147483647);
const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...args) => {
  const text = String(chunk);
  if (text.includes('"type":"final"') || text.includes('"type":"error"')) {
    clearInterval(keepAlive);
  }
  return stdoutWrite(chunk, ...args);
};

process.argv = [process.argv[0], bin, ...process.argv.slice(2)];
const { runCli } = await import(pathToFileURL(bin).href);
await runCli();
