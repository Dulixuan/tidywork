(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  // ---- 归档预览状态（v4.8.16 前端工作包） ----
  let previewToken = "";
  let previewSeq = 0;                 // 预览代次：旧异步响应不得覆盖新结果
  let previewFinal = null;            // 最终确认去向：{ mode:"existing"|"new", name }
  let previewItems = [];              // 当前快照本批元数据
  const excluded = new Set();          // 仅维护当前 preview token 下的移出项，不删服务器/本地数据
  let currentPage = 1;
  let pageSize = 20;
  let previewMeta = { total: 0, batchTotal: 0, overflow: 0, remainingCount: 0 };

  let toastTimer = null;
  let existingSpaces = [];
  let spacesLoaded = false;
  let spacesLoadError = null;           // 空间列表加载失败原因；null 表示未失败
  let searchError = null;              // 本地检索失败原因；null 表示未失败
  let prefillPending = null;           // 导航预填：列表装载前先挂起
  let prefillApplied = false;
  let keywordAliases = "";            // 受限附加别名（与主关键词 OR），不回填可见输入框

  // ---- 详情交互状态（v4.8.3 / 4.8.15 保留）：单详情、可折叠、切空间清空、防旧异步响应重开 ----
  let expandedId = null;
  const detailCache = new Map();
  let detailSeq = 0;
  let searchSeq = 0;
  let hasSearched = false;             // 是否已发起过检索；未检索/刚重置不自动查询

  function currentSpace() {
    return $("search-space").value;
  }

  function clearActiveItems() {
    document.querySelectorAll(".item").forEach((el) => el.classList.remove("active"));
  }

  function renderPlaceholder() {
    const detail = $("detail");
    detail.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "选择一封邮件查看详情";
    detail.append(empty);
  }

  /** 收起当前详情：清空 expandedId 与详情 DOM（条目级缓存保留，便于再次展开）。 */
  function collapseDetail() {
    expandedId = null;
    clearActiveItems();
    renderPlaceholder();
  }

  /** 切换空间 / 重新检索时：自增代次使在途旧响应失效，清空展开状态、详情 DOM 与详情缓存。 */
  function resetDetail() {
    detailSeq += 1;
    expandedId = null;
    detailCache.clear();
    clearActiveItems();
    renderPlaceholder();
  }

  function renderDetail(item, id) {
    const detail = $("detail");
    detail.replaceChildren();
    const headRow = document.createElement("div");
    headRow.className = "detail-head";
    const title = document.createElement("h3");
    title.textContent = item.subject || "（无主题）";
    const collapseBtn = document.createElement("button");
    collapseBtn.className = "button secondary detail-collapse";
    collapseBtn.type = "button";
    collapseBtn.textContent = "收起";
    collapseBtn.addEventListener("click", () => collapseDetail());
    headRow.append(title, collapseBtn);
    const meta = document.createElement("div");
    meta.className = "detail-meta";
    meta.textContent = `${item.from_name || item.from_email || "未知发件人"}\n${item.date_received || item.date_sent || ""}\n空间：${(item.spaces || []).join("、")}\n附件：${item.attachment_count || 0} 个`;
    meta.style.whiteSpace = "pre-line";
    const path = document.createElement("div");
    path.className = "detail-path";
    path.textContent = `原文：${item.eml_path || ""}`;
    const body = document.createElement("div");
    body.className = "detail-body";
    body.textContent = item.body_text || "（无纯文本正文）";
    detail.append(headRow, meta, path, body);
    const attachments = item.attachments || [];
    if (attachments.length) {
      const attBox = document.createElement("div");
      attBox.className = "detail-attachments";
      attachments.forEach((att, i) => {
        if (!att.path) return;
        const a = document.createElement("a");
        a.href = "/tidywork-api/archive/attachment?item=" + encodeURIComponent(item.id) + "&index=" + i;
        a.textContent = `附件：${att.name || "attachment"}（${size(att.size || 0)}）`;
        a.download = att.name || "attachment";
        attBox.append(a);
      });
      if (attBox.childElementCount) detail.append(attBox);
    }
    document.querySelectorAll(".item").forEach((el) => el.classList.toggle("active", el.dataset.id === id));
  }

  // ---- 导航草稿预填（v4.8.2 保留，4.8.16 空间识别分支扩展） ----
  // 草稿 fields → 归档面板表单控件 id 的映射；只回填表单，不触发预览或执行归档。
  const PREFILL_FIELD_TO_INPUT = {
    source: "source",
    days: "days",
    keyword: "keyword",
    after: "after",
    before: "before",
    sender: "sender",
    has_attachment: "has-attachment"
  };

  function parsePrefillHash() {
    const match = String(location.hash || "").match(/^#prefill=(.*)$/);
    if (!match) return null;
    try {
      const decoded = decodeURIComponent(match[1]);
      const payload = JSON.parse(decoded);
      return payload && typeof payload === "object" ? payload : null;
    } catch (error) {
      return null;
    }
  }

  /** 本地当天 YYYY-MM-DD（不用 UTC，避免跨时区取到昨日/明日）。 */
  function todayLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function defaultNewSpaceName() {
    return `新建空间-${todayLocal()}`;
  }

  /** 宽泛词判定：空白或“我要归档/归档一下”等不携带筛选意图，不生成额外筛选条件。 */
  const GENERIC_RAW = new Set([
    "归档", "我要归档", "帮我归档", "归档一下", "整理邮件", "邮件归档",
    "整理一下", "存档", "清理邮件", "archive", "archiving"
  ]);
  function isGenericRaw(text) {
    const t = String(text || "").trim();
    if (!t) return true;
    if (GENERIC_RAW.has(t.toLowerCase())) return true;
    return /^(请|帮我|麻烦|我要|我想|可以|能不能|能否)?(把|将)?(邮件|信件|邮箱)?(归档|整理|存档|保存|清理|打包)(一下|起来|掉|起来一下)?[。！!，,、 ]*$/.test(t);
  }

  function normalizeText(s) {
    return String(s || "").toLowerCase().replace(/[\s「」『』·/\\_\-—–,，。.!！?？:：;；()（）[\]【】"'’‘]/g, "");
  }

  /** 保守接近匹配：描述完整包含已有空间名，或已有空间名包含描述（描述片段需足够长，避免误选）。 */
  function nearMatchExisting(rawText, list) {
    const r = normalizeText(rawText);
    if (r.length < 2) return null;
    for (const name of list) {
      const n = normalizeText(name);
      if (!n) continue;
      if (r.includes(n)) return name;
      if (n.includes(r) && r.length >= 4) return name;
    }
    return null;
  }

  // ---- 目标空间语义预填（v4.8.36） ----
  // 说明：以下推断只生成“可修改的默认选择”，不自动归档、不改筛选条件、不触发重新预览、不写生产数据。
  // 显式 fields.space / fields.space_mode 始终优先；低置信或多候选歧义不武断选中已有空间，回退可编辑新建。

  /** 命令/泛化停用词：不携带空间主题，抽取新名与主题词元时剔除（长词先替换）。 */
  const SPACE_STOP_PHRASES = [
    "我要归档", "帮我归档", "麻烦归档", "请归档", "我想归档", "把邮件归档", "将邮件归档",
    "邮件归档", "整理一下", "整理邮件", "归档一下", "全部邮件", "所有邮件"
  ];
  const SPACE_STOP_WORDS = [
    "归档", "整理", "存档", "保存", "清理", "打包", "邮件", "信件", "邮箱", "相关", "有关",
    "那些", "所有", "最近", "一下", "起来", "我要", "我想", "帮我", "麻烦", "把", "将",
    "的", "和", "与", "及", "还有", "全部", "可以", "能不能", "能否", "请问"
  ];

  /** 抽取原话中的主题残留：去命令词与停用词，保留可读主题片段。 */
  function extractSpaceTopic(rawText) {
    let t = String(rawText || "").trim();
    if (!t) return "";
    for (const phrase of SPACE_STOP_PHRASES) t = t.split(phrase).join(" ");
    for (const w of SPACE_STOP_WORDS) t = t.split(w).join(" ");
    t = t.replace(/[\s「」『』·/\\_\-—–,，。.!！?？:：;；()（）[\]【】"'’‘]/g, " ").trim();
    t = t.replace(/\s+/g, " ").trim();
    return t;
  }

  /** 主题拆词元：拉丁/数字词与中文片段分别提取，去重保序。 */
  function splitTopicTokens(topic) {
    const parts = String(topic || "").split(/[\s、,，/]+/).map((s) => s.trim()).filter(Boolean);
    const out = [];
    for (const p of parts) {
      const latin = p.match(/[a-z0-9]+/g);
      if (latin) out.push(...latin.map((x) => x.toLowerCase()));
      const cn = p.match(/[一-鿿]+/g);
      if (cn) out.push(...cn);
    }
    return [...new Set(out)];
  }

  /** 从原话总结可读的新建空间名；无有效主题时返回空串（由调用方回退日期默认名）。 */
  function summarizeNewSpaceName(rawText) {
    const topic = extractSpaceTopic(rawText);
    if (!topic) return "";
    if (isGenericRaw(topic)) return "";
    const cleaned = topic.replace(/\s+/g, "");
    if (!cleaned) return "";
    return cleaned.length > 24 ? cleaned.slice(0, 24) : cleaned;
  }

  /** 已有空间与原话的语义打分：0 表示不相关；越高越匹配。 */
  function scoreExistingSpace(spaceName, rawText) {
    const nName = normalizeText(spaceName);
    const nRaw = normalizeText(rawText);
    if (!nName) return 0;
    if (nRaw && nRaw === nName) return 1.0;
    if (nRaw && nRaw.includes(nName)) return 0.9;
    if (nRaw && nName.includes(nRaw) && nRaw.length >= 4) return 0.7;
    const tokens = splitTopicTokens(extractSpaceTopic(rawText));
    const strong = tokens.filter((tok) => tok.length >= 2);
    if (!strong.length) return 0;
    const overlap = strong.filter((tok) => nName.includes(tok)).length;
    if (overlap === 0) return 0;
    const ratio = overlap / strong.length;
    return ratio >= 1 ? 0.75 : (ratio >= 0.5 ? 0.45 : 0);
  }

  const SEMANTIC_CONFIDENT = 0.7;   // 达到置信阈值才可默认选中已有空间
  const SEMANTIC_GAP = 0.25;        // 榜首与次选差距不足则视为歧义

  /**
   * 语义解析已有空间：
   *  - mode:"existing" 唯一高置信匹配；
   *  - mode:"ambiguous" 低置信或多候选接近，不得武断选中；
   *  - mode:"none" 无相关匹配。
   */
  function resolveSemanticExisting(rawText, list) {
    const scored = list
      .map((name) => ({ name, score: scoreExistingSpace(name, rawText) }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) return { mode: "none", name: null, score: 0 };
    const top = scored[0];
    const second = scored[1];
    if (top.score < SEMANTIC_CONFIDENT) return { mode: "ambiguous", name: top.name, score: top.score };
    if (second && top.score - second.score < SEMANTIC_GAP) {
      return { mode: "ambiguous", name: top.name, score: top.score };
    }
    return { mode: "existing", name: top.name, score: top.score };
  }

  function applyArchivePrefill(payload) {
    if (!payload) return false;
    const fields = payload.fields && typeof payload.fields === "object" ? payload.fields : null;
    if (!fields) return false;
    if (typeof payload.raw_text === "string" && payload.raw_text) {
      $("raw-text").value = payload.raw_text;            // 完整原样回填，不摘要截断
    }
    keywordAliases = typeof fields.keyword_aliases === "string" ? fields.keyword_aliases.trim().slice(0, 40) : "";
    const fillNonSpace = () => {
      for (const [key, inputId] of Object.entries(PREFILL_FIELD_TO_INPUT)) {
        const value = fields[key];
        if (value === undefined || value === null || value === "") continue;
        const el = $(inputId);
        if (el) el.value = String(value);
      }
    };
    if (prefillApplied) {
      // 同面板第二次预填：只更新非空间筛选，保留当前已选目标空间，不触发空间重推导。
      fillNonSpace();
      return true;
    }
    const rawText = typeof payload.raw_text === "string" ? payload.raw_text : "";
    const spaceMode = fields.space_mode === "existing" || fields.space_mode === "new" ? fields.space_mode : null;
    const spaceValue = typeof fields.space === "string" && fields.space.trim() ? fields.space.trim() : null;
    prefillPending = { rawText, spaceMode, spaceValue };
    fillNonSpace();
    reconcilePrefillSpace();
    prefillApplied = true;
    return true;
  }

  /** 预填空间与已有空间列表匹配：列表未到先挂起，loadSpaces 后再 reconcile，兼容异步。 */
  function reconcilePrefillSpace() {
    if (!prefillPending || !spacesLoaded) return;
    const { rawText, spaceMode, spaceValue } = prefillPending;
    let selection;
    if (spaceMode === "existing" && spaceValue && existingSpaces.includes(spaceValue)) {
      selection = { mode: "existing", name: spaceValue };                       // 显式 space_mode 优先
    } else if (spaceMode === "new") {
      selection = { mode: "new", name: spaceValue || summarizeNewSpaceName(rawText) };
    } else if (spaceValue && existingSpaces.includes(spaceValue)) {
      selection = { mode: "existing", name: spaceValue };                       // 显式 space 优先
    } else if (spaceValue) {
      selection = { mode: "new", name: spaceValue };
    } else {
      // 未显式指定空间：保留当前表单选择，不按 raw_text 语义重推导、不猜新空间。
      prefillPending = null;
      return;
    }
    applyFormSelection(selection);
    prefillPending = null;
  }

  /** 表单空间选择落地：已有→选中并置灰新名输入；新建→可编辑，无名给默认日期名。 */
  function applyFormSelection(selection) {
    const select = $("space");
    const nameEl = $("new-space-name");
    if (selection.mode === "existing") {
      select.value = selection.name;
      nameEl.disabled = true;
    } else {
      select.value = "__new__";
      nameEl.disabled = false;
      nameEl.value = selection.name || defaultNewSpaceName();
    }
    syncNewSpaceField();
  }

  /** 仅新建时新名输入可编辑；已有时置灰（不隐藏），formQuery 不携带该名称。 */
  function syncNewSpaceField() {
    const isNew = $("space").value === "__new__";
    const nameEl = $("new-space-name");
    if (nameEl) nameEl.disabled = !isNew;
  }

  /** 预览区新建名称输入：仅预览选择“新建”时可编辑。 */
  function syncPreviewNewField() {
    const isNew = $("preview-space").value === "__new__";
    const nameEl = $("preview-new-space-name");
    if (nameEl) nameEl.disabled = !isNew;
  }

  /** 依据最终确认去向更新空间结论文案；不触发任何查询。 */
  function updateSpaceConclusion() {
    if (!previewFinal) return;
    $("space-conclusion").textContent = previewFinal.mode === "existing"
      ? "匹配到已有本地空间，将归档到该空间"
      : "本地尚无此空间，确认后将新建；预览阶段未创建空间";
  }

  function applyPrefillFromHash() {
    const payload = parsePrefillHash();
    if (payload) applyArchivePrefill(payload);
  }

  // 离线测试入口：暴露纯映射/回填能力，不依赖浏览器 DOM 之外的状态。
  if (typeof window !== "undefined") {
    window.__tidyworkArchivePrefillMap = PREFILL_FIELD_TO_INPUT;
    window.__tidyworkApplyArchivePrefill = applyArchivePrefill;
    window.__tidyworkArchiveForm = {
      formQuery,
      currentSpaceSelection,
      reconcilePrefillSpace,
      populateFormSpaceSelect,
      syncNewSpaceField,
      syncPreviewNewField,
      search,
      defaultNewSpaceName,
      isGenericRaw,
      nearMatchExisting,
      summarizeNewSpaceName,
      resolveSemanticExisting,
      extractSpaceTopic,
      get existingSpaces() { return existingSpaces; },
      get prefillPending() { return prefillPending; },
      get spacesLoaded() { return spacesLoaded; },
      get spacesLoadError() { return spacesLoadError; },
      get searchError() { return searchError; },
      getLoadState,
      get searchSeq() { return searchSeq; },
      get excludedKeys() { return [...excluded]; },
      get previewMeta() { return { ...previewMeta }; },
      get previewItems() { return previewItems; },
      toggleExclusion,
      resetExclusions() { excluded.clear(); },
      resetPreview,
      get previewFinal() { return previewFinal; },
      get previewToken() { return previewToken; },
      resetSearch,
      refresh,
      get hasSearched() { return hasSearched; }
    };
  }

  function toast(message) {
    const el = $("toast");
    el.textContent = String(message || "");
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3600);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) }
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || data.message || "操作失败");
    return data;
  }

  /** 重置/改条件时先通知后端作废旧令牌；失败也不阻塞本地清空（本地已不再持有 token）。 */
  function discardPreviewBackend() {
    if (!previewToken) return;
    const token = previewToken;
    api("/tidywork-api/archive/preview/cancel", {
      method: "POST",
      body: JSON.stringify({ preview_token: token })
    }).catch(() => { /* 忽略：本地状态仍清空，旧响应由代次守卫阻断 */ });
  }

  function size(bytes) {
    let value = Number(bytes || 0);
    for (const unit of ["B", "KB", "MB", "GB", "TB"]) {
      if (value < 1024 || unit === "TB") return unit === "B" ? `${value} B` : `${value.toFixed(1)} ${unit}`;
      value /= 1024;
    }
    return "0 B";
  }

  /** 条件/空间改动：废旧 token、取消确认、清空当前批次排除集；旧预览卡片隐藏。 */
  function invalidatePreview() {
    discardPreviewBackend();
    previewToken = "";
    previewFinal = null;
    excluded.clear();
    currentPage = 1;
    previewItems = [];
    previewMeta = { total: 0, batchTotal: 0, overflow: 0, remainingCount: 0 };
    $("confirm").checked = false;
    $("run-button").disabled = true;
    $("preview-card").classList.add("hidden");
    $("preview-status").textContent = "条件已修改，请重新预览";
    hidePreviewAlerts();
  }

  /** 重置预览：仅清界面与批次状态，保留主表单条件/草稿；递增代次使在途旧响应不得回填。 */
  function resetPreview() {
    discardPreviewBackend();
    previewSeq += 1;
    previewToken = "";
    previewFinal = null;
    excluded.clear();
    currentPage = 1;
    previewItems = [];
    previewMeta = { total: 0, batchTotal: 0, overflow: 0, remainingCount: 0 };
    $("confirm").checked = false;
    $("run-button").disabled = true;
    $("preview-card").classList.add("hidden");
    $("preview-rows").replaceChildren();
    $("preview-counts").textContent = "";
    $("preview-page-info").textContent = "";
    $("job-result").textContent = "";
    hidePreviewAlerts();
    // 主表单 raw-text、筛选、空间选择与新名草稿保持不变；不调用 preview/run，不删数据、不建空间
  }

  function currentSpaceSelection() {
    const value = $("space").value;
    if (value === "__new__") {
      return { mode: "new", name: $("new-space-name").value.trim() };
    }
    if (value) return { mode: "existing", name: value };
    return { mode: "new", name: "" };
  }

  function formQuery() {
    const body = {};
    const selection = currentSpaceSelection();
    if (selection.mode === "existing") body.space = selection.name;
    else if (selection.mode === "new" && selection.name) body.space = selection.name;
    const raw = $("raw-text").value.trim();
    if (raw && !isGenericRaw(raw)) body.raw_text = $("raw-text").value; // 原样写入，不截断
    const mapping = {
      source: "source", keyword: "keyword",
      after: "after", before: "before", sender: "sender", "has-attachment": "has_attachment"
    };
    for (const [id, key] of Object.entries(mapping)) {
      const value = $(id).value.trim();
      if (value) body[key] = key === "has_attachment" ? value === "true" : value;
    }
    if (keywordAliases) body.keyword_aliases = keywordAliases;
    if ($("days").value) body.days = Number($("days").value);
    return body;
  }

  function row(cellText) {
    const td = document.createElement("td");
    td.textContent = cellText || "-";
    return td;
  }

  /** 归一化本批条目元数据，取稳定 exclusion_key。 */
  function normalizeItem(item, idx) {
    const from = item.from && typeof item.from === "object" ? item.from : {};
    const date = item.date || item.date_received || item.date_sent || "";
    const folder = item.folder || item.folder_name || "";
    const key = item.exclusion_key || [item.uid, folder, item.subject].join("|") || `item-${idx}`;
    return {
      exclusion_key: String(key),
      uid: item.uid ?? item.message_id ?? "",
      subject: item.subject || "（无主题）",
      fromName: from.name || item.from_name || from.email || item.from_email || "未知发件人",
      date: date ? String(date).slice(0, 16) : "",
      folder,
      hasAttachments: Boolean(item.has_attachments ?? item.has_attachment),
      attachmentCount: item.attachment_count ?? (item.has_attachments ? 1 : 0)
    };
  }

  function batchRemaining() {
    return previewItems.filter((item) => !excluded.has(item.exclusion_key)).length;
  }

  function hidePreviewAlerts() {
    $("preview-error").classList.add("hidden");
    $("preview-empty").classList.add("hidden");
    $("overflow-note").classList.add("hidden");
  }

  function renderPreviewMeta() {
    const { total, batchTotal, overflow } = previewMeta;
    const remaining = batchRemaining();
    $("preview-counts").textContent = `总命中 ${total} 封 · 本批 ${batchTotal} 封 · 已移出 ${excluded.size} 封 · 本批剩余 ${remaining} 封`;
    const pageCount = Math.max(1, Math.ceil(previewItems.length / pageSize));
    $("preview-page-info").textContent = `第 ${currentPage} / ${pageCount} 页`;
    $("prev-page").disabled = currentPage <= 1;
    $("next-page").disabled = currentPage >= pageCount;
    const note = $("overflow-note");
    if (overflow > 0) {
      note.textContent = `还有 ${overflow} 封未在本批显示（每批最多 100 封）。请缩小查询条件，或按批确认归档；确认/执行只针对当前快照剩余项。`;
      note.classList.remove("hidden");
    } else {
      note.classList.add("hidden");
    }
    updateConfirmState();
  }

  function renderPreviewRows() {
    const tbody = $("preview-rows");
    tbody.replaceChildren();
    const start = (currentPage - 1) * pageSize;
    const pageItems = previewItems.slice(start, start + pageSize);
    for (const item of pageItems) {
      const tr = document.createElement("tr");
      tr.dataset.key = item.exclusion_key;
      if (excluded.has(item.exclusion_key)) tr.classList.add("excluded");
      tr.append(
        row(item.date),
        row(item.folder),
        row(item.fromName),
        row(item.subject)
      );
      const actionTd = document.createElement("td");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "button secondary row-action";
      const isExcluded = excluded.has(item.exclusion_key);
      btn.textContent = isExcluded ? "移回归档" : "移出本次归档";
      btn.addEventListener("click", () => toggleExclusion(item.exclusion_key));
      actionTd.append(btn);
      tr.append(actionTd);
      tbody.append(tr);
    }
  }

  function toggleExclusion(key) {
    if (!previewToken) return;
    if (excluded.has(key)) excluded.delete(key);
    else excluded.add(key);
    // 跨 20/50 分页排除持续有效；页码越界时收回末页
    const pageCount = Math.max(1, Math.ceil(previewItems.length / pageSize));
    if (currentPage > pageCount) currentPage = pageCount;
    renderPreviewRows();
    renderPreviewMeta();
  }

  function updateConfirmState() {
    const remaining = batchRemaining();
    const canRun = Boolean(previewToken) && $("confirm").checked && remaining > 0;
    $("run-button").disabled = !canRun;
  }

  function showPreviewError(message) {
    previewToken = "";
    excluded.clear();
    $("confirm").checked = false;
    $("run-button").disabled = true;
    const box = $("preview-error");
    box.textContent = `预览失败：${message}。可修改条件后重新预览，结果未按 0 封处理。`;
    box.classList.remove("hidden");
    $("preview-empty").classList.add("hidden");
    $("preview-card").classList.remove("hidden");
  }

  function renderPreview(data) {
    previewToken = data.preview_token || "";
    excluded.clear();
    currentPage = 1;

    const summary = data.summary || {};
    const rawItems = Array.isArray(data.items) && data.items.length
      ? data.items
      : (Array.isArray(summary.samples) ? summary.samples : []);
    previewItems = rawItems.map(normalizeItem);

    const total = Number(data.total ?? previewItems.length);
    const batchTotal = Number(data.batch_total ?? previewItems.length);
    const overflow = Number(data.overflow ?? Math.max(0, total - batchTotal));
    previewMeta = {
      total,
      batchTotal,
      overflow,
      remainingCount: Number(data.remaining_count ?? batchTotal)
    };
    for (const key of Array.isArray(data.excluded) ? data.excluded : []) {
      excluded.add(String(key));
    }

    $("preview-card").classList.remove("hidden");
    $("preview-caption").textContent = `目标空间：${data.space}；本地库：${data.root}`;

    // 预览区空间交互同主表单：已有+置灰 / 新建+可编辑
    const spaceSelect = $("preview-space");
    spaceSelect.replaceChildren();
    const existing = data.existing_spaces || existingSpaces;
    for (const name of existing) spaceSelect.add(new Option(name, name));
    spaceSelect.add(new Option("新建空间", "__new__"));
    const isExisting = data.space_kind === "existing" && existing.includes(data.space);
    spaceSelect.value = isExisting ? data.space : "__new__";
    const nameEl = $("preview-new-space-name");
    nameEl.value = isExisting ? data.space : (data.space || defaultNewSpaceName());
    previewFinal = isExisting
      ? { mode: "existing", name: data.space }
      : { mode: "new", name: nameEl.value.trim() };
    syncPreviewNewField();
    updateSpaceConclusion();
    $("truncated").textContent = summary.truncated ? "结果已截断，不是邮箱全量" : "本次范围已完整扫描";

    const cards = [
      ["扫描 / 候选", `${summary.scanned || 0} / ${summary.candidates || 0}`],
      ["命中邮件", `${total} 封`],
      ["未读 / 含附件", `${summary.unread || 0} / ${summary.attachments || 0}`],
      ["预览有效期", "30 分钟"]
    ];
    const summaryEl = $("preview-summary");
    summaryEl.replaceChildren();
    for (const [label, value] of cards) {
      const card = document.createElement("div");
      const text = document.createElement("span");
      text.textContent = label;
      const strong = document.createElement("strong");
      strong.textContent = value;
      card.append(text, strong);
      summaryEl.append(card);
    }

    const emptyBox = $("preview-empty");
    if (total === 0) {
      // 成功但 0 封：明确空状态，禁确认/执行，不建空间、不归档、不删信
      emptyBox.textContent = "未命中符合条件的邮件。可调整条件后重新预览；当前不会创建空间，也不会归档或删除任何邮件。";
      emptyBox.classList.remove("hidden");
      $("preview-rows").replaceChildren();
      $("preview-counts").textContent = "总命中 0 封";
      $("preview-page-info").textContent = "";
      $("prev-page").disabled = true;
      $("next-page").disabled = true;
      $("overflow-note").classList.add("hidden");
    } else {
      emptyBox.classList.add("hidden");
      renderPreviewRows();
      renderPreviewMeta();
    }

    $("confirm").checked = false;
    updateConfirmState();
    $("job-result").textContent = "尚未执行。请核对后勾选确认。";
  }

  /** 空间列表加载失败：显式错误态，保留“未装载”状态，不得伪装成空库或无已有空间。 */
  function renderSpacesFailure(message) {
    spacesLoaded = false;
    existingSpaces = [];
    $("stat-items").textContent = "—";
    $("stat-spaces").textContent = "—";
    $("stat-size").textContent = "—";
    $("root-path").textContent = `本地归档库：加载失败（${message}）`;
    const select = $("search-space");
    select.replaceChildren(new Option("全部空间", ""));
    $("result-count").textContent = "空间列表加载失败";
    hideSearchGuide();
    const list = $("items");
    list.replaceChildren();
    const err = document.createElement("div");
    err.className = "list-error";
    err.textContent = `空间列表加载失败：${message}。请点击右上角“刷新本地库”重试；当前结果不是空库结论。`;
    list.append(err);
  }

  async function loadSpaces() {
    try {
      const data = await api("/tidywork-api/archive/spaces");
      const stats = data.stats || {};
      $("stat-items").textContent = `${stats.items ?? 0} 封`;
      $("stat-spaces").textContent = `${stats.spaces ?? 0} 个`;
      $("stat-size").textContent = size(stats.physical_size);
      $("root-path").textContent = `本地归档库：${stats.root || "尚未创建"}`;
      const select = $("search-space");
      const current = select.value;
      select.replaceChildren(new Option("全部空间", ""));
      existingSpaces = (data.spaces || []).map((space) => space.name);
      for (const space of data.spaces || []) select.add(new Option(`${space.name}（${space.item_count}）`, space.name));
      select.value = current;
      spacesLoaded = true;
      spacesLoadError = null;
      populateFormSpaceSelect();
      reconcilePrefillSpace();
    } catch (error) {
      spacesLoadError = error.message;
      renderSpacesFailure(error.message);
    }
  }

  /** 表单目标空间下拉：仅“新建空间”+ 已有空间（不再有“从描述识别”）。 */
  function populateFormSpaceSelect() {
    const select = $("space");
    if (!select) return;
    const kept = select.value;
    select.replaceChildren(new Option("新建空间", "__new__"));
    for (const name of existingSpaces) select.add(new Option(name, name));
    const exists = [...select.options].some((o) => o.value === kept);
    select.value = exists ? kept : "__new__";
    syncNewSpaceField();
  }

  async function openDetail(id) {
    // 同一条再次点击 → 收起，不重复请求
    if (expandedId === id) {
      collapseDetail();
      return;
    }
    expandedId = id;
    document.querySelectorAll(".item").forEach((el) => el.classList.toggle("active", el.dataset.id === id));
    const seq = ++detailSeq;
    const space = currentSpace();
    let item = detailCache.get(id);
    if (!item) {
      const data = await api("/tidywork-api/archive/item?id=" + encodeURIComponent(id));
      // 防 stale：代次、空间上下文、展开条目任一已变化，旧响应不得重开详情
      if (seq !== detailSeq || space !== currentSpace() || expandedId !== id) return;
      item = data.item;
      detailCache.set(id, item);
    }
    renderDetail(item, id);
  }

  // 离线测试入口：暴露详情状态与处理器，不影响浏览器行为。
  if (typeof window !== "undefined") {
    window.__tidyworkArchiveDetail = {
      openDetail,
      collapseDetail,
      resetDetail,
      get expandedId() { return expandedId; },
      get cacheSize() { return detailCache.size; }
    };
  }

  function showSearchGuide() {
    $("search-guide").classList.remove("hidden");
    $("items").classList.add("hidden");
  }

  function hideSearchGuide() {
    $("search-guide").classList.add("hidden");
    $("items").classList.remove("hidden");
  }

  /** 重置检索条件与结果：不删本地数据；递增代次使在途旧响应/旧失败与旧详情失效。 */
  function resetSearch() {
    searchSeq += 1;
    resetDetail();
    hasSearched = false;
    searchError = null;
    $("search-q").value = "";
    $("search-space").value = "";
    $("result-count").textContent = "";
    const list = $("items");
    list.replaceChildren();
    showSearchGuide();
  }

  /** 检索失败：明确错误态，不得渲染“找到 0 封”或空列表伪装成功。 */
  function renderSearchFailure(message) {
    $("result-count").textContent = `检索失败：${message}`;
    const list = $("items");
    list.replaceChildren();
    const err = document.createElement("div");
    err.className = "list-error";
    err.textContent = `检索失败：${message}。可修改条件后重新检索；当前结果不是 0 封结论。`;
    list.append(err);
  }

  async function search() {
    // 重新检索 / 切换空间时收起全部详情并清空详情缓存，避免旧空间详情残留
    resetDetail();
    hasSearched = true;
    hideSearchGuide();
    const seq = ++searchSeq;
    const space = currentSpace();
    const params = new URLSearchParams({ limit: "100" });
    if ($("search-q").value.trim()) params.set("q", $("search-q").value.trim());
    if ($("search-space").value) params.set("space", $("search-space").value);
    let data;
    try {
      data = await api("/tidywork-api/archive/items?" + params.toString());
    } catch (error) {
      // 防 stale：代次或空间上下文已变化，旧失败响应也不得覆盖新结果
      if (seq !== searchSeq || space !== currentSpace()) return;
      searchError = error.message;
      renderSearchFailure(error.message);
      return;
    }
    // 防 stale：检索代次或空间上下文已变化，旧响应不得覆盖新结果
    if (seq !== searchSeq || space !== currentSpace()) return;
    searchError = null;
    $("result-count").textContent = `找到 ${data.count || 0} 封邮件`;
    const list = $("items");
    list.replaceChildren();
    for (const item of data.items || []) {
      const button = document.createElement("div");
      button.className = "item";
      button.dataset.id = item.id;
      button.tabIndex = 0;
      const title = document.createElement("div");
      title.className = "item-title";
      title.textContent = item.subject || "（无主题）";
      const meta = document.createElement("div");
      meta.className = "item-meta";
      meta.textContent = `${(item.date_received || "").slice(0, 16)} · ${item.from_name || item.from_email || "未知"} · ${(item.spaces || []).join("、")}`;
      button.append(title, meta);
      button.addEventListener("click", () => openDetail(item.id).catch((e) => toast(e.message)));
      button.addEventListener("keydown", (e) => { if (e.key === "Enter") openDetail(item.id).catch((err) => toast(err.message)); });
      list.append(button);
    }
    if (!(data.items || []).length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "没有符合条件的本地邮件";
      list.append(empty);
    }
  }

  async function refresh() {
    try {
      await loadSpaces();
      // 空间未装载成功、或尚未检索/刚重置时不自动查询；已有检索结果才按当前条件重查
      if (!spacesLoadError && hasSearched) await search();
    } catch (error) { toast(error.message); }
  }

  // 供测试/调试读取装载与失败状态
  function getLoadState() {
    return { spacesLoaded, spacesLoadError, searchError };
  }

  function openHashItem() {
    const match = location.hash.match(/^#item=(.+)$/);
    if (match) openDetail(decodeURIComponent(match[1])).catch((e) => toast(e.message));
  }

  async function submitPreview() {
    const selection = currentSpaceSelection();
    if (selection.mode === "new" && !selection.name) {
      toast("请填写新空间名称，或选择已有空间");
      $("preview-status").textContent = "缺少新空间名称";
      return;
    }
    const button = $("preview-button");
    button.disabled = true;
    $("preview-status").textContent = "正在只读扫描邮箱…";
    const seq = ++previewSeq;
    try {
      const data = await api("/tidywork-api/archive/preview", { method: "POST", body: JSON.stringify(formQuery()) });
      if (seq !== previewSeq) { button.disabled = false; return; }   // 旧异步响应不得覆盖
      if (data.needs_space) throw new Error(data.markdown || "请填写目标空间");
      renderPreview(data);
      $("preview-status").textContent = "预览完成，尚未归档";
    } catch (error) {
      if (seq === previewSeq) showPreviewError(error.message);
      toast(error.message);
      $("preview-status").textContent = "预览失败";
    } finally {
      button.disabled = false;
    }
  }

  $("archive-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitPreview().catch((e) => toast(e.message));
  });
  $("archive-form").addEventListener("input", invalidatePreview);
  $("archive-form").addEventListener("change", invalidatePreview);

  // 表单空间下拉切换：同步新名输入置灰；草稿保留，formQuery 仅在新建时携带名称。
  $("space").addEventListener("change", () => {
    const isNew = $("space").value === "__new__";
    const nameEl = $("new-space-name");
    nameEl.disabled = !isNew;
    if (isNew && !nameEl.value.trim()) nameEl.value = defaultNewSpaceName();
    invalidatePreview();
  });
  $("new-space-name").addEventListener("input", invalidatePreview);

  $("confirm").addEventListener("change", updateConfirmState);

  // 预览区改选已有 / 新建：仅二次确认最终去向；保留 token/快照/分页/排除，不重新预览、不查询邮箱、不触发表单提交。
  $("preview-space").addEventListener("change", () => {
    const chosen = $("preview-space").value;
    const formSelect = $("space");
    if (chosen === "__new__") {
      const name = $("preview-new-space-name").value.trim() || defaultNewSpaceName();
      previewFinal = { mode: "new", name };
      formSelect.value = "__new__";
      $("new-space-name").value = name;
    } else {
      previewFinal = { mode: "existing", name: chosen };
      formSelect.value = chosen;
    }
    syncNewSpaceField();
    syncPreviewNewField();
    $("confirm").checked = false;
    updateConfirmState();
    updateSpaceConclusion();
  });
  // 预览区修改新名称：仅更新最终去向与主表单草稿；不清快照/排除，不重新预览。
  $("preview-new-space-name").addEventListener("change", () => {
    const name = $("preview-new-space-name").value.trim();
    previewFinal = { mode: "new", name };
    $("new-space-name").value = name;
    $("confirm").checked = false;
    updateConfirmState();
    updateSpaceConclusion();
  });

  $("preview-page-size").addEventListener("change", () => {
    pageSize = Number($("preview-page-size").value) === 50 ? 50 : 20;
    currentPage = 1;
    renderPreviewRows();
    renderPreviewMeta();
  });
  $("prev-page").addEventListener("click", () => {
    if (currentPage > 1) { currentPage -= 1; renderPreviewRows(); renderPreviewMeta(); }
  });
  $("next-page").addEventListener("click", () => {
    const pageCount = Math.max(1, Math.ceil(previewItems.length / pageSize));
    if (currentPage < pageCount) { currentPage += 1; renderPreviewRows(); renderPreviewMeta(); }
  });

  $("run-button").addEventListener("click", async () => {
    if (!previewToken || !$("confirm").checked || batchRemaining() === 0) return;
    const finalSel = previewFinal;
    if (!finalSel || !finalSel.name || (finalSel.mode === "new" && !finalSel.name.trim())) {
      toast("目标空间无效：请选择已有空间或填写新建名称");
      return;
    }
    const button = $("run-button");
    button.disabled = true;
    $("job-result").textContent = "正在保存本地归档并校验，请勿重复提交…";
    try {
      const data = await api("/tidywork-api/archive/run", {
        method: "POST",
        body: JSON.stringify({
          preview_token: previewToken,
          confirmed: true,
          excluded: [...excluded],
          space: finalSel.name
        })
      });
      const local = data.local || {};
      const server = data.server || {};
      let msg = `任务 ${data.job_id}：本地新增 ${local.saved ?? data.new ?? 0}，本地失败 ${local.failed ?? 0}。`;
      msg += server.skipped ? ` 服务器本轮未删除：${server.skipped}` : ` 服务器已永久删除 ${server.deleted ?? 0} 封。`;
      $("job-result").textContent = msg;
      previewToken = "";
      previewFinal = null;
      excluded.clear();
      $("confirm").checked = false;
      await refresh();
    } catch (error) {
      $("job-result").textContent = error.message;
      toast(error.message);
      updateConfirmState();
    }
  });

  $("search-button").addEventListener("click", () => search().catch((e) => toast(e.message)));
  $("search-q").addEventListener("keydown", (e) => { if (e.key === "Enter") search().catch((err) => toast(err.message)); });
  $("reset-button").addEventListener("click", resetSearch);
  $("reset-preview").addEventListener("click", resetPreview);
  $("refresh").addEventListener("click", refresh);
  function handleHashChange() {
    // 已挂载的 iframe 仅 hash 变化时不会重新初始化；#prefill 必须在 hashchange 内二次回填，
    // 否则 keyword/sender/keyword_aliases 留空，预览以空条件查出全部邮件。
    // 二次预填只更新非空间筛选（applyArchivePrefill 内 prefillApplied 分支），保留当前目标空间。
    applyPrefillFromHash();
    openHashItem();
  }
  window.addEventListener("hashchange", handleHashChange);

  // 初始化：默认新建空间，名称为本地当天日期；新名输入可编辑。
  $("space").value = "__new__";
  $("new-space-name").value = defaultNewSpaceName();
  applyPrefillFromHash();
  refresh().then(openHashItem);
})();
