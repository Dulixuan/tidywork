/**
 * 归档面板前端逻辑隔离测试（v4.8.16 工作包）：用最小 DOM 桩加载 ui/archive.js，
 * 不连真实 IMAP/SMTP、不删信；fetch 为虚构 Mock。
 * 覆盖：
 *  - 默认新建 + 本地日期名 / 选已有置灰不携带草稿 / 切回恢复
 *  - 原话 raw_text 原样写入；宽泛词不生成筛选
 *  - 空间识别：existing 命中 / new 带名 / new 无名默认 / 无 mode 命中 / 无 mode 接近匹配 / 无指向默认新建
 *  - 成功 0 封空状态 vs 查询失败错误态，旧 token 失效
 *  - 跨 20/50 分页排除持续有效；全排除禁用执行
 *  - 20/50 分页、101/120 封 overflow 提示
 *  - 执行载荷 preview_token + confirmed:true + excluded 键数组
 *  - 快速两次预览：旧异步响应不覆盖新结果
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const uiDir = path.join(__dirname, "..", "dsh-plugin", "plugin", "ui");
const code = fs.readFileSync(path.join(uiDir, "archive.js"), "utf8");

function makeEl(id) {
  const el = {
    id, value: "", checked: false, disabled: false, textContent: "",
    dataset: {}, style: {}, options: [], children: [], listeners: {},
    set className(c) { this.classList._set = new Set(String(c || "").split(/\s+/).filter(Boolean)); },
    get className() { return [...this.classList._set].join(" "); },
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) { const on = force === undefined ? !this._set.has(c) : force; on ? this._set.add(c) : this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    replaceChildren() { this.children = []; },
    append(...c) { this.children.push(...c); },
    add(opt) { this.options.push(opt); },
    requestSubmit() {
      el.__submitRequested = (el.__submitRequested || 0) + 1;
      const fn = (el.listeners.submit || [])[0];
      if (fn) fn({ preventDefault() {} });
    }
  };
  return el;
}

const EXISTING = ["项目·甲乙丙", "年度·2026"];

function buildItems(n, total = n, batchTotal = n, overflow = 0) {
  const items = [];
  for (let i = 0; i < n; i += 1) {
    items.push({
      exclusion_key: `key-${i}`,
      uid: String(1000 + i),
      subject: `测试邮件 ${i}`,
      from: { name: `发件人${i}`, email: `p${i}@example.com` },
      date: "2026-11-20 10:00",
      folder: "INBOX",
      has_attachments: i % 2 === 0,
      attachment_count: i % 2 === 0 ? 1 : 0
    });
  }
  return {
    ok: true, preview_token: "tok-" + Math.random().toString(36).slice(2, 8),
    space: "项目·甲乙丙", space_kind: "existing", existing_spaces: EXISTING, root: "x",
    total, batch_total: batchTotal, overflow, remaining_count: batchTotal, excluded: [],
    items,
    summary: { scanned: total, candidates: total, matched: total, truncated: false, unread: 0, attachments: 0, samples: [] }
  };
}

function loadPlugin(options = {}) {
  const store = new Map();
  const initialHidden = new Set(["preview-card", "preview-error", "preview-empty", "overflow-note", "items"]);
  const doc = {
    getElementById(id) {
      if (!store.has(id)) {
        const el = makeEl(id);
        if (initialHidden.has(id)) el.classList.add("hidden");
        store.set(id, el);
      }
      return store.get(id);
    },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl("anon-" + tag); }
  };
  const els = { get: (id) => doc.getElementById(id) };
  const fetchLog = [];
  const spaces = options.spaces || EXISTING;
  const previewResponse = options.preview || buildItems(3);
  const fetch = async (url, opts) => {
    fetchLog.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : null });
    if (options.fetch) return options.fetch(url, opts, fetchLog);
    if (url.includes("/archive/spaces")) {
      return { ok: true, json: async () => ({ ok: true, stats: { items: 5, spaces: 2, physical_size: 5000, root: "x" }, spaces: spaces.map((name, i) => ({ name, item_count: i === 0 ? 3 : 2 })) }) };
    }
    if (url.includes("/archive/preview")) return { ok: true, json: async () => previewResponse };
    if (url.includes("/archive/run")) return { ok: true, json: async () => ({ ok: true, job_id: "job-1", local: { saved: 1, failed: 0 }, server: { deleted: 1 } }) };
    if (url.includes("/archive/items")) return { ok: true, json: async () => ({ ok: true, count: 0, items: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const sandboxWindow = { addEventListener() {} };
  const sandbox = {
    document: doc, location: { hash: "" }, window: sandboxWindow, fetch,
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    URL, URLSearchParams,
    setTimeout: () => 0, clearTimeout: () => {}, console: { log() {} }
  };
  vm.runInNewContext(code, sandbox, { filename: "archive.js" });
  return {
    els, doc, fetchLog,
    form: sandboxWindow.__tidyworkArchiveForm,
    prefill: sandboxWindow.__tidyworkApplyArchivePrefill,
    detail: sandboxWindow.__tidyworkArchiveDetail
  };
}

const tick = () => new Promise((r) => setTimeout(r, 20));
const submit = (els) => els.get("archive-form").listeners.submit[0]({ preventDefault() {} });

(async () => {
  // T1 默认新建 + 本地日期名；选已有置灰、不携带草稿；切回恢复
  {
    const { els, form } = loadPlugin();
    await tick();
    assert.strictEqual(els.get("space").value, "__new__", "默认应为新建空间");
    const nameEl = els.get("new-space-name");
    assert.match(nameEl.value, /^新建空间-\d{4}-\d{2}-\d{2}$/, "默认名称为本地当天日期");
    assert.strictEqual(nameEl.disabled, false);
    let q = form.formQuery();
    assert.strictEqual(q.space, nameEl.value, "新建时携带默认日期名");

    els.get("space").value = "项目·甲乙丙";
    els.get("space").listeners.change[0]();
    assert.strictEqual(nameEl.disabled, true, "选已有时新名输入置灰");
    q = form.formQuery();
    assert.strictEqual(q.space, "项目·甲乙丙");
    assert.ok(!q.space.includes("草稿"), "已有模式不携带新名草稿");

    nameEl.value = "草稿项目";
    els.get("space").value = "__new__";
    els.get("space").listeners.change[0]();
    assert.strictEqual(nameEl.disabled, false);
    assert.strictEqual(nameEl.value, "草稿项目", "切回新建恢复草稿");
    console.log("T1 默认新建/日期名/选已有置灰/切回恢复  PASS");
  }

  // T2 具体描述 raw_text 原样写入；宽泛词不生成筛选
  {
    const { els, form } = loadPlugin();
    await tick();
    els.get("raw-text").value = "把 2026 年与甲乙丙有关的项目邮件归档";
    let q = form.formQuery();
    assert.strictEqual(q.raw_text, "把 2026 年与甲乙丙有关的项目邮件归档", "原话完整写入不截断");

    els.get("raw-text").value = "我要归档";
    q = form.formQuery();
    assert.ok(!("raw_text" in q), "宽泛词不应生成 raw_text 筛选");

    els.get("raw-text").value = "   ";
    q = form.formQuery();
    assert.ok(!("raw_text" in q), "空白需求不生成筛选");
    console.log("T2 原话写入 / 宽泛与空白不筛选  PASS");
  }

  // T3 空间识别六种分支
  {
    const cases = [
      { payload: { fields: { space_mode: "existing", space: "项目·甲乙丙" } }, mode: "existing", expect: "项目·甲乙丙" },
      { payload: { fields: { space_mode: "new", space: "新项目·X" } }, mode: "new", expect: "新项目·X" },
      { payload: { fields: { space_mode: "new" } }, mode: "new", expect: /^新建空间-\d{4}-\d{2}-\d{2}$/ },
      { payload: { fields: { space: "年度·2026" } }, mode: "existing", expect: "年度·2026" },
      { payload: { raw_text: "整理一下项目·甲乙丙相关的邮件", fields: {} }, mode: "existing", expect: "项目·甲乙丙" },
      { payload: { raw_text: "最近的订单和发票邮件", fields: {} }, mode: "new", expect: "订单发票" },
      { payload: { raw_text: "我要归档", fields: {} }, mode: "new", expect: /^新建空间-\d{4}-\d{2}-\d{2}$/ }
    ];
    for (const c of cases) {
      const { els, prefill } = loadPlugin();
      await tick();
      prefill(c.payload);
      const select = els.get("space");
      const nameEl = els.get("new-space-name");
      if (c.mode === "existing") {
        assert.strictEqual(select.value, c.expect, `案例 ${JSON.stringify(c.payload)}`);
        assert.strictEqual(nameEl.disabled, true);
      } else {
        assert.strictEqual(select.value, "__new__", `案例 ${JSON.stringify(c.payload)}`);
        assert.strictEqual(nameEl.disabled, false);
        if (c.expect instanceof RegExp) assert.match(nameEl.value, c.expect);
        else assert.strictEqual(nameEl.value, c.expect);
      }
    }
    console.log("T3 空间识别：existing命中/new带名/new无名默认/无mode命中/接近匹配/无指向默认  PASS");
  }

  // T4a 成功 total=0：明确空状态，禁确认/执行
  {
    const empty = buildItems(0, 0, 0, 0);
    const { els, fetchLog } = loadPlugin({ preview: empty });
    await tick();
    submit(els);
    await tick();
    const emptyBox = els.get("preview-empty");
    assert.ok(!emptyBox.classList.contains("hidden"), "0 封应显示空状态");
    assert.ok(els.get("preview-error").classList.contains("hidden"), "不应显示错误态");
    assert.strictEqual(els.get("run-button").disabled, true, "空状态禁用执行");
    assert.strictEqual(els.get("confirm").checked, false);
    console.log("T4a 成功 0 封：空状态 + 禁执行  PASS");
  }

  // T4b 查询失败：显示错误，不伪装 0 封，可改条件重试
  {
    const { els, fetchLog } = loadPlugin({
      fetch: async (url) => {
        if (url.includes("/archive/preview")) return { ok: true, json: async () => ({ ok: false, error: "读取文件夹失败" }) };
        if (url.includes("/archive/spaces")) return { ok: true, json: async () => ({ ok: true, stats: { items: 0, spaces: 0, physical_size: 0, root: "x" }, spaces: [] }) };
        return { ok: true, json: async () => ({ ok: true }) };
      }
    });
    await tick();
    submit(els);
    await tick();
    const errBox = els.get("preview-error");
    assert.ok(!errBox.classList.contains("hidden"), "失败应显示错误态");
    assert.ok(errBox.textContent.includes("读取文件夹失败"), "错误信息可见");
    assert.ok(els.get("preview-empty").classList.contains("hidden"), "失败不得伪装空结果");
    assert.strictEqual(els.get("run-button").disabled, true);
    console.log("T4b 查询失败：错误态、不伪装 0 封  PASS");
  }

  // T5 分页：37 封 20/50 切换；跨页排除持续有效；全排除禁用执行
  {
    const { els, form } = loadPlugin({ preview: buildItems(37, 37, 37, 0) });
    await tick();
    submit(els);
    await tick();
    let info = els.get("preview-page-info").textContent;
    assert.ok(info.includes("第 1 / 2 页"), "20 每页应为 2 页");
    assert.strictEqual(els.get("preview-rows").children.length, 20);

    // 排除第 1 页第一条
    form.toggleExclusion("key-0");
    assert.ok(form.excludedKeys.includes("key-0"));

    // 翻到第 2 页再翻回，排除仍有效
    els.get("next-page").listeners.click[0]();
    await tick();
    assert.strictEqual(els.get("preview-rows").children.length, 17);
    els.get("prev-page").listeners.click[0]();
    await tick();
    assert.ok(form.excludedKeys.includes("key-0"), "跨页排除持续有效");

    // 切 50 每页：排除仍在
    els.get("preview-page-size").value = "50";
    els.get("preview-page-size").listeners.change[0]();
    await tick();
    info = els.get("preview-page-info").textContent;
    assert.ok(info.includes("第 1 / 1 页"), "50 每页应为 1 页");
    assert.strictEqual(els.get("preview-rows").children.length, 37);
    assert.ok(form.excludedKeys.includes("key-0"));

    // 全排除 → 禁用执行
    for (let i = 0; i < 37; i += 1) form.toggleExclusion(`key-${i}`);
    assert.strictEqual(els.get("run-button").disabled, true, "全移出后禁用执行");
    console.log("T5 20/50 分页、跨页排除、全排除禁用  PASS");
  }

  // T6 overflow：120 命中 / 本批 100 → 提示 20 封未在本批
  {
    const { els } = loadPlugin({ preview: buildItems(100, 120, 100, 20) });
    await tick();
    submit(els);
    await tick();
    const note = els.get("overflow-note");
    assert.ok(!note.classList.contains("hidden"), "overflow 应提示");
    assert.ok(note.textContent.includes("20"), "提示剩余 20 封");
    assert.ok(els.get("preview-counts").textContent.includes("总命中 120"));
    assert.ok(els.get("preview-counts").textContent.includes("本批 100"));
    console.log("T6 120/100 overflow 提示与计数  PASS");
  }

  // T7 执行载荷：preview_token + confirmed:true + excluded 键数组
  {
    const preview = buildItems(3, 3, 3, 0);
    const { els, fetchLog, form } = loadPlugin({ preview });
    await tick();
    submit(els);
    await tick();
    form.toggleExclusion("key-1");
    els.get("confirm").checked = true;
    els.get("confirm").listeners.change[0]();
    assert.strictEqual(els.get("run-button").disabled, false, "有剩余项时可执行");
    els.get("run-button").listeners.click[0]();
    await tick();
    const runCall = fetchLog.find((f) => f.url.includes("/archive/run"));
    assert.ok(runCall, "应发起 run 请求");
    assert.strictEqual(runCall.body.preview_token, preview.preview_token);
    assert.strictEqual(runCall.body.confirmed, true);
    assert.deepStrictEqual(runCall.body.excluded, ["key-1"]);
    assert.strictEqual(runCall.body.space, "项目·甲乙丙");
    console.log("T7 run 载荷：token/confirmed/excluded/最终 space  PASS");
  }

  // T8 快速两次预览：旧在途响应不得覆盖新结果
  {
    let resolveFirst;
    const firstPromise = new Promise((r) => { resolveFirst = r; });
    const second = buildItems(2, 2, 2, 0);
    const { els, fetchLog } = loadPlugin({
      fetch: async (url, opts) => {
        if (url.includes("/archive/spaces")) return { ok: true, json: async () => ({ ok: true, stats: { items: 0, spaces: 0, physical_size: 0, root: "x" }, spaces: [] }) };
        if (url.includes("/archive/preview")) {
          if (fetchLog.filter((f) => f.url.includes("/preview")).length === 1) {
            return { ok: true, json: async () => firstPromise.then(() => buildItems(5, 5, 5, 0)) };
          }
          return { ok: true, json: async () => second };
        }
        return { ok: true, json: async () => ({ ok: true }) };
      }
    });
    await tick();
    submit(els);            // 第一次（慢响应）
    submit(els);            // 第二次（先返回）
    await tick();
    // 第二次先落盘：本批 2 条
    assert.strictEqual(els.get("preview-rows").children.length, 2, "应是第二次预览结果");
    resolveFirst();         // 旧慢响应返回
    await tick();
    assert.strictEqual(els.get("preview-rows").children.length, 2, "旧响应不得覆盖新结果");
    console.log("T8 旧异步响应不覆盖  PASS");
  }

  // T9 本地检索防旧响应（保留 4.8.15 行为）
  {
    const { els, form, fetchLog } = loadPlugin();
    await tick();
    els.get("search-space").value = "项目·甲乙丙";
    const p1 = form.search();
    els.get("search-space").value = "年度·2026";
    const p2 = form.search();
    await Promise.all([p1, p2]);
    const itemCalls = fetchLog.filter((f) => f.url.includes("/archive/items")).slice(-2);
    assert.strictEqual(itemCalls.length, 2);
    assert.ok(itemCalls[0].url.includes("space=" + encodeURIComponent("项目·甲乙丙")));
    assert.ok(itemCalls[1].url.includes("space=" + encodeURIComponent("年度·2026")));
    console.log("T9 检索切空间旧响应不覆盖（回归保留）  PASS");
  }

  // T10 /spaces 失败：显式错误态、不伪装空库、预填挂起不误判；重试成功恢复两空间
  {
    let spacesCalls = 0;
    const { els, form, prefill, fetchLog } = loadPlugin({
      fetch: async (url) => {
        if (url.includes("/archive/spaces")) {
          spacesCalls += 1;
          if (spacesCalls === 1) return { ok: true, json: async () => ({ ok: false, error: "空间读取失败" }) };
          return { ok: true, json: async () => ({ ok: true, stats: { items: 5, spaces: 2, physical_size: 5000, root: "x" }, spaces: EXISTING.map((name, i) => ({ name, item_count: i === 0 ? 3 : 2 })) }) };
        }
        if (url.includes("/archive/items")) return { ok: true, json: async () => ({ ok: true, count: 0, items: [] }) };
        return { ok: true, json: async () => ({ ok: true }) };
      }
    });
    await tick();

    assert.strictEqual(form.spacesLoaded, false, "失败时 spacesLoaded 不得置 true");
    assert.strictEqual(form.existingSpaces.length, 0);
    assert.ok(els.get("result-count").textContent.includes("加载失败"), "不得显示找到 0 封");
    assert.ok(els.get("items").children[0].classList.contains("list-error"), "列表显示错误态");
    assert.strictEqual(els.get("stat-items").textContent, "—");
    assert.strictEqual(els.get("stat-spaces").textContent, "—");
    assert.ok(!fetchLog.some((f) => f.url.includes("/archive/items")), "空间失败时不继续检索");

    // 预填已有空间：失败期间挂起，不得误判为“无已有→新建”
    prefill({ fields: { space: "项目·甲乙丙" } });
    assert.ok(form.prefillPending, "预填应挂起等待空间列表");
    assert.strictEqual(els.get("space").value, "__new__", "失败时不得选中已有空间");

    // 重试成功：恢复两空间、主表单选项与预填命中
    els.get("refresh").listeners.click[0]();
    await tick();
    assert.strictEqual(form.spacesLoaded, true);
    assert.deepStrictEqual(form.existingSpaces.slice().sort(), EXISTING.slice().sort());
    assert.strictEqual(els.get("space").value, "项目·甲乙丙", "重试后预填命中已有");
    const formOptions = els.get("space").options.map((o) => o.value);
    assert.ok(formOptions.includes("项目·甲乙丙") && formOptions.includes("年度·2026"));
    console.log("T10 /spaces 失败显式错误/预填挂起/重试恢复  PASS");
  }

  // T11 /items 失败：显示检索错误而非 0 封；对照真实空库成功仍显示 0 封
  {
    const { els } = loadPlugin({
      fetch: async (url) => {
        if (url.includes("/archive/spaces")) return { ok: true, json: async () => ({ ok: true, stats: { items: 5, spaces: 2, physical_size: 5000, root: "x" }, spaces: EXISTING.map((name, i) => ({ name, item_count: i === 0 ? 3 : 2 })) }) };
        if (url.includes("/archive/items")) return { ok: true, json: async () => ({ ok: false, error: "文件夹读取失败" }) };
        return { ok: true, json: async () => ({ ok: true }) };
      }
    });
    await tick();
    els.get("search-button").listeners.click[0]();
    await tick();
    assert.ok(els.get("result-count").textContent.includes("检索失败"), "items 失败显示检索错误");
    assert.ok(els.get("items").children[0].classList.contains("list-error"));
    assert.ok(!els.get("result-count").textContent.includes("找到 0"), "失败不得伪装 0 封");

    // 对照：真实空库（成功 count=0）仍正常显示 0 封与空列表
    const ok = loadPlugin();
    await tick();
    ok.els.get("search-button").listeners.click[0]();
    await tick();
    assert.ok(ok.els.get("result-count").textContent.includes("找到 0"), "成功空库应显示 0 封");
    console.log("T11 /items 失败检索错误 / 成功空库显示 0 封（不混淆）  PASS");
  }

  // T12 初始进入/刷新：只装载空间统计与下拉，不自动检索，显示引导而非 0 封
  {
    const { els, form, fetchLog } = loadPlugin();
    await tick();
    assert.ok(!fetchLog.some((f) => f.url.includes("/archive/items")), "初始不应发起检索");
    assert.strictEqual(els.get("result-count").textContent, "");
    assert.ok(!els.get("search-guide").classList.contains("hidden"), "未检索时显示引导");
    assert.ok(els.get("items").classList.contains("hidden"), "结果列表保持隐藏");
    assert.strictEqual(form.hasSearched, false);
    assert.strictEqual(els.get("stat-items").textContent, "5 封");
    assert.strictEqual(els.get("stat-spaces").textContent, "2 个");
    console.log("T12 初始只装载统计/空间，不自动检索  PASS");
  }

  // T13 仅点击检索（或关键词 Enter）才查询展示
  {
    const { els, form, fetchLog } = loadPlugin();
    await tick();
    els.get("search-button").listeners.click[0]();
    await tick();
    assert.ok(fetchLog.some((f) => f.url.includes("/archive/items")), "点击检索才发起查询");
    assert.ok(els.get("search-guide").classList.contains("hidden"), "检索后隐藏引导");
    assert.ok(!els.get("items").classList.contains("hidden"), "结果列表显示");
    assert.strictEqual(form.hasSearched, true);

    els.get("search-q").value = "发票";
    els.get("search-q").listeners.keydown[0]({ key: "Enter" });
    await tick();
    const itemCalls = fetchLog.filter((f) => f.url.includes("/archive/items"));
    assert.strictEqual(itemCalls.length, 2, "Enter 触发第二次检索");
    assert.ok(itemCalls[1].url.includes("q="), "关键词带入查询");
    console.log("T13 点击/Enter 才检索  PASS");
  }

  // T14 重置：清关键词/空间/数量，收起结果与详情，恢复引导，不删本地数据
  {
    const { els, form, detail } = loadPlugin();
    await tick();
    els.get("search-button").listeners.click[0]();
    await tick();
    els.get("search-q").value = "发票";
    els.get("search-space").value = "项目·甲乙丙";
    els.get("reset-button").listeners.click[0]();
    assert.strictEqual(els.get("search-q").value, "");
    assert.strictEqual(els.get("search-space").value, "");
    assert.strictEqual(els.get("result-count").textContent, "");
    assert.ok(!els.get("search-guide").classList.contains("hidden"), "重置后恢复引导");
    assert.ok(els.get("items").classList.contains("hidden"), "结果列表收起");
    assert.strictEqual(form.hasSearched, false);
    assert.strictEqual(detail.expandedId, null, "旧详情已收起失效");
    console.log("T14 重置清空条件/结果/详情并恢复引导  PASS");
  }

  // T15 重置后在途旧响应不得回填（旧失败/旧结果均不重新显示）
  {
    let resolveItems;
    const itemsPromise = new Promise((r) => { resolveItems = r; });
    const { els, form } = loadPlugin({
      fetch: async (url) => {
        if (url.includes("/archive/spaces")) return { ok: true, json: async () => ({ ok: true, stats: { items: 5, spaces: 2, physical_size: 5000, root: "x" }, spaces: EXISTING.map((name, i) => ({ name, item_count: i === 0 ? 3 : 2 })) }) };
        if (url.includes("/archive/items")) return { ok: true, json: async () => itemsPromise.then(() => ({ ok: true, count: 5, items: [] })) };
        return { ok: true, json: async () => ({ ok: true }) };
      }
    });
    await tick();
    const pending = form.search();
    form.resetSearch();
    resolveItems();
    await pending;
    await tick();
    assert.ok(!els.get("search-guide").classList.contains("hidden"), "旧响应回填后仍应是引导态");
    assert.strictEqual(els.get("items").children.length, 0);
    assert.strictEqual(els.get("result-count").textContent, "");
    console.log("T15 重置后旧响应不回填  PASS");
  }

  // T16 已有空间下拉可选；两空间计数 3 + 2 = 5
  {
    const { els } = loadPlugin();
    await tick();
    const opts = els.get("search-space").options;
    assert.ok(opts.some((o) => o.value === "项目·甲乙丙" && o.text.includes("3")), "空间一计数 3");
    assert.ok(opts.some((o) => o.value === "年度·2026" && o.text.includes("2")), "空间二计数 2");
    els.get("search-space").value = "项目·甲乙丙";
    assert.strictEqual(els.get("search-space").value, "项目·甲乙丙", "已有空间可选");
    console.log("T16 已有空间可选 / 3+2=5 数据表现  PASS");
  }

  // T17 未检索或刚重置时 refresh 不自动查询；已有结果才按当前条件重查
  {
    const { els, form, fetchLog } = loadPlugin();
    await tick();
    await form.refresh();
    await tick();
    assert.strictEqual(fetchLog.filter((f) => f.url.includes("/archive/items")).length, 0, "未检索 refresh 不查");

    els.get("search-button").listeners.click[0]();
    await tick();
    form.resetSearch();
    await form.refresh();
    await tick();
    assert.strictEqual(fetchLog.filter((f) => f.url.includes("/archive/items")).length, 1, "重置后 refresh 不自动查");
    console.log("T17 refresh 按需重查  PASS");
  }

  // T18 预览区改选/改名仅二次确认：不重新查询，token/快照/分页/排除保持
  {
    const preview = buildItems(3, 3, 3, 0);
    const { els, form, fetchLog } = loadPlugin({ preview });
    await tick();
    submit(els);
    await tick();
    const tokenBefore = form.previewToken;
    assert.strictEqual(els.get("preview-new-space-name").disabled, true, "已有空间时新建名称置灰");
    form.toggleExclusion("key-0");
    const previewCallsBefore = fetchLog.filter((f) => f.url.includes("/archive/preview")).length;

    // 改为另一已有空间
    const previewSel = els.get("preview-space");
    previewSel.value = "年度·2026";
    previewSel.listeners.change[0]();
    assert.strictEqual(form.previewFinal.mode, "existing");
    assert.strictEqual(form.previewFinal.name, "年度·2026");
    assert.strictEqual(els.get("space").value, "年度·2026", "主表单空间草稿同步");
    assert.strictEqual(form.previewToken, tokenBefore, "token 保持");
    assert.strictEqual(form.previewItems.length, 3, "快照保持");
    assert.ok(form.excludedKeys.includes("key-0"), "排除保持");
    assert.ok(els.get("preview-counts").textContent.includes("本批 3"), "分页/计数保持");
    assert.strictEqual(fetchLog.filter((f) => f.url.includes("/archive/preview")).length, previewCallsBefore, "不发起新预览");

    // 改为新建并改名
    previewSel.value = "__new__";
    previewSel.listeners.change[0]();
    const nameEl = els.get("preview-new-space-name");
    assert.strictEqual(nameEl.disabled, false, "新建时名称可编辑");
    nameEl.value = "新空间·Z";
    nameEl.listeners.change[0]();
    assert.strictEqual(form.previewFinal.mode, "new");
    assert.strictEqual(form.previewFinal.name, "新空间·Z");
    assert.strictEqual(els.get("new-space-name").value, "新空间·Z", "主表单新名草稿同步");
    assert.strictEqual(form.previewToken, tokenBefore, "改名后 token 仍保持");
    assert.ok(form.excludedKeys.includes("key-0"), "改名后排除仍保持");
    assert.strictEqual(fetchLog.filter((f) => f.url.includes("/archive/preview")).length, previewCallsBefore, "改名不发起新预览");
    console.log("T18 改选/改名不重新预览，快照/排除/token 保持  PASS");
  }

  // T19 run 最终 space：新建改名后携带新名；空新建名前端阻止执行
  {
    const preview = buildItems(3, 3, 3, 0);
    const { els, fetchLog, form } = loadPlugin({ preview });
    await tick();
    submit(els);
    await tick();
    const previewSel = els.get("preview-space");
    previewSel.value = "__new__";
    previewSel.listeners.change[0]();
    const nameEl = els.get("preview-new-space-name");
    nameEl.value = "最终·新空间";
    nameEl.listeners.change[0]();
    els.get("confirm").checked = true;
    els.get("confirm").listeners.change[0]();
    els.get("run-button").listeners.click[0]();
    await tick();
    const runCall = fetchLog.find((f) => f.url.includes("/archive/run"));
    assert.ok(runCall, "应发起 run 请求");
    assert.strictEqual(runCall.body.space, "最终·新空间", "run 携带最终新建空间名");
    assert.strictEqual(runCall.body.confirmed, true);

    // 空新建名：阻止执行，不发 run
    const { els: els2, fetchLog: log2, form: form2 } = loadPlugin({ preview: buildItems(3, 3, 3, 0) });
    await tick();
    submit(els2);
    await tick();
    els2.get("preview-space").value = "__new__";
    els2.get("preview-space").listeners.change[0]();
    els2.get("preview-new-space-name").value = "   ";
    els2.get("preview-new-space-name").listeners.change[0]();
    els2.get("confirm").checked = true;
    els2.get("confirm").listeners.change[0]();
    els2.get("run-button").listeners.click[0]();
    await tick();
    assert.strictEqual(log2.filter((f) => f.url.includes("/archive/run")).length, 0, "空新建名不执行");
    console.log("T19 run 最终 space 正确；空名阻止执行  PASS");
  }

  // T20 重置预览：关闭卡片并清理预览状态，主表单条件/草稿保留，不调 preview/run
  {
    const preview = buildItems(3, 3, 3, 0);
    const { els, form, fetchLog } = loadPlugin({ preview });
    await tick();
    submit(els);
    await tick();
    els.get("raw-text").value = "保留的原话";
    els.get("keyword").value = "发票";
    form.toggleExclusion("key-0");
    const spaceBefore = els.get("space").value;
    const draftBefore = els.get("new-space-name").value;
    const tokenBefore = form.previewToken;

    els.get("reset-preview").listeners.click[0]();
    await tick();
    const cancelCall = fetchLog.find((f) => f.url.includes("/archive/preview/cancel"));
    assert.ok(cancelCall, "重置时通知后端作废旧令牌");
    assert.strictEqual(cancelCall.body.preview_token, tokenBefore, "作废的是被清空的旧令牌");
    assert.ok(els.get("preview-card").classList.contains("hidden"), "预览卡片关闭");
    assert.strictEqual(form.previewToken, "", "token 清空");
    assert.strictEqual(form.previewItems.length, 0, "快照清空");
    assert.strictEqual(form.excludedKeys.length, 0, "排除清空");
    assert.strictEqual(els.get("confirm").checked, false, "确认勾选清空");
    assert.strictEqual(els.get("preview-counts").textContent, "", "命中/批次计数清空");
    assert.strictEqual(els.get("job-result").textContent, "", "执行结果清空");
    assert.strictEqual(els.get("raw-text").value, "保留的原话", "原话保留");
    assert.strictEqual(els.get("keyword").value, "发票", "筛选保留");
    assert.strictEqual(els.get("space").value, spaceBefore, "空间选择保留");
    assert.strictEqual(els.get("new-space-name").value, draftBefore, "新名草稿保留");
    assert.strictEqual(fetchLog.filter((f) => f.url.includes("/archive/run")).length, 0, "重置不执行归档");
    console.log("T20 重置预览清理状态并保留主表单条件  PASS");
  }

  // T20b 重置预览后在途旧响应不得回填
  {
    let resolvePreview;
    const previewPromise = new Promise((r) => { resolvePreview = r; });
    const { els, form } = loadPlugin({
      fetch: async (url) => {
        if (url.includes("/archive/spaces")) return { ok: true, json: async () => ({ ok: true, stats: { items: 5, spaces: 2, physical_size: 5000, root: "x" }, spaces: EXISTING.map((name, i) => ({ name, item_count: i === 0 ? 3 : 2 })) }) };
        if (url.includes("/archive/preview")) return { ok: true, json: async () => previewPromise.then(() => buildItems(3, 3, 3, 0)) };
        return { ok: true, json: async () => ({ ok: true }) };
      }
    });
    await tick();
    submit(els);
    form.resetPreview();
    resolvePreview();
    await tick();
    await tick();
    assert.ok(els.get("preview-card").classList.contains("hidden"), "旧响应回填后卡片仍关闭");
    assert.strictEqual(form.previewItems.length, 0, "旧快照不回填");
    assert.strictEqual(form.previewToken, "", "旧 token 不回填");
    console.log("T20b 重置预览后旧响应不回填  PASS");
  }

  // T21 布局静态断言：宽屏靠右/nowrap/最小宽度与间距；窄屏单列全宽（不做真实 GUI 验收）
  {
    const html = fs.readFileSync(path.join(uiDir, "archive.html"), "utf8");
    const css = fs.readFileSync(path.join(uiDir, "archive.css"), "utf8");
    assert.ok(html.includes('id="reset-preview"'), "存在重置预览按钮");
    assert.ok(html.includes("目标空间"), "标题精简为目标空间");

    const choiceRule = css.match(/\.space-choice\{display:flex[^}]*\}/)[0];
    assert.ok(choiceRule.includes("justify-content:flex-end"), "宽屏控件组靠右");
    assert.ok(css.includes("white-space:nowrap"), "标签单行不换行");
    assert.ok(css.includes("min-width:150px"), "控件合理最小宽度");
    assert.ok(choiceRule.includes("gap:12px"), "控件间距");

    const narrow = css.match(/@media\(max-width:680px\)\{([\s\S]*?)\}\s*\.detail-head/);
    assert.ok(narrow, "存在窄屏媒体查询");
    assert.ok(narrow[1].includes("flex-direction:column"), "窄屏恢复单列");
    assert.ok(narrow[1].includes("width:100%"), "窄屏控件全宽");
    assert.ok(!/justify-content:\s*flex-end/.test(narrow[1]), "窄屏不右移");
    console.log("T21 预览空间行布局静态断言  PASS");
  }

  // ---- v4.8.36 目标空间语义预填专项 ----

  // T22 语义已有匹配：原话未点名空间，但已有空间与主题语义相关 → 默认选中该已有空间（置灰新名）
  {
    const { els, prefill, fetchLog } = loadPlugin({ spaces: ["项目·RPA"] });
    await tick();
    prefill({ raw_text: "我要归档rpa项目的邮件", fields: {} });
    const select = els.get("space");
    const nameEl = els.get("new-space-name");
    assert.strictEqual(select.value, "项目·RPA", "语义相关已有空间应被默认选中");
    assert.strictEqual(nameEl.disabled, true, "选中已有空间时新名输入置灰");
    assert.ok(!fetchLog.some((f) => f.url.includes("/archive/preview")), "预填不得触发预览");
    assert.ok(!fetchLog.some((f) => f.url.includes("/archive/run")), "预填不得触发归档执行");
    console.log("T22 语义命中已有空间 / 不触发预览或归档  PASS");
  }

  // T23 无匹配：从原话总结可读新名，新建输入可编辑
  {
    const { els, prefill } = loadPlugin();
    await tick();
    prefill({ raw_text: "把客户A的合同邮件归档", fields: {} });
    const select = els.get("space");
    const nameEl = els.get("new-space-name");
    assert.strictEqual(select.value, "__new__", "无匹配时回退新建");
    assert.strictEqual(nameEl.disabled, false, "新建名称输入可编辑");
    assert.strictEqual(nameEl.value, "客户A合同", "新名来自原话主题总结");
    console.log("T23 无匹配生成可读新名 / 输入可编辑  PASS");
  }

  // T24 确无有效信息：回退“新建空间-本地日期”，输入可编辑
  {
    const { els, prefill } = loadPlugin();
    await tick();
    prefill({ raw_text: "我要归档", fields: {} });
    const nameEl = els.get("new-space-name");
    assert.match(nameEl.value, /^新建空间-\d{4}-\d{2}-\d{2}$/, "无有效信息回退日期默认名");
    assert.strictEqual(nameEl.disabled, false, "默认名仍可编辑");
    console.log("T24 无有效信息日期兜底 / 可编辑  PASS");
  }

  // T25 多候选歧义：不得武断选中任一已有空间，回退可编辑新建
  {
    const { els, prefill } = loadPlugin({ spaces: ["RPA·项目", "RPA·测试"] });
    await tick();
    prefill({ raw_text: "rpa相关邮件", fields: {} });
    const select = els.get("space");
    const nameEl = els.get("new-space-name");
    assert.strictEqual(select.value, "__new__", "歧义时不选中已有空间");
    assert.strictEqual(nameEl.disabled, false, "歧义回退可编辑新建");
    assert.strictEqual(nameEl.value, "rpa", "保留主题总结作为可修改默认名");
    assert.notStrictEqual(select.value, "RPA·项目");
    assert.notStrictEqual(select.value, "RPA·测试");
    console.log("T25 多候选歧义不误选 / 回退可编辑  PASS");
  }

  // T26 显式 space 优先于语义推断
  {
    const { els, prefill } = loadPlugin();
    await tick();
    prefill({ raw_text: "我要归档rpa项目的邮件", fields: { space: "项目·甲乙丙" } });
    assert.strictEqual(els.get("space").value, "项目·甲乙丙", "显式 space 始终优先");
    assert.strictEqual(els.get("new-space-name").disabled, true);
    console.log("T26 显式空间优先于语义推断  PASS");
  }

  // T27 用户手改不被二次预填覆盖；新建名保持可编辑
  {
    const { els, prefill } = loadPlugin({ spaces: ["项目·RPA"] });
    await tick();
    prefill({ raw_text: "我要归档rpa项目的邮件", fields: {} });
    // 用户手动改为新建并自填名称
    els.get("space").value = "__new__";
    els.get("space").listeners.change[0]();
    els.get("new-space-name").value = "手动名称";
    els.get("new-space-name").listeners.input[0]();
    // 再次预填：已应用过，不得覆盖用户手改
    prefill({ raw_text: "我要归档rpa项目的邮件", fields: {} });
    assert.strictEqual(els.get("space").value, "__new__", "手改空间选择保留");
    assert.strictEqual(els.get("new-space-name").value, "手动名称", "手改新名不被覆盖");
    assert.strictEqual(els.get("new-space-name").disabled, false, "新建名可编辑");
    console.log("T27 用户手改不被预填覆盖 / 新建名可编辑  PASS");
  }

  // T28 预览/执行载荷不被语义预填篡改：仅携带当前控件值，无额外推断字段
  {
    const { els, prefill, form, fetchLog } = loadPlugin();
    await tick();
    prefill({ raw_text: "把客户A的合同邮件归档", fields: {} });
    const q = form.formQuery();
    assert.strictEqual(q.space, "客户A合同", "预览载荷携带当前新建名");
    assert.strictEqual(q.raw_text, "把客户A的合同邮件归档", "原话原样保留");
    const allowed = new Set(["space", "raw_text", "source", "keyword", "after", "before", "sender", "has_attachment", "days"]);
    for (const key of Object.keys(q)) assert.ok(allowed.has(key), `载荷不得含推断字段 ${key}`);

    submit(els);
    await tick();
    const previewCall = fetchLog.find((f) => f.url.includes("/archive/preview"));
    assert.ok(previewCall, "仅用户提交才发起预览");
    assert.strictEqual(previewCall.body.space, "客户A合同", "预览载荷空间与当前选择一致");
    assert.strictEqual(previewCall.body.raw_text, "把客户A的合同邮件归档", "预览载荷原话未被改写");
    assert.ok(!("space_mode" in previewCall.body), "预览载荷不携带内部预填口径 space_mode");
    console.log("T28 预览/执行载荷不被语义预填篡改  PASS");
  }

  console.log("\n全部归档前端逻辑测试通过");
})().catch((e) => { console.error(e); process.exit(1); });
