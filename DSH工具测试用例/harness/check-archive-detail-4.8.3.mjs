/**
 * TidyWork 4.8.3 归档邮件详情交互 —— 一轮最小前端桩 / 纯函数关键验证。
 *
 * 只覆盖前端详情交互（不重跑注册表/契约/引擎链路）：
 *  DET-001 点击条目展开：渲染详情 + 「收起」按钮，expandedId 置位，详情缓存 1 条；
 *  DET-002 同一条再次点击 → 收起：expandedId 清空、详情 DOM 回占位、active 清除；
 *  DET-003 详情内「收起」按钮点击生效；
 *  DET-004 切换空间（change → search）自动收起：expandedId / 详情 DOM / 详情缓存全部清空；
 *  DET-005 旧空间在途异步详情：代次 + 空间上下文失效，晚返回的 stale 响应被忽略；
 *  DET-006 旧条目晚返回（先开另一封）被忽略，且面板只保留单条详情、不堆叠；
 *  DET-007 package 版本号 4.8.3，archive.js 含防 stale 代次与空间上下文校验。
 *
 * 不调用真实模型、不重启 DSH、不部署 A/B、不读写生产归档库；fetch 为内存桩。
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(__dirname, "..");
const RESULTS = join(ROOT, "results", "archive-detail-4.8.3");
const PLUGIN_DIR = join(ROOT, "..", "dsh-plugin", "plugin");
const ARCHIVE_JS = join(PLUGIN_DIR, "ui", "archive.js");
const PACKAGE_JSON = join(PLUGIN_DIR, "package.json");

const checks = [];
async function check(id, title, fn) {
  const started = performance.now();
  try {
    await fn();
    checks.push({ id, title, status: "passed", duration_ms: Math.round((performance.now() - started) * 100) / 100 });
  } catch (error) {
    checks.push({ id, title, status: "failed", errors: [String(error && error.message || error)], duration_ms: Math.round((performance.now() - started) * 100) / 100 });
  }
}

// ---- DOM / fetch 内存桩 ----
function makeElement(id) {
  const el = {
    id, className: "", value: "", checked: false, disabled: false, textContent: "",
    dataset: {}, style: {}, children: [], listeners: {},
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      toggle(c, force) { if (force === undefined) { this.set.has(c) ? this.set.delete(c) : this.set.add(c); } else { force ? this.set.add(c) : this.set.delete(c); } },
      contains(c) { return this.set.has(c); }
    },
    append(...kids) { el.children.push(...kids); },
    replaceChildren(...kids) { el.children = [...kids]; },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    dispatch(type, event) { (el.listeners[type] || []).forEach((fn) => fn(event || {})); }
  };
  return el;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject, body: null };
}

function loadArchivePage(fetchCalls) {
  const source = readFileSync(ARCHIVE_JS, "utf8");
  const registry = {};
  const getEl = (id) => (registry[id] ||= makeElement(id));
  const created = [];
  const fetch = (path) => {
    const d = deferred();
    const call = {
      path, body: null,
      resolve(body) { d.body = body; d.resolve(); },
      response: { ok: true, json: async () => d.body }
    };
    d.promise.then(() => {});
    fetchCalls.push(call);
    return d.promise.then(() => call.response);
  };
  const document = {
    getElementById: getEl,
    createElement: (tag) => { const el = makeElement(tag); created.push(el); return el; },
    querySelectorAll: (selector) => selector === ".item" ? created.filter((e) => e.className === "item") : []
  };
  const sandbox = {
    console, setTimeout, clearTimeout, JSON, encodeURIComponent, decodeURIComponent,
    URLSearchParams, document, fetch, Option: class Option { constructor(text, value) { this.text = text; this.value = value; } },
    location: { hash: "" },
    window: { addEventListener() {}, removeEventListener() {} }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "archive.js" });
  return { registry, created, detail: getEl("detail"), space: getEl("search-space"), detailApi: sandbox.window.__tidyworkArchiveDetail };
}

const fetchCalls = [];
const page = loadArchivePage(fetchCalls);
const { registry, detail, space, detailApi } = page;

// 初始 refresh()：spaces + items 两次请求，用默认空数据排空，不进入生产数据
function drainDefault() {
  while (fetchCalls.length) {
    const call = fetchCalls.shift();
    if (call.path.includes("/spaces")) call.resolve({ ok: true, spaces: [], stats: { spaces: 0, items: 0, unique_blobs: 0, physical_size: 0 } });
    else call.resolve({ ok: true, count: 0, items: [] });
  }
}
await drainDefault();
await new Promise((r) => setTimeout(r, 0));

function findButton(node, label) {
  if (!node || typeof node !== "object") return null;
  if (node.textContent === label && node.listeners && node.listeners.click) return node;
  for (const kid of node.children || []) { const hit = findButton(kid, label); if (hit) return hit; }
  return null;
}

const MAIL_A = { id: "mail-a", subject: "例会纪要示例", from_name: "主持人", date_received: "2026-11-23T10:05:00+08:00", spaces: ["示例－项目例会"], attachment_count: 0, eml_path: "archive/blobs/a.eml", body_text: "各位好" };
const MAIL_B = { id: "mail-b", subject: "客户沟通示例", from_name: "客户", date_received: "2026-11-24T09:00:00+08:00", spaces: ["示例－客户沟通"], attachment_count: 0, eml_path: "archive/blobs/b.eml", body_text: "报价如下" };

function stubItemCall(id, item) {
  const call = fetchCalls.find((c) => c.path.includes(`/item?id=${encodeURIComponent(id)}`));
  assert.ok(call, `未捕获 ${id} 的 item 请求`);
  call.resolve({ ok: true, item });
  return call;
}

// ---- DET-001 展开 ----
await check("DET-001", "点击条目展开：标题 + 收起按钮出现，expandedId 置位、缓存 1 条", async () => {
  detailApi.openDetail(MAIL_A.id).catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  stubItemCall(MAIL_A.id, MAIL_A);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, MAIL_A.id);
  assert.equal(detailApi.cacheSize, 1);
  const btn = findButton(detail, "收起");
  assert.ok(btn, "详情内缺少「收起」按钮");
  assert.ok(detail.children.some((c) => findButton(c, "收起")), "详情卡片未渲染");
});

// ---- DET-002 同一条再点收起 ----
await check("DET-002", "同一条再次点击收起：expandedId 清空、DOM 回占位、无 active 条目", async () => {
  detailApi.openDetail(MAIL_A.id); // 第二次同一条，应走折叠分支，不发请求
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, null);
  assert.equal(detail.children.length, 1);
  assert.equal(detail.children[0].className, "empty");
  assert.equal(detail.children[0].textContent, "选择一封邮件查看详情");
});

// ---- DET-003 收起按钮 ----
await check("DET-003", "详情内「收起」按钮点击生效", async () => {
  detailApi.openDetail(MAIL_B.id).catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  stubItemCall(MAIL_B.id, MAIL_B);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, MAIL_B.id);
  const btn = findButton(detail, "收起");
  assert.ok(btn, "未找到收起按钮");
  btn.listeners.click[0]();
  assert.equal(detailApi.expandedId, null);
  assert.equal(detail.children[0].className, "empty");
});

// ---- DET-004 切空间自动收起 + 清缓存 ----
await check("DET-004", "切换空间自动收起：expandedId / 详情 DOM / 详情缓存全部清空", async () => {
  detailApi.openDetail(MAIL_A.id).catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  stubItemCall(MAIL_A.id, MAIL_A);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, MAIL_A.id);
  assert.ok(detailApi.cacheSize >= 1, "展开后详情应已入缓存");

  space.value = "示例－客户沟通";
  space.dispatch("change"); // 触发 search()：resetDetail 同步执行
  assert.equal(detailApi.expandedId, null);
  assert.equal(detailApi.cacheSize, 0);
  assert.equal(detail.children[0].className, "empty");
  // 排空随后的 items 请求
  while (fetchCalls.length) fetchCalls.shift().resolve({ ok: true, count: 0, items: [] });
  await new Promise((r) => setTimeout(r, 0));
});

// ---- DET-005 旧空间在途 stale 响应被忽略 ----
await check("DET-005", "旧空间在途异步详情：代次 + 空间上下文失效，晚返回不重开", async () => {
  space.value = "";
  detailApi.openDetail(MAIL_A.id).catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  const oldCall = fetchCalls.find((c) => c.path.includes(`/item?id=${encodeURIComponent(MAIL_A.id)}`));
  assert.ok(oldCall, "未捕获旧 item 请求");

  // 切换到另一空间 → resetDetail 自增代次、清空缓存
  space.value = "示例－客户沟通";
  space.dispatch("change");
  while (fetchCalls.length && fetchCalls[fetchCalls.length - 1] !== oldCall) fetchCalls.pop().resolve({ ok: true, count: 0, items: [] });
  assert.equal(detailApi.expandedId, null);
  assert.equal(detailApi.cacheSize, 0);

  // 旧空间响应晚到
  oldCall.resolve({ ok: true, item: MAIL_A });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, null, "stale 旧空间详情被重新打开");
  assert.equal(detail.children[0].className, "empty", "stale 响应写入了详情 DOM");
});

// ---- DET-006 旧条目晚返回被忽略 + 单详情 ----
await check("DET-006", "先开另一封后旧条目晚返回被忽略，面板只保留单条详情", async () => {
  space.value = "";
  detailApi.openDetail(MAIL_A.id).catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  const oldA = fetchCalls.find((c) => c.path.includes(`/item?id=${encodeURIComponent(MAIL_A.id)}`));

  detailApi.openDetail(MAIL_B.id).catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  const callB = fetchCalls.find((c) => c.path.includes(`/item?id=${encodeURIComponent(MAIL_B.id)}`));
  callB.resolve({ ok: true, item: MAIL_B });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, MAIL_B.id);

  // 旧 A 响应晚到
  oldA.resolve({ ok: true, item: MAIL_A });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(detailApi.expandedId, MAIL_B.id, "旧条目响应抢占了当前详情");
  assert.equal(detail.children.length, 4, "详情被堆叠成多份（head/meta/path/body 四节点为单条结构）");
  const title = detail.children[0].children.find((c) => c.textContent === MAIL_B.subject);
  assert.ok(title, "当前详情标题不是 mail-b");
});

// ---- DET-007 版本与防 stale 实现标记 ----
await check("DET-007", "package 版本 4.8.3；archive.js 含代次 token 与空间上下文校验", () => {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  assert.equal(pkg.version, "4.8.3", `package 版本=${pkg.version}`);
  const js = readFileSync(ARCHIVE_JS, "utf8");
  assert.ok(js.includes("detailSeq"), "缺少请求代次 token");
  assert.ok(js.includes("currentSpace()"), "缺少空间上下文校验");
  assert.ok(js.includes("detailCache.clear()"), "切空间未清空详情缓存");
  assert.ok(js.includes("收起"), "缺少收起按钮文案");
});

// ---- 汇总 ----
const passed = checks.filter((c) => c.status === "passed").length;
const failed = checks.filter((c) => c.status === "failed").length;
const report = {
  version: "4.8.3",
  started_at: new Date().toISOString(),
  environment: { node: process.version, real_model_called: false, dsh_restarted: false, ab_deployed: false, production_archive_written: false },
  checks,
  summary: { total: checks.length, passed, failed }
};
mkdirSync(RESULTS, { recursive: true });
writeFileSync(join(RESULTS, "detail-result.json"), JSON.stringify(report, null, 2), "utf8");
const logLines = [
  "# TidyWork 4.8.3 归档详情交互最小验证",
  `时间: node ${process.version} / ${new Date().toISOString()}`,
  `检查总数: ${report.summary.total} 通过: ${passed} 失败: ${failed}`,
  ""
];
for (const c of checks) {
  logLines.push(`[${c.status === "passed" ? "PASS" : "FAIL"}] ${c.id} ${c.title}${c.errors ? " :: " + c.errors.join("; ") : ""}`);
}
writeFileSync(join(RESULTS, "detail-test.log"), logLines.join("\n"), "utf8");

console.log(JSON.stringify({ status: failed === 0 ? "passed" : "failed", total: report.summary.total, passed, failed, checks: checks.map((c) => ({ id: c.id, status: c.status })) }, null, 2));
if (failed > 0) process.exitCode = 1;
