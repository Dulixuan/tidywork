// TidyWork 工作区插件 · 客户端半（浏览器）
// 按 DSH 客户端插件契约：window.__ModuleLoader__.load({id, factory})，
// factory 接收 require，导出 apply/inject。
// v3.28 变更（品牌与配色）：
//   0) 重新注册 sidebar.brand.mark / sidebar.brand.name：侧边栏顶部用 TidyWork 图标与
//      「Tidy / Work」连体字标；仍不改宿主 title / favicon。
//   1) 面板配色改用 DSH 原生设计变量（--dsw-alias-*），深浅色跟随宿主主题。
// v3.1 变更：
//   2) 待办 / 会议 / 笔记三个页面（智能视图/分类/统计/优先级勾选；月历/周条带/时间线/
//      新建删除；双栏笔记/保存删除/字数），数据走 /tidywork-api 路由（服务端半提供）。
//   3) 保留：工作台主面板（默认首屏）、3 个侧边栏入口。
// v3.2 变更（侧边栏分组）：
//   4) TidyWork 入口 order 改为 -10..-7（全部低于 DSH 官方 插件0/自动化任务10），
//      实现"先是 TidyWork 功能"置顶分组。
//   5) brand.mark 组件内渲染 <style>，注入全局 CSS：在第一个 DSH 原生入口（插件）之上
//      画一条 1px 主题分隔线（--dsw-alias-border-l1），实现"长线划分"。
// v3.6 变更（工作台概览化）：
//   6) 工作台（tidywork-home）从"4 Tab 容器"升级为概览式工作台：
//      默认展示 今日待办（含完成率进度条）/ 今日会议 / 最近笔记 三张聚合卡片，
//      每张卡片可点击跳转到对应功能面板；底部保留 待办/会议/笔记 快捷入口。
// v3.7 变更（删除工作看板）：
//   7) 移除工作看板：BoardPage、侧边栏 tidywork-board 入口、概览「工作看板」卡片、
//      快捷入口与 /tidywork-api/data?kind=board 通道一并删除；
//      插件仅保留 工作台 / 待办 / 会议 / 笔记 四个板块。
// v3.8 变更（工作台一屏化）：
//   8) 工作台从"三卡概览 + 三个快捷条（下半屏留白）"重构为一屏可操作工作台：
//      左栏 今日日程时间轴（09:00–18:00，会议定位成块、空档标为可专注 + 可勾选待办清单
//      （近期/今天/逾期/本周/全部 五个视图，勾选即时回写 PATCH）；
//      右栏 本周进度环 + 最近笔记 + 2×2 快捷操作；底部 本周节奏（7 天点阵）。
//      窄屏（窗口 <860px）自动切单列。
// v4.0 变更（笔记富文本）：
//   9) 笔记正文改为 Markdown 真源：新笔记 format="markdown"，老笔记 format="text" 继续按纯文本渲染，
//      不迁移数据。读态用插件内置的极简 GFM 渲染（标题/列表/表格/代码块/粗斜体/删除线/引用/
//      任务清单/图片/链接），写态仍是 textarea + 工具栏（插件保持零依赖直发，不引第三方编辑器）。
//  10) 编辑体验：编辑 / 分屏 / 预览三态、工具栏一键插入（标题/粗体/列表/待办/代码/表格/链接/图片）、
//      Cmd+B/I/S/E、Tab 缩进、粘贴或拖入图片自动上传并插入。
//  11) 保存与协同：900ms 防抖自动保存、localStorage 草稿恢复、rev 冲突提示（AI 写入同一篇时会提示
//      「加载最新 / 覆盖保存」，不再静默覆盖）。
//  12) 组织能力：标签、置顶、搜索、大纲跳转、版本历史（最多 20 个快照并可回滚）、
//      勾选清单一键转待办、笔记内链 todo:/meeting: 点击跳对应面板。
window.__ModuleLoader__.load({
	id: "tidywork-dlx",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let { useEffect, useState, useCallback, useRef, useMemo } = react;

		// ===== 常量：工作台色板（跟随 DSH 宿主主题）=====
		// DSH 用 body[data-ds-dark-theme] 切换深浅，并把所有颜色发布成 --dsw-alias-* 设计 token。
		// 这里全部改读宿主的 token，插件就不再自绘一套浅色皮肤：侧栏深、工作台也深，
		// 卡片比底色亮一档、边框是半透明白，跟侧栏同一套语言。第二个参数是脱离宿主时的兜底原值。
		// --tw-*（强调色与状态色）由 injectThemeCss() 按主题注入两套，见下。
		const C = {
			// 页面底色不能用 bg-base：宿主浅色主题下它就是纯白，和卡片（layer-1 也是纯白）
			// 会糊成一片。这里按 4% 文字色压暗一档——浅色得到 #f4f4f4（正是原来的灰底），
			// 深色得到比 #151517 略亮的深灰，卡片仍亮一档，两种主题都有层次。
			page: "color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 4%, var(--dsw-alias-bg-base, #fff))",
			main: "var(--dsw-alias-bg-layer-1, #ffffff)",
			// 宿主的 layer-2/3 在浅色主题下与 layer-1 同值，做不出 hover/active，
			// 因此改用文字色叠加：浅色叠黑、深色叠白，两个主题下都看得见。
			hover: "color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 6%, transparent)",
			active: "color-mix(in srgb, var(--dsw-alias-label-primary, #1f2329) 12%, transparent)",
			input: "var(--dsw-alias-bg-layer-2, #ffffff)",
			border: "var(--dsw-alias-border-l2, #e5e6eb)",
			borderLight: "var(--dsw-alias-border-l1, #f0f0f0)",
			text0: "var(--dsw-alias-label-primary, #1f2329)",
			text1: "var(--dsw-alias-label-secondary, #646a73)",
			text2: "var(--dsw-alias-label-caption, #8f959e)",
			accent: "var(--tw-accent, #3370ff)",
			accentHover: "var(--tw-accent-hover, #2860e1)",
			accentSoft: "var(--tw-accent-soft, rgba(51,112,255,0.08))",
			success: "var(--tw-success, #34c759)",
			warning: "var(--tw-warning, #ff9500)",
			yellow: "var(--tw-yellow, #f5a623)",
			danger: "var(--tw-danger, #ff3b30)",
			mask: "var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.4))",
			onAccent: "var(--tw-on-accent, #ffffff)"
		};

		// 强调色 / 状态色的深浅两套。宿主的 --dsw-alias-* 只管中性色，品牌色归插件自己，
		// 深色下必须提亮（#3370ff 在近黑背景上偏闷），沿用同一色相、只调亮度。
		const THEME_CSS = [
			":root{",
			"--tw-accent:#3370ff;",
			"--tw-accent-hover:#2860e1;",
			"--tw-accent-soft:rgba(51,112,255,0.08);",
			"--tw-success:#34c759;",
			"--tw-warning:#ff9500;",
			"--tw-yellow:#f5a623;",
			"--tw-danger:#ff3b30;",
			"--tw-on-accent:#ffffff;",
			"--tw-toast-bg:#1f2329;",
			"}",
			"body[data-ds-dark-theme]{",
			"--tw-accent:#6b9fff;",
			"--tw-accent-hover:#8ab0ff;",
			"--tw-accent-soft:rgba(107,159,255,0.16);",
			"--tw-success:#30d158;",
			"--tw-warning:#ffd60a;",
			"--tw-yellow:#ffd60a;",
			"--tw-danger:#ff453a;",
			"--tw-on-accent:#ffffff;",
			"--tw-toast-bg:#3a3a3c;",
			"}",
			"html[data-platform='darwin'] .tw-frame-page{padding-top:var(--dsh-frame-top-clearance,0px);}",
			// v3.23：品牌 mark 交回宿主（原生 DeepSeek 图标），分隔线改为随主题一起注入
			// v3.24：分隔线锚点改为运行时脚本打点（见 apply 内 paintSidebarDivider），
			// 宿主面板行不把面板 id 写进 DOM，纯 CSS 按 id/标签都选不稳；这里只留分隔线样式。
			"nav[aria-label] > .tw-panel-native{margin-top:12px;border-top:1px solid var(--dsw-alias-border-l2,#e5e6eb);}"
		].join("");
		const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif";
		const PRIORITY = {
			urgent: { color: C.danger, label: "紧急" },
			normal: { color: C.text2, label: "一般" }
		};
		// 兼容旧三级数据：high → 紧急，mid/low/空 → 一般
		const normPrio = (p) => (p === "urgent" || p === "high" ? "urgent" : "normal");
		const DUE_LABEL = { today: "今天截止", tomorrow: "明天截止", week: "本周截止", none: "无期限", yesterday: "昨天截止" };
		const WEEK_DAYS = ["一", "二", "三", "四", "五", "六", "日"];

		// 自然周（周一至周日）起始日；周条标题判定用。仅做日期比较，不改动周条日期/选中/筛选/统计。
		function weekMondayOf(d) {
			const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
			m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
			return m;
		}
		function stripTitleForWeek(baseDate, todayDate) {
			const a = weekMondayOf(baseDate), b = weekMondayOf(todayDate);
			const same = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
			return same ? "本周安排" : "当周安排";
		}

		// ===== M01 UI 差异总开关 / 差异清单 =====
		// flag off（默认）：保持 4.8.21 运行基线，不出现任何本轮新差异；
		// flag on：仅启用下面登记的、本轮已授权且记录的 3.42 外壳/导航/工作项差异。
		// 隔离对照期默认 off；整体 UI 在 M15 全部验收后再启用。未批准页面一律不暗改。
		const UI_FLAG_KEY = "tidywork.uiDiff";
		const UI_DIFFS = [
			{
				id: "M01-D1", area: "work-item", name: "今日工作项会话链路 + 服务不可用页内 fallback",
				status: "authorized", target: "3.42",
				note: "ensureTodaySession 按标题 yyyy-mm-dd 复用；connectWorkspace 失败回退 sessions.create；宿主会话/工作区服务不可用时走页内 fallback 弹窗，不再点了没反应"
			},
			{
				id: "M01-D2", area: "session-routing", name: "普通新会话路由 installNewSessionRouting",
				status: "authorized", target: "3.42",
				note: "仅宿主 uiWorkspace.startSession / sessions.create 可用时安全接入；显式 workspaceId、prompt/agentPreset 原样放行；创建失败退回宿主原行为；不影响草稿导航"
			},
			{
				id: "M01-D3", area: "shell-brand", name: "外壳品牌槽位交回宿主（3.42 口径）",
				status: "authorized", target: "3.42",
				note: "flag on 时不再遮蔽 sidebar.brand.mark/name，回落宿主默认品牌；flag off 保留当前 TidyWork 连体字标"
			},
			{
				id: "M01-D4", area: "nav", name: "记住上次停留面板",
				status: "authorized", target: "3.42",
				note: "flag on 时在有效面板范围内记住并恢复上次停留；flag off 保持默认落工作台，AI 已导航时不抢回首页"
			},
			{
				id: "M02-D1", area: "home-meeting-summary", name: "首屏「正在进行 / 下一场」会议摘要条",
				status: "authorized", target: "3.42",
				note: "flag on：标题行下方出现当前进行中或下一场会议摘要（剩余时间/地点），点击跳会议面板；数据仍走现有 meetings 只读 API。flag off：不渲染，保持 4.8.22"
			},
			{
				id: "M02-D2", area: "home-week-progress", name: "本周进度卡片：大数字 + 量尺 + 周区间口径",
				status: "authorized", target: "3.42",
				note: "flag on：SVG 环替换为 46px 大数字周完成率 + 2px 量尺，统计口径为本周区间待办（weekItems/weekDoneN/weekRate）；今天待办/逾期/本周会议三行保留。flag off：保留当前进度环与全量完成率口径"
			},
			{
				id: "M02-D3", area: "home-onboard", name: "空看板三步引导卡片",
				status: "authorized", target: "3.42",
				note: "flag on：待办/会议/笔记全空时出现三步引导（聚焦新增输入 / 跳会议面板 / 聚焦新建工作项），不引入新的写操作；flag off：不渲染"
			},
			{
				id: "M02-D4", area: "home-meetings-fetch", name: "工作台会议数据拉取口径对齐 3.42（全量）",
				status: "authorized", target: "3.42",
				note: "flag on：/tidywork-api/meetings 不传 month 参数拿全量会议，跨月周会议不漏；已拒绝过滤、RSVP 按钮、邮件来源底色等当前分支增强保持不变。flag off：保留 ?month= 当月拉取"
			},
			{
				id: "M02-D5", area: "home-todo-tabs", name: "待办视图 tab 顺序与默认视图对齐 3.42",
				status: "authorized", target: "3.42",
				note: "flag on：tab 顺序 近期/今天/逾期/本周/全部，默认落「近期」；flag off：顺序 今天/近期/本周/逾期/全部，默认落「今天」。五个视图与行内新增、勾选、编辑跳转能力不变"
			},
			{
				id: "M03-D1", area: "todo-stats", name: "待办顶部统计三卡对齐 3.42（今日待办 / 本周已完成 / 完成率）",
				status: "authorized", target: "3.42",
				note: "flag on：右栏顶部三卡——今日待办（红色）、本周已完成（绿色）、完成率（大数字 + 量尺）；统计口径仍为当前只读 todos 数据。flag off：保留当前单卡「当前视图完成率 + 已完成/未完成」"
			},
			{
				id: "M03-D2", area: "todo-load-err", name: "待办加载失败保留旧数据 + 顶部错误横幅与重试",
				status: "authorized", target: "3.42",
				note: "flag on：接口异常时保留上次加载的数据，顶部红色横幅提示并提供「重试」按钮，不把失败伪装成空看板；flag off：保持当前静默 catch（旧数据不刷新）"
			},
			{
				id: "M03-D3", area: "todo-category-modal", name: "新建分类走自有弹窗（替代原生 prompt）",
				status: "authorized", target: "3.42",
				note: "flag on：「新建分类」弹出自有 Modal 输入分类名（≤12 字，回车确认），确认后带分类打开新增弹窗；flag off：保留当前原生 prompt() 输入"
			},
			{
				id: "M03-D4", area: "todo-list-density", name: "列表密度对齐 3.42：去掉分页器渲染全部排序结果",
				status: "authorized", target: "3.42",
				note: "flag on：列表不再 10 条分页，按当前视图/搜索/排序一次性渲染全部；flag off：保留 10 条分页与上一页/下一页控件。视图、搜索、排序、行内能力不变"
			},
			{
				id: "M03-D5", area: "todo-toggle-undo", name: "完成勾选 toast 带「撤销」动作",
				status: "authorized", target: "3.42",
				note: "flag on：标记完成后 toast「已完成」带「撤销」按钮，点击回退为未完成；flag off：普通完成提示，无撤销动作"
			},
			{
				id: "M04-D1", area: "meeting-load-err", name: "会议加载失败保留旧数据 + 顶部错误横幅与重试",
				status: "authorized", target: "3.42",
				note: "flag on：接口异常时保留上次加载的会议数据，顶部红色横幅提示并提供「重试」按钮，不把失败伪装成空看板；flag off：保持当前静默 catch（旧数据不刷新）"
			},
			{
				id: "M04-D2", area: "meeting-day-done-group", name: "日视图已结束会议折叠成分组（展开/收起）",
				status: "authorized", target: "3.42",
				note: "flag on：当天日程中未开始/进行中照常铺开，已结束会议折叠为「已结束 N 场」分组，可展开/收起；flag off：已结束会议与其他会议一起平铺时间线。编辑/删除/生成纪要入口在收起行与卡片中均保留"
			},
			{
				id: "M04-D3", area: "meeting-now-visual", name: "进行中卡片视觉对齐 3.42（accent 边框/徽章/圆点）",
				status: "authorized", target: "3.42",
				note: "flag on：进行中卡片用主题 accent 边框/徽章/圆点，月历即将开始条目带 accent 浅底；flag off：保留当前进行中 danger 红色配色与邮件来源黄色待确认底色"
			},
			{
				id: "M04-D4", area: "meeting-sidebar-list", name: "侧边栏「本月会议」排序与条数对齐 3.42",
				status: "authorized", target: "3.42",
				note: "flag on：侧边栏按日期升序取前 3 场（含未开始/进行中/已结束）；flag off：保留当前仅列已结束会议、按结束时间降序的列表"
			},
			{
				id: "M05-D1", area: "note-pdf-export", name: "笔记「导出 PDF」客户端只读打印入口",
				status: "authorized", target: "3.42",
				note: "flag on：底部操作栏出现「导出 PDF」，克隆当前预览/实时面板 DOM（编辑态回退为正文 Markdown 渲染）写入临时打印窗并调打印，纯客户端只读导出，不写库、不发信；flag off：不渲染该按钮。编辑器仍为当前 live/edit/split/preview，Vditor 并行选项推迟 M06"
			},
			{
				id: "M05-D2", area: "note-link-meeting-time", name: "内链弹窗会议行时间显示规范化",
				status: "authorized", target: "3.42",
				note: "flag on：插入内链弹窗会议行时间用 meetingTimeText 规范化（开始-结束，缺省回退时长）；flag off：保留当前 date + time 手工拼接。内链协议与跳转口径不变"
			},
			{
				id: "M06-D1", area: "note-vditor-parallel-editor", name: "笔记 Vditor 并行可选编辑器（默认 legacy，可一键切回）",
				status: "authorized", target: "3.42",
				note: "flag on：笔记页出现编辑器切换入口；默认仍是当前 live/edit/split/preview 四态 legacy 编辑器，用户选择写入 localStorage 记忆但默认 current；可切到本地 Vditor(ir) 并行编辑器，任意时刻一键切回；Vditor 静态资源加载失败自动安全回退 legacy，不替换当前编辑器。flag off：不出现入口，界面完全等同 4.8.26。保存仍走现有 notes API / rev / versions / attachments；纯文本(format=text)笔记保持 legacy；公式块/图表/表情图库等未随附能力按源码展示，登记在 M06 差异清单"
			},
			{
				id: "M07-D1", area: "unified-trash", name: "待办/会议/笔记统一回收站（软删除 / 恢复 / 撤销）",
				status: "authorized", target: "M07 任务口径",
				note: "flag on：三类删除走软删除入回收站（7 天 TTL、全局 500 条上限、原 id/完整版本/来源快照），删除后 toast 带「撤销」，侧边栏出现「回收站」入口可列表恢复；恢复原 id 与版本，碰撞不覆盖；邮件来源回滚看板+引擎双库与 declined_keys。flag off：严格保持两段确认 + 原物理 DELETE，不调用回收能力，无回收站入口。不新增手工永久删除入口；3.42 包内无回收站实现，本阶段按任务口径新建"
			},
			{
				id: "M08-D1", area: "transfer", name: "notes/todos/meetings 全字段导出 / 导入（预览碰撞 → 显式导入，默认不覆盖）",
				status: "authorized", target: "M08 任务口径",
				note: "flag on：出现「数据迁移」入口，可一键导出整库 JSON（含 schema/source 版本/时间/计数/sha256 校验和、三类全字段与附件 base64）；选择包先调 /import/preview 出碰撞/非法/附件清单，确认后才 /import；导入幂等，id/mail_key 碰撞逐条跳过不覆盖，重复导入不新增、不改 rev；邮件来源 todo 同步补齐引擎条目，declined_keys 保持导入前状态。flag off：无入口、无任何导出/导入请求，界面等同 4.8.28"
			},
			{
				id: "M09-D1", area: "settings", name: "邮箱配置 / 运行状态 / 本地自检（复用外置引擎，不起第二引擎）",
				status: "authorized", target: "M09 任务口径",
				note: "flag on：出现「邮箱设置」入口，展示配置完整性、引擎/扫描状态、最近扫描时间与条目计数；可显式保存配置（保持现有 config.ini 结构，授权码/密码 secret 写后不回显，状态仅 configured/masked，日志与导出不携带明文）；自检优先本地配置/路由/依赖检查，IMAP/SMTP 网络测试仅隔离 mock 执行，不真实发信、不永久删除、不触发生产扫描写业务数据。flag off：无入口、无任何 mail-config/mail-selfcheck 请求，界面等同 4.8.29；复用现有 scan/rsvp 路由与 22 工具，不重复实现扫描/RSVP、不另起第二引擎、不改后台数据结构"
			},
			{
				id: "M10-D1", area: "note-pdf-file", name: "笔记导出实体 PDF 文件（后端生成 .pdf，零第三方依赖）",
				status: "authorized", target: "M10 任务口径",
				note: "flag on：笔记操作栏出现「下载 PDF」，GET /tidywork-api/notes/<id>/pdf 由后端 Node 标准库手写 PDF 1.4（Type0 CID 字体 STSong-Light / UniGB-UCS2-H，附 ToUnicode CMap），浏览器下载 <标题>.pdf；纯只读，不写库、不发信、不调引擎。正文为空返回 422，笔记不存在返回 404。flag off：不渲染入口、不发 /pdf 请求。M05-D1 客户端只读打印入口保留不变"
			},
			{
				id: "M11-D1", area: "health", name: "跨模块只读健康诊断状态分区（版本/数据目录/引擎/配置/端点/启动留痕）",
				status: "authorized", target: "M11 任务口径",
				note: "flag on：邮箱设置面板追加「运行状态 / 诊断」分区，面板加载时 GET /tidywork-api/health，展示插件版本、数据目录、引擎条目、邮箱配置完整性、端点文件就绪状态与启动留痕检查项；响应仅本地只读汇总，不含明文 secret，不发起 IMAP/SMTP/日历连通探测，不写库、不发信、不建会、不删信。flag off：不注册诊断分区、不发 /health 请求，界面等同 4.8.31 基线；复用既有 M09 设置面板与门控模式，不新起顶级面板"
			},
			{
				id: "M12-D1", area: "feishu", name: "飞书条件能力（隔离配置校验/掩码/降级/门控桩；默认 off，真实联调条件未满足）",
				status: "authorized", target: "M12 任务口径",
				note: "后端隔离模块提供配置校验、凭据掩码、SDK/会话契约核查降级、意图归类与提醒规则纯函数；/feishu/status|config|test|ask 端点在未启用/缺 SDK/缺会话服务/出口未审批时返回 feature-disabled，不建 WS、不发起 open-apis、不发真实消息、不新增 DSH 工具。会话契约（sessionController create/state/prompt/wait/rename）未核查通过前前端不接入可见入口；flag off：不渲染飞书菜单/弹窗、不派发 tidywork:feishu-open、无 /feishu/* 请求。真实企业收发/问答/提醒/卡片落地属 L3 联调，条件不足一律 skipped 并记原因码，隔离桩结果不替代联调通过。M17 起接入 3.42 真实桥接，本条目降级为「隔离桩保留但默认不启用」"
			},
			{
				id: "M15-D1", area: "note-vditor-default", name: "笔记默认编辑器切到 Vditor（3.42 Typora 式纸面与排印）",
				status: "authorized", target: "3.42",
				note: "Markdown 笔记默认挂 Vditor(ir)，沿用 3.42 排印基线：正文铺满写作栏不二次限宽、16px/1.75 行高、标题/段落/列表对齐 Typora、根节点与代码块聚焦态压掉 vendor 底色、任务勾选框自绘；编辑器入口常显（当前 / Vditor），可一键切回 live/edit/split/preview 四态 legacy；纯文本(format=text)笔记仍走 legacy；Vditor 静态资源加载失败自动安全回退 legacy 并记忆偏好。保存仍走 notes API / rev / versions / attachments，载荷形态不变"
			},
			{
				id: "M16-D1", area: "note-render-enhance", name: "笔记渲染层增强：图片画廊 / 离线灯箱 / 表格公式",
				status: "authorized", target: "3.42",
				note: "连续单图段落聚合为画廊网格（2–4 张三列内的两列、5–6 张三列）；点图开离线灯箱（滚轮 0.5–4 倍缩放、拖拽平移、左右切换、Esc / 点遮罩关闭、页码）；表格中以 = 开头的单元格按表达式求值（单元格引用、A1:B2 范围、四则与括号、SUM/AVG/MAX/MIN/COUNT），结果写 data-fx 由 CSS 伪元素渲染，不插入子节点、不回写 markdown 源码，光标进格露出公式原文。纯展示层改写，保存/导出/版本链路与载荷不变"
			},
			{
				id: "M17-D1", area: "note-store-split", name: "笔记正文拆文件存储：notes.json 只留索引，正文与版本落 notes/<id>.json",
				status: "authorized", target: "3.42",
				note: "索引项保留 id/title/preview/tags/pinned/format/rev/createdAt/updatedAt + contentHash；正文与 versions 单独落 notes/<id>.json，内容变化才重写（指纹 sha256 前 16 位，挂不可枚举属性，不进导出 checksum 与接口结构）；读取时按索引 contentHash 命中内存缓存回灌，旧格式（索引里带 content）首次读取就地迁移并回写索引；删除笔记顺带清理孤儿正文文件。对上层 readStore/saveStore 透明，检索/PDF/回收站/导入导出链路不变"
			},
			{
				id: "M18-D1", area: "feishu-live", name: "飞书真实联动：长连接桥 + 顶栏入口/配置弹窗（3.42 移植，替换 M12 隔离桩）",
				status: "authorized", target: "3.42",
				note: "随包提供飞书官方 SDK（后端 lib/vendor 下）；配置启用且 appId/appSecret 齐备时建立 WS 长连接、收 im.message.receive_v1、按白名单与群内 @ 规则应答，答复走宿主 sessionController（建会话 → prompt → wait），提醒按早报/会前/待办到期推送；顶栏飞书入口显示连接状态点，弹窗可填 App ID/Secret/白名单/提醒时间并发测试消息。未启用或缺凭据时仍按 M12 口径降级不崩；M12 纯函数契约（校验/掩码/意图/状态/提醒规则）保持不变"
			}
		];
		function uiDiffOn() {
			try { return localStorage.getItem(UI_FLAG_KEY) === "on"; } catch (e) { return false; }
		}

		// ===== M06：Vditor 并行可选编辑器（本地静态资源，按需单例加载，失败自动回退 legacy） =====
		// 资源随插件包分发在 lib/vendor/vditor，由 /tidywork-api/vendor/vditor/* 只读回读，不走公网 CDN。
		// 默认编辑器仍是当前 live/edit/split/preview 四态 legacy；Vditor 只是并行可选项，不替换。
		const VD_BASE = "/tidywork-api/vendor/vditor";
		const NOTE_EDITOR_KEY = "tidywork.noteEditor";
		let vdLoadPromise = null;

		/** 编辑器偏好：localStorage 记忆；缺省/非法值默认 Vditor（4.8.55 起为默认编辑器），显式 current 才回 legacy。 */
		function readNoteEditorPref() {
			try { const v = localStorage.getItem(NOTE_EDITOR_KEY); return v === "current" ? "current" : "vditor"; } catch (e) { return "vditor"; }
		}

		/** 按需加载 Vditor（只加载一次；失败复位 Promise 允许下次重试）。 */
		function loadVditor() {
			if (window.Vditor) return Promise.resolve(window.Vditor);
			if (vdLoadPromise) return vdLoadPromise;
			vdLoadPromise = new Promise((resolve, reject) => {
				if (!document.getElementById("tw-vditor-css")) {
					const link = document.createElement("link");
					link.id = "tw-vditor-css";
					link.rel = "stylesheet";
					link.href = VD_BASE + "/dist/index.css";
					document.head.appendChild(link);
				}
				const script = document.createElement("script");
				script.src = VD_BASE + "/dist/index.min.js";
				script.onload = () => (window.Vditor ? resolve(window.Vditor) : reject(new Error("Vditor 未就绪")));
				script.onerror = () => reject(new Error("Vditor 资源加载失败"));
				document.head.appendChild(script);
			}).catch((error) => { vdLoadPromise = null; throw error; });
			return vdLoadPromise;
		}

		/** Vditor 外壳收进与 legacy 一致的排印：隐藏自带工具栏/计数器/缩放/面板，底色透明，跟随宿主 token。 */
		const VD_CSS = [
			"#tw-note-vditor .vditor{border:0!important;background:transparent!important;height:100%}",
			"#tw-note-vditor .vditor-toolbar,#tw-note-vditor .vditor-counter,#tw-note-vditor .vditor-resize,#tw-note-vditor .vditor-panel,#tw-note-vditor .vditor-tip,#tw-note-vditor .vditor-toolbar--hide{display:none!important}",
			"#tw-note-vditor .vditor-content,#tw-note-vditor .vditor-ir{background:transparent!important;padding:0!important}",
			"#tw-note-vditor .vditor-reset{background-color:transparent!important;color:var(--tw-ink,#15181e)!important;font-family:" + FONT + ";font-size:16px;line-height:1.75;letter-spacing:.005em;word-break:break-word;padding:24px 0 120px!important}",
			// 光标聚焦根节点/代码块时 vendor 会再铺一层 --textarea-background-color，一并压透明，避免编辑态切出底板
			"#tw-note-vditor .vditor-ir>.vditor-reset:focus,#tw-note-vditor .vditor-ir pre.vditor-reset:focus{background-color:transparent!important}",
			"#tw-note-vditor .vditor-content{overflow-y:auto!important}",
			"#tw-note-vditor .vditor-ir>.vditor-reset{width:100%!important;max-width:none!important;margin:0!important}",
			// 标题层级角标与下边框是 Vditor 自有装饰，Typora 式纸面不需要
			"#tw-note-vditor .vditor-ir .vditor-reset>h1:before,#tw-note-vditor .vditor-ir .vditor-reset>h2:before,#tw-note-vditor .vditor-ir .vditor-reset>h3:before,#tw-note-vditor .vditor-ir .vditor-reset>h4:before,#tw-note-vditor .vditor-ir .vditor-reset>h5:before,#tw-note-vditor .vditor-ir .vditor-reset>h6:before{content:none!important;display:none!important}",
			"#tw-note-vditor .vditor-reset h1,#tw-note-vditor .vditor-reset h2,#tw-note-vditor .vditor-reset h3,#tw-note-vditor .vditor-reset h4,#tw-note-vditor .vditor-reset h5,#tw-note-vditor .vditor-reset h6{border:0!important}",
			// 标题/段落/列表排印对齐 Typora：收紧标题与段间距，统一列表缩进与条目间距
			"#tw-note-vditor .vditor-reset h1,#tw-note-vditor .vditor-reset h2,#tw-note-vditor .vditor-reset h3,#tw-note-vditor .vditor-reset h4,#tw-note-vditor .vditor-reset h5,#tw-note-vditor .vditor-reset h6{font-weight:650;line-height:1.4;margin:1.2em 0 .5em}",
			"#tw-note-vditor .vditor-reset h1{font-size:25px;margin-top:.4em}",
			"#tw-note-vditor .vditor-reset h2{font-size:19px}",
			"#tw-note-vditor .vditor-reset h3{font-size:16.5px}",
			"#tw-note-vditor .vditor-reset h4,#tw-note-vditor .vditor-reset h5,#tw-note-vditor .vditor-reset h6{font-size:15px}",
			"#tw-note-vditor .vditor-reset p{margin:.55em 0}",
			"#tw-note-vditor .vditor-reset ul,#tw-note-vditor .vditor-reset ol{margin:.5em 0;padding-left:1.6em}",
			"#tw-note-vditor .vditor-reset li{margin:.3em 0}",
			"#tw-note-vditor .vditor-reset li>ul,#tw-note-vditor .vditor-reset li>ol{margin:.15em 0}",
			"#tw-note-vditor .vditor-reset a,#tw-note-vditor .vditor-ir__link{color:var(--tw-accent,#3370ff)!important}",
			"#tw-note-vditor .vditor-reset table td,#tw-note-vditor .vditor-reset table th{border:1px solid #d5d8de!important}",
			"#tw-note-vditor .vditor-reset pre{background-color:color-mix(in srgb,var(--tw-ink,#15181e) 5%,transparent)!important;border:1px solid #e4e6ea!important;border-radius:8px!important;padding:10px 12px!important}",
			"#tw-note-vditor .vditor-reset code:not(.hljs){background-color:color-mix(in srgb,var(--tw-ink,#15181e) 7%,transparent)!important;color:var(--tw-ink,#15181e)!important;border-radius:4px;padding:2px 5px}",
			// 任务列表复选框：跟插件里的 tw-check 同一个观感，不用系统原生小方块
			"#tw-note-vditor .vditor-ir .vditor-reset input[type=checkbox]{appearance:none;-webkit-appearance:none;width:14px;height:14px;margin:0 8px 0 0;border:1px solid #d7dae1;border-radius:4px;background:transparent;vertical-align:-2px;cursor:pointer}",
			"#tw-note-vditor .vditor-ir .vditor-reset input[type=checkbox]:checked{background:var(--tw-accent,#3370ff);border-color:var(--tw-accent,#3370ff)}",
			// 图片画廊：连续单图段落自动聚合成网格，只改展示层
			"#tw-note-vditor .tw-gallery{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:12px 0;width:100%}",
			"#tw-note-vditor .tw-gallery[data-count=\"5\"],#tw-note-vditor .tw-gallery[data-count=\"6\"]{grid-template-columns:repeat(3,1fr)}",
			"#tw-note-vditor .tw-gallery p{margin:0!important;width:100%}",
			"#tw-note-vditor .tw-gallery img{width:100%;height:auto;object-fit:cover;border-radius:8px;margin:0!important;display:block}",
			// 表格公式结果：data-fx 属性 + 伪元素渲染，光标进入该格时隐藏，露出公式源码
			"#tw-note-vditor td[data-fx]::after,#tw-note-vditor th[data-fx]::after{content:attr(data-fx);display:inline-block;margin-left:6px;font-size:12px;color:var(--tw-accent,#3370ff);font-variant-numeric:tabular-nums}",
			"#tw-note-vditor td:focus-within[data-fx]::after,#tw-note-vditor th:focus-within[data-fx]::after{display:none}"
		].join("");

		// 灯箱样式：离线无依赖，只服务渲染态图片点开预览
		const LB_CSS = [
			".tw-lb{position:fixed;inset:0;background:rgba(0,0,0,.88);z-index:99999;display:none;align-items:center;justify-content:center;overflow:hidden}",
			".tw-lb img{max-width:88vw;max-height:88vh;transition:transform .15s ease;user-select:none;-webkit-user-drag:none;cursor:grab;border-radius:8px}",
			".tw-lb img.dragging{cursor:grabbing}",
			".tw-lb-btn{position:absolute;top:50%;transform:translateY(-50%);background:rgba(255,255,255,.14);color:#fff;border:none;border-radius:50%;width:40px;height:40px;font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center;line-height:1}",
			".tw-lb-close{top:18px;right:22px;transform:none}",
			".tw-lb-prev{left:18px}",
			".tw-lb-next{right:18px}",
			".tw-lb-count{position:absolute;bottom:18px;left:50%;transform:translateX(-50%);color:#fff;font-size:13px;opacity:.8}"
		].join("");

		function ensureVdCss() {
			if (!document.getElementById("tw-vditor-theme")) {
				const st = document.createElement("style");
				st.id = "tw-vditor-theme";
				st.textContent = VD_CSS;
				document.head.appendChild(st);
			}
			if (!document.getElementById("tw-lightbox-css")) {
				const lb = document.createElement("style");
				lb.id = "tw-lightbox-css";
				lb.textContent = LB_CSS;
				document.head.appendChild(lb);
			}
		}

		// ===== 笔记渲染层增强：图片画廊 / 表格公式 / 灯箱（纯展示层，不回写 markdown 源码）=====

		// ---- 表格公式求值内核：白名单递归下降解析，不使用 eval ----
		function twColToIndex(letters) {
			let c = 0;
			for (const ch of letters) c = c * 26 + (ch.charCodeAt(0) - 64);
			return c - 1;
		}
		function twParseCell(ref) {
			const m = String(ref).toUpperCase().match(/^([A-Z]+)(\d+)$/);
			if (!m) return null;
			return { c: twColToIndex(m[1]), r: Number(m[2]) - 1 };
		}
		function twNum(v) {
			if (v == null) return NaN;
			const s = String(v).replace(/[,，%\s]/g, "");
			if (s === "") return 0;
			const n = Number(s);
			return Number.isFinite(n) ? n : NaN;
		}
		function twFormatNum(n) {
			if (!Number.isFinite(n)) return "—";
			const rounded = Math.round(n * 1e6) / 1e6;
			return String(rounded);
		}
		/**
		 * 在网格 grid[r][c]（字符串文本）上求值公式。
		 * 支持：单元格 A1、范围 A1:B2、数字、+ - * /、括号、单目负号；
		 * 函数 SUM / AVG / MAX / MIN / COUNT。求值失败抛错，由调用方兜底展示。
		 */
		function twEvalFormula(grid, formula) {
			const src = String(formula || "").trim().replace(/^=/, "");
			const tokens = [];
			let i = 0;
			while (i < src.length) {
				const ch = src[i];
				if (/\s/.test(ch)) { i += 1; continue; }
				if (/[0-9.]/.test(ch)) {
					let j = i;
					while (j < src.length && /[0-9.]/.test(src[j])) j += 1;
					const n = Number(src.slice(i, j));
					if (!Number.isFinite(n)) throw new Error("数字有误");
					tokens.push({ t: "num", v: n });
					i = j;
					continue;
				}
				if (/[A-Za-z]/.test(ch)) {
					let j = i;
					while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
					const word = src.slice(i, j).toUpperCase();
					const rest = src.slice(j);
					const cellM = rest.match(/^\s*(\d+)/);
					if (/^[A-Z]+$/.test(word) && cellM) {
						let k = j + cellM[0].length;
						const ref = word + cellM[1];
						const rangeM = src.slice(k).match(/^\s*:\s*([A-Z]+)(\d+)/);
						if (rangeM) {
							tokens.push({ t: "range", a: twParseCell(ref), b: twParseCell(rangeM[1] + rangeM[2]) });
							k += rangeM[0].length;
						} else {
							tokens.push({ t: "cell", v: twParseCell(ref) });
						}
						i = k;
						continue;
					}
					tokens.push({ t: "func", v: word });
					i = j;
					continue;
				}
				if ("+-*/(),".includes(ch)) { tokens.push({ t: ch }); i += 1; continue; }
				throw new Error("无法识别的字符");
			}
			let p = 0;
			const peek = () => tokens[p];
			const cellValue = (ref) => {
				if (!ref) return NaN;
				const row = grid[ref.r];
				return twNum(row ? row[ref.c] : undefined);
			};
			const rangeList = (a, b) => {
				if (!a || !b) return [];
				const out = [];
				const r1 = Math.min(a.r, b.r), r2 = Math.max(a.r, b.r);
				const c1 = Math.min(a.c, b.c), c2 = Math.max(a.c, b.c);
				for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) {
					const row = grid[r];
					out.push(row ? row[c] : undefined);
				}
				return out;
			};
			function parsePrimary() {
				const tk = tokens[p];
				if (!tk) throw new Error("公式不完整");
				if (tk.t === "num") { p += 1; return tk.v; }
				if (tk.t === "cell") { p += 1; return cellValue(tk.v); }
				if (tk.t === "range") { p += 1; return rangeList(tk.a, tk.b).map((x) => twNum(x)); }
				if (tk.t === "func") {
					p += 1;
					if (peek() && peek().t === "(") p += 1; else throw new Error("函数缺少括号");
					const args = [];
					if (!(peek() && peek().t === ")")) {
						while (true) {
							args.push(parseExpr());
							if (peek() && peek().t === ",") { p += 1; continue; }
							break;
						}
					}
					if (peek() && peek().t === ")") p += 1;
					const flat = [];
					args.forEach((a) => (Array.isArray(a) ? flat.push(...a) : flat.push(a)));
					if (tk.v === "COUNT") return flat.filter((x) => String(x == null ? "" : x).trim() !== "").length;
					const nums = flat.map(twNum).filter((n) => !Number.isNaN(n));
					switch (tk.v) {
						case "SUM": return nums.reduce((s, n) => s + n, 0);
						case "AVG": return nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : NaN;
						case "MAX": return nums.length ? Math.max(...nums) : NaN;
						case "MIN": return nums.length ? Math.min(...nums) : NaN;
						default: throw new Error("不支持的函数 " + tk.v);
					}
				}
				if (tk.t === "(") { p += 1; const v = parseExpr(); if (peek() && peek().t === ")") p += 1; return v; }
				throw new Error("公式有误");
			}
			function parseUnary() {
				if (peek() && peek().t === "-") { p += 1; return -parseUnary(); }
				if (peek() && peek().t === "+") { p += 1; return parseUnary(); }
				return parsePrimary();
			}
			function parseMulDiv() {
				let left = parseUnary();
				while (peek() && (peek().t === "*" || peek().t === "/")) {
					const op = peek().t; p += 1;
					const right = parseUnary();
					left = op === "*" ? left * right : left / right;
				}
				return left;
			}
			function parseAddSub() {
				let left = parseMulDiv();
				while (peek() && (peek().t === "+" || peek().t === "-")) {
					const op = peek().t; p += 1;
					const right = parseMulDiv();
					left = op === "+" ? left + right : left - right;
				}
				return left;
			}
			function parseExpr() { return parseAddSub(); }
			const result = parseExpr();
			if (p < tokens.length) throw new Error("公式有多余内容");
			if (typeof result !== "number" || Number.isNaN(result)) throw new Error("结果无数值");
			return result;
		}

		/** 单元格源码文本：结果走 data-fx 属性 + 伪元素渲染，不进文本节点，直接读 innerText 即可。 */
		function twCellText(td) {
			return (td.innerText || td.textContent || "").trim();
		}
		/** 扫描表格：= 开头的单元格在渲染态追加只读结果标签，源码原文保留；支持公式格链式合计。 */
		function twEnhanceTables(root) {
			root.querySelectorAll("table").forEach((table) => {
				const trs = Array.from(table.querySelectorAll("tr"));
				const raw = trs.map((tr) => Array.from(tr.querySelectorAll("th,td")).map((td) => twCellText(td)));
				const res = trs.map(() => []);
				// 第一遍：逐格求值并缓存；被引用的公式格优先用已算出的数值
				trs.forEach((tr, r) => {
					Array.from(tr.querySelectorAll("th,td")).forEach((td, c) => {
						const text = raw[r][c];
						if (!/^=/.test(text)) { res[r][c] = null; return; }
						const grid = raw.map((row, rr) => row.map((cell, cc) =>
							(typeof res[rr][cc] === "number" && !Number.isNaN(res[rr][cc])) ? String(res[rr][cc]) : cell
						));
						try { res[r][c] = twEvalFormula(grid, text); } catch (e) { res[r][c] = NaN; }
					});
				});
				// 第二遍：结果写进 data-fx 属性，由 CSS 伪元素渲染；不插入子节点，避免被 Vditor 回读进 markdown 源码
				trs.forEach((tr, r) => {
					Array.from(tr.querySelectorAll("th,td")).forEach((td, c) => {
						if (!/^=/.test(raw[r][c])) { delete td.dataset.fx; return; }
						const v = res[r][c];
						td.dataset.fx = (typeof v === "number" && !Number.isNaN(v)) ? twFormatNum(v) : "公式有误";
						td.title = raw[r][c];
					});
				});
			});
		}

		/** 连续的单图段落聚合成画廊网格；只改展示层 DOM，不动 markdown 源码。可幂等重建。 */
		function twGroupGallery(root) {
			// 先解包上一轮的画廊，把图片段落还原回正文直属子级
			Array.from(root.querySelectorAll(":scope > .tw-gallery")).forEach((g) => {
				const frag = document.createDocumentFragment();
				while (g.firstChild) frag.appendChild(g.firstChild);
				g.replaceWith(frag);
			});
			const groups = [];
			let cur = [];
			Array.from(root.children).forEach((node) => {
				const isImgP = node.tagName === "P" && node.querySelector("img");
				if (isImgP) cur.push(node);
				else { if (cur.length) groups.push(cur); cur = []; }
			});
			if (cur.length) groups.push(cur);
			groups.forEach((group) => {
				if (group.length < 2) return;
				const wrap = document.createElement("div");
				wrap.className = "tw-gallery";
				wrap.dataset.count = String(group.length);
				group[0].before(wrap);
				group.forEach((p) => wrap.appendChild(p));
			});
		}

		// ---- 灯箱单例：离线无依赖，缩放 / 平移 / 切换 / Esc ----
		const twLightbox = (() => {
			let box = null;
			let imgEl = null;
			let countEl = null;
			let imgs = [];
			let idx = 0;
			let scale = 1;
			let tx = 0;
			let ty = 0;
			let dragging = false;
			let moved = false;
			let startX = 0;
			let startY = 0;
			let startTx = 0;
			let startTy = 0;
			const listeners = [];

			function build() {
				if (box) return;
				box = document.createElement("div");
				box.className = "tw-lb";
				box.innerHTML =
					'<img alt="" draggable="false" />' +
					'<button type="button" class="tw-lb-btn tw-lb-close" aria-label="关闭">✕</button>' +
					'<button type="button" class="tw-lb-btn tw-lb-prev" aria-label="上一张">‹</button>' +
					'<button type="button" class="tw-lb-btn tw-lb-next" aria-label="下一张">›</button>' +
					'<div class="tw-lb-count"></div>';
				imgEl = box.querySelector("img");
				countEl = box.querySelector(".tw-lb-count");
				document.body.appendChild(box);

				box.querySelector(".tw-lb-close").addEventListener("click", close);
				box.querySelector(".tw-lb-prev").addEventListener("click", (e) => { e.stopPropagation(); step(-1); });
				box.querySelector(".tw-lb-next").addEventListener("click", (e) => { e.stopPropagation(); step(1); });
				box.addEventListener("click", (e) => { if (e.target === box) close(); });
				imgEl.addEventListener("wheel", (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.12 : 0.89); }, { passive: false });
				imgEl.addEventListener("dblclick", resetTransform);
				imgEl.addEventListener("mousedown", (e) => {
					dragging = true; moved = false;
					startX = e.clientX; startY = e.clientY; startTx = tx; startTy = ty;
					imgEl.classList.add("dragging");
				});
				document.addEventListener("mousemove", onMove);
				document.addEventListener("mouseup", onUp);
				document.addEventListener("keydown", onKey);
			}
			function onMove(e) {
				if (!dragging) return;
				const dx = e.clientX - startX, dy = e.clientY - startY;
				if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
				tx = startTx + dx; ty = startTy + dy;
				applyTransform();
			}
			function onUp() {
				dragging = false;
				if (imgEl) imgEl.classList.remove("dragging");
			}
			function onKey(e) {
				if (!box || box.style.display === "none") return;
				if (e.key === "Escape") close();
				else if (e.key === "ArrowLeft") step(-1);
				else if (e.key === "ArrowRight") step(1);
			}
			function applyTransform() {
				if (imgEl) imgEl.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
			}
			function resetTransform() { scale = 1; tx = 0; ty = 0; applyTransform(); }
			function zoom(f) {
				scale = Math.min(4, Math.max(0.5, scale * f));
				if (scale === 1) { tx = 0; ty = 0; }
				applyTransform();
			}
			function step(d) {
				if (!imgs.length) return;
				idx = (idx + d + imgs.length) % imgs.length;
				render();
			}
			function render() {
				const src = imgs[idx];
				imgEl.src = src.getAttribute("src");
				imgEl.alt = src.getAttribute("alt") || "";
				countEl.textContent = (idx + 1) + " / " + imgs.length;
				resetTransform();
			}
			function open(list, i) {
				build();
				imgs = list;
				idx = i;
				box.style.display = "flex";
				render();
			}
			function close() {
				if (box) box.style.display = "none";
				imgs = [];
			}
			function onClick(e, rootEl) {
				const img = e.target.closest && e.target.closest("img");
				if (!img) return;
				const scope = (rootEl && rootEl.querySelector) ? rootEl : document;
				const list = Array.from(scope.querySelectorAll("img"));
				const i = list.indexOf(img);
				if (i >= 0) open(list, i);
			}
			function bind(root) {
				const handler = (e) => onClick(e, root);
				root.addEventListener("click", handler);
				listeners.push({ root, handler });
			}
			function unbind(root) {
				for (let k = listeners.length - 1; k >= 0; k -= 1) {
					const l = listeners[k];
					if (l.root === root) { l.root.removeEventListener("click", l.handler); listeners.splice(k, 1); }
				}
			}
			return { bind, unbind, close };
		})();

		/** 挂载渲染层增强：画廊聚合 + 表格公式；observer 防抖重建（Vditor 每次输入会重渲染正文）。返回卸载函数。 */
		function twEnhanceNote(root) {
			let timer = null;
			let mo = null;
			// 自己改 DOM 会触发 observer，先断开再改，避免自我触发形成改写死循环
			const apply = () => {
				if (mo) mo.disconnect();
				try { twGroupGallery(root); twEnhanceTables(root); } catch (e) {}
				if (mo) mo.observe(root, { childList: true, subtree: true });
			};
			apply();
			mo = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(apply, 120); });
			mo.observe(root, { childList: true, subtree: true });
			return () => { clearTimeout(timer); if (mo) mo.disconnect(); };
		}

		// ===== 工具 =====
		const h = react.createElement;
		// 半透明底色：直接写 rgba 在深色主题下叠不出来，用 color-mix 让它跟着主题变色。
		const tint = (color, pct) => "color-mix(in srgb, " + color + " " + pct + "%, transparent)";
		// 来源=邮箱 → 能分辨但不突兀的浅绿底；来源=自建/其他 → 白（待办 transparent / 会议 C.main）
		const originBg = (o, fallback) => (o === "mail" ? tint(C.success, 8) : (fallback || "transparent"));

		function esc(s) {
			return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
		}
		// ===== 会话跳转（v3.5）：+新增/+新建 → 复用/新建固定命名会话 =====
		const SESSION_KEYS = { todo: "tidywork.todoSessionId", meeting: "tidywork.meetingSessionId" };
		const SESSION_NAMES = { todo: "新建待办事项", meeting: "新建会议管理" };

		function findSessionRow(sid) {
			return document.querySelector('div[data-row-key="session:' + sid + '"]');
		}
		function sessionRows() {
			return [...document.querySelectorAll('div[data-row-key^="session:"]')];
		}
		function ensureSidebarOpen() {
			const openBtn = document.querySelector('button[aria-label="打开侧边栏"]');
			if (openBtn) { openBtn.click(); return true; }
			return false;
		}
		function expandCollapsedSessions() {
			const btn = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").indexOf("展开其余") !== -1);
			if (btn) btn.click();
		}
		function findComposer() {
			return document.querySelector('[contenteditable="true"][aria-label*="描述你想要构建"]')
				|| document.querySelector('[contenteditable="true"]')
				|| document.querySelector("textarea")
				|| document.querySelector('[role="textbox"]');
		}
		function sendToComposer(text) {
			const ta = findComposer();
			if (!ta) return false;
			ta.focus();
			try {
				ta.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true }));
			} catch (e) {}
			// 编辑器异步渲染文本，延迟后再点发送
			setTimeout(() => {
				const btn = [...document.querySelectorAll("button")].find((b) => {
					const t = (b.getAttribute("aria-label") || "") + (b.textContent || "");
					return t.indexOf("发送消息") !== -1 || /send/i.test(b.getAttribute("aria-label") || "");
				});
				if (btn && !btn.disabled) btn.click();
			}, 500);
			return true;
		}
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

		// ===== v3.16：今日工作项会话 =====
		// 「＋ 新建工作项」不再每次开一个新会话，而是回到 TidyWork 工作区里"今天"的那个会话：
		//   ① 没有 TidyWork 工作区 → 建一个（目录由用户选，路径因机器而异，插件不猜）；
		//   ② 该工作区下今天还没有会话 → 建一个；
		//   ③ 直接打开它 —— 派什么活、怎么归类，由服务端的系统提示承载，不占对话。
		// 全程走宿主服务（ctx.workspaces / ctx.uiWorkspace），不再靠点 DOM 上的「新建会话」按钮。
		const TODAY_SESSION_KEY = "tidywork.todaySession";
		const WORKSPACE_TITLE = "tidywork";

		function ymdLocal(d) {
			const p = (n) => (n < 10 ? "0" + n : "" + n);
			return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
		}
		function readTodaySession() {
			try {
				const raw = localStorage.getItem(TODAY_SESSION_KEY);
				return raw ? JSON.parse(raw) : null;
			} catch (e) {
				return null;
			}
		}
		function writeTodaySession(id) {
			try {
				localStorage.setItem(TODAY_SESSION_KEY, JSON.stringify({ d: ymdLocal(new Date()), id: id }));
			} catch (e) {}
		}
		/** 找 TidyWork 工作区；快照可能还在 loading，等一小会再判。 */
		async function findTidyWorkspace(ctx) {
			let lastError = null;
			for (let i = 0; i < 12; i++) {
				let items = [];
				try {
					const snap = ctx.workspaces.list.getSnapshot();
					items = (snap && snap.items) || [];
				} catch (e) {
					lastError = e;
				}
				const exacts = items.filter((w) => String(w.title || "").trim().toLowerCase() === WORKSPACE_TITLE);
				if (exacts.length) {
					// 同名时取最早建的那个，避免用户后来手建同名工作区后命中错的那一份
					exacts.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
					return exacts[0];
				}
				if (items.length) {
					const loose = items.find((w) => String(w.title || "").toLowerCase().indexOf(WORKSPACE_TITLE) !== -1);
					if (loose) return loose;
					break;
				}
				await sleep(250);
			}
			console.warn("[tidywork] 未找到 TidyWork 工作区", lastError, describeWorkspaces(ctx));
			return null;
		}
		function describeWorkspaces(ctx) {
			try {
				const snap = ctx.workspaces.list.getSnapshot();
				return { state: snap && snap.state, phase: snap && snap.phase, items: ((snap && snap.items) || []).map((w) => String(w.title) + "|" + String(w.path)) };
			} catch (e) {
				return "workspaces 服务不可用：" + ((e && e.message) || e);
			}
		}
		/**
		 * 拿一个目录来承载 TidyWork 工作区。
		 * 桌面端有原生目录选择器；web 端 pick() 需要 native capability，只能用 browse 通道：
		 * 先读 home，再在 home 下建 TidyWork 目录。
		 */
		async function ensureWorkspaceDir(ctx) {
			try {
				const dir = await ctx.uiWorkspace.pickDirectory();
				if (dir) return dir;
			} catch (e) {
				console.warn("[tidywork] native picker 不可用：", e && e.message);
			}
			const listing = await ctx.uiWorkspace.listDirectory();
			return await ctx.uiWorkspace.createDirectory(listing.home, "TidyWork");
		}
		/** 基线（flag off）：打开今天的 TidyWork 会话；没有就按 ①→②→③ 建出来。 */
		async function openTodayWorkItemLegacy(ctx) {
			try {
				let ws = await findTidyWorkspace(ctx);
				if (!ws) {
					const dir = await ensureWorkspaceDir(ctx);
					if (!dir) return;
					ws = await ctx.workspaces.create({ path: dir });
				}
				const rec = readTodaySession();
				const today = ymdLocal(new Date());
				// 只有"日期是今天"且"会话仍在这个工作区里"才算命中——昨天那个会话今天又被翻动，不该复用
				if (rec && rec.d === today && Array.isArray(ws.sessionIds) && ws.sessionIds.indexOf(rec.id) !== -1) {
					ctx.uiWorkspace.openSession(rec.id);
					return;
				}
				const sid = await ctx.uiWorkspace.connectWorkspace(ws.workspaceId);
				writeTodaySession(sid);
				ctx.uiWorkspace.openSession(sid);
			} catch (e) {
				toast("打不开今日会话：" + ((e && e.message) || "未知错误"));
			}
		}

		// ===== M01-D1：3.42 今日工作项链路（flag on 生效） =====
		/** 会话快照（byId），拿不到就返回空对象——只用来读标题，不该因为快照没加载就报错。 */
		function sessionIndex(ctx) {
			try {
				const snap = ctx.sessions && ctx.sessions.list && ctx.sessions.list.getSnapshot();
				return (snap && snap.byId) || {};
			} catch (e) {
				return {};
			}
		}
		/** 给会话改名（宿主 rename 走 workspaceOperation 通道，和它自己重命名弹窗同一个入口）。 */
		async function renameSessionTo(ctx, id, title) {
			if (!ctx.sessions || !ctx.sessions.using) throw new Error("宿主会话服务不可用");
			const res = await ctx.sessions.using(id, { source: "workspaceOperation" }, (ref) => {
				const b = ref && ref.binding;
				if (!b || !b.session || typeof b.session.rename !== "function") throw new Error("session.rename 不可用：" + Object.keys(b || {}).join(","));
				return b.session.rename(title);
			});
			if (res && res.ok === false) throw new Error((res.error && res.error.message) || "会话改名失败");
			return res;
		}
		/**
		 * TidyWork 工作区里"今天"的会话：标题就是 yyyy-mm-dd。
		 * 先按标题找（跨天/换机器后 localStorage 可能丢，标题才是真依据），再按本地记录找；
		 * 都没有就新建一个并改名，然后把 id 记下来。
		 */
		async function ensureTodaySession(ctx, ws, today) {
			const ids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
			const byId = sessionIndex(ctx);
			const titleOf = (id) => String((byId[id] || {}).title || "").trim();
			const titled = ids.find((id) => byId[id] && titleOf(id) === today);
			if (titled) {
				writeTodaySession(titled);
				return titled;
			}
			let sid = null;
			const rec = readTodaySession();
			const reusable = rec && rec.d === today && ids.indexOf(rec.id) !== -1 ? rec.id : null;
			if (reusable) {
				// 同一天已记过这个会话：直接复用，但标题可能还是「新会话」，下面统一改名
				sid = reusable;
			} else {
				// 一律用 connectWorkspace：它只在指定工作区里建/复用空白会话；
				// sessions.create 会跨工作区复用"空白会话"，容易把别处的草稿连工作区一起拖过来。
				try {
					sid = await ctx.uiWorkspace.connectWorkspace(ws.workspaceId);
				} catch (e) {
					if (ctx.sessions && typeof ctx.sessions.create === "function") {
						sid = await ctx.sessions.create({ workspaceId: ws.workspaceId });
					} else {
						throw e;
					}
				}
				// 刚建出来的会话还没进客户端目录，这时 using() 拿不到 binding；
				// 先等它出现在会话列表里，再改名。
				for (let i = 0; i < 12; i++) {
					if (sessionIndex(ctx)[sid]) break;
					await sleep(150);
				}
			}
			if (titleOf(sid) !== today) {
				let renamed = false;
				let lastError = null;
				for (let i = 0; i < 6 && !renamed; i++) {
					try {
						await renameSessionTo(ctx, sid, today);
						renamed = true;
					} catch (e) {
						lastError = e;
						await sleep(300);
					}
				}
				if (!renamed) console.warn("[tidywork] 今日会话改名失败：", (lastError && lastError.message) || lastError);
			}
			writeTodaySession(sid);
			return sid;
		}
		/** 3.42 链路：打开今天的 TidyWork 会话；宿主服务不可用时退回页内 fallback。 */
		async function openTodayWorkItemV342(ctx, fallback) {
			try {
				if (!ctx || !ctx.workspaces || !ctx.uiWorkspace) throw new Error("宿主会话服务不可用");
				let ws = await findTidyWorkspace(ctx);
				if (!ws) {
					const dir = await ensureWorkspaceDir(ctx);
					if (!dir) throw new Error("没有可用的工作区目录");
					ws = await ctx.workspaces.create({ path: dir });
				}
				const today = ymdLocal(new Date());
				const sid = await ensureTodaySession(ctx, ws, today);
				toast("已打开今日工作项 " + today);
				ctx.uiWorkspace.openSession(sid);
			} catch (e) {
				// 桌面端 web/容器等拿不到工作区服务时，不要让「＋新增」变成点了没反应：直接开页内弹窗
				if (fallback) { fallback(); return; }
				toast("打开今日工作项失败：" + ((e && e.message) || "未知错误"));
			}
		}

		// ===== M01-D2：普通新会话路由（flag on 生效） =====
		/**
		 * 宿主的「新会话」按钮不属于插件，但它最终调的是 ctx.uiWorkspace.startSession()：
		 * 不指定工作区时宿主会落到"当前/最近的工作区"——也就是 TidyWork，普通对话被混进工作项里。
		 * 这里包一层：不指定工作区的「新会话」改为开一个不属于任何工作区的普通会话（宿主默认目录），
		 * 于是「新会话」= DSH 普通会话，「＋ 新建工作项」= TidyWork 的 yyyy-mm-dd 会话，两边分开。
		 * 显式传 workspaceId 的调用原样放行；需要预填草稿的入口（首屏"开始任务"等）也不接管。
		 * 仅在宿主服务可用时接入；缺服务/老宿主直接返回空清理函数，不影响既有导航与草稿。
		 */
		function installNewSessionRouting(ctx) {
			const uw = ctx.uiWorkspace;
			if (!uw || typeof uw.startSession !== "function") return () => {};
			if (uw.__tidyworkRouted) return () => {};
			const orig = uw.startSession;
			const startPlain = (options) => {
				Promise.resolve()
					.then(() => {
						if (!ctx.sessions || typeof ctx.sessions.create !== "function") throw new Error("宿主会话服务不可用");
						return ctx.sessions.create({});
					})
					.then((id) => {
						if (!id) throw new Error("宿主没有返回新会话");
						ctx.uiWorkspace.openSession(id);
					})
					.catch((e) => {
						// 老宿主/降级环境：退回宿主原行为，至少不会点了没反应
						console.warn("[tidywork] 普通会话创建失败，退回宿主默认：", (e && e.message) || e);
						orig.call(uw, undefined, options);
					});
			};
			const patched = function (workspaceId, options) {
				if (workspaceId !== undefined) return orig.call(uw, workspaceId, options);
				if (options && (options.prompt !== undefined || options.agentPreset !== undefined)) {
					return orig.call(uw, undefined, options);
				}
				startPlain(options);
			};
			uw.startSession = patched;
			uw.__tidyworkRouted = true;
			return () => {
				if (uw.startSession === patched) uw.startSession = orig;
				delete uw.__tidyworkRouted;
			};
		}

		async function openTidySession(kind, fallback) {
			// 1) 复用：已有固定命名会话 → 打开它
			const sid = localStorage.getItem(SESSION_KEYS[kind]);
			if (sid) {
				let row = findSessionRow(sid);
				if (!row) {
					ensureSidebarOpen();
					expandCollapsedSessions();
					await sleep(400);
					row = findSessionRow(sid);
				}
				if (row) { row.click(); return; }
				localStorage.removeItem(SESSION_KEYS[kind]);
			}
			// 2) 新建：先展开侧边栏并收集发送前会话集合（排除既有会话，防误匹配）
			ensureSidebarOpen();
			await sleep(400);
			const before = new Set(sessionRows().map((e) => e.getAttribute("data-row-key")));
			const btn = document.querySelector('button[aria-label="新建会话"]');
			if (!btn) { if (fallback) fallback(); return; }
			btn.click();
			let ta = null;
			for (let i = 0; i < 25; i++) {
				await sleep(200);
				ta = findComposer();
				if (ta) break;
			}
			if (!ta) { if (fallback) fallback(); return; }
			// 3) 自动发送标题锚定消息（首条消息 = 会话名，DSH 标题由此生成）
			sendToComposer(SESSION_NAMES[kind]);
			// 5) 等固定命名会话行出现（发送后新增 + 标题含名称），记录 id 供复用
			for (let i = 0; i < 60; i++) {
				await sleep(500);
				let rows = sessionRows();
				if (rows.length === 0) { ensureSidebarOpen(); await sleep(300); rows = sessionRows(); }
				if (rows.length === 0) { expandCollapsedSessions(); await sleep(300); rows = sessionRows(); }
				const row = rows.find((r) => {
					if (before.has(r.getAttribute("data-row-key"))) return false;
					return (r.textContent || "").indexOf(SESSION_NAMES[kind]) !== -1;
				});
				if (row) {
					const id = (row.getAttribute("data-row-key") || "").replace("session:", "");
					if (id) localStorage.setItem(SESSION_KEYS[kind], id);
					return;
				}
			}
		}

		/** 调用 /tidywork-api 路由（path 已含 /tidywork-api 前缀）：ok 时 resolve(data)，失败 reject(error)。
		 *  失败时 error 上带 status / payload —— 笔记的 409 冲突要靠它区分"被别处改过"和普通失败。 */
		function api(path, opts) {
			const init = Object.assign({ headers: { "Content-Type": "application/json" } }, opts || {});
			return fetch(path, init)
				.then((r) =>
					r.json().then((j) => {
						if (j && j.ok) return j.data;
						const err = new Error((j && j.error) || "请求失败");
						err.status = r.status;
						err.payload = j && j.data;
						throw err;
					})
				);
		}
		/** view=all 已含完成项；与 view=done 合并时必须按原 ID 去重，且不得改写任何 todo 字段。 */
		function mergeTodosById(items) {
			const byId = new Map();
			(items || []).forEach((item, index) => {
				const key = item && item.id != null && String(item.id) ? "id:" + item.id : "missing:" + index;
				byId.set(key, item);
			});
			return Array.from(byId.values());
		}
		let __toastTimer = null;
		/** toast(msg, opts?)：opts.action 显示可点击动作（如"撤销"），点击触发 onAction 后立即隐藏。 */
		function toast(msg, opts) {
			let el = document.getElementById("tw-toast");
			if (!el) {
				el = document.createElement("div");
				el.id = "tw-toast";
				el.style.cssText =
					"position:fixed;bottom:80px;left:50%;transform:translateX(-50%) translateY(10px);background:var(--tw-toast-bg,#1f2329);color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;z-index:99999;opacity:0;transition:opacity .2s,transform .2s;pointer-events:none;box-shadow:0 4px 16px rgba(0,0,0,.18);font-family:" + FONT + ";display:flex;align-items:center;gap:12px;white-space:nowrap;";
				document.body.appendChild(el);
			}
			const hide = () => {
				el.style.opacity = "0";
				el.style.transform = "translateX(-50%) translateY(10px)";
				el.style.pointerEvents = "none";
			};
			el.textContent = "";
			el.appendChild(document.createTextNode(msg));
			if (opts && opts.action) {
				el.style.pointerEvents = "auto";
				const b = document.createElement("button");
				b.textContent = opts.action;
				b.style.cssText = "color:#6b9fff;font-weight:600;cursor:pointer;background:transparent;border:none;font-family:inherit;font-size:13px;line-height:1.2;padding:7px 12px;margin:-7px -8px -7px 0;border-radius:6px;";
				b.onclick = () => {
					hide();
					clearTimeout(__toastTimer);
					if (opts.onAction) opts.onAction();
				};
				el.appendChild(b);
			}
			el.style.opacity = "1";
			el.style.transform = "translateX(-50%) translateY(0)";
			clearTimeout(__toastTimer);
			// 带撤销动作时留更长窗口，避免手还没到就消失
			__toastTimer = setTimeout(hide, (opts && opts.action) ? 5000 : 2600);
		}

		// M07：回收站恢复（撤销动作与回收站页面共用）；失败 toast 提示，不抛到 UI。
		function restoreTrashEntry(trashId, after) {
			return api("/tidywork-api/trash/" + encodeURIComponent(trashId) + "/restore", { method: "POST" })
				.then(() => { if (typeof after === "function") after(); })
				.catch((e) => toast(e && e.message ? e.message : "恢复失败"));
		}

		/** 相对时间：本地 ISO（YYYY-MM-DDTHH:MM）→ 今天/昨天/前天/M月D日 + HH:MM；非 ISO 旧数据原样返回。 */
		function relTime(v) {
			const s = String(v || "");
			const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
			if (!m) return s;
			const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
			const now = new Date();
			const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
			const delta = Math.round((d - t0) / 86400000);
			const hhmm = m[4] + ":" + m[5];
			if (delta === 0) return "今天 " + hhmm;
			if (delta === -1) return "昨天 " + hhmm;
			if (delta === -2) return "前天 " + hhmm;
			return Number(m[2]) + "月" + Number(m[3]) + "日 " + hhmm;
		}

		// M05-D2：会议时间规范化显示（开始-结束，缺省回退时长），口径对齐 3.42 meetingTimeText。
		function meetingTimeText(m) {
			const s = String(m.startTime || m.time || "");
			const e = String(m.endTime || "");
			if (s && e && s !== e) return s + " - " + e;
			if (s) return s;
			return String(m.duration || "");
		}

		// ===== 通用样式对象（8080 CSS 形状） =====
		const S = {
			linkBtn: { border: "none", background: "transparent", color: C.text2, fontSize: 12, cursor: "pointer", padding: "2px 0", fontFamily: FONT, textDecoration: "underline" },
			page: { flex: 1, display: "flex", overflow: "hidden", height: "100%", background: C.page, color: C.text0, fontFamily: FONT, fontSize: 14, lineHeight: 1.6, boxSizing: "border-box" },
			sideBar: { width: 200, borderRight: "1px solid " + C.border, padding: "16px 12px", overflowY: "auto", flexShrink: 0, boxSizing: "border-box" },
			sectionLabel: { fontSize: 12, fontWeight: 600, color: C.text2, padding: "8px 8px 4px", textTransform: "uppercase", letterSpacing: 0.5 },
			menuItem: { display: "flex", alignItems: "center", gap: 10, width: "100%", padding: "8px 10px", borderRadius: 8, color: C.text0, fontSize: 14, fontWeight: 500, cursor: "pointer", textAlign: "left", background: "transparent", border: "none", marginBottom: 2, boxSizing: "border-box" },
			menuItemActive: { background: C.active },
			menuIcon: { width: 18, height: 18, color: C.text1, flexShrink: 0 },
			menuIconActive: { color: C.accent },
			count: { marginLeft: "auto", fontSize: 11, color: C.text2, flexShrink: 0 },
			countToday: { marginLeft: "auto", fontSize: 11, color: C.danger, fontWeight: 600, flexShrink: 0 },
			countAccent: { marginLeft: "auto", fontSize: 11, color: C.accent, fontWeight: 600, flexShrink: 0 },
			right: { flex: 1, overflowY: "auto", padding: "20px 24px", boxSizing: "border-box" },
			statGrid: { display: "grid", gridTemplateColumns: "1fr", gap: 16, marginBottom: 24 },
			statCard: { background: C.main, border: "1px solid " + C.border, borderRadius: 12, padding: 16 },
			statLabel: { fontSize: 12, color: C.text2, marginBottom: 4 },
			statValue: { fontSize: 24, fontWeight: 700 },
			headRow: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 },
			viewTitle: { fontSize: 18, fontWeight: 600 },
			chip: { padding: "5px 12px", borderRadius: 6, fontSize: 12, fontWeight: 500, color: C.text1, background: "transparent", border: "1px solid " + C.border, cursor: "pointer", fontFamily: FONT },
			chipActive: { background: C.accentSoft, color: C.accent, borderColor: "transparent" },
			card: { background: C.main, border: "1px solid " + C.border, borderRadius: 12, overflow: "hidden" },
			empty: { padding: 40, textAlign: "center", color: C.text2, background: C.hover, borderRadius: 12, fontSize: 13 },
			input: { width: "100%", padding: "8px 10px", border: "1px solid " + C.border, borderRadius: 6, background: C.input, fontSize: 13, color: C.text0, outline: "none", boxSizing: "border-box", fontFamily: FONT },
			select: { width: "100%", padding: "8px 10px", border: "1px solid " + C.border, borderRadius: 6, background: C.input, color: C.text0, fontSize: 13, boxSizing: "border-box", fontFamily: FONT },
			btnGhost: { display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 16px", borderRadius: 6, border: "1px solid " + C.border, color: C.text1, fontSize: 13, cursor: "pointer", background: C.main, fontFamily: FONT },
			btnPrimary: { display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 16px", borderRadius: 6, background: C.accent, color: C.onAccent, fontSize: 13, fontWeight: 500, cursor: "pointer", border: "none", fontFamily: FONT },
			modalOverlay: { position: "fixed", inset: 0, background: C.mask, display: "flex", alignItems: "flex-start", justifyContent: "center", zIndex: 10000, overflowY: "auto", padding: "24px 16px" },
			modal: { width: 440, maxWidth: "92vw", maxHeight: "86vh", overflowY: "auto", background: C.main, border: "1px solid " + C.border, borderRadius: 12, boxShadow: "0 8px 32px rgba(0,0,0,0.16)", padding: 20, boxSizing: "border-box" },
			modalHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 },
			modalTitle: { fontSize: 16, fontWeight: 600 },
			field: { marginBottom: 10 },
			fieldLabel: { display: "block", fontSize: 12, color: C.text2, marginBottom: 4 },
			footRow: { display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }
		};

		/** 通用弹窗（8080 modal 形状）。 */
		function Modal(props) {
			if (!props.open) return null;
			return h(
				"div",
				{ style: S.modalOverlay },
				h(
					"div",
					{ style: Object.assign({}, S.modal, props.style || {}) },
					h(
						"div",
						{ style: S.modalHeader },
						h("span", { style: S.modalTitle }, props.title),
						h(
							"button",
							{
								onClick: props.onClose,
								style: { width: 28, height: 28, borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "center", color: C.text2, background: "none", border: "none", cursor: "pointer" }
							},
							h(
								"svg",
								{ width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
								h("line", { x1: 18, y1: 6, x2: 6, y2: 18 }),
								h("line", { x1: 6, y1: 6, x2: 18, y2: 18 })
							)
						)
					),
					props.children
				)
			);
		}

		function Field(props) {
			return h(
				"div",
				{ style: S.field },
				h("label", { style: S.fieldLabel }, props.label),
				props.children
			);
		}

		function Chip(props) {
			return h("button", { style: Object.assign({}, S.chip, props.active && S.chipActive, props.style || {}), onClick: props.onClick }, props.children);
		}

		function Btn(props) {
			const base = props.primary ? S.btnPrimary : S.btnGhost;
			return h("button", Object.assign({}, props, { style: Object.assign({}, base, props.style || {}) }), props.children);
		}

		// ===== 截止日选择器：日历弹层（新增/编辑待办、工作台行内新增共用） =====
		const DUE_WEEK_HEAD = ["一", "二", "三", "四", "五", "六", "日"];
		const CAL_ICON = "M4 5h16v15H4V5zm12-3v5M8 2v5M4 11h16";
		function shiftYm(ym, n) {
			const p = String(ym || "").split("-").map(Number);
			const d = new Date(p[0] || new Date().getFullYear(), (p[1] || 1) - 1 + n, 1);
			return d.getFullYear() + "-" + pad2(d.getMonth() + 1);
		}
		/** 把 due 的简写（today/tomorrow/week）折算成具体日期；none 返回空串。 */
		function dueOfValue(due) {
			const s = String(due || "");
			const today = ymd(new Date());
			if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
			if (s === "today") return today;
			if (s === "tomorrow") return shiftYmd(today, 1);
			if (s === "week") return shiftYmd(weekStartOf(today), 4);
			return "";
		}
		/** 截止日的展示文案：简写给固定说法，具体日期给「11月20日 周五」并标注今天/明天/已逾期。 */
		function dueText(due) {
			const s = String(due || "");
			if (!s || s === "none") return "无期限";
			if (s === "today") return "今天截止";
			if (s === "tomorrow") return "明天截止";
			if (s === "week") return "本周截止";
			if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
			const d = parseYmd(s);
			const today = ymd(new Date());
			const base = (d.getMonth() + 1) + "月" + d.getDate() + "日 周" + "日一二三四五六".charAt(d.getDay());
			if (s === today) return base + " · 今天";
			if (s === shiftYmd(today, 1)) return base + " · 明天";
			if (s < today) return base + " · 已逾期";
			return base;
		}

		function FeishuBar(props) {
			const [status, setStatus] = useState(null);
			const [open, setOpen] = useState(false);
			const [appId, setAppId] = useState("");
			const [secret, setSecret] = useState("");
			const [enabled, setEnabled] = useState(true);
			const [whitelist, setWhitelist] = useState("");
			const [requireMention, setRequireMention] = useState(true);
			const [remindOn, setRemindOn] = useState(false);
			const [dailyAt, setDailyAt] = useState("08:30");
			const [todoAt, setTodoAt] = useState("09:00");
			const [lead, setLead] = useState(15);
			const [quietStart, setQuietStart] = useState("22:00");
			const [quietEnd, setQuietEnd] = useState("08:00");
			const [saving, setSaving] = useState(false);
			const [result, setResult] = useState("");
			const [askText, setAskText] = useState("今天有哪些会议和待办？");
			const [asking, setAsking] = useState(false);
			const [askResult, setAskResult] = useState("");

			const refresh = () =>
				api("/tidywork-api/feishu/status")
					.then((d) => setStatus(d || null))
					.catch(() => setStatus(null));

			const hydrate = (d) => {
				if (!d) return;
				const r = d.remind || {};
				setAppId(d.appId || "");
				setEnabled(d.enabled !== false);
				setRequireMention(Boolean(d.group && d.group.requireMention));
				setWhitelist((d.allowedOpenIds || d.whitelist || []).join(", "));
				setRemindOn(Boolean(r.enabled));
				setDailyAt(r.dailyAt || "08:30");
				setTodoAt(r.todoAt || "09:00");
				setLead(Number(r.meetingLeadMinutes) || 15);
				setQuietStart(r.quietStart || "22:00");
				setQuietEnd(r.quietEnd || "08:00");
			};

			useEffect(() => { refresh().then(hydrate); }, []);
			useEffect(() => {
				if (!open) return;
				refresh().then(hydrate);
			}, [open]);
			// 顶栏「⋯」菜单里的「飞书联动」通过事件把这里叫起来，弹窗仍挂在本组件里，不受菜单开关影响
			useEffect(() => {
				// 只在浏览器环境挂事件；测试桩/SSR 下 document 可能没有 addEventListener
				if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
				const onOpen = () => setOpen(true);
				document.addEventListener("tidywork:feishu-open", onOpen);
				return () => document.removeEventListener("tidywork:feishu-open", onOpen);
			}, []);

			const connected = !!(status && status.connected);
			const configured = !!(status && status.configured);
			const dotColor = connected ? C.success : configured ? C.warning : C.text2;

			const save = () => {
				if (saving) return;
				setSaving(true);
				setResult("");
				// M18：载荷按 4.8.55 契约字段（whitelist/dailyAt/todoAt/…）提交，后端再映射到桥配置。
				const body = {
					appId: appId.trim(),
					enabled,
					whitelist: whitelist.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
					dailyAt: remindOn ? dailyAt : null,
					todoAt: remindOn ? todoAt : null,
					meetingLeadMinutes: Number(lead) || 0,
					quietStart,
					quietEnd
				};
				if (secret.trim()) body.appSecret = secret.trim();
				api("/tidywork-api/feishu/config", { method: "POST", body: JSON.stringify(body), timeoutMs: 30000 })
					.then((d) => {
						setSecret("");
						hydrate(d);
						setStatus(d);
						const err = d && d.lastError;
						setResult(err ? "已保存，但连接失败：" + err : d && d.connected ? "已保存，长连接已建立" : "已保存，正在连接…");
						toast("飞书配置已保存");
					})
					.catch((e) => setResult(e && e.message ? e.message : String(e)))
					.then(() => { setSaving(false); refresh(); });
			};

			const clear = () => {
				if (saving) return;
				setSaving(true);
				api("/tidywork-api/feishu/config", { method: "POST", body: JSON.stringify({ clear: true }), timeoutMs: 30000 })
					.then((d) => { setAppId(""); setSecret(""); hydrate(d); setStatus(d); setResult("已清除飞书凭据"); })
					.catch((e) => setResult(e && e.message ? e.message : String(e)))
					.then(() => setSaving(false));
			};

			const test = () => {
				if (saving) return;
				setSaving(true);
				api("/tidywork-api/feishu/test", { method: "POST", body: "{}", timeoutMs: 30000 })
					.then(() => setResult("测试消息已发出，去飞书看看"))
					.catch((e) => setResult(e && e.message ? e.message : String(e)))
					.then(() => setSaving(false));
			};

			const localAsk = () => {
				if (asking) return;
				setAsking(true);
				setAskResult("正在 TidyWork 会话里跑，最长两分钟…");
				api("/tidywork-api/feishu/ask", { method: "POST", body: JSON.stringify({ text: askText }), timeoutMs: 150000 })
					.then((d) => setAskResult((d && d.reply) || "没有返回内容"))
					.catch((e) => setAskResult("失败：" + (e && e.message ? e.message : String(e))))
					.then(() => setAsking(false));
			};

			const line = (text, color) =>
				h("div", { style: { fontSize: 12, color: color || C.text2, lineHeight: 1.7, marginBottom: 6 } }, text);

			return h(
				"span",
				{ style: { display: "inline-flex", alignItems: "center" } },
				h(
					"button",
					{
						type: "button",
						onClick: () => setOpen(true),
						title: connected ? "飞书长连接已建立" : configured ? "已配置，连接未就绪" : "配置飞书联动",
						style: Object.assign({}, S.btnGhost, { display: props.hideTrigger ? "none" : "inline-flex", alignItems: "center", gap: 6, border: "1px solid " + C.border, borderRadius: 6, padding: "6px 10px" })
					},
					h("span", { style: { width: 7, height: 7, borderRadius: 99, background: dotColor } }),
					status && status.bot && status.bot.name ? status.bot.name : "飞书"
				),
				h(
					Modal,
					{ open: open, title: "飞书联动", onClose: () => { setOpen(false); setResult(""); setAskResult(""); } },
					line(
						connected
							? "长连接已建立" + (status && status.bot && status.bot.name ? "（" + status.bot.name + "）" : "") + "；私聊直接答，群里 @ 才答。"
							: configured
								? "已保存凭据，连接状态：" + ((status && status.state) || "未就绪") + (status && status.lastError ? "｜" + status.lastError : "")
								: "还没配置。去飞书开发者后台建一个企业自建应用，开启机器人能力与长连接事件订阅，把 App ID / Secret 填进来。"
					),
					h(
						Field,
						{ label: "App ID（cli_ 开头）" },
						h("input", {
							style: S.input,
							value: appId,
							placeholder: "cli_xxxxxxxxxxxxxxxx",
							onChange: (e) => setAppId(e.target.value),
							spellCheck: false,
							autoComplete: "off"
						})
					),
					h(
						Field,
						{ label: "App Secret（留空 = 不改）" },
						h("input", {
							style: S.input,
							type: "password",
							value: secret,
							placeholder: status && status.hasSecret ? "已保存，如需更换请重新填写" : "粘贴 App Secret",
							onChange: (e) => setSecret(e.target.value),
							autoComplete: "new-password",
							spellCheck: false
						})
					),
					h(
						"div",
						{ style: { display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 8 } },
						h("label", { style: { fontSize: 12.5, color: C.text1, display: "flex", gap: 6, alignItems: "center" } },
							h("input", { type: "checkbox", checked: enabled, onChange: (e) => setEnabled(e.target.checked) }),
							"启用机器人"
						),
						h("label", { style: { fontSize: 12.5, color: C.text1, display: "flex", gap: 6, alignItems: "center" } },
							h("input", { type: "checkbox", checked: requireMention, onChange: (e) => setRequireMention(e.target.checked) }),
							"群里必须 @ 才响应"
						)
					),
					h(
						Field,
						{ label: "允许的 open_id 白名单（逗号分隔，留空 = 不限制）" },
						h("input", {
							style: S.input,
							value: whitelist,
							placeholder: "ou_xxxxxxxxxxxxxxxx",
							onChange: (e) => setWhitelist(e.target.value),
							spellCheck: false,
							autoComplete: "off"
						})
					),
					h("div", { style: { fontSize: 12, fontWeight: 600, color: C.text1, margin: "10px 0 6px" } }, "提醒"),
					h(
						"div",
						{ style: { display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", marginBottom: 6 } },
						h("label", { style: { fontSize: 12.5, color: C.text1, display: "flex", gap: 6, alignItems: "center" } },
							h("input", { type: "checkbox", checked: remindOn, onChange: (e) => setRemindOn(e.target.checked) }),
							"开启提醒"
						),
						h("span", { style: { fontSize: 12, color: C.text2 } }, "早报"),
						h("input", { style: Object.assign({}, S.input, { width: 96, padding: "4px 6px" }), type: "time", value: dailyAt, onChange: (e) => setDailyAt(e.target.value) }),
						h("span", { style: { fontSize: 12, color: C.text2 } }, "待办"),
						h("input", { style: Object.assign({}, S.input, { width: 96, padding: "4px 6px" }), type: "time", value: todoAt, onChange: (e) => setTodoAt(e.target.value) })
					),
					h(
						"div",
						{ style: { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 6 } },
						h("span", { style: { fontSize: 12, color: C.text2 } }, "会前"),
						h("input", {
							style: Object.assign({}, S.input, { width: 64, padding: "4px 6px" }),
							type: "number",
							min: 0,
							max: 180,
							value: lead,
							onChange: (e) => setLead(e.target.value)
						}),
						h("span", { style: { fontSize: 12, color: C.text2 } }, "分钟｜免打扰"),
						h("input", { style: Object.assign({}, S.input, { width: 96, padding: "4px 6px" }), type: "time", value: quietStart, onChange: (e) => setQuietStart(e.target.value) }),
						h("span", { style: { fontSize: 12, color: C.text2 } }, "–"),
						h("input", { style: Object.assign({}, S.input, { width: 96, padding: "4px 6px" }), type: "time", value: quietEnd, onChange: (e) => setQuietEnd(e.target.value) })
					),
					status && status.targets && status.targets.length
						? line("已捕获 " + status.targets.length + " 个推送目标（发过消息的私聊/群会自动登记），提醒会发到这些会话。")
						: line("还没有推送目标：先在飞书里给机器人发一句话，之后提醒会发到那个会话。"),
					result
						? h(
								"div",
								{
									style: {
										fontSize: 12, lineHeight: 1.7, color: C.text1, background: C.page, border: "1px solid " + C.border,
										borderRadius: 6, padding: 8, margin: "4px 0 8px", whiteSpace: "pre-wrap", wordBreak: "break-word"
									}
								},
								result
							)
						: null,
					h(
						"div",
						{ style: Object.assign({}, S.footRow, { marginBottom: 10 }) },
						status && (status.configured || status.appId)
							? h("button", { type: "button", onClick: clear, disabled: saving, style: Object.assign({}, S.linkBtn, { marginRight: "auto" }) }, "清除飞书凭据")
							: null,
						h("button", { type: "button", onClick: test, disabled: saving || !connected, style: Object.assign({}, S.btnGhost, { opacity: connected ? 1 : 0.5 }) }, "发测试消息"),
						h("button", { type: "button", onClick: () => { setOpen(false); setResult(""); setAskResult(""); }, style: S.btnGhost }, "关闭"),
						h(
							"button",
							{ type: "button", onClick: save, disabled: saving, style: Object.assign({}, S.btnPrimary, { opacity: saving ? 0.6 : 1 }) },
							saving ? "保存中…" : "保存并连接"
						)
					),
					h("div", { style: { fontSize: 12, fontWeight: 600, color: C.text1, margin: "6px 0 6px" } }, "本地测试问答（不经过飞书）"),
					h(
						"div",
						{ style: { display: "flex", gap: 8, alignItems: "center" } },
						h("input", {
							style: Object.assign({}, S.input, { flex: 1 }),
							value: askText,
							onChange: (e) => setAskText(e.target.value),
							placeholder: "例如：明天下午三点跟产品过一版，帮我建个会议"
						}),
						h("button", { type: "button", onClick: localAsk, disabled: asking, style: Object.assign({}, S.btnGhost, { opacity: asking ? 0.6 : 1 }) }, asking ? "跑着…" : "问一句")
					),
					askResult
						? h(
								"div",
								{
									style: {
										fontSize: 12, lineHeight: 1.7, color: C.text1, background: C.page, border: "1px solid " + C.border,
										borderRadius: 6, padding: 8, marginTop: 6, maxHeight: 200, overflowY: "auto", whiteSpace: "pre-wrap", wordBreak: "break-word"
									}
								},
								askResult
							)
						: null
				)
			);
		}

		function DuePicker(props) {
			const val = String(props.value || "");
			const [open, setOpen] = useState(false);
			const [ym, setYm] = useState((dueOfValue(val) || ymd(new Date())).slice(0, 7));
			const boxRef = useRef(null);
			const [pos, setPos] = useState(null);
			const compact = !!props.compact;

			// 弹层打开时跟随当前值定位月份；点外部或按 Esc 关闭（不挡住弹窗里的保存按钮）
			useEffect(() => {
				if (!open) return;
				setYm((dueOfValue(val) || ymd(new Date())).slice(0, 7));
				const r = boxRef.current && boxRef.current.getBoundingClientRect();
				if (r) {
					const w = 262, h = 340;
					const top = (r.bottom + h + 8 <= window.innerHeight) ? r.bottom + 8 : Math.max(8, r.top - h - 8);
					setPos({ top: top, left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) });
				}
				const away = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
				const esc = (e) => { if (e.key === "Escape") setOpen(false); };
				document.addEventListener("mousedown", away);
				document.addEventListener("keydown", esc);
				return () => {
					document.removeEventListener("mousedown", away);
					document.removeEventListener("keydown", esc);
				};
			}, [open, val]);

			const pick = (due) => {
				if (props.onChange) props.onChange(due);
				setOpen(false);
			};

			const shown = dueOfValue(val);
			const today = ymd(new Date());
			const first = parseYmd(ym + "-01");
			const lead = (first.getDay() + 6) % 7;
			const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
			const cells = [];
			for (let i = 0; i < lead; i++) cells.push("");
			for (let d = 1; d <= days; d++) cells.push(ym + "-" + pad2(d));
			while (cells.length % 7 !== 0) cells.push("");

			const navBtn = { width: 24, height: 24, borderRadius: 6, border: "none", background: "transparent", color: C.text1, fontSize: 15, cursor: "pointer", fontFamily: FONT, lineHeight: "1" };
			const pop = {
				position: "fixed",
				top: pos ? pos.top : 0,
				left: pos ? pos.left : 0,
				width: 262,
				background: C.main,
				border: "1px solid " + C.border,
				borderRadius: 10,
				boxShadow: "0 10px 30px rgba(0,0,0,0.16)",
				padding: 10,
				boxSizing: "border-box",
				zIndex: 60
			};

			return h(
				"div",
				{ ref: boxRef, style: { position: "relative", width: compact ? "auto" : "100%", flexShrink: compact ? 0 : 1 } },
				h(
					"button",
					{
						type: "button",
						onClick: () => setOpen((o) => !o),
						style: compact
							? { display: "inline-flex", alignItems: "center", gap: 4, padding: "3px 8px", borderRadius: 6, border: "1px solid " + C.border, background: C.main, color: C.text1, fontSize: 11.5, cursor: "pointer", fontFamily: FONT, flexShrink: 0, whiteSpace: "nowrap" }
							: Object.assign({}, S.select, { display: "flex", alignItems: "center", gap: 8, textAlign: "left", cursor: "pointer" }),
						title: "选择截止日期"
					},
					h(
						"svg",
						{ width: compact ? 12 : 15, height: compact ? 12 : 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", style: { flexShrink: 0, color: C.accent } },
						h("path", { d: CAL_ICON })
					),
					h("span", { style: { flex: compact ? "0 0 auto" : 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, dueText(val)),
					compact
						? null
						: h(
								"svg",
								{ width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", style: { flexShrink: 0, color: C.text2 } },
								h("path", { d: "M6 9l6 6 6-6" })
							)
				),
				open
					? h(
							"div",
							{ style: pop },
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 } },
								h("button", { type: "button", style: navBtn, onClick: () => setYm(shiftYm(ym, -1)) }, "‹"),
								h("span", { style: { fontSize: 13, fontWeight: 600 } }, (parseYmd(ym + "-01").getMonth() + 1) + " 月 " + parseYmd(ym + "-01").getFullYear()),
								h("button", { type: "button", style: navBtn, onClick: () => setYm(shiftYm(ym, 1)) }, "›")
							),
							h(
								"div",
								{ style: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2, marginBottom: 4 } },
								DUE_WEEK_HEAD.map((w) => h("div", { key: w, style: { textAlign: "center", fontSize: 10.5, color: C.text2, padding: "2px 0" } }, w))
							),
							h(
								"div",
								{ style: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 2 } },
								cells.map((c, i) => {
									if (!c) return h("div", { key: "blank" + i });
									const isSel = shown === c;
									const isToday = c === today;
									return h(
										"button",
										{
											key: c,
											type: "button",
											onClick: () => pick(c),
											style: {
												height: 30,
												borderRadius: 6,
												border: "1px solid " + (isToday && !isSel ? C.accent : "transparent"),
												background: isSel ? C.accent : isToday ? C.accentSoft : "transparent",
												color: isSel ? C.onAccent : c < today ? C.text2 : C.text0,
												fontSize: 12.5,
												fontWeight: isSel || isToday ? 600 : 400,
												cursor: "pointer",
												fontFamily: FONT,
												padding: 0
											}
										},
										String(Number(c.slice(8)))
									);
								})
							),
							h(
								"div",
								{ style: { display: "flex", gap: 6, marginTop: 8, paddingTop: 8, borderTop: "1px solid " + C.border } },
								[
									["today", "今天"],
									["tomorrow", "明天"],
									["week", "本周"],
									["none", "无期限"]
								].map(([k, label]) =>
									h(
										"button",
										{
											key: k,
											type: "button",
											onClick: () => pick(k),
											style: { flex: 1, padding: "4px 0", borderRadius: 5, border: "1px solid " + (val === k ? "transparent" : C.border), background: val === k ? C.accentSoft : "transparent", color: val === k ? C.accent : C.text1, fontSize: 11.5, cursor: "pointer", fontFamily: FONT }
										},
										label
									)
								)
							)
						)
					: null
			);
		}

		// ===== 待办（智能视图/分类/统计/优先级勾选/新增弹窗） =====
		const TODO_ICONS = {
			list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
			clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-14v4l3 2",
			calendar: "M3 4h18v18H3V4zm13-2v4M8 2v4M3 10h18",
			check: "M20 6L9 17l-5-5",
			plus: "M12 5v14M5 12h14",
			alert: "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4m0 4h.01"
		};
		function TodosPage() {
			const [view, setView] = useState("all");
			const [category, setCategory] = useState("");
			const [allItems, setAllItems] = useState([]);
			const [showAll, setShowAll] = useState(false);
			const [page, setPage] = useState(1);
			const [modal, setModal] = useState(false);
			const [editId, setEditId] = useState(null);
			const [form, setForm] = useState({ title: "", kind: "todo", priority: "normal", category: "工作", due: "today", feedback_to: "", deadline_text: "", deadline_time: "", deadline_limiter: "", raw: "" });
			const [hoverId, setHoverId] = useState(null);
			const [confirmDel, setConfirmDel] = useState(null);
			const [q, setQ] = useState("");
			const [sortBy, setSortBy] = useState("due");
			const [fbModal, setFbModal] = useState(null);
			const [fbForm, setFbForm] = useState({ title: "", feedback_to: "", due: "today", deadline_text: "" });
			// M03：本轮待办看板差异是否启用（off = 4.8.23 发布前基线，on = M01+M02+M03 已登记差异）
			const diffOn = uiDiffOn();
			// M03-D2：加载失败提示（保留旧数据 + 横幅重试）
			const [err, setErr] = useState(null);
			// M03-D3：自有「新建分类」弹窗
			const [catOpen, setCatOpen] = useState(false);
			const [catDraft, setCatDraft] = useState("");

			const load = useCallback(() => {
				// 一次拉全部（未完成 + 已完成），视图/筛选/统计/分页全部在前端完成，切换即时。
				Promise.all([
					api("/tidywork-api/todos?view=all"),
					api("/tidywork-api/todos?view=done")
				])
					.then(([pending, done]) => {
						setAllItems(mergeTodosById((pending || []).concat(done || [])));
						if (diffOn) setErr(null);
					})
					.catch((e) => {
						// M03-D2：flag on 保留旧数据并提示；flag off 保持当前静默失败
						if (diffOn) setErr((e && e.message) || "加载待办失败");
					});
			}, [diffOn]);
			// 本地引擎识别：把自然语言原话转成字段预填（调 /tidywork-api/parse，不调大模型）。
			const recognize = useCallback((rawText) => {
				const text = String(rawText || "").trim();
				if (!text) {
					toast("请先输入要识别的内容");
					return;
				}
				api("/tidywork-api/parse", { method: "POST", body: JSON.stringify({ text: text }) })
					.then((r) => {
						const p = r || {};
						const patch = { raw: text };
						if (p.title) patch.title = p.title;
						if (p.kind) patch.kind = p.kind;
						if (p.priority) patch.priority = p.priority;
						if (p.category) patch.category = p.category;
						if (p.due) patch.due = p.due;
						if (p.feedback_to && p.feedback_to.length) patch.feedback_to = p.feedback_to.join("、");
						if (p.deadline_text) patch.deadline_text = p.deadline_text;
						if (p.deadline_time) patch.deadline_time = p.deadline_time;
						if (p.deadline_limiter) patch.deadline_limiter = p.deadline_limiter;
						setForm((f) => Object.assign({}, f, patch));
						toast("已识别，请核对字段");
					})
					.catch((e) => toast("识别失败：" + (e && e.message ? e.message : e)));
			}, []);

			useEffect(() => {
				load();
				// 实时刷新：轮询（每 2.5 秒），让 AI/邮箱扫描写进的数据及时出现在看板。
				const timer = setInterval(() => load(), 2500);
				// 导航联动：优先消费 Flash 结构化字段；仅兼容没有 fields 的旧草稿时回退本地识别。
				const off = twNav.subscribe("todo", (d) => {
					if (!d) return;
					const fields = d.fields && typeof d.fields === "object" ? d.fields : null;
					setEditId(null);
					// 导航优先：先打开空白表单，再尝试预填；异常字段不能阻断看板和表单。
					setModal(true);
					try {
						setForm(Object.assign({ title: "", kind: "todo", priority: "normal", category: "工作", due: "today", feedback_to: "", deadline_text: "", deadline_time: "", deadline_limiter: "" }, fields || {}, { raw: "" }));
					} catch (e) {
						setForm({ title: "", kind: "todo", priority: "normal", category: "工作", due: "today", feedback_to: "", deadline_text: "", deadline_time: "", deadline_limiter: "", raw: "" });
					}
				});
				return () => {
					clearInterval(timer);
					off();
				};
			}, [load, recognize]);

			const titles = { all: "全部待办", today: "今天", week: "本周", overdue: "逾期", done: "已完成", category: category || "分类" };
			const setViewTo = (v, cat) => {
				setView(v);
				setCategory(cat || "");
				if (v !== "category") setPage(1);
			};
			const toggle = (id, done) => {
				api("/tidywork-api/todos/" + id, { method: "PATCH", body: JSON.stringify({ done: !!done }) })
				.then(() => {
					// M03-D5：flag on 完成提示带「撤销」；flag off 普通刷新
					if (diffOn) toast(done ? "已完成" : "已恢复未完成", done ? { action: "撤销", onAction: () => toggle(id, false) } : null);
					load();
				})
				.catch((e) => toast(e.message));
			};
			const reschedule = (id, due) => {
				api("/tidywork-api/todos/" + id, { method: "PATCH", body: JSON.stringify({ due: due || "none" }) })
					.then(() => load())
					.catch((e) => toast(e.message));
			};
			const remove = (id) => {
				if (confirmDel !== id) {
					setConfirmDel(id);
					setTimeout(() => setConfirmDel((cur) => (cur === id ? null : cur)), 3000);
					return;
				}
				setConfirmDel(null);
				// M07-D1：flag on 软删除进回收站并带撤销；flag off 保持原物理删除。
				const recycle = diffOn;
				api("/tidywork-api/todos/" + id + (recycle ? "?recycle=1" : ""), { method: "DELETE" })
					.then((data) => {
						if (recycle) {
							const trashId = data && data.trashId;
							toast("待办已移入回收站", trashId ? { action: "撤销", onAction: () => restoreTrashEntry(trashId, load) } : null);
						} else {
							toast("待办已删除");
						}
						load();
					})
					.catch((e) => toast(e.message));
			};
			const openAdd = () => {
				// v3.29：+新增 直接打开表单（不再跳会话）；AI 导航工具也走同一表单。
				setEditId(null);
				setForm({ title: "", kind: "todo", priority: "normal", category: "工作", due: "today", feedback_to: "", deadline_text: "", deadline_time: "", deadline_limiter: "", raw: "" });
				setModal(true);
			};
			const openEdit = (it) => {
				setEditId(it.id);
				setForm({
					title: it.title,
					kind: it.kind === "feedback" ? "feedback" : "todo",
					priority: normPrio(it.priority),
					category: it.category || "工作",
					due: it.due === "none" ? "none" : it.due || "today",
					feedback_to: (it.feedback_to || []).join("、"),
					deadline_text: it.deadline_text || "",
					deadline_time: it.deadline_time || "",
					deadline_limiter: it.deadline_limiter || "",
					raw: ""
				});
				setModal(true);
			};
			const newCategory = () => {
				// M03-D3：flag on 走自有弹窗；flag off 保留原生 prompt
				if (diffOn) { setCatDraft(""); setCatOpen(true); return; }
				const name = prompt("请输入新分类名称：");
				if (!name || !name.trim()) return;
				setForm((f) => Object.assign({}, f, { category: name.trim() }));
				setModal(true);
			};
			const commitCategory = () => {
				const name = catDraft.trim().slice(0, 12);
				if (!name) return;
				setCatOpen(false);
				setForm((f) => Object.assign({}, f, { category: name }));
				setEditId(null);
				setModal(true);
			};
			const save = () => {
				if (!form.title.trim()) {
					toast("请输入待办内容");
					return;
				}
				const payload = {
					title: form.title.trim(),
					kind: form.kind === "feedback" ? "feedback" : "todo",
					priority: form.priority,
					category: form.category.trim() || "工作",
					due: form.due === "none" ? "none" : form.due
				};
				if (payload.kind === "feedback") {
					payload.feedback_to = form.feedback_to || "";
					payload.deadline_text = form.deadline_text || "";
					payload.deadline_time = form.deadline_time || "";
					payload.deadline_limiter = form.deadline_limiter || "";
				}
				const req = editId
					? api("/tidywork-api/todos/" + editId, { method: "PATCH", body: JSON.stringify(payload) })
					: api("/tidywork-api/todos", { method: "POST", body: JSON.stringify(payload) });
				req.then(() => {
					setModal(false);
					setEditId(null);
					setForm({ title: "", kind: "todo", priority: "normal", category: "工作", due: "today", feedback_to: "", deadline_text: "", deadline_time: "", deadline_limiter: "", raw: "" });
					toast(editId ? "待办已更新" : "待办已创建");
					load();
				}).catch((e) => toast(e.message));
			};
			// 待反馈查询表单：只编辑 feedback 相关字段，事项描述/截止与待办行保持一致。
			const openFb = (it) => {
				setFbModal(it.id);
				setFbForm({
					title: it.title,
					feedback_to: (it.feedback_to || []).join("、"),
					due: it.due === "none" ? "none" : it.due || "today",
					deadline_text: it.deadline_text || ""
				});
			};
			const saveFb = () => {
				if (!fbForm.title.trim()) {
					toast("请输入事项描述");
					return;
				}
				const payload = {
					title: fbForm.title.trim(),
					due: fbForm.due === "none" ? "none" : fbForm.due,
					feedback_to: fbForm.feedback_to || "",
					deadline_text: fbForm.deadline_text || ""
				};
				api("/tidywork-api/todos/" + fbModal, { method: "PATCH", body: JSON.stringify(payload) })
					.then(() => {
						setFbModal(null);
						toast("待反馈事项已更新");
						load();
					})
					.catch((e) => toast(e.message));
			};
			// —— 截止日期解析：把 due 简写/具体日期统一成 Date（无截止返回 null） ——
			const dueDate = (t) => {
				const d = String(t.due || "");
				const now = new Date();
				if (d === "today") return now;
				if (d === "tomorrow") { const x = new Date(now); x.setDate(x.getDate() + 1); return x; }
				if (d === "week") { const x = new Date(now); x.setDate(x.getDate() + 5); return x; }
				if (!d || d === "none") return null;
				const p = d.split("-");
				if (p.length !== 3) return null;
				const dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
				return isNaN(dt.getTime()) ? null : dt;
			};
			const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
			const inToday = (t) => { const dt = dueDate(t); return !!dt && day0(dt).getTime() === day0(new Date()).getTime(); };
			const inWeek = (t) => {
				const dt = dueDate(t);
				if (!dt) return false;
				const a = day0(dt), b = day0(new Date());
				const ws = new Date(b); ws.setDate(b.getDate() - ((b.getDay() + 6) % 7));
				const we = new Date(ws); we.setDate(ws.getDate() + 6);
				return a >= ws && a <= we;
			};
			const isOverdue = (t) => {
				const dt = dueDate(t);
				return !!dt && day0(dt).getTime() < day0(new Date()).getTime();
			};
			// —— 排序：统一规则是先未完成、后已完成，再按选定维度 ——
			const PRIO_W = { urgent: 0, normal: 1 };
			const dueDays = (t) => {
				const dt = dueDate(t);
				if (!dt) return 9999;
				return Math.round((day0(dt) - day0(new Date())) / 86400000);
			};
			const prioW = (t) => (PRIO_W[normPrio(t.priority)] != null ? PRIO_W[normPrio(t.priority)] : 1);
			const doneW = (t) => (t.done ? 1 : 0);
			const byTitle = (a, b) => String(a.title || "").localeCompare(String(b.title || ""), "zh");
			const CMP = {
				smart: (a, b) => doneW(a) - doneW(b) || prioW(a) - prioW(b) || dueDays(a) - dueDays(b),
				due: (a, b) => doneW(a) - doneW(b) || prioW(a) - prioW(b) || dueDays(a) - dueDays(b),
				prio: (a, b) => doneW(a) - doneW(b) || prioW(a) - prioW(b) || dueDays(a) - dueDays(b),
				title: (a, b) => doneW(a) - doneW(b) || prioW(a) - prioW(b) || byTitle(a, b),
				created: (a, b) => doneW(a) - doneW(b) || prioW(a) - prioW(b)
			};
			// —— 视图范围：今天仅含今天到期；逾期保留在全部待办和独立逾期视图 ——
			// —— 显示全部开关（已完成/逾期视图本身已定，不受开关影响） ——
			let baseItems = allItems;
			if (view === "today") baseItems = baseItems.filter((t) => inToday(t));
			else if (view === "week") baseItems = baseItems.filter((t) => isOverdue(t) || inWeek(t));
			else if (view === "overdue") baseItems = baseItems.filter((t) => !t.done && isOverdue(t));
			else if (view === "done") baseItems = baseItems.filter((t) => t.done);
			else if (view === "category") baseItems = baseItems.filter((t) => t.category === category);
			if (view !== "done" && view !== "overdue" && !showAll) baseItems = baseItems.filter((t) => !t.done);
			// —— 搜索：标题 / 分类 / 截止文案，大小写不敏感 ——
			const kw = q.trim().toLowerCase();
			const matched = kw
				? baseItems.filter((t) => (String(t.title || "") + " " + String(t.category || "") + " " + String(DUE_LABEL[t.due] || t.due || "")).toLowerCase().indexOf(kw) !== -1)
				: baseItems;
			const sortedItems = matched.slice().sort(CMP[sortBy] || CMP.smart);
			// —— 分页 ——
			const PAGE_SIZE = 10;
			const totalPages = Math.max(1, Math.ceil(sortedItems.length / PAGE_SIZE));
			const curPage = Math.min(page, totalPages);
			const pagedItems = sortedItems.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);
			// M03-D4：flag on 去掉分页，一次性渲染全部排序结果；flag off 仍走 pagedItems
			const listItems = diffOn ? sortedItems : pagedItems;
			// M03-D1：三卡统计——本周已完成、全量完成率
			const weekDoneN = allItems.filter((t) => t.done && inWeek(t)).length;
			const overallDone = allItems.filter((t) => t.done).length;
			const overallRate = allItems.length ? Math.round((overallDone / allItems.length) * 100) : 0;
			// —— 分类栏：固定三分类 + 数据中出现过的其他分类（计数仅未完成） ——
			const catCounts = {};
			allItems.forEach((t) => {
				if (t.category && !t.done) catCounts[t.category] = (catCounts[t.category] || 0) + 1;
			});
			const extraCats = [];
			allItems.forEach((t) => {
				if (t.category && ["工作", "个人", "学习"].indexOf(t.category) === -1 && extraCats.indexOf(t.category) === -1) extraCats.push(t.category);
			});
			const catList = ["工作", "个人", "学习"].concat(extraCats);

			const catDot = (name) => ({ 工作: C.accent, 个人: C.success, 学习: C.warning }[name] || C.text2);
			// —— 顶部统计：随左侧视图切换，显示当前视图的 已完成/未完成/完成率 ——
			const statFor = (scopeItems) => {
				const done = scopeItems.filter((t) => t.done).length;
				const pending = scopeItems.filter((t) => !t.done).length;
				const total = done + pending;
				const rate = total ? Math.round((done / total) * 100) : 0;
				return { done, pending, total, rate };
			};
			const statScope = (() => {
				let s = allItems;
				if (view === "today") s = s.filter((t) => inToday(t));
				else if (view === "week") s = s.filter((t) => isOverdue(t) || inWeek(t));
				else if (view === "overdue") s = s.filter((t) => !t.done && isOverdue(t));
				else if (view === "done") s = s.filter((t) => t.done);
				else if (view === "category") s = s.filter((t) => t.category === category);
				return s;
			})();
			const curStat = statFor(statScope);
			const cntAll = allItems.filter((t) => !t.done).length;
			const cntToday = allItems.filter((t) => !t.done && inToday(t)).length;
			const cntWeek = allItems.filter((t) => !t.done && (isOverdue(t) || inWeek(t))).length;
			const cntOverdue = allItems.filter((t) => !t.done && isOverdue(t)).length;
			const cntDone = allItems.filter((t) => t.done).length;

			return h(
				"div",
				{ className: "tw-frame-page", style: S.page },
				h(
					"div",
					{ style: S.sideBar },
					h("div", { style: S.sectionLabel }, "智能视图"),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, view === "all" && S.menuItemActive), onClick: () => setViewTo("all") },
						h("svg", { style: Object.assign({}, S.menuIcon, view === "all" && S.menuIconActive), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.list })),
						h("span", null, "全部待办"),
						h("span", { style: S.count }, cntAll)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, view === "today" && S.menuItemActive), onClick: () => setViewTo("today") },
						h("svg", { style: Object.assign({}, S.menuIcon, view === "today" && S.menuIconActive), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.clock })),
						h("span", null, "今天"),
						h("span", { style: S.countToday }, cntToday)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, view === "week" && S.menuItemActive), onClick: () => setViewTo("week") },
						h("svg", { style: Object.assign({}, S.menuIcon, view === "week" && S.menuIconActive), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.calendar })),
						h("span", null, "本周"),
						h("span", { style: S.count }, cntWeek)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, view === "overdue" && S.menuItemActive), onClick: () => setViewTo("overdue") },
						h("svg", { style: Object.assign({}, S.menuIcon, view === "overdue" && S.menuIconActive), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.alert })),
						h("span", null, "逾期"),
						h("span", { style: S.count }, cntOverdue)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, view === "done" && S.menuItemActive), onClick: () => setViewTo("done") },
						h("svg", { style: Object.assign({}, S.menuIcon, view === "done" && S.menuIconActive), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.check })),
						h("span", null, "已完成"),
						h("span", { style: S.count }, cntDone)
					),
					h("div", { style: Object.assign({}, S.sectionLabel, { paddingTop: 16 }) }, "分类"),
					catList.map((cat) =>
						h(
							"button",
							{ key: cat, style: Object.assign({}, S.menuItem, view === "category" && category === cat && S.menuItemActive), onClick: () => setViewTo("category", cat) },
							h("span", { style: { width: 8, height: 8, borderRadius: 2, background: catDot(cat), flexShrink: 0 } }),
							h("span", null, cat),
							h("span", { style: S.count }, catCounts[cat] || 0)
						)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, { color: C.text1 }), onClick: newCategory },
						h("svg", { style: Object.assign({}, S.menuIcon, { width: 16, height: 16 }), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.plus })),
						h("span", null, "新建分类")
					)
				),
				h(
					"div",
					{ style: S.right },
					diffOn
						? h(
							"div",
							{ style: Object.assign({}, S.statGrid, { gridTemplateColumns: "repeat(3, 1fr)" }) },
							h(
								"div",
								{ style: S.statCard },
								h("div", { style: S.statLabel }, "今日待办"),
								h("div", { style: Object.assign({}, S.statValue, { color: C.danger }) }, cntToday)
							),
							h(
								"div",
								{ style: S.statCard },
								h("div", { style: S.statLabel }, "本周已完成"),
								h("div", { style: Object.assign({}, S.statValue, { color: C.success }) }, weekDoneN)
							),
							h(
								"div",
								{ style: S.statCard },
								h("div", { style: S.statLabel }, "完成率"),
								h("div", { style: Object.assign({}, S.statValue, { color: C.accent }) }, overallRate + "%"),
								h(
									"div",
									{ style: { height: 4, borderRadius: 2, background: C.hover, marginTop: 8, overflow: "hidden" } },
									h("div", { style: { height: "100%", width: overallRate + "%", background: C.accent, borderRadius: 2, transition: "width .3s" } })
								)
							)
						)
						: h(
							"div",
							{ style: S.statGrid },
							h(
								"div",
								{ style: S.statCard },
								h("div", { style: S.statLabel }, titles[view] || "全部待办"),
								h(
									"div",
									{ style: { display: "flex", alignItems: "baseline", gap: 8 } },
									h("div", { style: Object.assign({}, S.statValue, { color: C.accent }) }, curStat.rate + "%"),
									h("div", { style: { fontSize: 12, color: C.text2 } }, "已完成 " + curStat.done + " · 未完成 " + curStat.pending)
								),
								h(
									"div",
									{ style: { height: 4, borderRadius: 2, background: C.hover, marginTop: 10, overflow: "hidden" } },
									h("div", { style: { height: "100%", width: curStat.rate + "%", background: C.accent, borderRadius: 2, transition: "width .3s" } })
								)
							)
						),
					h(
						"div",
						{ style: S.headRow },
						h(
							"div",
							{ style: { display: "flex", alignItems: "baseline", gap: 10, minWidth: 0 } },
							h("span", { style: S.viewTitle }, titles[view] || "待办"),
							kw ? h("span", { style: { fontSize: 12, color: C.text2 } }, "匹配 " + sortedItems.length + " 条") : null
						),
						h(
							"div",
							{ style: { display: "flex", alignItems: "center", gap: 8 } },
							view !== "done" && view !== "overdue"
								? h(Chip, { active: showAll, onClick: () => { setShowAll(!showAll); setPage(1); } }, showAll ? "显示全部待办 ✓" : "显示全部待办")
								: null,
							h(Chip, { active: true, onClick: openAdd }, "+ 新增")
						)
					),
					err
						? h(
							"div",
							{ role: "alert", style: { marginBottom: 12, padding: "8px 12px", borderRadius: 8, background: tint(C.danger, 10), border: "1px solid " + tint(C.danger, 26), color: C.danger, fontSize: 12, display: "flex", alignItems: "center", gap: 8 } },
							h("span", { style: { flex: 1, minWidth: 0 } }, "接口异常：" + err + "（下方为上次加载的数据）"),
							h("button", { type: "button", onClick: load, style: { border: "1px solid " + tint(C.danger, 32), background: C.main, color: C.danger, fontSize: 12, fontWeight: 600, padding: "5px 12px", borderRadius: 6, cursor: "pointer", fontFamily: FONT } }, "重试")
						)
						: null,
					h(
						"div",
						{ style: { display: "flex", gap: 8, alignItems: "center", marginBottom: 12 } },
						h("input", {
							style: Object.assign({}, S.input, { flex: 1, padding: "8px 12px", fontSize: 13 }),
							placeholder: "搜索待办（标题 / 分类 / 截止）",
							value: q,
							onChange: (e) => setQ(e.target.value)
						}),
						h(
							"select",
							{ style: Object.assign({}, S.input, { width: 120, padding: "8px 10px", fontSize: 13, cursor: "pointer" }), value: sortBy, onChange: (e) => setSortBy(e.target.value) },
							h("option", { value: "smart" }, "智能排序"),
							h("option", { value: "due" }, "按截止日"),
							h("option", { value: "prio" }, "按优先级"),
							h("option", { value: "title" }, "按标题"),
							h("option", { value: "created" }, "按创建顺序")
						),
						kw ? h(Chip, { onClick: () => setQ("") }, "清除") : null
					),
					h(
						"div",
						{ style: S.card },
						sortedItems.length === 0
							? kw
								? h(
										"div",
										{ style: { padding: "48px 24px", textAlign: "center", color: C.text2 } },
										h("div", { style: { fontSize: 14, fontWeight: 500, color: C.text1, marginBottom: 4 } }, "没有匹配的待办"),
										h("div", { style: { fontSize: 12, marginBottom: 16 } }, "关键词「" + q.trim() + "」在这个视图里没有命中"),
										h(Chip, { onClick: () => setQ("") }, "清除搜索")
									)
								: h(
									"div",
									{ style: { padding: "48px 24px", textAlign: "center", color: C.text2 } },
									h(
										"svg",
										{ width: 44, height: 44, viewBox: "0 0 24 24", fill: "none", stroke: C.border, strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", style: { marginBottom: 12 } },
										h("path", { d: TODO_ICONS.list })
									),
									h("div", { style: { fontSize: 14, fontWeight: 500, color: C.text1, marginBottom: 4 } }, "暂无待办"),
									h("div", { style: { fontSize: 12, marginBottom: 16 } }, "点击下方按钮创建第一条待办"),
									h(Chip, { active: true, onClick: openAdd }, "+ 新增")
								)
							: listItems.map((it, idx) =>
									h(
										"div",
										{
											key: it.id,
											onMouseEnter: () => setHoverId(it.id),
											onMouseLeave: () => setHoverId(null),
											style: { padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, borderBottom: idx < listItems.length - 1 ? "1px solid " + C.borderLight : "none", background: hoverId === it.id ? C.hover : originBg(it.origin), transition: "background .15s" }
										},
										it.done
											? h(
													"div",
													{ title: "取消完成", style: { width: 20, height: 20, background: C.success, borderRadius: 6, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }, onClick: () => toggle(it.id, false) },
													h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: C.onAccent, strokeWidth: 3, strokeLinecap: "round", strokeLinejoin: "round" }, h("polyline", { points: "20 6 9 17 4 12" }))
												)
											: h("div", { title: "标记完成", style: { width: 20, height: 20, border: "2px solid " + (PRIORITY[normPrio(it.priority)] || PRIORITY.normal).color, borderRadius: 6, flexShrink: 0, cursor: "pointer" }, onClick: () => toggle(it.id, true) }),
										h(
											"div",
											{ style: { flex: 1 } },
											h("div", { style: { fontSize: 14, fontWeight: 500, textDecoration: it.done ? "line-through" : "none", color: it.done ? C.text2 : "inherit" } }, it.title),
											h(
												"div",
												{ style: { fontSize: 12, color: C.text2, marginTop: 4, display: "flex", gap: 8, alignItems: "center" } },
												h("span", { style: { padding: "1px 6px", background: tint(C.danger, 12), color: (PRIORITY[normPrio(it.priority)] || PRIORITY.normal).color, borderRadius: 4, fontSize: 11 } }, (PRIORITY[normPrio(it.priority)] || PRIORITY.normal).label),
												h("span", { style: { padding: "1px 6px", background: C.accentSoft, color: C.accent, borderRadius: 4, fontSize: 11 } }, esc(it.category || "")),
												!it.done && isOverdue(it)
													? h("span", { style: { color: C.danger, fontWeight: 500, padding: "1px 6px", background: tint(C.danger, 12), borderRadius: 4 } }, "已逾期 " + (-dueDays(it)) + " 天")
													: h("span", null, esc(DUE_LABEL[it.due] || it.due || "")),
												!it.done && isOverdue(it)
													? h(DuePicker, { compact: true, value: it.due, onChange: (due) => reschedule(it.id, due) })
													: null,
												h("span", { style: { color: C.text2, cursor: "pointer", fontSize: 11 }, onClick: () => openEdit(it) }, "编辑"),
												h("span", { style: { color: confirmDel === it.id ? C.danger : C.text2, cursor: "pointer", fontSize: 11, fontWeight: confirmDel === it.id ? 600 : 400 }, onClick: () => remove(it.id) }, confirmDel === it.id ? "确认删除？" : "删除")
											)
										),
										it.kind === "feedback"
											? h(
												"div",
												{ style: { display: "flex", alignItems: "center", gap: 6, flexShrink: 0 } },
												h("span", { style: { padding: "2px 8px", background: tint(C.warning, 14), color: C.warning, borderRadius: 4, fontSize: 11, fontWeight: 600 } }, "待反馈"),
												h("span", { style: { padding: "2px 8px", border: "1px solid " + C.accent, color: C.accent, borderRadius: 4, fontSize: 11, cursor: "pointer" }, onClick: () => openFb(it) }, "查询")
											)
											: null
									)
								)
					),
					!diffOn && totalPages > 1
						? h(
								"div",
								{ style: { display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 12 } },
								h(Chip, { onClick: () => setPage(Math.max(1, curPage - 1)) }, "上一页"),
								h("span", { style: { fontSize: 12, color: C.text2 } }, curPage + " / " + totalPages),
								h(Chip, { onClick: () => setPage(Math.min(totalPages, curPage + 1)) }, "下一页")
							)
						: null,
				),
				h(
					Modal,
					{ open: modal, title: editId ? "编辑待办" : "新增待办", onClose: () => { setModal(false); setEditId(null); } },
					h(
						Field,
						{ label: "智能识别（可选）" },
						h(
							"div",
							{ style: { display: "flex", gap: 8 } },
							h("input", { style: Object.assign({}, S.input, { flex: 1 }), maxLength: 300, placeholder: "粘贴一句话，如「周五前把周报反馈给综合处李四」", value: form.raw, onChange: (e) => setForm((f) => Object.assign({}, f, { raw: e.target.value })) }),
							h(Btn, { onClick: () => recognize(form.raw) }, "识别")
						)
					),
					h(
						Field,
						{ label: "类型" },
						h(
							"select",
							{ style: S.select, value: form.kind, onChange: (e) => setForm((f) => Object.assign({}, f, { kind: e.target.value })) },
							h("option", { value: "todo" }, "一般待办"),
							h("option", { value: "feedback" }, "待反馈事项")
						)
					),
					h(
						Field,
						{ label: "待办内容（必填）" },
						h("input", { style: S.input, maxLength: 60, placeholder: "例如 写周报", value: form.title, onChange: (e) => setForm((f) => Object.assign({}, f, { title: e.target.value })) })
					),
					h(
						Field,
						{ label: "优先级" },
						h(
							"select",
							{ style: S.select, value: form.priority, onChange: (e) => setForm((f) => Object.assign({}, f, { priority: e.target.value })) },
							h("option", { value: "urgent" }, "紧急"),
							h("option", { value: "normal" }, "一般")
						)
					),
					h(
						Field,
						{ label: "分类" },
						h("input", { style: S.input, maxLength: 20, placeholder: "工作 / 个人 / 学习，可输入新分类", value: form.category, onChange: (e) => setForm((f) => Object.assign({}, f, { category: e.target.value })) })
					),
					h(
						Field,
						{ label: "截止" },
						// v3.22：截止从固定四个选项改成日历选择，可直接点具体日期（简写最近仍在弹层底部保留）
						h(DuePicker, { value: form.due, onChange: (due) => setForm((f) => Object.assign({}, f, { due: due })) })
					),
					form.kind === "feedback"
						? h(
								Field,
								{ label: "反馈对象（选填）" },
								h("input", { style: S.input, maxLength: 80, placeholder: "姓名或邮箱，可多个，用顿号分隔", value: form.feedback_to, onChange: (e) => setForm((f) => Object.assign({}, f, { feedback_to: e.target.value })) })
							)
						: null,
					form.kind === "feedback"
						? h(
								Field,
								{ label: "截止描述（选填）" },
								h("input", { style: S.input, maxLength: 80, placeholder: "如「本周五前」「下班前」", value: form.deadline_text, onChange: (e) => setForm((f) => Object.assign({}, f, { deadline_text: e.target.value })) })
							)
						: null,
					h(
						"div",
						{ style: S.footRow },
						h(Btn, { onClick: () => { setModal(false); setEditId(null); } }, "取消"),
						h(Btn, { primary: true, onClick: save }, editId ? "保存" : "创建")
					)
				),
				h(
					Modal,
					{ open: !!fbModal, title: "待反馈事项", onClose: () => setFbModal(null) },
					h(
						Field,
						{ label: "事项描述" },
						h("input", { style: S.input, maxLength: 60, placeholder: "例如 等待合同回复", value: fbForm.title, onChange: (e) => setFbForm((f) => Object.assign({}, f, { title: e.target.value })) })
					),
					h(
						Field,
						{ label: "反馈人 / 反馈邮箱" },
						h("input", { style: S.input, maxLength: 80, placeholder: "姓名或邮箱，可多个，用顿号分隔", value: fbForm.feedback_to, onChange: (e) => setFbForm((f) => Object.assign({}, f, { feedback_to: e.target.value })) })
					),
					h(
						Field,
						{ label: "截止日期" },
						h(DuePicker, { value: fbForm.due, onChange: (due) => setFbForm((f) => Object.assign({}, f, { due: due })) })
					),
					h(
						Field,
						{ label: "截止描述（选填）" },
						h("input", { style: S.input, maxLength: 80, placeholder: "如「本周五前」「下班前」", value: fbForm.deadline_text, onChange: (e) => setFbForm((f) => Object.assign({}, f, { deadline_text: e.target.value })) })
					),
					h(
						"div",
						{ style: S.footRow },
						h(Btn, { onClick: () => setFbModal(null) }, "取消"),
						h(Btn, { primary: true, onClick: saveFb }, "确认")
					)
				),
				h(
					Modal,
					{ open: catOpen, title: "新建分类", onClose: () => setCatOpen(false) },
					h(
						Field,
						{ label: "分类名称" },
						h("input", { style: S.input, maxLength: 12, autoFocus: true, placeholder: "例如 项目A / 读书", value: catDraft, onChange: (e) => setCatDraft(e.target.value), onKeyDown: (e) => { if (e.key === "Enter") commitCategory(); } })
					),
					h(
						"div",
						{ style: S.footRow },
						h(Btn, { onClick: () => setCatOpen(false) }, "取消"),
						h(Btn, { primary: true, onClick: commitCategory }, "下一步")
					)
				)
			);
		}

		// ===== 会议表单数据工具（纯函数，兼容旧的单地点数据） =====
		function cleanMeetingItems(value) {
			const list = Array.isArray(value) ? value : String(value == null ? "" : value).split(/[\n,，、]+/);
			return Array.from(new Set(list.map((x) => String(x == null ? "" : x).trim()).filter(Boolean)));
		}

		function meetingEmail(value) {
			const match = String(value || "").match(/[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
			return match ? match[0] : "";
		}

		function isMeetingEmail(value) {
			const text = String(value || "").trim();
			return Boolean(text && meetingEmail(text) === text);
		}

		function duplicateMeetingEmail(values) {
			const list = Array.isArray(values) ? values : String(values == null ? "" : values).split(/[\n,，、]+/);
			const seen = new Set();
			for (const value of list) {
				const email = meetingEmail(value).toLowerCase();
				if (!email) continue;
				if (seen.has(email)) return email;
				seen.add(email);
			}
			return "";
		}

		function splitMeetingLocation(meeting) {
			const m = meeting || {};
			let rooms = cleanMeetingItems(m.meeting_rooms);
			let online = cleanMeetingItems(m.online_meeting_ids);
			const legacy = String(m.location || "").trim();
			if (legacy && !rooms.length && !online.length) {
				if (m.meeting_kind === "tencent" || /腾讯会议|meeting\.tencent|voovmeeting|\d{6,}/i.test(legacy)) online = [legacy];
				else rooms = [legacy];
			}
			const code = String(m.meeting_code || "").trim();
			if (code && !online.includes(code) && !online.some((x) => x.includes(code))) online.push(code);
			return { meeting_rooms: rooms.length ? rooms : [""], online_meeting_ids: online.length ? online : [""] };
		}

		function newMeetingForm(date) {
			return { title: "", date: date || "", time: "09:00", meeting_end: "", location: "", meeting_rooms: [""], online_meeting_ids: [""], participants: "1", raw: "", rsvp_status: "", attend: "yes", origin: "manual", meeting_kind: "note", notify: false, invitees: "", cc: "", tencent_meeting_id: "", join_url: "", meeting_code: "" };
		}

		// 表单 attend（yes/no）→ 落库 rsvp_status 与 attend 载荷的统一派生；明确选否落显式 declined。
		function meetingRsvpFromAttend(attend) {
			return attend === "no" ? "declined" : "已确认参加";
		}

		function meetingFormFromDraft(draft, prefill) {
			const fields = draft && draft.fields && typeof draft.fields === "object" ? draft.fields : null;
			const base = Object.assign(newMeetingForm(prefill), fields || {});
			return Object.assign(base, splitMeetingLocation(fields || {}), { raw: fields ? "" : String((draft && draft.raw_text) || "") });
		}

		function meetingFormFromExisting(meeting) {
			const m = meeting || {};
			return Object.assign(newMeetingForm(m.date || ""), m, splitMeetingLocation(m), {
				participants: String(m.participants == null ? 1 : m.participants), raw: "",
				// 仅显式拒绝才回显“否”；历史 attend=false 但 rsvp 空/待确认不算拒绝，回显参加，避免被动保存误判为拒绝。
				attend: minutesIsDeclined(m.rsvp_status) ? "no" : "yes", origin: m.origin || (m.mail_key ? "mail" : "manual"),
				meeting_kind: m.meeting_kind || "note", invitees: Array.isArray(m.invitees) ? m.invitees.join(", ") : (m.invitees || "")
			});
		}

		function appendOnlineMeetingId(values, code) {
			const next = cleanMeetingItems(values);
			const value = String(code || "").trim();
			if (value && !next.includes(value) && !next.some((x) => x.includes(value))) next.push(value);
			return next.length ? next : [""];
		}

		function composeMeetingLocation(rooms, online) {
			return cleanMeetingItems(rooms).concat(cleanMeetingItems(online)).join("、") || "线上会议";
		}

		function isMeetingEditLocked(meeting, now) {
			const m = meeting || {};
			const start = new Date(String(m.date || "") + "T" + (m.time || "09:00") + ":00").getTime();
			return Number.isFinite(start) && start <= (now == null ? Date.now() : now);
		}

		function meetingTimeConfirmed(form) {
			const f = form || {};
			const date = String(f.date || "");
			const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
			if (!match) return false;
			const y = Number(match[1]);
			const m = Number(match[2]);
			const d = Number(match[3]);
			const parsed = new Date(y, m - 1, d);
			if (parsed.getFullYear() !== y || parsed.getMonth() !== m - 1 || parsed.getDate() !== d) return false;
			const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
			if (!timePattern.test(String(f.time || "")) || !timePattern.test(String(f.meeting_end || ""))) return false;
			return String(f.meeting_end) > String(f.time);
		}

		// 动态条目编辑器：主表单的会议室/线上会议号和子窗口的其他参会人共用。
		function MeetingItemList(props) {
			const values = Array.isArray(props.values) && props.values.length ? props.values : [""];
			const update = (index, value) => props.onChange(values.map((x, i) => i === index ? value : x));
			const add = () => props.onChange(values.concat(""));
			const remove = (index) => { const next = values.filter((_, i) => i !== index); props.onChange(next.length ? next : [""]); };
			return h("div", { style: { minWidth: 0 } },
				h("label", { style: S.fieldLabel }, props.label),
				h("div", { style: { display: "grid", gap: 6 } },
					values.map((value, index) => h("div", { key: index, style: { display: "flex", gap: 6 } },
						h("input", { style: Object.assign({}, S.input, { minWidth: 0 }), type: props.type || "text", inputMode: props.inputMode || undefined, value, disabled: !!props.disabled, placeholder: props.placeholder || "", onChange: (e) => update(index, e.target.value) }),
						h(Btn, { disabled: !!props.disabled, onClick: () => remove(index), style: { padding: "6px 10px", flexShrink: 0 }, title: "删除此条" }, "−")
					)),
					h("div", null, h(Btn, { disabled: !!props.disabled, onClick: add, style: { padding: "5px 10px", fontSize: 12 } }, "+ " + (props.addLabel || "增加一条")))
				)
			);
		}

		// ===== 会议（复刻 8080：月历/日视图/周条带/时间线/新建删除弹窗） =====
		// ===== 会议纪要（第一阶段）：资格判断 / 文件分类等纯函数 =====
		// 七类模板，顺序与 meeting-minutes-contract.md 一一对应；后端 types 缺失时用此兜底。
		const MINUTES_TYPES = [
			{ code: "DISC", name: "需求讨论会" },
			{ code: "REQ", name: "需求评审会" },
			{ code: "ARCH", name: "架构评审会" },
			{ code: "WEEK", name: "项目例会" },
			{ code: "TECH", name: "技术方案讨论" },
			{ code: "RPT", name: "汇报版" },
			{ code: "MTG", name: "通用会议" }
		];
		const MINUTES_TEXT_EXTS = ["txt", "md", "text"];
		const MINUTES_MEDIA_EXTS = ["mp3", "wav", "m4a", "mp4", "mov", "avi", "mkv", "flac", "aac", "ogg", "webm"];
		const MINUTES_ACCEPT = MINUTES_MEDIA_EXTS.concat(MINUTES_TEXT_EXTS).map((x) => "." + x).join(",");

		function minutesExt(filename) {
			const idx = String(filename || "").lastIndexOf(".");
			return idx === -1 ? "" : String(filename || "").slice(idx + 1).toLowerCase();
		}
		// 按扩展名区分：文字稿 / 音视频 / 不支持。后端契约同样按扩展名解码与转写。
		function minutesFileKind(filename) {
			const ext = minutesExt(filename);
			if (MINUTES_TEXT_EXTS.indexOf(ext) !== -1) return "transcript";
			if (MINUTES_MEDIA_EXTS.indexOf(ext) !== -1) return "media";
			return "unknown";
		}
		function minutesIsDeclined(rsvp) {
			const s = String(rsvp || "").trim().toLowerCase();
			return ["declined", "decline", "rejected", "未参加", "拒绝", "no"].includes(s);
		}
		// 生成入口资格（与后端 checkEligibility 同一口径）：已结束且未明确拒绝。
		// 待确认/未表态/历史 attend=false 但 rsvp 空：开始后默认按已参加；未开始/进行中不开放纪要；
		// 只有明确 declined/拒绝/未参加才算未参加。attend=false 不作为拒绝判据。
		function minutesEligible(meeting) {
			const m = meeting || {};
			if (m.status !== "done") return false;
			if (minutesIsDeclined(m.rsvp_status)) return false;
			return true;
		}
		function minutesTypeLabel(code) {
			const t = MINUTES_TYPES.find((x) => x.code === code);
			return t ? t.name : String(code || "通用会议");
		}
		function minutesTypeOptions(types) {
			if (!Array.isArray(types) || !types.length) return MINUTES_TYPES;
			return types.map((item) => {
				if (item && typeof item === "object") {
					const code = item.code || item.type;
					return { code: code, name: item.type_name || item.name || minutesTypeLabel(code) };
				}
				return { code: item, name: minutesTypeLabel(item) };
			}).filter((x) => x.code);
		}
		function minutesConfidenceLabel(confidence) {
			const c = String(confidence || "").toLowerCase();
			if (c === "high") return "高";
			if (c === "medium" || c === "mid") return "中";
			if (c === "low") return "低";
			return "未标注";
		}

		function MinutesDocList(props) {
			const docs = Array.isArray(props.documents) ? props.documents : [];
			if (!docs.length) return null;
			return h(
				"div",
				{ style: { marginTop: 14 } },
				h("div", { style: S.fieldLabel }, "历史纪要（可查看文件信息并下载）"),
				h(
					"div",
					{ style: { display: "grid", gap: 8 } },
					docs.map((doc) => h(
						"div",
						{ key: doc.id, style: { display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", border: "1px solid " + C.borderLight, borderRadius: 8, background: C.hover } },
						h(
							"div",
							{ style: { flex: 1, minWidth: 0 } },
							h("div", { style: { fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, doc.filename || "未命名纪要"),
							h("div", { style: { fontSize: 11, color: C.text2, marginTop: 2 } }, minutesTypeLabel(doc.template_type) + (doc.created_at ? " · " + relTime(doc.created_at) : ""))
						),
						h(
							"a",
							{ href: doc.download_url || "#", download: doc.filename || "minutes.docx", style: { fontSize: 12, color: C.accent, cursor: "pointer", textDecoration: "none", whiteSpace: "nowrap" } },
							"下载"
						)
					))
				)
			);
		}

		// 会议纪要弹窗：loading → upload（音视频/文字稿/粘贴）→ transcript（可编辑确认稿）
		// → type_ready（识别结果 + 七类下拉，可改选/返回改稿）→ generated（历史纪要持久展示 + 下载）。
		// 音视频只转写不生成；文字稿需人工确认；改选模板不会重新上传或转写。
		function MinutesModal(props) {
			const meeting = props.meeting || {};
			const meetingId = meeting.id;
			const [stage, setStage] = useState("loading");
			const [transcript, setTranscript] = useState("");
			const [pasteText, setPasteText] = useState("");
			const [sourceLabel, setSourceLabel] = useState("");
			const [recommendation, setRecommendation] = useState(null);
			const [typeOptions, setTypeOptions] = useState(MINUTES_TYPES);
			const [documents, setDocuments] = useState([]);
			const [pickedType, setPickedType] = useState("MTG");
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [taskId, setTaskId] = useState("");
			const [segments, setSegments] = useState([]);
			const [transcribeFailed, setTranscribeFailed] = useState(false);
			const [transcribeCancelled, setTranscribeCancelled] = useState(false);
			const [transcribeInterrupted, setTranscribeInterrupted] = useState(false);
			const uploadInput = useRef(null);
			const idemRef = useRef(null);
			const guardRef = useRef(false);
			const taskPollRef = useRef(null);
			const taskIdRef = useRef("");
			// 提交守卫：ref 同步翻转，避免 state 尚未刷新时重复点击发出第二次请求。
			const acquireBusy = () => { if (guardRef.current) return false; guardRef.current = true; setBusy(true); setError(""); return true; };
			const releaseBusy = () => { guardRef.current = false; setBusy(false); };
			const clearTaskPoll = () => { if (taskPollRef.current) { clearTimeout(taskPollRef.current); taskPollRef.current = null; } };

			const applyPayload = (data) => {
				const d = data || {};
				if (Array.isArray(d.documents)) setDocuments(d.documents);
				if (d.transcript != null) setTranscript(String(d.transcript));
				if (Array.isArray(d.segments)) setSegments(d.segments);
				if (d.recommendation) setRecommendation(d.recommendation);
				if (Array.isArray(d.types) && d.types.length) setTypeOptions(minutesTypeOptions(d.types));
				return d;
			};

			// 轮询部分稿：已有内容不清空，仅当后端部分稿不短于当前稿时回填（防轮询抖动回退）。
			const applyTaskSnapshot = (d) => {
				if (!d) return;
				if (typeof d.transcript === "string") {
					setTranscript((prev) => (d.transcript.length >= String(prev || "").length ? d.transcript : prev));
				}
				if (Array.isArray(d.segments)) setSegments(d.segments);
			};

			const stopTaskTracking = () => {
				clearTaskPoll();
				taskIdRef.current = "";
				setTaskId("");
			};

			const pollTask = (tid) => {
				if (taskIdRef.current !== tid) return;
				api("/tidywork-api/meeting-minutes/transcribe-tasks/" + encodeURIComponent(tid))
					.then((data) => {
						if (taskIdRef.current !== tid) return;
						const status = data && data.status;
						applyTaskSnapshot(data);
						if (status === "running" || status === "transcribing") {
							taskPollRef.current = setTimeout(() => pollTask(tid), 600);
						} else if (status === "done") {
							stopTaskTracking();
							setTranscribeFailed(false);
							setTranscribeCancelled(false);
							releaseBusy();
							setStage("transcript");
						} else if (status === "error") {
							stopTaskTracking();
							setTranscribeFailed(true);
							setError((data && data.error) || "转写失败，请检查音频后重新上传");
							releaseBusy();
							setStage("transcript");
						} else if (status === "cancelled") {
							stopTaskTracking();
							setTranscribeCancelled(true);
							releaseBusy();
							setStage("transcript");
						} else {
							// superseded / interrupted：保留已收到部分稿，停止轮询。
							stopTaskTracking();
							releaseBusy();
							setStage("transcript");
						}
					})
					.catch((e) => {
						if (taskIdRef.current !== tid) return;
						// 任务已不存在（如插件重启后内存任务丢失）：保留部分稿，标记中断，不再轮询。
						if (/404/.test(String(e && e.message || ""))) {
							stopTaskTracking();
							setTranscribeInterrupted(true);
							releaseBusy();
							setStage("transcript");
							return;
						}
						setError("转写进度读取失败：" + (e && e.message ? e.message : "未知错误"));
						taskPollRef.current = setTimeout(() => pollTask(tid), 1200);
					});
			};

			const startTaskPoll = (tid) => {
				clearTaskPoll();
				taskIdRef.current = tid;
				setTaskId(tid);
				pollTask(tid);
			};

			const cancelTranscribe = async () => {
				const tid = taskIdRef.current;
				clearTaskPoll();
				taskIdRef.current = "";
				setTaskId("");
				if (tid) {
					try {
						const data = await api("/tidywork-api/meeting-minutes/transcribe-tasks/" + encodeURIComponent(tid) + "/cancel", { method: "POST" });
						applyTaskSnapshot(data);
					} catch (e) { /* 取消尽力而为：本地停止轮询并保留部分稿 */ }
				}
				setTranscribeCancelled(true);
				releaseBusy();
				setStage("transcript");
			};

			const loadMinutes = useCallback(() => {
				setBusy(true);
				setError("");
				api("/tidywork-api/meeting-minutes/" + encodeURIComponent(meetingId))
					.then((data) => {
						setBusy(false);
						const d = applyPayload(data);
						if (d.eligible === false) { setError("该会议不满足生成纪要条件（需已结束且本人已参加）"); setStage("error"); return; }
						const rec = d.recommendation || null;
						if (rec && rec.type) setPickedType(rec.type);
						if (d.state === "generated") setStage("generated");
						else if (d.state === "type_ready") setStage("type_ready");
						else if (d.state === "transcribing") {
							setStage("transcribing");
							if (d.task_id) startTaskPoll(d.task_id);
						}
						else if (d.state === "transcribe_failed") {
							setTranscribeFailed(true);
							setStage("transcript");
						}
						else if (d.state === "transcribe_cancelled") {
							setTranscribeCancelled(true);
							setStage("transcript");
						}
						else if (d.state === "transcribe_interrupted") {
							setTranscribeInterrupted(true);
							setStage("transcript");
						}
						else if (d.state === "transcript_ready" || String(d.transcript || "").trim()) setStage("transcript");
						else setStage("upload");
					})
					.catch((e) => {
						setBusy(false);
						setError("纪要信息加载失败：" + (e && e.message ? e.message : "未知错误"));
						setStage("error");
					});
			}, [meetingId]);

			useEffect(() => {
				loadMinutes();
				return () => { clearTaskPoll(); };
			}, [loadMinutes]);

			const handleFile = (file) => {
				if (!file) return;
				const kind = minutesFileKind(file.name);
				if (kind === "unknown") { toast("不支持的文件类型：请上传音视频，或 .txt / .md / .text 文字稿"); return; }
				if (file.size > 50 * 1024 * 1024) { toast("文件大小不能超过 50MB"); return; }
				if (!acquireBusy()) return;
				const reader = new FileReader();
				reader.onload = () => {
					const raw = String(reader.result || "");
					const base64 = raw.indexOf(",") !== -1 ? raw.slice(raw.indexOf(",") + 1) : raw;
					api("/tidywork-api/meeting-minutes/upload", {
						method: "POST",
						body: JSON.stringify({ meeting_id: meetingId, filename: file.name, data_base64: base64 })
					})
						.then((data) => {
							applyPayload(data);
							setSourceLabel(kind === "media" ? "音视频自动转写" : "文字稿");
							if (kind === "media" && data.task_id) {
								// 异步逐段转写：保持 busy，进入转写中阶段，按任务 ID 轮询部分稿。
								setTranscribeFailed(false);
								setTranscribeCancelled(false);
								setTranscribeInterrupted(false);
								setSegments(Array.isArray(data.segments) ? data.segments : []);
								startTaskPoll(data.task_id);
								setStage("transcribing");
							} else {
								releaseBusy();
								setStage("transcript");
							}
						})
						.catch((e) => {
							releaseBusy();
							setError("上传失败：" + (e && e.message ? e.message : "未知错误"));
						});
				};
				reader.onerror = () => { releaseBusy(); setError("读取本地文件失败，请重试"); };
				reader.readAsDataURL(file);
			};

			const confirmTranscript = () => {
				const text = transcript.trim();
				if (!text) { toast("请先上传会议录音/录像，或粘贴文字稿"); return; }
				if (transcribeFailed || transcribeCancelled || transcribeInterrupted) { toast("转写未完成或已取消，请重新上传后再确认"); return; }
				if (!acquireBusy()) return;
				api("/tidywork-api/meeting-minutes/confirm-transcript", {
					method: "POST",
					body: JSON.stringify({ meeting_id: meetingId, transcript: text })
				})
					.then((data) => {
						releaseBusy();
						const d = applyPayload(data);
						const rec = d.recommendation || {};
						setRecommendation(rec);
						if (rec.type) setPickedType(rec.type);
						idemRef.current = null;
						setStage("type_ready");
					})
					.catch((e) => {
						releaseBusy();
						setError("文字稿确认失败：" + (e && e.message ? e.message : "未知错误"));
					});
			};

			const generateMinutes = () => {
				const text = transcript.trim();
				if (!text) { toast("文字稿为空，无法生成纪要"); return; }
				if (!acquireBusy()) return;
				if (!idemRef.current) idemRef.current = "mm-" + meetingId + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
				api("/tidywork-api/meeting-minutes/generate", {
					method: "POST",
					body: JSON.stringify({ meeting_id: meetingId, transcript: text, template_type: pickedType, confirmed: true, idempotency_key: idemRef.current })
				})
					.then((data) => {
						releaseBusy();
						const d = data || {};
						if (d.document) {
							setDocuments((prev) => [d.document].concat((prev || []).filter((x) => x && x.id !== d.document.id)));
						}
						if (d.recommendation) setRecommendation(d.recommendation);
						setStage("generated");
						toast("会议纪要已生成");
						if (typeof props.onChanged === "function") props.onChanged();
					})
					.catch((e) => {
						releaseBusy();
						setError("纪要生成失败：" + (e && e.message ? e.message : "未知错误"));
					});
			};

			const usePastedTranscript = () => {
				const text = pasteText.trim();
				if (!text) { toast("请先粘贴会议文字稿"); return; }
				setTranscript(text);
				setSourceLabel("粘贴文字稿");
				setStage("transcript");
			};

			const rec = recommendation || {};
			const warning = rec.conflict
				? (rec.conflict_message || "主题与正文存在明显冲突，请人工核对会议类型。")
				: (String(rec.confidence || "").toLowerCase() === "low" ? "识别置信度较低，已默认归入通用会议，请人工核对类型。" : "");

			const body = [];
			if (stage === "loading") {
				body.push(h("div", { style: { padding: "28px 0", textAlign: "center", color: C.text2, fontSize: 13 } }, "正在读取会议纪要…"));
			} else if (stage === "error") {
				body.push(
					h("div", { style: { padding: "12px", borderRadius: 8, background: tint(C.danger, 10), color: C.danger, fontSize: 12, lineHeight: 1.6 } }, error || "加载失败"),
					h("div", { style: S.footRow },
						h(Btn, { onClick: loadMinutes, disabled: busy }, busy ? "重试中…" : "重试"),
						h(Btn, { onClick: props.onClose }, "关闭")
					)
				);
			} else if (stage === "upload") {
				body.push(
					h("div", { style: { fontSize: 12, color: C.text2, lineHeight: 1.7, marginBottom: 12 } }, "支持上传会议录音 / 录像（自动转写为文字稿），或上传 .txt / .md 文字稿；也可以直接粘贴文字稿。转写完成后不会自动生成纪要，需人工确认。"),
					h("input", { ref: uploadInput, type: "file", accept: MINUTES_ACCEPT, style: { display: "none" }, onChange: (e) => { const f = e.target.files && e.target.files[0]; handleFile(f); e.target.value = ""; } }),
					h(Btn, { primary: true, disabled: busy, onClick: () => uploadInput.current && uploadInput.current.click() }, busy ? "上传与转写中…" : "选择录音 / 录像 / 文字稿"),
					h("div", { style: { margin: "12px 0", height: 1, background: C.borderLight } }),
					h(Field, { label: "或直接粘贴文字稿" },
						h("textarea", { style: Object.assign({}, S.input, { minHeight: 120, resize: "vertical", lineHeight: 1.6 }), placeholder: "粘贴会议发言记录、会议文字稿…", value: pasteText, onChange: (e) => setPasteText(e.target.value) })
					),
					h("div", { style: S.footRow }, h(Btn, { disabled: busy || !pasteText.trim(), onClick: usePastedTranscript }, "使用粘贴内容继续")),
					h(MinutesDocList, { documents: documents })
				);
			} else if (stage === "transcribing") {
				body.push(
					h("div", { style: { fontSize: 12, color: C.text2, lineHeight: 1.7, marginBottom: 8 } }, "正在逐段识别会议音视频，已识别 " + segments.length + " 段；结果实时追加，完成后可人工修改文字稿，不会自动生成纪要。"),
					h("textarea", { style: Object.assign({}, S.input, { minHeight: 200, resize: "vertical", lineHeight: 1.6 }), placeholder: "转写结果将逐段显示在这里…", value: transcript, readOnly: true, disabled: true }),
					h("div", { style: S.footRow },
						h(Btn, { onClick: cancelTranscribe }, "取消转写"),
						h(Btn, { disabled: true }, "识别中…")
					),
					h(MinutesDocList, { documents: documents })
				);
			} else if (stage === "transcript") {
				const incomplete = transcribeFailed || transcribeCancelled || transcribeInterrupted;
				body.push(
					h("div", { style: { fontSize: 12, color: C.text2, lineHeight: 1.7, marginBottom: 8 } }, (sourceLabel ? "来源：" + sourceLabel + "。" : "") + " 请核对并修改文字稿，确认后再进入类型选择。"),
					transcribeFailed ? h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.danger, 10), color: C.danger, fontSize: 12, lineHeight: 1.6 } }, "转写未完成：已保留当前部分稿，确认按钮已禁用；请返回重新上传。") : null,
					transcribeCancelled ? h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.warning, 10), color: C.warning, fontSize: 12, lineHeight: 1.6 } }, "转写已取消：当前为部分稿，不可确认；如需继续请重新上传。") : null,
					transcribeInterrupted ? h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.warning, 10), color: C.warning, fontSize: 12, lineHeight: 1.6 } }, "转写中途中断：当前为部分稿，不可确认；如需继续请重新上传。") : null,
					h("textarea", { style: Object.assign({}, S.input, { minHeight: 200, resize: "vertical", lineHeight: 1.6 }), placeholder: "会议文字稿…", value: transcript, onChange: (e) => setTranscript(e.target.value), disabled: incomplete }),
					h("div", { style: S.footRow },
						h(Btn, { disabled: busy, onClick: () => { setTranscribeFailed(false); setTranscribeCancelled(false); setTranscribeInterrupted(false); setStage("upload"); } }, "返回重新上传"),
						h(Btn, { primary: true, disabled: busy || !transcript.trim() || incomplete, onClick: confirmTranscript }, busy ? "识别中…" : "确认文字稿，继续")
					),
					h(MinutesDocList, { documents: documents })
				);
			} else if (stage === "type_ready") {
				body.push(
					h("div", { style: { border: "1px solid " + C.borderLight, borderRadius: 10, padding: 12, background: C.hover, marginBottom: 12 } },
						h("div", { style: { display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 } },
							"自动识别：",
							h("span", { style: { color: C.accent } }, rec.type_name || minutesTypeLabel(rec.type)),
							h("span", { style: { fontSize: 11, color: C.text2, fontWeight: 400 } }, "置信度 " + minutesConfidenceLabel(rec.confidence))
						),
						rec.template_title ? h("div", { style: { fontSize: 12, color: C.text2, marginTop: 4 } }, "拟使用模板：" + rec.template_title) : null,
						Array.isArray(rec.reasons) && rec.reasons.length ? h("div", { style: { fontSize: 12, color: C.text1, marginTop: 6, lineHeight: 1.6 } }, "判断依据：" + rec.reasons.join("；")) : null
					),
					warning ? h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.warning, 10), color: C.warning, fontSize: 12, lineHeight: 1.6 } }, warning) : null,
					h(Field, { label: "拟使用模板（可人工改选，改选不会重新上传或转写）" },
						h("select", { style: S.select, value: pickedType, disabled: busy, onChange: (e) => setPickedType(e.target.value) },
							typeOptions.map((t) => h("option", { key: t.code, value: t.code }, t.name))
						)
					),
					h("div", { style: S.footRow },
						h(Btn, { disabled: busy, onClick: () => setStage("transcript") }, "返回修改文字稿"),
						h(Btn, { primary: true, disabled: busy, onClick: generateMinutes }, busy ? "生成中…" : "确认并生成纪要")
					),
					h(MinutesDocList, { documents: documents })
				);
			} else if (stage === "generated") {
				body.push(
					h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.success, 10), color: C.success, fontSize: 13, lineHeight: 1.6 } }, "会议纪要已生成，可在下方查看文件信息并下载。"),
					h(MinutesDocList, { documents: documents }),
					h("div", { style: S.footRow },
						h(Btn, { disabled: busy, onClick: () => { idemRef.current = null; setStage("type_ready"); } }, "基于当前稿再生成一份"),
						h(Btn, { primary: true, onClick: props.onClose }, "关闭")
					)
				);
			}

			if (error && stage !== "error") {
				body.unshift(h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.danger, 10), color: C.danger, fontSize: 12, lineHeight: 1.6 } }, error));
			}

			return h(Modal, { open: true, title: "生成会议纪要", onClose: props.onClose, style: { width: 560 } }, body);
		}

		function MeetingsPage() {
			const now0 = new Date();
			const [month, setMonth] = useState(now0.getFullYear() + "-" + String(now0.getMonth() + 1).padStart(2, "0"));
			const [byDay, setByDay] = useState({});
			const [dayView, setDayView] = useState(null);
			const [modal, setModal] = useState(false);
			const [editId, setEditId] = useState(null);
			const [form, setForm] = useState(newMeetingForm(""));
			const [creating, setCreating] = useState(false);
			const [tencentOpen, setTencentOpen] = useState(false);
			const [inviteeRows, setInviteeRows] = useState([""]);
			const [ccRows, setCcRows] = useState([""]);
			const [meetingDraft, setMeetingDraft] = useState(false);
			const [noteContacts, setNoteContacts] = useState([]);
			const [contactChoice, setContactChoice] = useState("");
			const [contactsLoading, setContactsLoading] = useState(false);
			const [contactsMessage, setContactsMessage] = useState("");
			const contactsRequest = useRef(0);
			const [editLocked, setEditLocked] = useState(false);
			const [minutesMeeting, setMinutesMeeting] = useState(null);
			// M04：本轮会议看板差异是否启用（off = 4.8.24 发布前基线，on = M01+M02+M03+M04 已登记差异）
			const diffOn = uiDiffOn();
			// M04-D1：加载失败提示（保留旧数据 + 横幅重试）
			const [err, setErr] = useState(null);
			// M04-D2：日视图已结束会议折叠分组
			const [showDone, setShowDone] = useState(false);
			// 月历/周条/日视图共用的完整选中日期 YYYY-MM-DD；selectedMeetingId 为月历点选的具体会议（仅选中态，不打开编辑）
			const [selectedMeetingId, setSelectedMeetingId] = useState(null);

			const load = useCallback((m) => {
				api("/tidywork-api/meetings?month=" + encodeURIComponent(m))
					.then((list) => {
						const map = {};
						const now = new Date();
						(list || []).forEach((meet) => {
							const day = parseInt(String(meet.date || "").slice(-2), 10);
							const start = new Date(String(meet.date) + "T" + (meet.time || "00:00") + ":00");
							const end = new Date(String(meet.date) + "T" + (meet.meeting_end || meet.time || "00:00") + ":00");
							const endTs = end.getTime() > start.getTime() ? end.getTime() : start.getTime() + 3600000;
							const status = start.getTime() > now.getTime() ? "upcoming" : endTs <= now.getTime() ? "done" : "now";
							(map[day] = map[day] || []).push(
								Object.assign({}, meet, { status, statusText: status === "done" ? (String(meet.rsvp_status || "") === "declined" ? "已结束（未参加）" : "已结束") : status === "now" ? (String(meet.rsvp_status || "") === "declined" ? "进行中（未参加）" : "进行中") : "未开始" })
							);
						});
						setByDay(map);
						if (diffOn) setErr(null);
					})
					.catch((e) => { if (diffOn) setErr((e && e.message) || "加载会议失败"); });
			}, [diffOn]);
			// 本地引擎识别：把自然语言原话转成会议字段（调 /tidywork-api/parse，不调大模型）。
			const recognize = useCallback((rawText) => {
				const text = String(rawText || "").trim();
				if (!text) {
					toast("请先输入要识别的内容");
					return;
				}
				api("/tidywork-api/parse", { method: "POST", body: JSON.stringify({ text: text }) })
					.then((r) => {
						const p = r || {};
						const patch = { raw: text };
						if (p.title) patch.title = p.title;
						if (p.meeting_start) {
							const m = String(p.meeting_start).match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
							if (m) {
								patch.date = m[1];
								patch.time = m[2];
							}
						}
						if (p.notify) patch.notify = true;
						const parsedTo = cleanMeetingItems(p.invitees);
						const parsedCc = cleanMeetingItems(p.cc);
						if (parsedTo.length) { setInviteeRows(parsedTo); patch.notify = true; }
						if (parsedCc.length) { setCcRows(parsedCc); patch.notify = true; }
						setForm((f) => {
							const next = Object.assign({}, f, patch);
							if (p.location) Object.assign(next, splitMeetingLocation({ location: p.location }));
							return next;
						});
						toast("已识别，请核对字段");
					})
					.catch((e) => toast("识别失败：" + (e && e.message ? e.message : e)));
			}, []);

			useEffect(() => {
				load(month);
				// 实时刷新：轮询（每 2.5 秒）。
				const timer = setInterval(() => load(month), 2500);
				// 所有新建会议统一只打开主表单；腾讯建会由用户确认时间后点击按钮。
				const off = twNav.subscribe("meeting", (d) => {
					if (!d) return;
					const t = new Date();
					const pad = (n) => String(n).padStart(2, "0");
					const prefill = t.getFullYear() + "-" + pad(t.getMonth() + 1) + "-" + pad(t.getDate());
					const fields = d.fields && typeof d.fields === "object" ? d.fields : null;
					setEditId(null);
					setEditLocked(false);
					setTencentOpen(false);
					setMeetingDraft(true);
					// 导航优先：主表单先打开；预填失败时保留可手动填写的空白表单。
					setModal(true);
					try {
						const nextForm = meetingFormFromDraft(d, prefill);
						nextForm.raw = "";
						nextForm.notify = Boolean(fields && (fields.notify || cleanMeetingItems(fields.invitees).length || cleanMeetingItems(fields.cc).length));
						setForm(nextForm);
						setInviteeRows(fields && cleanMeetingItems(fields.invitees).length ? cleanMeetingItems(fields.invitees) : [""]);
						setCcRows(fields && cleanMeetingItems(fields.cc).length ? cleanMeetingItems(fields.cc) : [""]);
					} catch (e) {
						setForm(newMeetingForm(prefill));
						setInviteeRows([""]);
						setCcRows([""]);
					}
				});
				// 4.8.53：今日会议清单导航草稿——只定位到当天日视图，不打开新建会议表单；
				// 当天会议在日视图列出，无会议时显示空态。不写会话日志、不触发模型。
				const offMeetingList = twNav.subscribe("meeting-list", (d) => {
					if (!d) return;
					const fields = d.fields && typeof d.fields === "object" ? d.fields : null;
					const day = String((fields && fields.date) || "").trim();
					if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
					const m = day.slice(0, 7);
					setEditId(null);
					setSelectedMeetingId(null);
					setMeetingDraft(false);
					setModal(false);
					setMonth(m);
					setDayView(day);
					load(m);
				});
				return () => {
					clearInterval(timer);
					off();
					offMeetingList();
				};
			}, [month, load, recognize]);

			const [y, mon] = month.split("-").map(Number);
			const monthTitle = y + "年" + mon + "月";
			const totalMeetings = Object.keys(byDay).reduce((n, d) => n + (byDay[d] || []).filter((m) => String(m.rsvp_status || "") !== "declined").length, 0);

			const today = new Date();
			const todayCount = today.getFullYear() === y && today.getMonth() + 1 === mon ? (byDay[today.getDate()] || []).filter((m) => String(m.rsvp_status || "") !== "declined").length : 0;
			const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
			const tomorrowCount = tomorrow.getFullYear() === y && tomorrow.getMonth() + 1 === mon ? (byDay[tomorrow.getDate()] || []).filter((m) => String(m.rsvp_status || "") !== "declined").length : 0;
			const todayLabel = "今天 · 周" + WEEK_DAYS[(today.getDay() + 6) % 7];
			const tomorrowLabel = "明天 · 周" + WEEK_DAYS[(tomorrow.getDay() + 6) % 7];

			const mpPad2 = (n) => String(n).padStart(2, "0");
			const mpIso = (d) => d.getFullYear() + "-" + mpPad2(d.getMonth() + 1) + "-" + mpPad2(d.getDate());
			const mpParse = (s) => { const [yy, mm, dd] = String(s || "").split("-").map(Number); return new Date(yy || 1970, (mm || 1) - 1, dd || 1); };
			const isCurrentMonth = today.getFullYear() === y && today.getMonth() + 1 === mon;
			const [selY, selMon, selDay] = dayView ? dayView.split("-").map(Number) : [y, mon, null];

			const shift = (offset) => {
				const d = new Date(y, mon - 1 + offset, 1);
				setMonth(d.getFullYear() + "-" + mpPad2(d.getMonth() + 1));
				setDayView(null);
				setSelectedMeetingId(null);
			};
			const goToday = () => {
				const t = new Date();
				setMonth(t.getFullYear() + "-" + mpPad2(t.getMonth() + 1));
				setDayView(null);
				setSelectedMeetingId(null);
			};
			// 选中日期一律传完整 YYYY-MM-DD（周条/月历/日视图/列表共用）；跨月时 month 一并切换，避免只传日号落到旧月份。
			// meetingId 仅在点选具体会议时传入；点普通日期传 null，不伪装选中会议。
			const selectDate = (iso, meetingId) => {
				if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
				setDayView(iso);
				const m2 = iso.slice(0, 7);
				if (m2 !== month) setMonth(m2);
				setSelectedMeetingId(meetingId || null);
			};
			const backToMonth = () => { setDayView(null); setSelectedMeetingId(null); };
			// 切月/切日后，若所选会议已不在当前列表，清理无效选中态
			useEffect(() => {
				if (selectedMeetingId && dayView != null) {
					const stillThere = (byDay[selDay] || []).some((m) => m.id === selectedMeetingId);
					if (!stillThere) setSelectedMeetingId(null);
				}
			}, [dayView, byDay, selDay, selectedMeetingId]);
			// 每次打开腾讯建会子窗口都现场读取指定笔记，不使用旧联系人缓存。
			const loadNoteContacts = () => {
				setContactsLoading(true);
				setContactsMessage("");
				setContactChoice("");
				const requestId = ++contactsRequest.current;
				return api("/tidywork-api/note-contacts?title=" + encodeURIComponent("我的联系人") + "&_=" + Date.now())
					.then((data) => {
						if (requestId !== contactsRequest.current) return;
						const contacts = Array.isArray(data && data.contacts) ? data.contacts : [];
						setNoteContacts(contacts);
						setContactChoice("");
						const warnings = Array.isArray(data && data.warnings) ? data.warnings : [];
						if (!contacts.length) setContactsMessage(warnings[0] || "《我的联系人》中暂未识别到有效联系人");
						else if (warnings.length) setContactsMessage("部分条目未加入：" + warnings.join("；"));
					})
					.catch((e) => {
						if (requestId !== contactsRequest.current) return;
						setNoteContacts([]);
						setContactsMessage((e && e.message) || "联系人读取失败");
					})
					.finally(() => { if (requestId === contactsRequest.current) setContactsLoading(false); });
			};
			const addNoteContact = (target) => {
				const contact = noteContacts.find((item) => item.email === contactChoice);
				if (!contact) return;
				const display = contact.name + " <" + contact.email + ">";
				const rows = target === "cc" ? ccRows : inviteeRows;
				const setRows = target === "cc" ? setCcRows : setInviteeRows;
				const existing = cleanMeetingItems(inviteeRows.concat(ccRows));
				const found = existing.some((value) => meetingEmail(value).toLowerCase() === contact.email.toLowerCase());
				if (found) { toast("同一联系人只能放在参会人或抄送人其中一处"); return; }
				setRows(cleanMeetingItems(rows).concat(display));
				setContactChoice("");
			};
			const closeMeetingModal = () => {
				// 只隐藏主表单；通知选择、To/Cc 和其余草稿均保留，重新打开继续编辑。
				setModal(false); setTencentOpen(false); setCreating(false);
			};
			const openTencent = () => {
				if (editLocked) { toast("进行中或已结束的会议仅可查看"); return; }
				if (!form.title.trim()) { toast("请输入会议主题"); return; }
				if (!meetingTimeConfirmed(form)) { toast("请优先确认会议时间"); return; }
				setTencentOpen(true);
			};
			const openAdd = () => {
				const t = new Date();
				const pad = (n) => String(n).padStart(2, "0");
				const prefill = t.getFullYear() + "-" + pad(t.getMonth() + 1) + "-" + pad(t.getDate());
				if (!meetingDraft) {
					setEditId(null); setEditLocked(false); setTencentOpen(false); setInviteeRows([""]); setCcRows([""]);
					setForm(newMeetingForm(prefill));
					setMeetingDraft(true);
				}
				setModal(true);
			};
			// 编辑：会议开始前可修改并补建腾讯会；开始或结束后仅查看。
			const openEdit = (m) => {
				setEditId(m.id);
				setEditLocked(isMeetingEditLocked(m));
				setTencentOpen(false);
				setMeetingDraft(true);
				const invitees = cleanMeetingItems(m.invitees);
				const cc = cleanMeetingItems(m.cc);
				setInviteeRows(invitees.length ? invitees : [""]);
				setCcRows(cc.length ? cc : [""]);
				const next = meetingFormFromExisting(m);
				next.notify = Boolean(m.notify || invitees.length || cc.length);
				setForm(next);
				setModal(true);
			};
			const save = () => {
				if (editLocked) { toast("进行中或已结束的会议仅可查看"); return; }
				if (!form.title.trim()) {
					toast("请输入会议主题");
					return;
				}
				if (!form.date) {
					toast("请选择会议日期");
					return;
				}
				if (!form.meeting_end) {
					toast("请选择结束时间");
					return;
				}
				const toEntries = cleanMeetingItems(inviteeRows);
				const ccEntries = cleanMeetingItems(ccRows);
				if (form.notify) {
					const commonDisplays = new Set(noteContacts.map((contact) => contact.name + " <" + contact.email + ">"));
					const invalid = toEntries.concat(ccEntries).filter((value) => !commonDisplays.has(value) && !isMeetingEmail(value));
					if (invalid.length) { toast("通知联系人只能填写有效邮箱"); return; }
					const duplicate = duplicateMeetingEmail(toEntries.concat(ccEntries));
					if (duplicate) { toast("通知联系人邮箱重复：" + duplicate); return; }
				}
				const payload = {
					title: form.title.trim(),
					date: form.date,
					time: form.time || "09:00",
					meeting_end: form.meeting_end || "",
					location: composeMeetingLocation(form.meeting_rooms, form.online_meeting_ids),
					meeting_rooms: cleanMeetingItems(form.meeting_rooms),
					online_meeting_ids: cleanMeetingItems(form.online_meeting_ids),
					participants: parseInt(form.participants || "1", 10),
					attend: form.attend !== "no",
					// 字段语义统一：明确选否同时落显式 declined；默认参加落已确认参加。rsvp 不再留空与 attend 脱节。
					rsvp_status: meetingRsvpFromAttend(form.attend),
					origin: form.origin || "manual",
					meeting_kind: form.meeting_kind || "note",
					tencent_meeting_id: form.tencent_meeting_id || "",
					join_url: form.join_url || "",
					meeting_code: form.meeting_code || "",
					notify: !!form.notify,
					invitees: toEntries,
					cc: ccEntries
				};
				const req = editId
					? api("/tidywork-api/meetings/" + editId, { method: "PATCH", body: JSON.stringify(payload) })
					: api("/tidywork-api/meetings", { method: "POST", body: JSON.stringify(payload) });
				req.then((created) => {
					const wasEdit = !!editId;
					const notification = !wasEdit && created && created.notification;
					let message = wasEdit ? "会议已更新" : "会议已创建";
					if (notification && form.notify) {
						message = notification.skipped ? "会议已创建；无有效 To，未发送通知" : notification.ok ? "会议已创建，通知已发送" : "会议已创建，但通知发送失败";
					}
					setModal(false);
					setEditId(null);
					setMeetingDraft(false);
					setForm(newMeetingForm(""));
					setInviteeRows([""]);
					setCcRows([""]);
					toast(message);
					// 日期改到别的月份时跟着跳过去，否则停在原地刷新
					const m2 = String(payload.date).slice(0, 7);
					if (m2 && m2 !== month) setMonth(m2);
					else load(month);
				})
					.catch((e) => toast(e.message));
			};
			// 子窗口只创建腾讯会议并回填；通知联系人完全由主表单管理。
			const scheduleTencent = () => {
				if (editLocked) { toast("进行中或已结束的会议仅可查看"); return; }
				if (!form.title.trim()) { toast("请输入会议主题"); return; }
				if (!meetingTimeConfirmed(form)) { toast("请优先确认会议时间"); return; }
				setCreating(true);
				api("/tidywork-api/tencent-meeting/schedule", {
					method: "POST",
					body: JSON.stringify({
						subject: form.title.trim(), date: form.date, time: form.time || "09:00",
						meeting_end: form.meeting_end || ""
					})
				})
					.then((r) => {
						setCreating(false);
						const d = r || {};
						const code = d.meeting_code || "";
						setForm((f) => Object.assign({}, f, {
							title: form.title.trim(), date: form.date, time: form.time || "09:00", meeting_end: form.meeting_end || "",
							meeting_kind: "tencent", meeting_code: code, join_url: d.join_url || "",
							tencent_meeting_id: d.meeting_id || "",
							online_meeting_ids: appendOnlineMeetingId(f.online_meeting_ids, code)
						}));
						setTencentOpen(false);
						toast(code ? ("腾讯会议已创建，会议号 " + code + " 已添加到主表单") : "腾讯会议已创建，但未返回会议号");
					})
					.catch((e) => {
						setCreating(false);
						toast("创建腾讯会议失败，表单内容已保留：" + (e && e.message ? e.message : e));
					});
			};
				const todoFromMeeting = (m) => {
				api("/tidywork-api/todos", {
					method: "POST",
					body: JSON.stringify({ title: "会后跟进：" + m.title, due: m.date, category: "会议" })
				})
					.then((r) => {
						const t = (r && r.data) || {};
						toast("已生成待办：" + (t.title || m.title));
					})
					.catch((e) => toast(e.message));
			};
			// 生成会议纪要：已结束且未明确拒绝（待确认结束后默认已参加）有入口；资格前端再判一次，后端不信任前端。
			const openMinutes = (m) => {
				if (!minutesEligible(m)) { toast("仅已结束且未明确拒绝的会议可生成纪要"); return; }
				setMinutesMeeting(m);
			};
			// 会议是否参加：确认后落待办；未确认给「参加/拒绝」两个动作。
			const setAttend = (id, attend) => {
				const body = attend
					? { attend: true, rsvp_status: "已确认参加" }
					: { attend: false, rsvp_status: "declined" };
				api("/tidywork-api/meetings/" + id, { method: "PATCH", body: JSON.stringify(body) })
					.then(() => load(month))
					.catch((e) => toast(e.message));
			};
			const reschedule = (id, due) => {
				api("/tidywork-api/todos/" + id, { method: "PATCH", body: JSON.stringify({ due: due || "none" }) })
					.then(() => load())
					.catch((e) => toast(e.message));
			};
			const remove = (id) => {
				if (!confirm("确认删除该会议？")) return;
				// M07-D1：flag on 软删除进回收站并带撤销；flag off 保持原物理删除。
				const recycle = diffOn;
				api("/tidywork-api/meetings/" + id + (recycle ? "?recycle=1" : ""), { method: "DELETE" })
					.then((data) => {
						if (recycle) {
							const trashId = data && data.trashId;
							toast("会议已移入回收站", trashId ? { action: "撤销", onAction: () => restoreTrashEntry(trashId, () => load(month)) } : null);
						} else {
							toast("会议已删除");
						}
						load(month);
					})
					.catch((e) => toast(e.message));
			};

			// 月历格子（8080 renderMonthGrid 逻辑）
			const first = new Date(y, mon - 1, 1);
			const daysInMonth = new Date(y, mon, 0).getDate();
			const lead = (first.getDay() + 6) % 7;
			const prevDays = new Date(y, mon - 1, 0).getDate();
			const todayIsCur = today.getFullYear() === y && today.getMonth() + 1 === mon;
			const lastRowCells = (daysInMonth + lead) % 7 || 7;
			const cells = [];
			for (let i = 0; i < lead; i++) {
				cells.push(h("div", { key: "p" + i, style: { minHeight: 90, padding: 8, borderRight: "1px solid " + C.borderLight, borderBottom: "1px solid " + C.borderLight, opacity: 0.4, boxSizing: "border-box" } }, h("div", { style: { fontSize: 12, fontWeight: 500 } }, prevDays - lead + 1 + i)));
			}
			for (let d = 1; d <= daysInMonth; d++) {
				const meets = (byDay[d] || []).filter((m) => String(m.rsvp_status || "") !== "declined");
				const isToday = todayIsCur && d === today.getDate();
				const cellIso = y + "-" + mpPad2(mon) + "-" + mpPad2(d);
				const isSel = dayView === cellIso;
				const lastCol = (lead + d) % 7 === 0;
				const lastRow = d > daysInMonth - lastRowCells;
				cells.push(
					h(
						"div",
						{
							key: d,
							style: { minHeight: 90, padding: 8, cursor: "pointer", boxSizing: "border-box", borderRight: lastCol ? "none" : "1px solid " + C.borderLight, borderBottom: lastRow ? "none" : "1px solid " + C.borderLight, background: isToday ? C.accentSoft : (isSel ? tint(C.accent, 10) : "transparent") },
							onClick: () => selectDate(cellIso)
						},
						h("div", { style: { width: 24, height: 24, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 600, marginBottom: 4, background: isToday ? C.accent : "transparent", color: isToday ? C.onAccent : "inherit" } }, d),
						meets.slice(0, 2).map((m) =>
							h(
								"div",
								{ key: m.id, onClick: (e) => { if (e && e.stopPropagation) e.stopPropagation(); selectDate(cellIso, m.id); }, style: { fontSize: 11, padding: "1px 4px", borderRadius: 3, marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer", color: m.status === "done" ? C.text2 : (m.origin === "mail" && m.status === "upcoming" && m.attend === false && String(m.rsvp_status || "") !== "declined" ? C.yellow : C.text0), background: diffOn && m.status !== "done" ? tint(C.accent, 10) : "transparent" } },
								m.time + " " + m.title
							)
						),
						meets.length > 2 && h("div", { style: { fontSize: 10, color: C.text2 } }, "+" + (meets.length - 2) + " 更多")
					)
				);
			}

			// M04-D2：日视图分组——未开始/进行中铺在时间线，已结束折叠成分组（仅 flag on）
			const dayList = dayView != null ? (byDay[selDay] || []) : [];
			const dayOpen = dayList.filter((m) => m.status !== "done");
			const dayDone = dayList.filter((m) => m.status === "done");
			const doneNode = diffOn && dayDone.length
				? h(
					"div",
					{ style: { marginTop: 12 } },
					h(
						"button",
						{ type: "button", onClick: () => setShowDone(!showDone), style: { display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", border: "1px dashed " + C.border, background: "transparent", borderRadius: 8, cursor: "pointer", fontFamily: FONT, fontSize: 12, color: C.text2 } },
						"已结束 " + dayDone.length + " 场",
						h("span", { style: { color: C.accent } }, showDone ? "收起" : "展开")
					),
					showDone
						? h(
							"div",
							{ style: { marginTop: 8, display: "flex", flexDirection: "column", gap: 6 } },
							dayDone.map((m) => {
								const isSelMeeting = m.id === selectedMeetingId;
								return h(
								"div",
								{ key: m.id + "-done", style: { display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", borderRadius: 8, background: isSelMeeting ? C.accentSoft : C.hover, fontSize: 12, border: isSelMeeting ? "1px solid " + C.accent : "1px solid transparent" } },
								isSelMeeting ? h("span", { style: { color: C.accent, fontSize: 12, flexShrink: 0 }, title: "已选中该会议" }, "▶") : null,
								h("span", { style: { flexShrink: 0, color: C.text2 } }, m.time),
								h("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.text1 } }, m.title),
								h("span", { style: { color: C.accent, cursor: "pointer", fontSize: 11 }, onClick: () => openEdit(m) }, "编辑"),
								minutesEligible(m)
									? h("span", { style: { color: C.accent, cursor: "pointer", fontSize: 11, whiteSpace: "nowrap" }, onClick: () => openMinutes(m) }, "生成会议纪要")
									: null,
								h("span", { style: { color: C.text2, cursor: "pointer", fontSize: 11 }, onClick: () => remove(m.id) }, "删除")
								);
							})
						)
					: null
				)
			: null;
			// 周条带（日视图）
			const strip = [];
			let stripTitle = "本周安排";
			if (dayView != null) {
				const base = mpParse(dayView);
				const monday = weekMondayOf(base);
				stripTitle = stripTitleForWeek(base, today);
				for (let i = 0; i < 7; i++) {
					const dt = new Date(monday);
					dt.setDate(monday.getDate() + i);
					const cellIso = mpIso(dt);
					const d = dt.getDate();
					const meets = (byDay[d] || []).filter((m) => String(m.rsvp_status || "") !== "declined");
					const isSel = cellIso === dayView;
					strip.push(
						h(
							"div",
							{ key: cellIso, style: { padding: 8, borderRadius: 8, cursor: "pointer", textAlign: "center", background: isSel ? C.accentSoft : C.hover, border: isSel ? "1px solid " + C.accent : "1px solid transparent", boxSizing: "border-box" }, onClick: () => selectDate(cellIso) },
							h("div", { style: { fontSize: 11, color: C.text2, marginBottom: 2 } }, "周" + WEEK_DAYS[i]),
							h("div", { style: { fontSize: 16, fontWeight: isSel ? 700 : 500, color: isSel ? C.accent : C.text0, marginBottom: 4 } }, d),
							h("div", { style: { fontSize: 10, color: meets.length > 0 ? C.accent : C.text2 } }, meets.length > 0 ? meets.length + " 场" : "—")
						)
					);
				}
			}

			// 侧边栏「本月会议」
			// M04-D4：flag on 按日期升序取前 3（3.42 口径）；flag off 保留当前已结束会议按结束时间降序
			const sidebarMeetings = [];
			if (diffOn) {
				Object.keys(byDay).map((d) => ({ day: parseInt(d, 10), meets: byDay[d] || [] }))
					.sort((a, b) => a.day - b.day)
					.forEach(({ day, meets }) => meets.forEach((m) => sidebarMeetings.push({ day, m })));
			} else {
				Object.keys(byDay).forEach((d) => {
					(byDay[d] || []).forEach((m) => {
						if (String(m.rsvp_status || "") !== "declined" && m.status === "done") {
							sidebarMeetings.push({ day: parseInt(d, 10), m });
						}
					});
				});
				// 按「结束时间」降序：最近结束的会议排前面，避免只显示月初最早结束的旧会议
				sidebarMeetings.sort((a, b) => {
					const da = String(a.m.date || "") + " " + (a.m.meeting_end || a.m.time || "00:00");
					const db = String(b.m.date || "") + " " + (b.m.meeting_end || b.m.time || "00:00");
					return db.localeCompare(da);
				});
			}
			const meetColors = [C.accent, C.success, C.warning, C.danger];

			return h(
				"div",
				{ className: "tw-frame-page", style: S.page },
				h(
					"div",
					{ style: S.sideBar },
					h("div", { style: S.sectionLabel }, "快速导航"),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, dayView != null && dayView === mpIso(today) && S.menuItemActive), onClick: () => selectDate(mpIso(today)) },
						h("svg", { style: S.menuIcon, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.clock })),
						h("span", null, todayLabel),
						h("span", { style: S.countAccent }, todayCount)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, dayView != null && dayView === mpIso(tomorrow) && S.menuItemActive), onClick: () => selectDate(mpIso(tomorrow)) },
						h("svg", { style: S.menuIcon, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.calendar })),
						h("span", null, tomorrowLabel),
						h("span", { style: S.count }, tomorrowCount)
					),
					h(
						"button",
						{ style: Object.assign({}, S.menuItem, dayView == null && S.menuItemActive), onClick: backToMonth },
						h("svg", { style: Object.assign({}, S.menuIcon, dayView == null && S.menuIconActive), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.calendar })),
						h("span", null, "月历视图"),
						h("span", { style: S.count }, totalMeetings)
					),
					h("div", { style: Object.assign({}, S.sectionLabel, { paddingTop: 16 }) }, isCurrentMonth ? "本月会议" : "当月历史会议"),
					h(
						"div",
						null,
						sidebarMeetings.length === 0
							? h("div", { style: { padding: 8, fontSize: 12, color: C.text2 } }, isCurrentMonth ? "本月暂无会议" : "当月暂无会议")
							: (diffOn ? sidebarMeetings.slice(0, 3) : sidebarMeetings).map((it, idx) =>
									h(
										"button",
										{ key: it.m.id, style: Object.assign({}, S.menuItem, { fontSize: 13 }), onClick: () => selectDate(it.m.date, it.m.id) },
										h("span", { style: { width: 6, height: 6, borderRadius: "50%", background: meetColors[idx % 4], flexShrink: 0 } }),
										h(
											"div",
											{ style: { flex: 1, textAlign: "left", minWidth: 0 } },
											h("div", { style: { fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, it.m.title),
											h("div", { style: { fontSize: 11, color: C.text2, display: "flex", alignItems: "center", gap: 6 } },
												h("span", null, (String(it.m.date || "").split("-")[1] || mon) + "月" + (String(it.m.date || "").split("-")[2] || it.day) + "日 " + it.m.time),
												h("span", { style: { fontSize: 10, padding: "0 5px", borderRadius: 6, lineHeight: "15px", background: it.m.status === "now" ? tint(C.danger, 12) : C.hover, color: it.m.status === "now" ? C.danger : C.text1 } }, it.m.statusText)
											)
										)
									)
								)
					)
				),
				h(
					"div",
					{ style: S.right },
					err
						? h(
							"div",
							{ role: "alert", style: { marginBottom: 12, padding: "8px 12px", borderRadius: 8, background: tint(C.danger, 10), border: "1px solid " + tint(C.danger, 26), color: C.danger, fontSize: 12, display: "flex", alignItems: "center", gap: 8 } },
							h("span", { style: { flex: 1, minWidth: 0 } }, "会议接口异常：" + err + "（下方为上次加载的数据）"),
							h("button", { type: "button", onClick: load, style: { border: "1px solid " + tint(C.danger, 32), background: C.main, color: C.danger, fontSize: 12, fontWeight: 600, padding: "5px 12px", borderRadius: 6, cursor: "pointer", fontFamily: FONT } }, "重试")
						)
						: null,
					dayView == null
						? h(
								"div",
								null,
								h(
									"div",
									{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 } },
									h(
										"div",
										null,
										h("div", { style: { fontSize: 18, fontWeight: 600 } }, monthTitle),
										h("div", { style: { fontSize: 13, color: C.text2, marginTop: 2 } }, "点击任意日期查看当天详情")
									),
									h(
										"div",
										{ style: { display: "flex", gap: 8, alignItems: "center" } },
										h(Chip, { onClick: () => shift(-1) }, "‹"),
										h(Chip, { onClick: goToday }, "今天"),
										h(Chip, { onClick: () => shift(1) }, "›"),
										h(Chip, { active: true, onClick: openAdd }, "+ 新建")
									)
								),
								h(
									"div",
									{ style: Object.assign({}, S.card, { overflow: "hidden" }) },
									h(
										"div",
										{ style: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", borderBottom: "1px solid " + C.border, background: C.hover } },
										WEEK_DAYS.map((w) => h("div", { key: w, style: { padding: 10, textAlign: "center", fontSize: 12, fontWeight: 600, color: C.text2 } }, w))
									),
									h("div", { style: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)" } }, cells)
								)
							)
						: h(
								"div",
								null,
								h(
									"div",
									{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 } },
									h(
										"div",
										{ style: { display: "flex", alignItems: "center", gap: 12 } },
										h(Chip, { onClick: backToMonth }, "‹ 返回月历"),
										h(
											"div",
											null,
											h("div", { style: { fontSize: 18, fontWeight: 600 } }, selMon + "月" + selDay + "日 周" + WEEK_DAYS[(mpParse(dayView).getDay() + 6) % 7]),
											h("div", { style: { fontSize: 13, color: C.text2, marginTop: 2 } }, (todayIsCur && dayView === mpIso(today) ? "今天 · " : "") + (byDay[selDay] || []).length + " 场会议")
										)
									),
									h(Chip, { active: true, onClick: openAdd }, "+ 新建")
								),
								h(
									"div",
									{ style: Object.assign({}, S.card, { padding: 12, marginBottom: 20 }) },
									h("div", { style: { fontSize: 12, fontWeight: 600, color: C.text2, marginBottom: 12, padding: "0 4px" } }, stripTitle),
									h("div", { style: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 8 } }, strip)
								),
								h("div", { style: { fontSize: 14, fontWeight: 600, marginBottom: 12 } }, "当天日程"),
								h(
									"div",
									{ style: { position: "relative", paddingLeft: 72 } },
									dayList.length === 0
										? h(
												"div",
												{ style: { padding: 40, textAlign: "center", color: C.text2, background: C.hover, borderRadius: 12 } },
												h("div", { style: { fontSize: 14, marginBottom: 4 } }, "当天没有会议安排"),
												h("div", { style: { fontSize: 12 } }, "点击右上角「+ 新建」创建会议")
											)
										: h(
												"div",
												null,
												h("div", { style: { position: "absolute", left: 62, top: 0, bottom: 0, width: 2, background: C.border } }),
												(diffOn ? dayOpen : (byDay[selDay] || [])).map((m) => {
													let borderColor = C.border;
													let badgeBg = C.hover;
													let badgeColor = C.text1;
													let dotColor = C.text2;
													const isSelMeeting = m.id === selectedMeetingId;
													if (m.status === "now") {
														const nowMain = diffOn ? C.accent : C.danger;
														borderColor = nowMain;
														badgeBg = diffOn ? C.accentSoft : tint(C.danger, 12);
														badgeColor = nowMain;
														dotColor = nowMain;
													}
													if (isSelMeeting) borderColor = C.accent;
													return h(
														"div",
														{ key: m.id, style: { position: "relative", marginBottom: 20, opacity: m.status === "done" ? 0.7 : 1 } },
														h("div", { style: { position: "absolute", left: -72, top: 0, width: 56, textAlign: "right", fontSize: 12, color: m.status === "now" ? C.danger : C.text2, fontWeight: 500 } }, m.time),
														h("div", { style: { position: "absolute", left: -16, top: 4, width: 12, height: 12, borderRadius: "50%", background: dotColor, border: "2px solid " + C.main } }),
														h(
															"div",
															{ style: { background: isSelMeeting ? tint(C.accent, 8) : originBg(m.origin, C.accentSoft), border: "1px solid " + borderColor, borderRadius: 12, padding: 16 } },
															h(
																"div",
																{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 } },
																h(
													"div",
													{ style: { fontSize: 14, fontWeight: 600, color: C.text0, display: "flex", alignItems: "center", gap: 8, minWidth: 0 } },
													isSelMeeting ? h("span", { style: { color: C.accent, fontSize: 12, flexShrink: 0 }, title: "已选中该会议" }, "▶") : null,
													(m.status === "upcoming" && (m.rsvp_status === "待确认" || (m.attend === false && String(m.rsvp_status || "") !== "declined")))
														? h("span", { style: { fontSize: 11, padding: "2px 7px", background: tint(C.yellow, 16), color: C.yellow, borderRadius: 6, fontWeight: 600, flexShrink: 0 } }, "待确认")
														: null,
													h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, m.title)
												),
																h(
																	"span",
																	{ style: { display: "flex", gap: 8, alignItems: "center" } },
																	h("span", { style: { fontSize: 11, padding: "2px 8px", background: badgeBg, color: badgeColor, borderRadius: 10 } }, m.statusText),
																	h("span", { style: { fontSize: 11, color: C.accent, cursor: "pointer", marginRight: 10 }, onClick: () => openEdit(m) }, "编辑"),
																	h("span", { style: { fontSize: 11, color: C.text2, cursor: "pointer" }, onClick: () => remove(m.id) }, "删除"),
																		minutesEligible(m)
																			? h("span", { title: "为这场已结束且已参加的会议生成会议纪要", style: { fontSize: 11, color: C.accent, cursor: "pointer", whiteSpace: "nowrap" }, onClick: () => openMinutes(m) }, "生成会议纪要")
																			: null
																)
															),
															h("div", { style: { fontSize: 12, color: C.text2, marginBottom: 12 } }, esc(m.duration) + " · " + esc(m.location)),
														 h(
																"div",
																{ style: { display: "flex", gap: 16, alignItems: "center", fontSize: 12, color: C.text1 } },
																h(
																	"span",
																	{ style: { display: "flex", gap: 4, alignItems: "center" } },
																	h(
																		"svg",
																		{ width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
																		h("path", { d: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" }),
																		h("circle", { cx: 9, cy: 7, r: 4 }),
																		h("path", { d: "M23 21v-2a4 4 0 0 0-3-3.87" }),
																		h("path", { d: "M16 3.13a4 4 0 0 1 0 7.75" })
																	),
																	m.participants + " 人参会"
																),
																		(m.status === "done" || m.status === "now") ? null : m.rsvp_status === "declined"
																			? h("span", { style: { marginLeft: "auto", fontSize: 11.5, color: C.text2 } }, "已拒绝")
																			: m.attend === false
																				? h("span", { style: { marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" } },
																					h("span", { style: { border: "1px solid " + C.text0, color: C.text0, background: "transparent", padding: "4px 13px", borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }, onClick: () => setAttend(m.id, true) }, "参加"),
																					h("span", { style: { border: "1px solid " + C.danger, color: C.danger, padding: "4px 13px", borderRadius: 6, fontSize: 13, fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap" }, onClick: () => setAttend(m.id, false) }, "拒绝")
																				)
																			: h("span", { title: "把这场会的跟进项加入待办", style: { marginLeft: "auto", fontSize: 11.5, color: C.accent, cursor: "pointer" }, onClick: () => todoFromMeeting(m) }, "生成待办 →")
															)
														)
													);
												}),
											diffOn ? doneNode : null
											)
								)
							)
				),
				h(
					Modal,
					{ open: modal, title: editId ? (editLocked ? "查看会议" : "编辑会议") : "新建会议", onClose: closeMeetingModal, style: { width: 620 } },
					editLocked ? h("div", { style: { marginBottom: 12, padding: "10px 12px", borderRadius: 8, background: tint(C.warning, 10), color: C.warning, fontSize: 12, lineHeight: 1.6 } }, "会议已开始或结束，所有信息仅可查看。") : null,
					!editLocked ? h(Field, { label: "智能识别（可选）" },
						h("div", { style: { display: "flex", gap: 8 } },
							h("input", { style: Object.assign({}, S.input, { flex: 1 }), maxLength: 300, placeholder: "粘贴一句话，如「明天下午3点在807会议室开周会」", value: form.raw, onChange: (e) => setForm((f) => Object.assign({}, f, { raw: e.target.value })) }),
							h(Btn, { onClick: () => recognize(form.raw) }, "识别")
						)
					) : null,
					editId && form.rsvp_status ? h(Field, { label: "参会状态（只读）" }, h("div", { style: { fontSize: 14, color: C.text1, lineHeight: "32px" } }, form.rsvp_status)) : null,
					h(Field, { label: "会议主题（必填）" }, h("input", { style: S.input, disabled: editLocked, maxLength: 60, placeholder: "例如 产品规划会", value: form.title, onChange: (e) => setForm((f) => Object.assign({}, f, { title: e.target.value })) })),
					h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 } },
						h(Field, { label: "日期（必填）" }, h("input", { style: S.input, disabled: editLocked, type: "date", value: form.date, onChange: (e) => setForm((f) => Object.assign({}, f, { date: e.target.value })) })),
						h(Field, { label: "开始时间" }, h("input", { style: S.input, disabled: editLocked, type: "time", value: form.time, onChange: (e) => setForm((f) => Object.assign({}, f, { time: e.target.value })) })),
						h(Field, { label: "结束时间" }, h("input", { style: S.input, disabled: editLocked, type: "time", value: form.meeting_end, onChange: (e) => setForm((f) => Object.assign({}, f, { meeting_end: e.target.value })) }))
					),
					h("div", { style: { marginBottom: 12 } },
						h("label", { style: S.fieldLabel }, "会议地点"),
						h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 } },
							h(MeetingItemList, { label: "会议室", values: form.meeting_rooms, disabled: editLocked, placeholder: "例如 408 会议室", addLabel: "增加会议室", onChange: (items) => setForm((f) => Object.assign({}, f, { meeting_rooms: items })) }),
							h("div", null,
								h(MeetingItemList, { label: "线上会议号", values: form.online_meeting_ids, disabled: editLocked, placeholder: "已有或新建后回填的会议号", addLabel: "增加会议号", onChange: (items) => setForm((f) => Object.assign({}, f, { online_meeting_ids: items })) }),
								!editLocked ? h("div", { style: { display: "flex", justifyContent: "flex-start", margin: "4px 0 12px" } }, h(Btn, { primary: true, onClick: openTencent, style: { minWidth: 136, justifyContent: "center", fontWeight: 600, boxShadow: "0 2px 8px rgba(51,112,255,.18)" } }, "新建腾讯会议")) : null
							)
						)
					),
					h("div", { style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 } },
						h(Field, { label: "参会人数" }, h("input", { style: S.input, disabled: editLocked, type: "number", min: 1, max: 1000, value: form.participants, onChange: (e) => setForm((f) => Object.assign({}, f, { participants: e.target.value })) })),
						h(Field, { label: "是否确认参加" }, h("select", { style: S.select, disabled: editLocked, value: form.attend, onChange: (e) => setForm((f) => Object.assign({}, f, { attend: e.target.value })) }, h("option", { value: "yes" }, "是"), h("option", { value: "no" }, "否")))
					),
					h("div", { style: { margin: "2px 0 12px" } },
						h("label", { style: { display: "flex", alignItems: "center", gap: 8, color: C.text0, fontSize: 13, cursor: editLocked ? "default" : "pointer" } },
							h("input", { type: "checkbox", checked: !!form.notify, disabled: editLocked, onChange: (e) => { const checked = e.target.checked; setForm((f) => Object.assign({}, f, { notify: checked })); if (checked) loadNoteContacts(); } }),
							h("span", null, "通知其他参会人员")
						),
						form.notify ? h("div", { style: { marginTop: 10, padding: 12, border: "1px solid " + C.borderLight, borderRadius: 10, background: C.main } },
							h("div", { style: { marginBottom: 10, padding: "6px 8px", borderRadius: 8, background: C.hover } },
								h("label", { style: Object.assign({}, S.fieldLabel, { fontSize: 12, marginBottom: 4 }) }, "选择常用联系人（非必填）"),
								h("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" } },
									h("select", {
										style: Object.assign({}, S.select, { flex: "1 1 180px", minWidth: 0, height: 32, padding: "4px 8px", fontSize: 12 }),
										value: contactChoice,
										disabled: editLocked || contactsLoading || !noteContacts.length,
										onChange: (e) => setContactChoice(e.target.value)
									},
										h("option", { value: "" }, ""),
										noteContacts.map((contact) => h("option", { key: contact.email, value: contact.email, disabled: cleanMeetingItems(inviteeRows.concat(ccRows)).some((value) => meetingEmail(value).toLowerCase() === contact.email.toLowerCase()) }, contact.name + "（" + contact.email + "）"))
									),
									h(Btn, { disabled: editLocked || contactsLoading || !contactChoice, onClick: () => addNoteContact("to"), style: { flexShrink: 0, padding: "5px 10px", fontSize: 12 } }, "添加参会人"),
									h(Btn, { disabled: editLocked || contactsLoading || !contactChoice, onClick: () => addNoteContact("cc"), style: { flexShrink: 0, padding: "5px 10px", fontSize: 12 } }, "添加抄送人"),
									h(Btn, { disabled: editLocked || contactsLoading, onClick: loadNoteContacts, style: { flexShrink: 0, padding: "5px 10px", fontSize: 12 }, title: "重新读取笔记最新内容" }, contactsLoading ? "读取中…" : "刷新")
								),
								contactsMessage ? h("div", { style: { marginTop: 4, color: C.text2, fontSize: 11, lineHeight: 1.4 } }, contactsMessage) : null
							),
							h(MeetingItemList, { label: "参会人（非必填，可多位）", values: inviteeRows, disabled: editLocked, type: "email", inputMode: "email", placeholder: "选择联系人，或输入邮箱", addLabel: "增加参会人", onChange: setInviteeRows }),
							h("div", { style: { marginTop: 10 } }, h(MeetingItemList, { label: "抄送人（非必填，可多位）", values: ccRows, disabled: editLocked, type: "email", inputMode: "email", placeholder: "选择联系人，或输入邮箱", addLabel: "增加抄送人", onChange: setCcRows })),
							duplicateMeetingEmail(inviteeRows.concat(ccRows)) ? h("div", { style: { marginTop: 6, color: C.danger, fontSize: 12, lineHeight: 1.5 } }, "同一联系人只能放在参会人或抄送人其中一处：" + duplicateMeetingEmail(inviteeRows.concat(ccRows))) : null
						) : null
					),
					h("div", { style: S.footRow },
						h(Btn, { onClick: closeMeetingModal }, editLocked ? "关闭" : "取消"),
						!editLocked ? h(Btn, { primary: true, onClick: save }, editId ? "保存" : "创建") : null
					)
				),
				h(
					Modal,
					{ open: tencentOpen, title: "新建腾讯会议", onClose: () => !creating && setTencentOpen(false) },
					h("div", { style: { marginBottom: 12, padding: 10, borderRadius: 8, background: C.hover, color: C.text1, fontSize: 12, lineHeight: 1.7 } },
						h("div", null, form.title || "未填写会议主题"),
						h("div", null, (form.date || "未选择日期") + " " + (form.time || "09:00") + (form.meeting_end ? " - " + form.meeting_end : ""))
					),
					h("div", { style: { fontSize: 12, color: C.text2, marginTop: 10 } }, "此处仅创建腾讯会议并回填会议号；通知联系人由主表单统一管理。"),
					h("div", { style: S.footRow },
						h(Btn, { disabled: creating, onClick: () => setTencentOpen(false) }, "取消"),
						h(Btn, { primary: true, disabled: creating, onClick: scheduleTencent }, creating ? "建会中…" : "确认新建")
					)
				),
				minutesMeeting ? h(MinutesModal, { meeting: minutesMeeting, onClose: () => setMinutesMeeting(null), onChanged: () => load(month) }) : null
			);
		}

		// ===== 笔记：Markdown 富文本（v4.0）=====
		// 之前正文是一段裸 textarea，列表里的"预览"是对源码前 24 个字符硬截断。现在：
		//   1) content 仍是纯文本，但新笔记按 Markdown 存（format="markdown"），老笔记 format="text" 仍按纯文本渲染；
		//   2) 读态用插件自带的 Markdown 渲染（标题/列表/表格/代码/粗斜体/链接/图片/任务清单/引用），
		//      写态是 textarea + 工具栏 —— 不引第三方编辑器，插件继续保持零依赖直发；
		//   3) 自动保存（900ms 防抖）+ localStorage 草稿 + rev 冲突提示（AI 刚写过同一篇时不会再被静默覆盖）；
		//   4) 标签、置顶、搜索、大纲、版本历史、图片粘贴上传、勾选清单转待办、笔记内链到待办/会议。
		const DRAFT_PREFIX = "tidywork.draft.";
		const MD_CSS = [
			".tw-md{font-size:14px;line-height:1.78;color:var(--dsw-alias-label-primary,#1f2329);word-break:break-word;overflow-wrap:anywhere}",
			".tw-md h1,.tw-md h2,.tw-md h3,.tw-md h4,.tw-md h5,.tw-md h6{margin:20px 0 10px;font-weight:600;line-height:1.35;color:var(--dsw-alias-label-primary,#1f2329)}",
			".tw-md h1{font-size:24px}.tw-md h2{font-size:20px}.tw-md h3{font-size:17px}.tw-md h4,.tw-md h5,.tw-md h6{font-size:15px}",
			".tw-md p{margin:10px 0}",
			".tw-md a{color:var(--tw-accent,#3370ff);text-decoration:none}.tw-md a:hover{text-decoration:underline}",
			".tw-md code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f2329) 7%,transparent);padding:2px 5px;border-radius:4px}",
			".tw-md pre{position:relative;background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f2329) 6%,transparent);border:1px solid var(--dsw-alias-border-l1,#f0f0f0);border-radius:8px;padding:12px 14px;margin:12px 0;overflow:auto}",
			".tw-md pre code{background:none;padding:0;font-size:12.5px;line-height:1.6;white-space:pre}",
			".tw-md .tw-copy{position:absolute;top:8px;right:8px;font-size:11px;padding:2px 8px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2,#e5e6eb);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#646a73);cursor:pointer;opacity:0;transition:opacity .15s;font-family:inherit}",
			".tw-md pre:hover .tw-copy{opacity:1}",
			".tw-md table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}",
			".tw-md th,.tw-md td{border:1px solid var(--dsw-alias-border-l2,#e5e6eb);padding:6px 10px;text-align:left;vertical-align:top}",
			".tw-md th{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f2329) 6%,transparent);font-weight:600}",
			".tw-md blockquote{margin:12px 0;padding:2px 0 2px 12px;border-left:3px solid var(--dsw-alias-border-l2,#e5e6eb);color:var(--dsw-alias-label-secondary,#646a73)}",
			".tw-md ul,.tw-md ol{margin:8px 0;padding-left:22px}",
			".tw-md li{margin:3px 0}",
			".tw-md li.tw-task{list-style:none;margin-left:-22px;display:flex;gap:8px;align-items:flex-start}",
			".tw-md .tw-check{width:15px;height:15px;flex:0 0 auto;margin-top:4px;border:1px solid var(--dsw-alias-border-l2,#e5e6eb);border-radius:4px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;line-height:1;color:transparent;cursor:pointer;background:transparent}",
			'.tw-md .tw-check[data-check="1"]{background:var(--tw-accent,#3370ff);border-color:var(--tw-accent,#3370ff);color:#fff}',
			".tw-md img{max-width:100%;border-radius:8px;margin:10px 0;display:block}",
			".tw-md hr{border:none;border-top:1px solid var(--dsw-alias-border-l1,#f0f0f0);margin:18px 0}",
			".tw-plain{white-space:pre-wrap;font-size:14px;line-height:1.78;word-break:break-word}",
			".tw-tool{display:inline-flex;align-items:center;padding:4px 9px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#646a73);font-size:12.5px;cursor:pointer;font-family:inherit;line-height:1.5}",
			".tw-tool:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f2329) 6%,transparent);color:var(--dsw-alias-label-primary,#1f2329)}",
			".tw-live-b{cursor:text;border-radius:6px}",
			".tw-live-b:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f2329) 4%,transparent)}",
			".tw-live-empty{color:var(--dsw-alias-label-tertiary,#8f959e);font-size:13px;padding:20px 0;cursor:text}",
			".tw-live .tw-live-ta::placeholder{color:var(--dsw-alias-label-tertiary,#8f959e)}",
			".tw-live .tw-live-ta{font-size:14px}"
		].join("");

		/** Markdown 渲染样式一次性注入 head；DSH 重建 head 后由 applyBranding 的观察器补回。 */
		function ensureMdCss() {
			if (document.getElementById("tidywork-md-css")) return;
			const st = document.createElement("style");
			st.id = "tidywork-md-css";
			st.textContent = MD_CSS;
			document.head.appendChild(st);
		}

		function mdEscape(s) {
			return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
		}

		/** 链接白名单：内链 todo:/meeting:、站内相对路径、http(s)、mailto；其余（javascript/data 等）不渲染。 */
		function mdUrl(u) {
			const s = String(u || "").trim();
			if (!s) return "";
			if (/^(todo|meeting):/i.test(s)) return s;
			if (s.startsWith("/")) return s;
			if (/^(https?:|mailto:)/i.test(s)) return s;
			return "";
		}

		function mdImgUrl(u) {
			const s = String(u || "").trim();
			if (s.startsWith("/") && !s.startsWith("//")) return location.origin + s;
			if (/^https?:/i.test(s)) return s;
			return "";
		}

		/** 行内语法：代码 > 图片 > 链接 > 强调。代码先占位，避免后续替换破坏已生成的标签。 */
		function mdInline(raw) {
			const slots = [];
			let s = String(raw == null ? "" : raw);
			s = s.replace(/`([^`]+)`/g, (m, code) => {
				slots.push("<code>" + mdEscape(code) + "</code>");
				return "\u0000" + (slots.length - 1) + "\u0001";
			});
			s = mdEscape(s);
			s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (m, alt, url) => {
				const src = mdImgUrl(url.replace(/&amp;/g, "&"));
				if (!src) return "";
				return '<img src="' + mdEscape(src) + '" alt="' + alt + '" loading="lazy" />';
			});
			s = s.replace(/\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (m, text, url) => {
				const u = url.replace(/&amp;/g, "&");
				if (/^(todo|meeting):/i.test(u)) {
					const kind = u.split(":")[0].toLowerCase();
					return '<a href="#" data-tw-link="1" data-kind="' + kind + '" data-id="' + mdEscape(u.slice(kind.length + 1)) + '">' + text + "</a>";
				}
				const safe = mdUrl(u);
				if (!safe) return text;
				return '<a href="' + mdEscape(safe) + '" target="_blank" rel="noopener noreferrer">' + text + "</a>";
			});
			s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
			s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
			s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
			s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
			return s.replace(/\u0000(\d+)\u0001/g, (m, i) => slots[Number(i)] || "");
		}

		const MD_LIST = /^\s*(?:[-*+]|\d+\.)\s+/;
		const MD_BLOCK = /^ {0,3}(?:#{1,6}\s|>|```)/;

		/** 极简 GFM 渲染（纯字符串输出，全部文本已转义，不走 innerHTML 注入）。plain=true 时按纯文本展现。
		 *  opt.baseLine  —— 这段内容在原文档里的起始行号（任务清单的 data-line 要用全局行号）
		 *  opt.hnStart   —— 这段内容之前的标题数（标题 id/data-h 用全文序号，大纲才找得到）
		 *  opt.idPrefix  —— 标题 id 前缀（分块渲染时每块各用各的，避免 id 重复 */
		function mdToHtml(md, plain, opt) {
			const o = opt || {};
			const base = o.baseLine || 0;
			const pre = o.idPrefix || "tw-h-";
			const src = String(md == null ? "" : md).replace(/\r\n?/g, "\n");
			if (plain) return '<div class="tw-plain">' + mdEscape(src).replace(/\n/g, "<br />") + "</div>";
			const lines = src.split("\n");
			const out = [];
			let i = 0;
			let hn = o.hnStart || 0;
			while (i < lines.length) {
				const line = lines[i];
				if (!line.trim()) { i += 1; continue; }
				const fence = line.match(/^ {0,3}```\s*([\w+#.-]*)\s*$/);
				if (fence) {
					const lang = fence[1] || "";
					const buf = [];
					i += 1;
					while (i < lines.length && !/^ {0,3}```/.test(lines[i])) buf.push(lines[i++]);
					i += 1;
					out.push("<pre><code" + (lang ? ' data-lang="' + mdEscape(lang) + '"' : "") + ">" + mdEscape(buf.join("\n")) + '</code><button class="tw-copy" type="button">复制</button></pre>');
					continue;
				}
				const head = line.match(/^ {0,3}(#{1,6})\s+(.*)$/);
				if (head) {
					const lv = head[1].length;
					hn += 1;
					out.push("<h" + lv + ' id="' + pre + hn + '" data-h="' + hn + '">' + mdInline(head[2].replace(/\s+#+\s*$/, "")) + "</h" + lv + ">");
					i += 1;
					continue;
				}
				if (/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push("<hr />"); i += 1; continue; }
				if (/^ {0,3}>/.test(line)) {
					const buf = [];
					while (i < lines.length && /^ {0,3}>/.test(lines[i])) buf.push(lines[i++].replace(/^ {0,3}> ?/, ""));
					out.push("<blockquote>" + mdToHtml(buf.join("\n"), false) + "</blockquote>");
					continue;
				}
				if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].indexOf("-") >= 0) {
					const split = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
					const headCells = split(lines[i]);
					const aligns = split(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
					i += 2;
					const rows = [];
					while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(split(lines[i++]));
					let t = "<table><thead><tr>";
					headCells.forEach((c, k) => { t += "<th" + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : "") + ">" + mdInline(c) + "</th>"; });
					t += "</tr></thead><tbody>";
					rows.forEach((r) => {
						t += "<tr>";
						headCells.forEach((c, k) => { t += "<td>" + mdInline(r[k] == null ? "" : r[k]) + "</td>"; });
						t += "</tr>";
					});
					out.push(t + "</tbody></table>");
					continue;
				}
				if (MD_LIST.test(line)) {
					const items = [];
					while (i < lines.length && MD_LIST.test(lines[i])) {
						const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
						items.push({ indent: m[1].replace(/\t/g, "  ").length, ordered: /\d+\./.test(m[2]), text: m[3], line: i });
						i += 1;
					}
					let html = "";
					const stack = [];
					for (const it of items) {
						let depth = it.indent >= 4 ? 2 : it.indent >= 2 ? 1 : 0;
						depth += 1;
						if (depth > stack.length + 1) depth = stack.length + 1;
						while (stack.length && (stack.length > depth || (stack.length === depth && stack[stack.length - 1].ordered !== it.ordered))) {
							html += stack.pop().ordered ? "</ol>" : "</ul>";
						}
						if (stack.length < depth) {
							html += it.ordered ? "<ol>" : "<ul>";
							stack.push({ ordered: it.ordered });
						}
						const task = it.text.match(/^\[([ xX])\]\s+(.*)$/);
						if (task) {
							const on = task[1].toLowerCase() === "x";
							html += '<li class="tw-task"><span class="tw-check" data-check="' + (on ? 1 : 0) + '" data-line="' + (it.line + base) + '" role="checkbox" aria-checked="' + (on ? "true" : "false") + '">✓</span><span>' + mdInline(task[2]) + "</span></li>";
						} else {
							html += "<li>" + mdInline(it.text) + "</li>";
						}
					}
					while (stack.length) html += stack.pop().ordered ? "</ol>" : "</ul>";
					out.push(html);
					continue;
				}
				const buf = [];
				while (i < lines.length && lines[i].trim() && !MD_BLOCK.test(lines[i]) && !MD_LIST.test(lines[i]) && !/^\s*\|/.test(lines[i]) && !/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])) {
					buf.push(lines[i++]);
				}
				if (!buf.length) buf.push(lines[i++]);
				out.push("<p>" + mdInline(buf.join("\n")).replace(/\n/g, "<br />") + "</p>");
			}
			return out.join("\n");
		}

		const MD_IS_FENCE = (l) => /^ {0,3}(?:```|~~~)/.test(l);
		const MD_IS_HEAD = (l) => /^ {0,3}#{1,6}\s/.test(l);
		const MD_IS_QUOTE = (l) => /^ {0,3}>/.test(l);
		const MD_IS_LI = (l) => /^\s*(?:[-*+]|\d+\.)\s+/.test(l);
		const MD_IS_TABLE = (l) => /^\s*\|/.test(l);
		const MD_IS_HR = (l) => /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l);

		/** 把 Markdown 源码切成"块"（即时渲染按块编辑的最小单位）。
		 *  返回 [{start,end,hn}]：start/end 为源码行号（含），hn 为块之前的标题数。 */
		function mdBlocks(src) {
			const lines = String(src == null ? "" : src).split("\n");
			const out = [];
			let hn = 0;
			let i = 0;
			while (i < lines.length) {
				const l = lines[i];
				if (!l.trim()) { i += 1; continue; }
				if (MD_IS_FENCE(l)) {
					let j = i + 1;
					while (j < lines.length && !MD_IS_FENCE(lines[j])) j += 1;
					const end = j < lines.length ? j : lines.length - 1;
					out.push({ start: i, end, hn });
					i = end + 1;
					continue;
				}
				if (MD_IS_TABLE(l) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].indexOf("-") >= 0) {
					let j = i + 2;
					while (j < lines.length && MD_IS_TABLE(lines[j]) && lines[j].trim()) j += 1;
					out.push({ start: i, end: j - 1, hn });
					i = j;
					continue;
				}
				if (MD_IS_HEAD(l)) { out.push({ start: i, end: i, hn }); hn += 1; i += 1; continue; }
				if (MD_IS_HR(l)) { out.push({ start: i, end: i, hn }); i += 1; continue; }
				if (MD_IS_QUOTE(l)) {
					let j = i + 1;
					while (j < lines.length && MD_IS_QUOTE(lines[j])) j += 1;
					out.push({ start: i, end: j - 1, hn });
					i = j;
					continue;
				}
				if (MD_IS_LI(l)) {
					let j = i + 1;
					while (j < lines.length && (MD_IS_LI(lines[j]) || (/^\s{2,}/.test(lines[j]) && lines[j].trim()))) j += 1;
					out.push({ start: i, end: j - 1, hn });
					i = j;
					continue;
				}
				let j = i + 1;
				while (j < lines.length && lines[j].trim() && !MD_IS_FENCE(lines[j]) && !MD_IS_HEAD(lines[j]) && !MD_IS_QUOTE(lines[j]) && !MD_IS_LI(lines[j]) && !MD_IS_TABLE(lines[j]) && !MD_IS_HR(lines[j])) j += 1;
				out.push({ start: i, end: j - 1, hn });
				i = j;
			}
			return out;
		}

		/** 渲染后的可见字符位置 → 源码位置：跳过 #、-、*、`、|、链接括号等标记字符。 */
		function mdRawOffset(raw, vis) {
			const s = String(raw == null ? "" : raw);
			let ri = 0;
			let vi = 0;
			const lineStart = () => ri === 0 || s.charAt(ri - 1) === "\n";
			while (ri < s.length && vi < vis) {
				const rest = s.slice(ri);
				if (lineStart()) {
					const m = rest.match(/^(?:#{1,6}\s+|> |- \[[ xX]\] |[-*+]\s+|\d+\.\s+|```[\w+#.-]*\s*\n)/);
					if (m) { ri += m[0].length; continue; }
				}
				if (rest.charAt(0) === "|") { ri += 1; continue; }
				if (rest.startsWith("**") || rest.startsWith("__") || rest.startsWith("~~")) { ri += 2; continue; }
				if (rest.charAt(0) === "*" || rest.charAt(0) === "_" || rest.charAt(0) === "`") { ri += 1; continue; }
				if (rest.startsWith("](")) {
					const m2 = rest.match(/^\]\([^)]*\)/);
					if (m2) { ri += m2[0].length; continue; }
				}
				if (rest.startsWith("![")) { ri += 2; continue; }
				if (rest.charAt(0) === "[") { ri += 1; continue; }
				if (rest.charAt(0) === "\n") { ri += 1; continue; }
				ri += 1;
				vi += 1;
			}
			return ri;
		}

		/** 去 Markdown 标记（与 server 的 mdPlain 同口径），用于实时字数统计。 */
		function mdPlainClient(src) {
			return String(src == null ? "" : src)
				.replace(/```[\w+#.-]*\n([\s\S]*?)```/g, "$1")
				.replace(/`([^`]*)`/g, "$1")
				.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
				.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
				.replace(/^ {0,3}#{1,6}\s+/gm, "")
				.replace(/^ {0,3}> ?/gm, "")
				.replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, "")
				.replace(/\|/g, " ")
				.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
				.replace(/\[[ xX]\]\s*/g, "")
				.replace(/[*_~]{1,3}/g, "")
				.replace(/\s+/g, " ")
				.trim();
		}

		/** 光标处插入：有选区就用 before/after 包裹，否则插入 ph 占位并选中它。 */
		function mdApply(value, start, end, before, after, ph) {
			const sel = value.slice(start, end);
			const body = sel || ph || "";
			const next = value.slice(0, start) + before + body + after + value.slice(end);
			const s = start + before.length;
			return { next, start: s, end: s + body.length };
		}

		/** 给选区覆盖的每一行加/去前缀（标题 / 列表 / 引用 / 待办共用）。 */
		function mdPrefix(value, start, end, prefix) {
			const ls = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
			let le = value.indexOf("\n", end);
			if (le < 0) le = value.length;
			const lines = value.slice(ls, le).split("\n");
			const strip = (l) => l.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, "");
			const all = lines.every((l) => l.startsWith(prefix) || !l.trim());
			const nextLines = lines.map((l) => (all ? l.slice(prefix.length) : prefix + strip(l)));
			const block = nextLines.join("\n");
			return { next: value.slice(0, ls) + block + value.slice(le), start: ls, end: ls + block.length };
		}

		/** 毫秒时间戳 → 本地 ISO（YYYY-MM-DDTHH:MM），喂给现有的 relTime。 */
		function stampOf(ts) {
			const d = new Date(Number(ts) || Date.now());
			const p = (n) => String(n).padStart(2, "0");
			return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
		}

		function splitTags(v) {
			return String(v == null ? "" : v).split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 8);
		}

		// M06：并行 Vditor 编辑器外壳。受控数据仍由 NotesPage 的 content 状态持有；
		// 本组件只负责挂载/销毁实例、把输入回写、把外部内容同步进来、内链点击委派与失败回退。
		// 不替换 legacy：卸载即销毁实例，legacy 四态原样保留。
		function NoteVditorEditor(props) {
			const hostRef = useRef(null);
			const vdRef = useRef(null);
			const pushRef = useRef(false);
			const valueRef = useRef(props.value);
			valueRef.current = props.value;
			const [failed, setFailed] = useState(false);
			// 渲染层增强（画廊 / 表格公式 / 灯箱）的绑定句柄，卸载与正文重绘时滚替换
			const enhanceRef = useRef(null);
			const rootRef = useRef(null);

			/** 正文根节点换了就重挂增强：Vditor 重渲染会换掉 .vditor-reset。 */
			const bindEnhance = (host) => {
				if (!host || typeof host.querySelector !== "function") return;
				const root = host.querySelector(".vditor-ir > .vditor-reset") || host.querySelector(".vditor-reset");
				if (!root || root === rootRef.current) return;
				if (enhanceRef.current) { try { enhanceRef.current(); } catch (e) {} enhanceRef.current = null; }
				if (rootRef.current) twLightbox.unbind(rootRef.current);
				rootRef.current = root;
				enhanceRef.current = twEnhanceNote(root);
				twLightbox.bind(root);
			};

			useEffect(() => {
				let alive = true;
				loadVditor()
					.then((Vditor) => {
						if (!alive || !hostRef.current) return;
						ensureVdCss();
						const dark = Boolean(document.body && typeof document.body.hasAttribute === "function" && document.body.hasAttribute("data-ds-dark-theme"));
						pushRef.current = true;
						vdRef.current = new Vditor(hostRef.current, {
							cdn: VD_BASE,
							mode: "ir",
							value: String(valueRef.current == null ? "" : valueRef.current),
							height: "100%",
							icon: "ant",
							toolbar: [],
							counter: { enable: false },
							cache: { enable: false },
							resize: { enable: false },
							outline: { enable: false },
							tab: "\t",
							placeholder: "开始写…",
							theme: dark ? "dark" : "classic",
							preview: {
								delay: 120,
								theme: { current: dark ? "dark" : "light", path: VD_BASE + "/dist/css/content-theme" },
								hljs: { style: dark ? "atom-one-dark" : "github", lineNumber: false },
								markdown: { sanitize: true, toc: false }
							},
							input: (v) => { if (pushRef.current) return; if (props.onChange) props.onChange(v); },
							after: () => { pushRef.current = false; bindEnhance(hostRef.current); }
						});
						const host = hostRef.current;
						if (host && typeof host.addEventListener === "function") host.addEventListener("click", (e) => {
							const t = e.target;
							if (!t || !t.closest) return;
							const a = t.closest('a[href^="todo:"],a[href^="meeting:"]');
							if (a) {
								e.preventDefault();
								const href = a.getAttribute("href") || "";
								const kind = href.indexOf("meeting:") === 0 ? "meeting" : "todo";
								if (props.openPanel) props.openPanel(kind === "meeting" ? "tidywork-meetings" : "tidywork-todos");
							}
						});
					})
					.catch((error) => {
						if (!alive) return;
						setFailed(true);
						if (props.onFallback) props.onFallback(error);
					});
				return () => {
					alive = false;
					if (enhanceRef.current) { try { enhanceRef.current(); } catch (e) {} enhanceRef.current = null; }
					if (rootRef.current) { twLightbox.unbind(rootRef.current); rootRef.current = null; }
					twLightbox.close();
					if (vdRef.current) { try { vdRef.current.destroy(); } catch (e) {} vdRef.current = null; }
				};
			}, []);

			// 外部内容变化（加载笔记 / 版本恢复 / 草稿恢复）同步进实例；回写输入时 pushRef 已挡住回环。
			useEffect(() => {
				if (!vdRef.current) return;
				let cur = "";
				try { cur = vdRef.current.getValue(); } catch (e) { cur = ""; }
				if (cur !== String(props.value == null ? "" : props.value)) {
					pushRef.current = true;
					try { vdRef.current.setValue(props.value || ""); } catch (e) {}
					pushRef.current = false;
					bindEnhance(hostRef.current);
				}
			}, [props.value]);

			if (failed) {
				return h("div", { style: { flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "center", color: C.text2, fontSize: 13, padding: 24 } }, "Vditor 资源不可用，已切回当前编辑器");
			}
			return h("div", { id: "tw-note-vditor", ref: hostRef, style: { flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" } });
		}

		function NotesPage(props) {
			const [notes, setNotes] = useState([]);
			const [current, setCurrent] = useState(null);
			const [title, setTitle] = useState("");
			const [content, setContent] = useState("");
			const [format, setFormat] = useState("text");
			const [tagsText, setTagsText] = useState("");
			const [pinned, setPinned] = useState(false);
			const [rev, setRev] = useState(0);
			const [mode, setMode] = useState("live");
			const [blocks, setBlocks] = useState([]);
			const [act, setAct] = useState(null);
			const [query, setQuery] = useState("");
			const [dirty, setDirty] = useState(false);
			const [saving, setSaving] = useState(false);
			const [conflict, setConflict] = useState(null);
			const [draft, setDraft] = useState(null);
			const [histOpen, setHistOpen] = useState(false);
			const [versions, setVersions] = useState([]);
			const [linkOpen, setLinkOpen] = useState(false);
			const [linkItems, setLinkItems] = useState({ todos: [], meetings: [] });
			// 编辑器选择以 localStorage 偏好为准（缺省 vditor）；tick 只用来触发一次重渲染。
			const [edTick, setEdTick] = useState(0);
			const edKind = readNoteEditorPref();

			const taRef = useRef(null);
			const previewRef = useRef(null);
			const fileRef = useRef(null);
			const caretRef = useRef(null);
			const actRef = useRef(null);
			const liveCaretRef = useRef(null);
			const live = useRef({});
			live.current = { current, title, content, format, tagsText, pinned, rev, dirty };
			const diffOn = uiDiffOn();
			// 4.8.55 起 Vditor 是 Markdown 笔记的默认编辑器（偏好缺省即 vditor）；纯文本笔记保持 legacy。
			// 不再受 M06 差异开关约束：开关只决定是否出现「当前 / Vditor」切换入口之外的附加信息。
			const useVditor = edKind === "vditor" && format === "markdown";
			const chooseEditor = (kind) => {
				if (kind === "vditor" && format !== "markdown") { toast("纯文本笔记请使用当前编辑器"); return; }
				try { localStorage.setItem(NOTE_EDITOR_KEY, kind); } catch (e) {}
				setEdTick(edTick + 1);
			};
			const fallbackToLegacy = () => {
				try { localStorage.setItem(NOTE_EDITOR_KEY, "current"); } catch (e) {}
				setEdTick(edTick + 1);
				toast("Vditor 不可用，已切回当前编辑器");
			};

			const plainLen = mdPlainClient(content).replace(/\s+/g, "").length;
			const headings = useMemo(() => {
				const out = [];
				String(content).split("\n").forEach((l, idx) => {
					const m = l.match(/^ {0,3}(#{1,6})\s+(.*)$/);
					if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`~]/g, "").trim(), idx, ord: out.length + 1 });
				});
				return out;
			}, [content]);
			const outlineVisible = headings.length >= 2 && mode !== "edit";

			useEffect(() => { ensureMdCss(); }, []);

			/** 即时渲染：只在"没有正在编辑的块"时按源码重算分块，打字期间保持结构稳定。 */
			useEffect(() => {
				if (mode !== "live" || act) return;
				setBlocks(mdBlocks(content));
			}, [content, mode, act]);

			/** 块被激活后：聚焦、还原光标、按内容撑高。 */
			useEffect(() => {
				if (!act || !actRef.current) return;
				const ta = actRef.current;
				if (document.activeElement !== ta) ta.focus();
				const c = liveCaretRef.current;
				if (c && c.off != null) {
					const off = Math.min(c.off, ta.value.length);
					ta.selectionStart = off;
					ta.selectionEnd = off;
					liveCaretRef.current = null;
				}
				ta.style.height = "auto";
				ta.style.height = ta.scrollHeight + "px";
				if (typeof ta.scrollIntoView === "function") {
					const box = previewRef.current;
					const top = ta.getBoundingClientRect().top;
					const bTop = box ? box.getBoundingClientRect().top : 0;
					const bBottom = box ? box.getBoundingClientRect().bottom : 0;
					if (top < bTop + 24 || top > bBottom - 60) ta.scrollIntoView({ block: "center" });
				}
			}, [act]);

			const srcLines = () => String(live.current.content).split("\n");
			const offAt = (ls, lineIdx, ch) => {
				let n = 0;
				for (let k = 0; k < lineIdx && k < ls.length; k += 1) n += ls[k].length + 1;
				return n + (ch || 0);
			};
			const adjustTa = (ta) => {
				if (!ta) return;
				ta.style.height = "auto";
				ta.style.height = ta.scrollHeight + "px";
			};

			/** 用 newLines 替换源码里正在编辑的那几行；caretOff 为块内字符偏移（null 表示保留 DOM 选区）。 */
			const liveReplace = (newLines, actStart, caretOff) => {
				if (!act) return;
				const start = actStart == null ? act.start : actStart;
				const end = act.end;
				const lines = srcLines();
				const delta = newLines.length - (end - start + 1);
				setContent(lines.slice(0, start).concat(newLines, lines.slice(end + 1)).join("\n"));
				setDirty(true);
				if (delta) setBlocks((bs) => bs.map((b) => (b.start > end ? { start: b.start + delta, end: b.end + delta, hn: b.hn } : b)));
				if (caretOff != null) liveCaretRef.current = { off: caretOff };
				setAct({ start, end: start + newLines.length - 1 });
			};

			const onLiveInput = (value) => {
				if (!act) return;
				liveReplace(value.split("\n"), act.start, null);
			};

			const liveWrap = (before, after, ph) => {
				const ta = actRef.current;
				if (!ta || !act) return;
				const res = mdApply(ta.value, ta.selectionStart, ta.selectionEnd, before, after, ph);
				ta.value = res.next;
				ta.selectionStart = res.start;
				ta.selectionEnd = res.end;
				adjustTa(ta);
				liveReplace(res.next.split("\n"), act.start, null);
			};

			/** 回车：段落/标题类块提交后开一行新的空行；列表项续写新项；代码块与表格保持原生换行。 */
			const liveEnter = (ta) => {
				if (!act) return false;
				const raw = ta.value;
				const headLine = String(raw.split("\n")[0] || "");
				if (MD_IS_FENCE(headLine) || MD_IS_TABLE(headLine)) return false;
				const pos = ta.selectionStart == null ? raw.length : ta.selectionStart;
				const leftLines = raw.slice(0, pos).split("\n");
				const right = raw.slice(pos);
				const curLine = leftLines[leftLines.length - 1];
				let newLines = leftLines.concat([""], right === "" ? [] : right.split("\n"));
				let caretLine = act.start + leftLines.length;
				let caretCh = 0;
				const liM = curLine.match(/^(\s*)([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/);
				if (liM && right.trim() === "") {
					const marker = /\d/.test(liM[2]) ? String(Number(liM[2].replace(/\./, "")) + 1) + "." : liM[2];
					const text = liM[1] + marker + " " + (liM[3] ? "[ ] " : "");
					newLines = leftLines.concat([text]);
					caretLine = act.start + leftLines.length;
					caretCh = text.length;
				}
				const lines = srcLines();
				const nextSrc = lines.slice(0, act.start).concat(newLines, lines.slice(act.end + 1)).join("\n");
				const nextBlocks = mdBlocks(nextSrc);
				const cover = nextBlocks.filter((b) => b.start <= caretLine && caretLine <= b.end)[0];
				setContent(nextSrc);
				setDirty(true);
				setBlocks(nextBlocks);
				if (cover) {
					const bLines = nextSrc.split("\n").slice(cover.start, cover.end + 1);
					setAct({ start: cover.start, end: cover.end });
					liveCaretRef.current = { off: offAt(bLines, caretLine - cover.start, caretCh) };
				} else {
					setAct({ start: caretLine, end: caretLine });
					liveCaretRef.current = { off: caretCh };
				}
				return true;
			};

			const onLiveKey = (e) => {
				const meta = e.metaKey || e.ctrlKey;
				const ta = e.target;
				if (meta && (e.key === "b" || e.key === "B")) { e.preventDefault(); liveWrap("**", "**", "加粗文字"); return; }
				if (meta && (e.key === "i" || e.key === "I")) { e.preventDefault(); liveWrap("*", "*", "斜体文字"); return; }
				if (meta && (e.key === "s" || e.key === "S")) { e.preventDefault(); saveNow(false); return; }
				if (meta && (e.key === "e" || e.key === "E")) { e.preventDefault(); setAct(null); setMode("preview"); return; }
				if (e.key === "Escape") { e.preventDefault(); setAct(null); return; }
				if (e.key === "Tab") {
					e.preventDefault();
					const r = mdApply(ta.value, ta.selectionStart, ta.selectionEnd, "  ", "", "");
					ta.value = r.next;
					ta.selectionStart = r.end;
					ta.selectionEnd = r.end;
					adjustTa(ta);
					liveReplace(r.next.split("\n"), act ? act.start : null, null);
					return;
				}
				if (e.key === "Enter" && !e.shiftKey && liveEnter(ta)) e.preventDefault();
			};

			const activateBlock = (b, vis) => {
				const raw = srcLines().slice(b.start, b.end + 1).join("\n");
				liveCaretRef.current = { off: vis == null ? raw.length : mdRawOffset(raw, vis) };
				setAct({ start: b.start, end: b.end });
			};

			const onLiveClick = (e) => {
				const t = e.target;
				if (!t || !t.closest) return;
				const a = t.closest("a[data-tw-link]");
				if (a) {
					e.preventDefault();
					const kind = a.getAttribute("data-kind");
					if (props.openPanel) props.openPanel(kind === "meeting" ? "tidywork-meetings" : "tidywork-todos");
					return;
				}
				const chk = t.closest(".tw-check");
				if (chk) { toggleTask(Number(chk.getAttribute("data-line"))); return; }
				const copy = t.closest(".tw-copy");
				if (copy) {
					const code = copy.parentNode && copy.parentNode.querySelector("code");
					if (code && navigator.clipboard) navigator.clipboard.writeText(code.textContent || "").then(() => toast("代码已复制")).catch(() => {});
					return;
				}
				const blk = t.closest("[data-b]");
				if (!blk) return;
				const start = Number(blk.getAttribute("data-b"));
				const b = blocks.filter((x) => x.start === start)[0];
				if (!b) return;
				let vis = null;
				try {
					const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
					if (r && blk.contains(r.startContainer)) {
						const rr = document.createRange();
						rr.selectNodeContents(blk);
						rr.setEnd(r.startContainer, r.startOffset);
						vis = rr.toString().length;
					}
				} catch (err) {}
				activateBlock(b, vis);
			};

			/** 光标/选区操作统一走这里：改内容 + 记光标，渲染完再还原选区。 */
			const applyEdit = (res) => {
				caretRef.current = { start: res.start, end: res.end };
				setContent(res.next);
				setDirty(true);
			};
			const selRange = () => {
				const ta = taRef.current;
				const len = live.current.content.length;
				if (!ta) return { start: len, end: len };
				return { start: ta.selectionStart == null ? len : ta.selectionStart, end: ta.selectionEnd == null ? len : ta.selectionEnd };
			};
			const insertText = (before, after, ph) => {
				const r = selRange();
				applyEdit(mdApply(live.current.content, r.start, r.end, before, after, ph));
			};
			const wrapSelection = (before, after, ph) => insertText(before, after, ph);
			const applyPrefix = (prefix) => {
				const r = selRange();
				applyEdit(mdPrefix(live.current.content, r.start, r.end, prefix));
			};

			useEffect(() => {
				const c = caretRef.current;
				if (!c || !taRef.current) return;
				caretRef.current = null;
				const ta = taRef.current;
				ta.focus();
				ta.selectionStart = c.start;
				ta.selectionEnd = c.end;
			}, [content]);

			const readDraft = (key) => {
				try { const raw = localStorage.getItem(DRAFT_PREFIX + key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
			};
			const clearDraft = (key) => {
				try { localStorage.removeItem(DRAFT_PREFIX + key); } catch (e) {}
			};

			const refreshList = (q) => {
				api("/tidywork-api/notes" + (q ? "?q=" + encodeURIComponent(q) : ""))
					.then((list) => setNotes(list || []))
					.catch(() => {});
			};

			const loadNote = (id) => {
				api("/tidywork-api/notes/" + id)
					.then((n) => {
						setCurrent(n);
						setTitle(n.title || "");
						setContent(n.content || "");
						setFormat(n.format === "markdown" ? "markdown" : "text");
						setTagsText((n.tags || []).join(", "));
						setPinned(Boolean(n.pinned));
						setRev(n.rev || 0);
						setDirty(false);
						setConflict(null);
						setAct(null);
						setBlocks(mdBlocks(n.content || ""));
						const d = readDraft(n.id);
						const base = new Date(String(n.updatedAt || "").replace(" ", "T")).getTime();
						if (d && d.ts && Number(d.ts) > (Number.isFinite(base) ? base : 0) && (d.content || "") !== (n.content || "")) setDraft(d);
						else setDraft(null);
					})
					.catch(() => toast("笔记加载失败"));
			};

			const openAdd = () => {
				if (dirty) saveNow(false);
				setAct(null);
				setBlocks([]);
				setCurrent(null);
				setTitle("");
				setContent("");
				setFormat("text");
				setTagsText("");
				setPinned(false);
				setRev(0);
				setDirty(false);
				setConflict(null);
				setMode("live");
				const d = readDraft("new");
				if (d && (d.content || "").trim()) setDraft(d);
				else setDraft(null);
			};

			const selectNote = (id) => {
				if (current && current.id === id) return;
				if (dirty) saveNow(false);
				loadNote(id);
			};

			useEffect(() => {
				api("/tidywork-api/notes")
					.then((list) => {
						setNotes(list || []);
						if (list && list.length) loadNote(list[0].id);
						else openAdd();
					})
					.catch(() => {});
			}, []);

			useEffect(() => {
				const timer = setTimeout(() => refreshList(query), 300);
				return () => clearTimeout(timer);
			}, [query]);

			/** 自动保存：内容一停 900ms 就落盘，同时把草稿写进 localStorage 兜住异常关闭。 */
			useEffect(() => {
				if (!dirty || conflict) return;
				if (!String(content || "").trim() && !String(title || "").trim()) return;
				const key = current ? current.id : "new";
				try {
					localStorage.setItem(DRAFT_PREFIX + key, JSON.stringify({ title, content, format, tagsText, pinned, ts: Date.now() }));
				} catch (e) {}
				const timer = setTimeout(() => saveNow(false), 900);
				return () => clearTimeout(timer);
			}, [title, content, format, tagsText, pinned, dirty, conflict]);

			const saveNow = (force) => {
				const l = live.current;
				const c = l.current;
				if (!c && !String(l.content || "").trim() && !String(l.title || "").trim()) return Promise.resolve(null);
				setSaving(true);
				const body = {
					title: (l.title || "").trim() || "未命名笔记",
					content: l.content,
					format: l.format,
					tags: splitTags(l.tagsText),
					pinned: Boolean(l.pinned)
				};
				if (c) {
					body.rev = l.rev;
					if (force) body.force = true;
				}
				const req = c
					? api("/tidywork-api/notes/" + c.id, { method: "PUT", body: JSON.stringify(body) })
					: api("/tidywork-api/notes", { method: "POST", body: JSON.stringify(body) });
				return req
					.then((n) => {
						setSaving(false);
						// 保存期间用户可能已经切到别的笔记：只在"还停在这一篇"时才回写状态，
						// 否则刚加载的那篇会被上一笔保存的响应覆盖。
						const still = live.current.current;
						if (!still || still.id === n.id) {
							setDirty(false);
							setConflict(null);
							setCurrent(n);
							setRev(n.rev || 0);
						}
						clearDraft(n.id);
						clearDraft("new");
						refreshList(query);
						return n;
					})
					.catch((e) => {
						setSaving(false);
						if (e && e.status === 409) {
							setConflict(e.payload || {});
							return null;
						}
						toast("保存失败：" + e.message);
						return null;
					});
			};

			const remove = () => {
				if (!current) { toast("请先选择笔记"); return; }
				if (!confirm("确认删除该笔记？")) return;
				const id = current.id;
				// M07-D1：flag on 软删除进回收站并带撤销；flag off 保持原物理删除。
				const recycle = diffOn;
				const refreshNotes = () => {
					api("/tidywork-api/notes").then((list) => {
						setNotes(list || []);
						if (list && list.length) loadNote(list[0].id);
						else openAdd();
					}).catch(() => {});
				};
				api("/tidywork-api/notes/" + id + (recycle ? "?recycle=1" : ""), { method: "DELETE" })
					.then((data) => {
						clearDraft(id);
						setDirty(false);
						setCurrent(null);
						if (recycle) {
							const trashId = data && data.trashId;
							toast("笔记已移入回收站", trashId ? { action: "撤销", onAction: () => restoreTrashEntry(trashId, refreshNotes) } : null);
						} else {
							toast("笔记已删除");
						}
						refreshNotes();
					})
					.catch((e) => toast(e.message));
			};

			const uploadImage = (file) => {
				if (!file) return;
				if (!/^image\//.test(file.type)) { toast("只支持图片文件"); return; }
				if (file.size > 6 * 1024 * 1024) { toast("单张图片不能超过 6MB"); return; }
				const liveTa = actRef.current;
				const liveSel = liveTa ? { start: liveTa.selectionStart || 0, end: liveTa.selectionEnd || 0 } : null;
				const liveAct = act;
				const r = selRange();
				const reader = new FileReader();
				reader.onload = () => {
					api("/tidywork-api/attachments", { method: "POST", body: JSON.stringify({ name: file.name || "image", dataUrl: String(reader.result) }) })
						.then((res) => {
							const alt = String(file.name || "图片").replace(/[\[\]]/g, "");
							const snippet = "![" + alt + "](" + res.url + ")\n";
							if (liveAct && liveTa && liveSel) {
								const out = mdApply(liveTa.value, liveSel.start, liveSel.end, snippet, "", "");
								liveTa.value = out.next;
								liveTa.selectionStart = out.end;
								liveTa.selectionEnd = out.end;
								adjustTa(liveTa);
								liveReplace(out.next.split("\n"), liveAct.start, null);
							} else {
								applyEdit(mdApply(live.current.content, r.start, r.end, snippet, "", ""));
							}
							toast("图片已插入");
						})
						.catch((e) => toast("图片上传失败：" + e.message));
				};
				reader.readAsDataURL(file);
			};

			const onPaste = (e) => {
				const files = e.clipboardData && e.clipboardData.files;
				if (files && files.length && /^image\//.test(files[0].type)) {
					e.preventDefault();
					uploadImage(files[0]);
				}
			};
			const onDrop = (e) => {
				const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
				if (f && /^image\//.test(f.type)) {
					e.preventDefault();
					uploadImage(f);
				}
			};

			const onKeyDown = (e) => {
				const meta = e.metaKey || e.ctrlKey;
				if (meta && (e.key === "b" || e.key === "B")) { e.preventDefault(); wrapSelection("**", "**", "加粗文字"); return; }
				if (meta && (e.key === "i" || e.key === "I")) { e.preventDefault(); wrapSelection("*", "*", "斜体文字"); return; }
				if (meta && (e.key === "s" || e.key === "S")) { e.preventDefault(); saveNow(false); return; }
				if (meta && (e.key === "e" || e.key === "E")) { e.preventDefault(); setMode(mode === "preview" ? "edit" : "preview"); return; }
				if (e.key === "Tab") { e.preventDefault(); insertText("  ", "", ""); }
			};

			const toggleTask = (line) => {
				const lines = String(live.current.content).split("\n");
				if (line < 0 || line >= lines.length) return;
				if (!/\[[ xX]\]/.test(lines[line])) return;
				lines[line] = lines[line].replace(/\[([ xX])\]/i, (m, s) => (s.trim() ? "[ ]" : "[x]"));
				setContent(lines.join("\n"));
				setDirty(true);
			};

			const onPreviewClick = (e) => {
				const t = e.target;
				if (!t || !t.closest) return;
				const a = t.closest("a[data-tw-link]");
				if (a) {
					e.preventDefault();
					const kind = a.getAttribute("data-kind");
					if (props.openPanel) props.openPanel(kind === "meeting" ? "tidywork-meetings" : "tidywork-todos");
					return;
				}
				const chk = t.closest(".tw-check");
				if (chk) { toggleTask(Number(chk.getAttribute("data-line"))); return; }
				const copy = t.closest(".tw-copy");
				if (copy) {
					const code = copy.parentNode && copy.parentNode.querySelector("code");
					if (code && navigator.clipboard) {
						navigator.clipboard.writeText(code.textContent || "").then(() => toast("代码已复制")).catch(() => {});
					}
				}
			};

			const jumpHeading = (hd) => {
				if (mode === "live") {
					setAct(null);
					requestAnimationFrame(() => {
						const root = previewRef.current;
						const el = root && root.querySelector('[data-h="' + hd.ord + '"]');
						if (el && el.scrollIntoView) el.scrollIntoView({ block: "start", behavior: "smooth" });
					});
					return;
				}
				if (mode === "edit") {
					const ta = taRef.current;
					if (!ta) return;
					const lines = String(live.current.content).split("\n");
					let off = 0;
					for (let k = 0; k < hd.idx; k += 1) off += lines[k].length + 1;
					caretRef.current = null;
					ta.focus();
					ta.selectionStart = off;
					ta.selectionEnd = off;
					ta.scrollTop = Math.max(0, hd.idx * 25 - 24);
					return;
				}
				const root = previewRef.current;
				if (!root) return;
				const hs = root.querySelectorAll("h1,h2,h3,h4,h5,h6");
				const el = hs[hd.ord - 1];
				if (el && el.scrollIntoView) el.scrollIntoView({ block: "start", behavior: "smooth" });
			};

			const tasksToTodos = () => {
				const lines = String(live.current.content).split("\n");
				const picked = [];
				lines.forEach((l, i) => {
					const m = l.match(/^\s*[-*+]\s+\[( ?)\]\s+(.*)$/);
					if (m && (!m[1] || m[1] === " ")) picked.push({ line: i, text: m[2].trim() });
				});
				if (!picked.length) { toast("正文里没有未勾选的待办项（- [ ]）"); return; }
				Promise.all(picked.map((p) => api("/tidywork-api/todos", { method: "POST", body: JSON.stringify({ title: p.text.slice(0, 60), due: "today" }) }).catch(() => null)))
					.then((rs) => {
						const ok = rs.filter(Boolean).length;
						const hit = new Set(picked.map((p) => p.line));
						const next = lines.map((l, i) => (hit.has(i) ? l.replace(/\[( ?)\]/, "[x]") : l)).join("\n");
						setContent(next);
						setDirty(true);
						toast(ok ? "已创建 " + ok + " 条待办" : "待办创建失败");
					});
			};

			const openHistory = () => {
				if (!current) { toast("请先选择笔记"); return; }
				api("/tidywork-api/notes/" + current.id + "?versions=1")
					.then((n) => { setVersions((n && n.versions) || []); setHistOpen(true); })
					.catch((e) => toast(e.message));
			};

			const restoreVersion = (v) => {
				if (!current || !v) return;
				api("/tidywork-api/notes/" + current.id + "/restore", { method: "POST", body: JSON.stringify({ rev: v.rev }) })
					.then(() => { setHistOpen(false); loadNote(current.id); toast("已恢复到该版本"); })
					.catch((e) => toast(e.message));
			};

			const openLinkPicker = () => {
				setLinkOpen(true);
				api("/tidywork-api/todos?view=all").then((d) => setLinkItems((x) => ({ todos: (d || []).slice(0, 12), meetings: x.meetings }))).catch(() => {});
				api("/tidywork-api/meetings").then((d) => setLinkItems((x) => ({ todos: x.todos, meetings: (d || []).slice(0, 12) }))).catch(() => {});
			};

			const insertInternalLink = (kind, item) => {
				insertText("[" + String(item.title || "").replace(/[\[\]]/g, "") + "](" + kind + ":" + item.id + ")", "", "");
				setLinkOpen(false);
				toast("已插入内链");
			};

			// M05-D1：客户端只读导出打印。克隆当前渲染面板（live/preview），编辑态回退正文 Markdown 渲染；
			// 不写库、不发信、不调后台接口。编辑器仍为当前四态，Vditor 并行选项推迟 M06。
			const printNotePdf = () => {
				const l = live.current;
				const title = (l.title || "未命名笔记").trim();
				const rootEl = previewRef.current;
				let bodyHtml = "";
				if (rootEl && rootEl.innerHTML && rootEl.innerHTML.trim()) {
					const clone = rootEl.cloneNode(true);
					(clone.querySelectorAll("textarea") || []).forEach((n) => { if (n.parentNode) n.parentNode.removeChild(n); });
					bodyHtml = clone.outerHTML;
				} else {
					bodyHtml = mdToHtml(l.content || "", l.format === "text");
				}
				if (!bodyHtml.trim()) { toast("笔记内容为空，暂时无法导出"); return; }
				const win = window.open("", "_blank");
				if (!win) { toast("浏览器拦截了弹出窗口，请允许后再试"); return; }
				const safeTitle = mdEscape(title);
				const css = [
					"body{font-family:" + FONT + ";color:#15181e;max-width:820px;margin:0 auto;padding:32px;line-height:1.8}",
					"h1{font-size:24px;margin:0 0 18px}h2{font-size:20px;margin:20px 0 10px}h3{font-size:16px;margin:16px 0 8px}",
					"p{margin:10px 0}img{max-width:100%;border-radius:8px}",
					"table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}th,td{border:1px solid #d5d8de;padding:6px 10px;text-align:left}",
					"blockquote{border-left:3px solid #2f5bff;padding:8px 14px;border-radius:8px;background:#f6f8ff;margin:12px 0}",
					"pre{background:#f6f7f9;border:1px solid #eee;border-radius:8px;padding:10px 12px;overflow:auto}",
					"code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}",
					"@media print{body{padding:0;max-width:none}table,pre{break-inside:avoid}}"
				].join("");
				win.document.write(
					"<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'/><title>" + safeTitle + "</title><style>" + css + "</style></head><body><h1>" + safeTitle + "</h1>" + bodyHtml + "</body></html>"
				);
				win.document.close();
				win.focus();
				setTimeout(() => { try { win.print(); } catch (e) {} }, 300);
			};

			// M10-D1：下载后端生成的实体 PDF。未保存（dirty）先提示保存；422/404 回显后端错误；纯只读请求。
			const downloadNotePdf = () => {
				if (!current) { toast("请先选择笔记"); return; }
				if (dirty) { toast("请先保存笔记再导出 PDF"); return; }
				fetch("/tidywork-api/notes/" + current.id + "/pdf")
					.then(async (r) => {
						if (!r.ok) {
							let msg = "导出 PDF 失败";
							try { const j = await r.json(); if (j && j.error) msg = j.error; } catch (e) {}
							const err = new Error(msg);
							err.handled = true;
							toast(msg);
							throw err;
						}
						const blob = await r.blob();
						try {
							const url = URL.createObjectURL(blob);
							const a = document.createElement("a");
							const safeName = String(title || "未命名笔记").replace(/[\\/:*?"<>|]/g, "").trim().slice(0, 60) || "未命名笔记";
							a.href = url;
							a.download = safeName + ".pdf";
							document.body.appendChild(a);
							a.click();
							a.remove();
							URL.revokeObjectURL(url);
						} catch (e) { /* 测试桩无 Blob/URL：仅保留请求与提示 */ }
						toast("PDF 已下载");
					})
					.catch((e) => { if (e && e.message && !e.handled) toast(e.message); });
			};

			const statusText = saving ? "保存中…" : conflict ? "有冲突" : dirty ? "未保存" : "已保存";
			const statusColor = conflict ? C.danger : dirty || saving ? C.warning : C.text2;
			const metaLine = "最后编辑：" + (current ? relTime(current.updatedAt || "—") : "—") + " · " + plainLen + " 字";

			const banner = (bg, color, text, actions) =>
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", marginBottom: 8, borderRadius: 8, background: bg, color, fontSize: 12 } },
					h("span", { style: { flex: 1, minWidth: 0 } }, text),
					actions
				);

			const toolbar = h(
				"div",
				{ "data-window-drag-exclude": true, style: { display: "flex", flexWrap: "wrap", gap: 2, padding: "6px 0 8px", borderBottom: "1px solid " + C.borderLight } },
				// M06：Vditor 并行态下隐藏 legacy 格式化按钮与四态切换；legacy 态工具栏原样保留。
				(useVditor || mode === "preview" || mode === "live" ? [] : [
					{ label: "标题", run: () => applyPrefix("## ") },
					{ label: "粗体", run: () => wrapSelection("**", "**", "加粗文字") },
					{ label: "斜体", run: () => wrapSelection("*", "*", "斜体文字") },
					{ label: "删除线", run: () => wrapSelection("~~", "~~", "文字") },
					{ label: "引用", run: () => applyPrefix("> ") },
					{ label: "列表", run: () => applyPrefix("- ") },
					{ label: "待办", run: () => applyPrefix("- [ ] ") },
					{ label: "行内代码", run: () => wrapSelection("`", "`", "code") },
					{ label: "代码块", run: () => insertText("\n```\n", "\n```\n", "") },
					{ label: "表格", run: () => insertText("\n| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |\n", "", "") },
					{ label: "链接", run: () => insertText("[", "](https://)", "链接文字") },
					{ label: "内链", run: openLinkPicker },
					{ label: "图片", run: () => fileRef.current && fileRef.current.click() }
				]).map((it) => h("button", { key: it.label, className: "tw-tool", onClick: it.run, type: "button" }, it.label)),
				h("div", { style: { flex: 1 } }),
				// 编辑器入口常显：默认 Vditor，可一键切回当前四态编辑器。纯文本笔记不可切 Vditor。
				[
					{ id: "current", label: "当前" },
					{ id: "vditor", label: "Vditor" }
				].map((it) =>
					h("button", {
						key: it.id,
						className: "tw-tool",
						type: "button",
						onClick: () => chooseEditor(it.id),
						disabled: it.id === "vditor" && format !== "markdown",
						style: edKind === it.id && !(it.id === "vditor" && format !== "markdown") ? { background: C.accentSoft, color: C.accent, fontWeight: 600 } : null
					}, it.label)
				),
				useVditor ? null : [
					{ id: "live", label: "即时" },
					{ id: "edit", label: "编辑" },
					{ id: "split", label: "分屏" },
					{ id: "preview", label: "预览" }
				].map((it) =>
					h("button", { key: it.id, className: "tw-tool", onClick: () => setMode(it.id), type: "button", style: mode === it.id ? { background: C.accentSoft, color: C.accent, fontWeight: 600 } : null }, it.label)
				)
			);

			const textarea = h("textarea", {
				ref: taRef,
				value: content,
				spellCheck: false,
				placeholder: "在这里输入笔记内容…支持 Markdown：# 标题、- 列表、- [ ] 待办、| 表格 |、``` 代码块 ```、![图片](url)",
				onChange: (e) => { setContent(e.target.value); setDirty(true); },
				onPaste,
				onDrop,
				onKeyDown,
				style: { flex: 1, minWidth: 0, width: "100%", height: "100%", border: "none", outline: "none", resize: "none", background: "transparent", font: "inherit", lineHeight: 1.8, color: C.text1, fontFamily: FONT, boxSizing: "border-box", padding: "10px 0" }
			});

			const preview = h("div", {
				ref: previewRef,
				className: "tw-md",
				onClick: onPreviewClick,
				style: { flex: 1, minWidth: 0, overflowY: "auto", padding: "6px 0 24px", boxSizing: "border-box" },
				dangerouslySetInnerHTML: { __html: mdToHtml(content, format === "text") }
			});

			/** 正在编辑的那一块：等高 textarea，和渲染块共用字体与行高，视觉上不跳。 */
			const liveEditorNode = () => {
				const val = act ? srcLines().slice(act.start, act.end + 1).join("\n") : "";
				return h("textarea", {
					key: "e" + (act ? act.start + "-" + act.end : "none"),
					ref: actRef,
					defaultValue: val,
					className: "tw-live-ta",
					spellCheck: false,
					placeholder: "开始写…",
					onInput: (ev) => { adjustTa(ev.target); onLiveInput(ev.target.value); },
					onKeyDown: onLiveKey,
					onBlur: () => setAct(null),
					onPaste,
					onDrop,
					style: { display: "block", width: "100%", border: "none", outline: "none", resize: "none", background: "transparent", color: C.text1, fontFamily: FONT, boxSizing: "border-box", overflow: "hidden", padding: "2px 0", margin: 0, minHeight: 26, lineHeight: 1.78 }
				});
			};

			const liveNodes = [];
			let livePlaced = false;
			if (mode === "live") {
				blocks.forEach((b) => {
					if (act && !livePlaced && act.start < b.start) {
						liveNodes.push(liveEditorNode());
						livePlaced = true;
					}
					if (act && act.start === b.start) {
						liveNodes.push(liveEditorNode());
						livePlaced = true;
						return;
					}
					const raw = srcLines().slice(b.start, b.end + 1).join("\n");
					liveNodes.push(
						h("div", {
							key: "b" + b.start,
							"data-b": b.start,
							className: "tw-live-b",
							dangerouslySetInnerHTML: { __html: mdToHtml(raw, format === "text", { baseLine: b.start, idPrefix: "hb" + b.start + "-", hnStart: b.hn }) }
						})
					);
				});
				if (act && !livePlaced) liveNodes.push(liveEditorNode());
				if (!blocks.length && !act) liveNodes.push(h("div", { className: "tw-live-empty", onClick: () => setAct({ start: 0, end: 0 }) }, "点这里开始写…"));
			}
			const livePane = h(
				"div",
				{ ref: previewRef, className: "tw-md tw-live", onClick: onLiveClick, style: { flex: 1, minWidth: 0, overflowY: "auto", padding: "6px 0 48px", boxSizing: "border-box" } },
				liveNodes
			);

			const sidebar = h(
				"div",
				{ style: { borderRight: "1px solid " + C.borderLight, overflowY: "auto", padding: 10, boxSizing: "border-box" } },
				h("input", { style: Object.assign({}, S.input, { fontSize: 12.5, padding: "7px 9px", marginBottom: 8 }), placeholder: "搜索标题或正文…", value: query, onChange: (e) => setQuery(e.target.value) }),
				h(
					"button",
					{ style: Object.assign({}, S.menuItem, { color: C.accent, fontWeight: 600 }), onClick: openAdd },
					h("svg", { style: Object.assign({}, S.menuIcon, { width: 16, height: 16, color: C.accent }), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }, h("path", { d: TODO_ICONS.plus })),
					h("span", null, "新建笔记")
				),
				notes.length === 0
					? h("div", { style: { padding: 8, fontSize: 12, color: C.text2 } }, query ? "没有匹配的笔记" : "暂无笔记")
					: h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: 2 } },
							notes.map((n) =>
								h(
									"div",
									{ key: n.id, style: { padding: "9px 10px", borderRadius: 8, cursor: "pointer", background: current && current.id === n.id ? C.active : "transparent" }, onClick: () => selectNote(n.id) },
									h(
										"div",
										{ style: { display: "flex", alignItems: "center", gap: 4, marginBottom: 3 } },
										n.pinned ? h("span", { style: { fontSize: 11, color: C.accent, flexShrink: 0 } }, "★") : null,
										h("div", { style: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, n.title),
										n.format === "markdown" ? h("span", { style: { fontSize: 10, color: C.text2, flexShrink: 0, letterSpacing: 0.5 } }, "MD") : null
									),
									h("div", { style: { fontSize: 11, color: C.text2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, n.preview || ""),
									(n.tags || []).length
										? h("div", { style: { display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" } }, n.tags.map((tg) => h("span", { key: tg, style: { fontSize: 10, padding: "1px 6px", borderRadius: 4, background: C.accentSoft, color: C.accent } }, tg)))
										: null
								)
							)
						)
			);

			const main = h(
				"div",
				{ style: { display: "flex", flexDirection: "column", minWidth: 0, overflow: "hidden" } },
				h(
					"div",
					{ "data-window-drag": true, style: { padding: "18px 24px 0", flexShrink: 0 } },
					h(
						"div",
						{ style: { display: "flex", alignItems: "flex-start", gap: 6 } },
						h("input", { style: { flex: 1, minWidth: 0, background: "none", border: "none", outline: "none", fontSize: 22, fontWeight: 700, color: C.text0, marginBottom: 6, fontFamily: FONT }, placeholder: "笔记标题", value: title, onChange: (e) => { setTitle(e.target.value); setDirty(true); } }),
						h("button", { type: "button", title: pinned ? "取消置顶" : "置顶", onClick: () => { setPinned(!pinned); setDirty(true); }, style: { border: "none", background: "transparent", cursor: "pointer", fontSize: 18, lineHeight: "28px", color: pinned ? C.accent : C.text2, padding: "0 4px" } }, pinned ? "★" : "☆")
					),
					h(
						"div",
						{ style: { fontSize: 12, color: C.text2, display: "flex", gap: 10, alignItems: "center", paddingBottom: 8, borderBottom: "1px solid " + C.borderLight } },
						h("span", null, metaLine),
						h("span", { style: { color: statusColor } }, statusText),
						h("button", { type: "button", onClick: () => { const next = format === "markdown" ? "text" : "markdown"; setFormat(next); setDirty(true); }, style: { fontSize: 11, padding: "1px 7px", borderRadius: 4, border: "1px solid " + C.border, background: C.main, color: C.text1, cursor: "pointer", fontFamily: FONT } }, format === "markdown" ? "Markdown" : "纯文本")
					),
					h("input", { style: { width: "100%", background: "none", border: "none", outline: "none", fontSize: 12, color: C.text1, padding: "7px 0", fontFamily: FONT, boxSizing: "border-box" }, placeholder: "标签，用逗号分隔（最多 8 个）", value: tagsText, onChange: (e) => { setTagsText(e.target.value); setDirty(true); } }),
					conflict
						? banner(tint(C.warning, 12), C.warning, "这篇笔记在别处被更新了（可能是 AI 写入），当前编辑基于旧版本。", [
								h("button", { key: "reload", type: "button", onClick: () => loadNote(current.id), style: { border: "none", background: "transparent", color: C.accent, cursor: "pointer", fontSize: 12, fontWeight: 600, fontFamily: FONT } }, "加载最新"),
								h("button", { key: "force", type: "button", onClick: () => saveNow(true), style: { border: "none", background: "transparent", color: C.text1, cursor: "pointer", fontSize: 12, fontFamily: FONT } }, "覆盖保存")
							])
						: null,
					draft
						? banner(tint(C.accent, 10), C.accent, "检测到本地未保存草稿（" + relTime(stampOf(draft.ts)) + "）。", [
								h("button", { key: "use", type: "button", onClick: () => { setTitle(draft.title || ""); setContent(draft.content || ""); setTagsText(draft.tagsText || ""); setFormat(draft.format === "markdown" ? "markdown" : "text"); setDirty(true); setDraft(null); }, style: { border: "none", background: "transparent", color: C.accent, cursor: "pointer", fontSize: 12, fontWeight: 600, fontFamily: FONT } }, "恢复草稿"),
								h("button", { key: "drop", type: "button", onClick: () => { clearDraft(current ? current.id : "new"); setDraft(null); }, style: { border: "none", background: "transparent", color: C.text2, cursor: "pointer", fontSize: 12, fontFamily: FONT } }, "丢弃")
							])
						: null,
					toolbar
				),
				h(
					"div",
					{ style: { flex: 1, minHeight: 0, display: "flex", gap: 16, overflow: "hidden", padding: "0 24px" } },
					// M06：并行 Vditor 编辑器；内容仍回写同一个 content 状态，保存/草稿/rev/版本/附件链路不变。
					useVditor
						? h(NoteVditorEditor, {
								value: content,
								onChange: (v) => { setContent(v); setDirty(true); },
								openPanel: props.openPanel,
								onFallback: fallbackToLegacy
							})
						: null,
					useVditor ? null : mode === "edit" ? textarea : null,
					useVditor ? null : mode === "split" ? h("div", { style: { flex: 1, minWidth: 0, display: "flex", borderRight: "1px solid " + C.borderLight, paddingRight: 12 } }, textarea) : null,
					useVditor ? null : (mode === "live" ? livePane : mode === "edit" ? null : preview)
				),
				h(
					"div",
					{ style: { display: "flex", gap: 8, alignItems: "center", padding: "10px 24px 14px", flexShrink: 0 } },
					h(Btn, { onClick: remove }, "删除"),
					h(Btn, { onClick: tasksToTodos }, "勾选项转待办"),
					h(Btn, { onClick: openHistory }, "历史"),
					diffOn ? h(Btn, { onClick: printNotePdf }, "导出 PDF") : null,
					diffOn ? h(Btn, { onClick: downloadNotePdf }, "下载 PDF") : null,
					h("div", { style: { flex: 1 } }),
					h("input", { ref: fileRef, type: "file", accept: "image/*", style: { display: "none" }, onChange: (e) => { const f = e.target.files && e.target.files[0]; if (f) uploadImage(f); e.target.value = ""; } }),
					h(Btn, { primary: true, onClick: () => saveNow(false) }, "保存")
				)
			);

			const outline = outlineVisible
				? h(
						"div",
						{ style: { borderLeft: "1px solid " + C.borderLight, padding: "18px 10px", overflowY: "auto", boxSizing: "border-box" } },
						h("div", { style: { fontSize: 11, color: C.text2, fontWeight: 600, padding: "0 4px 6px", letterSpacing: 0.5 } }, "大纲"),
						headings.map((hd) =>
							h(
								"div",
								{ key: hd.ord, onClick: () => jumpHeading(hd), title: hd.text, style: { fontSize: 12, color: C.text1, padding: "4px 6px", paddingLeft: 6 + (hd.level - 1) * 10, cursor: "pointer", borderRadius: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } },
								hd.text || "（空标题）"
							)
						)
					)
				: null;

			const historyModal = h(
				Modal,
				{ open: histOpen, onClose: () => setHistOpen(false), title: "版本历史" },
				versions.length === 0
					? h("div", { style: { fontSize: 12, color: C.text2, padding: "8px 0" } }, "还没有可回滚的版本。每次正文变动都会留一个快照，最多保留 20 个。")
					: h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: 6, maxHeight: "54vh", overflowY: "auto" } },
							versions.slice().reverse().map((v) =>
								h(
									"div",
									{ key: v.rev, style: { display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", border: "1px solid " + C.border, borderRadius: 8 } },
									h(
										"div",
										{ style: { flex: 1, minWidth: 0 } },
										h("div", { style: { fontSize: 12.5, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, v.title || "未命名笔记"),
										h("div", { style: { fontSize: 11, color: C.text2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, relTime(v.savedAt || "—") + " · rev " + v.rev + " · " + mdPlainClient(v.content).slice(0, 40))
									),
									h(Btn, { onClick: () => restoreVersion(v), style: { padding: "4px 10px", fontSize: 12 } }, "恢复")
								)
							)
						)
			);

			const linkModal = h(
				Modal,
				{ open: linkOpen, onClose: () => setLinkOpen(false), title: "插入内链" },
				h("div", { style: { fontSize: 12, color: C.text2, marginBottom: 8 } }, "选一个待办或会议，插入形如 [标题](todo:id) 的链接；在预览里点击会跳到对应面板。"),
				h("div", { style: { fontSize: 12, fontWeight: 600, margin: "6px 0 4px" } }, "待办"),
				linkItems.todos.length === 0
					? h("div", { style: { fontSize: 11, color: C.text2 } }, "暂无待办")
					: linkItems.todos.map((it) => h("button", { key: it.id, type: "button", style: Object.assign({}, S.menuItem, { fontSize: 12.5 }), onClick: () => insertInternalLink("todo", it) }, it.title)),
				h("div", { style: { fontSize: 12, fontWeight: 600, margin: "10px 0 4px" } }, "会议"),
				linkItems.meetings.length === 0
					? h("div", { style: { fontSize: 11, color: C.text2 } }, "暂无会议")
					: linkItems.meetings.map((it) => h("button", { key: it.id, type: "button", style: Object.assign({}, S.menuItem, { fontSize: 12.5 }), onClick: () => insertInternalLink("meeting", it) }, (it.date || "") + " " + (diffOn ? meetingTimeText(it) : (it.time || "")) + " · " + it.title))
			);

			return h(
				"div",
				{ className: "tw-frame-page", style: { flex: 1, display: "grid", gridTemplateColumns: outlineVisible ? "240px minmax(0, 1fr) 168px" : "240px minmax(0, 1fr)", height: "100%", overflow: "hidden", background: C.page, color: C.text0, fontFamily: FONT, fontSize: 14, boxSizing: "border-box" } },
				sidebar,
				main,
				outline,
				historyModal,
				linkModal
			);
		}

		// ===== 工作台主面板（v3.8：一屏工作台） =====
		// 布局：左栏 今日日程（09:00–18:00 时间轴）+ 可勾选待办清单；
		//       右栏 本周进度环 + 最近笔记 + 快捷操作；底部 本周节奏（7 天点阵）。
		//       窄屏（窗口 <780px）自动切单列。
		// 数据：/tidywork-api 并行拉取 todos(all + done) / meetings(本月) / notes；
		//       勾选 → PATCH /todos/:id，行内新增 → POST /todos，均即时回写并重算。
		const HOME_WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
		const TL_START = 9;
		const TL_END = 18;
		const TL_HOUR = 44; // 每小时像素高；太小时 30 分钟会议块会被最小高度顶出格、压到下一场
		const TL_BLOCK_MIN = 20; // 块最小可视高度（px），用于「视觉占位」重叠判定
		const HM_ICON = {
			check: "M4 12l5 5L20 7",
			plus: "M12 5v14M5 12h14",
			cal: "M4 5h16v15H4V5zm12-3v5M8 2v5M4 11h16",
			list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
			note: "M6 3h9l4 4v14H6V3zm9 0v4h4M9 11h6M9 15h6",
			chat: "M4 5h16v10H9l-4 4v-4H5a1 1 0 01-1-1V5z",
			focus: "M12 4a8 8 0 100 16 8 8 0 000-16zm0 4a4 4 0 100 8 4 4 0 000-8z"
		};
		function pad2(n) { return String(n).padStart(2, "0"); }
		function ymd(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
		function parseYmd(s) { const p = String(s || "").split("-").map(Number); return new Date(p[0], (p[1] || 1) - 1, p[2] || 1); }
		function shiftYmd(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
		function dayDiff(a, b) { return Math.round((parseYmd(a) - parseYmd(b)) / 86400000); }
		function weekStartOf(s) { return shiftYmd(s, -(((parseYmd(s).getDay() + 6) % 7))); }
		function hm(n) { return pad2(Math.floor(n)) + ":" + pad2(Math.round((n % 1) * 60)); }

		function HIcon(props) {
			return h(
				"svg",
				{ width: props.size || 15, height: props.size || 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", style: Object.assign({ flexShrink: 0 }, props.style || {}) },
				h("path", { d: HM_ICON[props.d] || props.d })
			);
		}
		function HCard(props) {
			return h("div", { style: Object.assign({ background: C.main, border: "1px solid " + C.border, borderRadius: 12, padding: "14px 16px 16px", boxSizing: "border-box", minWidth: 0 }, props.style || {}) }, props.children);
		}
		function HCardHead(props) {
			return h(
				"div",
				{ style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 12, minHeight: 22, flexWrap: "wrap" } },
				h("div", { style: { fontSize: 14, fontWeight: 600, color: C.text0, flexShrink: 0 } }, props.title),
				props.meta ? h("span", { style: { fontSize: 11, color: C.text2, flexShrink: 0 } }, props.meta) : null,
				props.action ? h("div", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: 2 } }, props.action) : null
			);
		}
		function HLink(props) {
			return h(
				"button",
				{ onClick: props.onClick, style: { border: "none", background: "transparent", color: C.accent, fontSize: 12, cursor: "pointer", fontFamily: FONT, padding: "2px 4px", borderRadius: 4 } },
				props.children
			);
		}

		function HomePage(props) {
			const [todos, setTodos] = useState(null);
			const [meetings, setMeetings] = useState(null);
			const [notes, setNotes] = useState(null);
			// M02：本轮主看板差异是否启用（off = 4.8.22 发布前基线，on = M01+M02 已登记差异）
			const diffOn = uiDiffOn();
			const [tab, setTab] = useState(() => (uiDiffOn() ? "recent" : "today"));
			const [openEv, setOpenEv] = useState(null);
			const [hoverEv, setHoverEv] = useState(null);
			const [draft, setDraft] = useState("");
			const [addDue, setAddDue] = useState("today");
			const [narrow, setNarrow] = useState(typeof window !== "undefined" ? window.innerWidth < 780 : false);
			const [err, setErr] = useState(null);
			// M01-D1：宿主会话/工作区服务不可用时的页内 fallback 弹窗状态（flag on 链路使用）
			const [fallbackOpen, setFallbackOpen] = useState(false);
			// 近期跨日 00:00 定时器句柄：任何时刻最多一个，清理时清空
			const midnightTimer = useRef(null);
			const today = ymd(new Date());
			const month = today.slice(0, 7);

			const reload = useCallback(() => {
				const wrap = (p) => p.then((d) => ({ ok: true, d: d })).catch((e) => ({ ok: false, msg: (e && e.message) || "请求失败" }));
				// M02-D4：flag on 拿全量会议（不传 month），跨月周会议不漏；flag off 保持当月拉取
				const meetingsReq = diffOn ? wrap(api("/tidywork-api/meetings")) : wrap(api("/tidywork-api/meetings?month=" + month));
				Promise.all([
					wrap(api("/tidywork-api/todos?view=all")),
					wrap(api("/tidywork-api/todos?view=done")),
					meetingsReq,
					wrap(api("/tidywork-api/notes"))
				]).then(([a, b, m, n]) => {
					const errs = {};
					// 失败时保留上一次成功的数据，不把"加载失败"伪装成"没有数据"
					if (a.ok && b.ok) setTodos(mergeTodosById((a.d || []).concat(b.d || [])));
					else errs.todos = !a.ok ? a.msg : b.msg;
					if (m.ok) setMeetings(m.d || []); else errs.meetings = m.msg;
					if (n.ok) setNotes(n.d || []); else errs.notes = n.msg;
					setErr(Object.keys(errs).length ? errs : null);
				});
			}, [month, diffOn]);
			useEffect(() => {
				reload();
				// 轮询刷新：让会议「拒绝/确认」状态在台账与工作台/月视图之间实时联动
				const timer = setInterval(reload, 2500);
				return () => clearInterval(timer);
			}, [reload]);
			// 近期跨日 00:00 展示刷新：仅近期激活时调度本地下一个 00:00；到点复用现有 reload 只读 GET 重算展示，
			// 再链式排下一天；切走近期、卸载或 effect 重跑都清理定时器，任何时刻最多一个跨日定时器。
			// 不建 cron/系统任务，不发起任何写请求；越界条目由既有近期谓词重算后自然移出。
			useEffect(() => {
				if (tab !== "recent") return;
				let cancelled = false;
				const scheduleNext = () => {
					if (cancelled) return;
					const now = new Date();
					const nextMidnight = new Date(now);
					nextMidnight.setHours(24, 0, 0, 0); // 本地次日 00:00；setHours(24) 按本地日历进位，兼容 DST
					const ms = Math.max(0, nextMidnight.getTime() - now.getTime());
					midnightTimer.current = setTimeout(() => {
						if (cancelled) return;
						reload();
						scheduleNext();
					}, ms);
				};
				scheduleNext();
				return () => {
					cancelled = true;
					if (midnightTimer.current) { clearTimeout(midnightTimer.current); midnightTimer.current = null; }
				};
			}, [tab, reload]);
			useEffect(() => {
				const onResize = () => setNarrow(window.innerWidth < 780);
				window.addEventListener("resize", onResize);
				return () => window.removeEventListener("resize", onResize);
			}, []);

			const open = (id) => props.openPanel && props.openPanel(id);

			// —— 派生数据（口径：due 归一成具体日期） ——
			const items = todos || [];
			const dueOf = (t) => {
				if (t.due === "today") return today;
				if (t.due === "tomorrow") return shiftYmd(today, 1);
				if (t.due === "yesterday") return shiftYmd(today, -1);
				if (t.due === "week") return shiftYmd(weekStartOf(today), 6);
				if (!t.due || t.due === "none") return null;
				return String(t.due).slice(0, 10);
			};
			const isLate = (t) => { const d = dueOf(t); return !t.done && !!d && dayDiff(today, d) > 0; };
			const totalN = items.length;
			const doneN = items.filter((t) => t.done).length;
			const rate = totalN ? Math.round((doneN / totalN) * 100) : 0;
			const todayCount = items.filter((t) => dueOf(t) === today).length;
			const lateN = items.filter(isLate).length;
			const openN = totalN - doneN;
			const weekS = weekStartOf(today);
			const weekE = shiftYmd(weekS, 6);
			// 近期时间窗：昨天为包含式下界，保留现有未来日期口径（无上限）；成员资格只看日期，done 不单独排除
			const recentStart = shiftYmd(today, -1);
			// 会议状态口径：declined 已拒绝（工作台/月视图清除）、待确认（橙色 + 同意/拒绝按钮）
			const isDeclined = (m) => String(m.rsvp_status || "") === "declined";
			const isPending = (m) => m.attend === false && !isDeclined(m);
			const weekMeets = (meetings || []).filter((m) => { const d = String(m.date || "").slice(0, 10); return !isDeclined(m) && d >= weekS && d <= weekE; });
			const todayMeets = (meetings || [])
				.filter((m) => !isDeclined(m) && String(m.date || "").slice(0, 10) === today)
				.sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));
			// M02-D2：本周区间内待办口径（3.42），仅 flag on 的进度卡片使用
			const weekItems = items.filter((t) => { const d = dueOf(t); return !!d && d >= weekS && d <= weekE; });
			const weekDoneN = weekItems.filter((t) => t.done).length;
			const weekRate = weekItems.length ? Math.round((weekDoneN / weekItems.length) * 100) : 0;
			// 接口返回已按「置顶优先、最后编辑倒序」排序，取前 4 条即最近笔记；
			// 之前写成 slice(-4).reverse() 取的是列表末尾（最旧）4 条，笔记一多就会显示旧笔记。
			const recentNotes = (notes || []).slice(0, 4);

			// M02-D1：「正在进行 / 下一场」首屏摘要（3.42 口径），仅 flag on 渲染
			const clockMin = (txt) => {
				const p = String(txt || "").split(":");
				const hh = Number(p[0]);
				const mm = Number(p[1]);
				return isNaN(hh) || isNaN(mm) ? null : hh * 60 + mm;
			};
			const meetBounds = (m) => {
				const s = clockMin(m.startTime || m.time);
				if (s == null) return null;
				let e = clockMin(m.endTime);
				if (e == null) {
					const mm = String(m.duration || "").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
					e = mm ? Number(mm[3]) * 60 + Number(mm[4]) : s + 60;
				}
				return { s, e: e > s ? e : s + 60 };
			};
			const nowDate = new Date();
			const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
			const todayNow = ymd(nowDate) === today;
			const currentMeet = todayNow ? todayMeets.find((m) => { const b = meetBounds(m); return b && nowMins >= b.s && nowMins < b.e; }) : null;
			const nextMeet = todayNow
				? todayMeets
					.filter((m) => { const b = meetBounds(m); return b && b.s > nowMins; })
					.sort((a, b) => meetBounds(a).s - meetBounds(b).s)[0] || null
				: null;
			const nextBounds = nextMeet ? meetBounds(nextMeet) : null;
			const mmText = (mins) => (mins >= 60 ? Math.floor(mins / 60) + " 小时" + (mins % 60 ? " " + (mins % 60) + " 分钟" : "") : mins + " 分钟");

			// —— 今日日程：视图范围与块几何（默认 09:00–18:00，有越界会议时向外扩展） ——
			const evBlocks = (() => {
				const bs = todayMeets.map((m) => {
					const p = String(m.time || "0:0").split(":");
					const start = Number(p[0] || 0) + Number(p[1] || 0) / 60;
					const mm = String(m.duration || "").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
					const end = mm ? Number(mm[3]) + Number(mm[4]) / 60 : start + 1;
					// visEnd = 画面上真正占到的位置：短会（15/30 分钟）受最小块高限制，视觉上会比真实时长更高，
					// 重叠/分栏必须按这个算，否则相邻两场会各画一块、下压上一块。
					const visEnd = Math.max(end, start + TL_BLOCK_MIN / TL_HOUR);
					return { m, start, end, visEnd, lane: 0, laneN: 1 };
				}).sort((x, y) => x.start - y.start);
				let lo = TL_START, hi = TL_END;
				bs.forEach((b) => { lo = Math.min(lo, Math.floor(b.start)); hi = Math.max(hi, Math.ceil(Math.max(b.end, b.visEnd))); });
				// 重叠成簇 → 簇内左右分栏，避免块互相压住（按视觉占位 visEnd 判定，含最小块高外溢）
				const clusters = [];
				bs.forEach((b) => {
					let cl = null;
					for (let i = 0; i < clusters.length; i++) { if (b.start < clusters[i].end - 0.001) { cl = clusters[i]; break; } }
					if (!cl) { cl = { end: b.visEnd, items: [] }; clusters.push(cl); }
					cl.items.push(b);
					cl.end = Math.max(cl.end, b.visEnd);
				});
				clusters.forEach((cl) => {
					const lanes = [];
					cl.items.forEach((b) => {
						let li = -1;
						for (let i = 0; i < lanes.length; i++) { if (lanes[i] <= b.start + 0.001) { li = i; break; } }
						if (li === -1) { lanes.push(b.visEnd); b.lane = lanes.length - 1; }
						else { lanes[li] = b.visEnd; b.lane = li; }
					});
					cl.items.forEach((b) => { b.laneN = lanes.length; });
				});
				return { bs, lo, hi, over: bs.filter((b) => b.start < TL_START || b.end > TL_END).length };
			})();
			const rangeLabel = pad2(evBlocks.lo) + ":00 – " + pad2(evBlocks.hi) + ":00";

			const dueLabel = (t) => {
				const d = dueOf(t);
				if (!d) return "无期限";
				const delta = dayDiff(d, today); // 正数 = 未来，负数 = 已过期
				if (delta < 0 && !t.done) return "逾期 " + -delta + " 天";
				if (delta === 0) return t.done ? "今天 · 已完成" : "今天到期";
				if (delta === 1) return "明天";
				if (delta === -1) return "昨天";
				return parseYmd(d).getMonth() + 1 + "月" + parseYmd(d).getDate() + "日";
			};

			const inTab = (t) => {
				const d = dueOf(t);
				if (tab === "today") return d === today;
				if (tab === "late") return isLate(t);
				if (tab === "week") return !!d && d >= weekS && d <= weekE;
				if (tab === "recent") return d === null || d >= recentStart;
				return true;
			};
			const countTab = (key) => {
				const probe = (t) => {
					const d = dueOf(t);
					if (key === "today") return d === today;
					if (key === "late") return isLate(t);
					if (key === "week") return !!d && d >= weekS && d <= weekE;
					if (key === "recent") return d === null || d >= recentStart;
					return true;
				};
				return items.filter(probe).length;
			};
			const listItems = items.filter(inTab).slice().sort((a, b) => {
				if (a.done !== b.done) return a.done ? 1 : -1;
				const pa = normPrio(a.priority) === "urgent" ? 0 : 1;
				const pb = normPrio(b.priority) === "urgent" ? 0 : 1;
				if (pa !== pb) return pa - pb;
				const da = dueOf(a) || "9999-12-31";
				const db = dueOf(b) || "9999-12-31";
				return da.localeCompare(db);
			});

			// 显式设值，不做「再 toggle 一次」的反向撤销；写成功后回读一次校准本地状态
			const setDone = (id, done, title) => {
				api("/tidywork-api/todos/" + id, { method: "PATCH", body: JSON.stringify({ done: !!done }) })
					.then(() => {
						setTodos((cur) => (cur || []).map((x) => (x.id === id ? Object.assign({}, x, { done: !!done }) : x)));
						reload();
					})
					.catch((e) => toast(e.message));
			};
			const toggle = (t) => setDone(t.id, !t.done, t.title);
			const addTodo = () => {
				const title = draft.trim();
				if (!title) { toast("请输入待办内容"); return; }
				api("/tidywork-api/todos", { method: "POST", body: JSON.stringify({ title, priority: "normal", category: "工作", due: addDue || "today" }) })
					.then((created) => {
						const item = created && created.id ? created : { id: "tw" + Date.now(), title, priority: "normal", category: "工作", due: addDue || "today", done: false };
						setTodos((cur) => (cur || []).concat([Object.assign({ done: false }, item)]));
						setDraft("");
						setAddDue("today");
						toast("已添加：" + title);
					})
					.catch((e) => toast(e.message));
			};
			const setAttend = (id, attend) => {
				const body = attend
					? { attend: true, rsvp_status: "已确认参加" }
					: { attend: false, rsvp_status: "declined" };
				api("/tidywork-api/meetings/" + id, { method: "PATCH", body: JSON.stringify(body) })
					.then(() => { setOpenEv(null); reload(); })
					.catch((e) => toast(e.message));
			};


			// —— 今日日程时间轴 ——
			const renderTimeline = () => {
				const bs = evBlocks.bs, lo = evBlocks.lo, hi = evBlocks.hi;
				const height = (hi - lo) * TL_HOUR;

				const gaps = [];
				let cursor = lo;
				bs.forEach((b) => {
					if (b.start - cursor >= 1.2) gaps.push({ from: cursor, to: Math.min(b.start, hi) });
					cursor = Math.max(cursor, b.end);
				});
				if (hi - cursor >= 1.2) gaps.push({ from: cursor, to: hi });

				const hourNodes = [];
				for (let hh = lo; hh <= hi; hh++) {
					hourNodes.push(h("div", { key: "h" + hh, style: { position: "absolute", top: (hh - lo) * TL_HOUR - 7, left: 0, fontSize: 11, color: C.text2 } }, pad2(hh) + ":00"));
					if (hh > lo) hourNodes.push(h("div", { key: "l" + hh, style: { position: "absolute", top: (hh - lo) * TL_HOUR, left: 0, right: 0, borderTop: "1px dashed " + C.borderLight } }));
				}

				const contentNodes = [];
				// 全天无会议时只保留一条空态提示，不再叠一条整段「可专注」
				if (bs.length) gaps.forEach((g, i) => {
					const top = (g.from - lo) * TL_HOUR + 4;
					const h2 = Math.max(24, (g.to - g.from) * TL_HOUR - 8);
					contentNodes.push(
						h(
							"div",
							{ key: "gap" + i, style: { position: "absolute", left: 6, right: 8, top, height: h2, borderRadius: 8, background: C.main, border: "1px dashed " + C.border, color: C.text2, fontSize: 11, display: "flex", alignItems: h2 >= 40 ? "flex-start" : "center", justifyContent: "flex-start", paddingLeft: 10, paddingTop: h2 >= 40 ? 7 : 0, gap: 6, boxSizing: "border-box" } },
							h(HIcon, { d: "focus", size: 12, style: { opacity: 0.55 } }),
							h("span", null, "可专注 " + hm(g.from) + "–" + hm(g.to))
						)
					);
				});

				// 当前时刻游标（仅今天、落在视图范围内时）
				const nowD = new Date();
				const nowH = nowD.getHours() + nowD.getMinutes() / 60;
				if (ymd(nowD) === today && nowH >= lo && nowH <= hi) {
					contentNodes.push(
						h("div", { key: "now", style: { position: "absolute", left: 0, right: 8, top: (nowH - lo) * TL_HOUR, height: 0, borderTop: "1.5px solid " + C.accent, zIndex: 3, pointerEvents: "none" } },
							h("span", { style: { position: "absolute", left: -3, top: -3.5, width: 6, height: 6, borderRadius: 3, background: C.accent } })
						)
					);
				}

				bs.forEach((b, i) => {
					const top = (b.start - lo) * TL_HOUR + 2;
					// 高度按真实时长，但不少于 TL_BLOCK_MIN；同时不能超过自己的视觉占位（visEnd），否则会压到下一块
					const h2 = Math.min(
						Math.max(TL_BLOCK_MIN, (b.end - b.start) * TL_HOUR - 4),
						(b.visEnd - b.start) * TL_HOUR - 2
					);
					const on = openEv === b.m.id;
					const pending = isPending(b.m);
						const mStatus = b.start > nowH ? "upcoming" : b.end <= nowH ? "done" : "now";
					
					const compact = h2 < 34;
					const fitActions = h2 >= 62;
					const over = b.start < TL_START || b.end > TL_END;
					const w = "calc(" + (100 / b.laneN).toFixed(4) + "% - 8px)";
					const lx = "calc(" + ((b.lane / b.laneN) * 100).toFixed(4) + "% + 3px)";
					contentNodes.push(
						h(
							"button",
							{
								key: "ev" + i,
								onClick: () => setOpenEv(on ? null : b.m.id),
								onMouseEnter: () => setHoverEv(b.m.id),
								onMouseLeave: () => setHoverEv((h) => (h === b.m.id ? null : h)),
								title: b.m.title + "（" + (b.m.duration || b.m.time) + "）",
								style: {
									position: "absolute", left: lx, width: w, top, height: h2, boxSizing: "border-box",
									textAlign: "left", cursor: "pointer", fontFamily: FONT,
									background: b.m.origin === "mail" ? tint(C.success, 14) : (on ? "#e3ebff" : C.accentSoft),
									border: "1px solid " + (b.m.origin === "mail" ? tint(C.success, 42) : (on ? "#b9cdff" : "#d6e0ff")),
									borderRadius: 8, padding: compact ? "2px 7px" : "5px 9px", overflow: "hidden"
								}
							},
							h("div", { style: { fontSize: compact ? 11.5 : 12, fontWeight: 600, color: C.text0, display: "flex", gap: 6, alignItems: "center", lineHeight: compact ? 1.2 : 1.35 } },
								(pending && mStatus === "upcoming") ? h("span", { style: { flexShrink: 0, fontSize: 10.5, padding: "1px 6px", background: tint(C.yellow, 16), color: C.yellow, borderRadius: 6, fontWeight: 600, lineHeight: 1.4 } }, "待确认") : null,
								h("span", { style: { flexShrink: 0 } }, b.m.time),
								h("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, b.m.title),
								(mStatus !== "upcoming") ? h("span", { style: { flexShrink: 0, fontSize: 10, fontWeight: 600, color: mStatus === "now" ? C.danger : C.text2, background: mStatus === "now" ? tint(C.danger, 10) : "#eef1f6", borderRadius: 4, padding: "0 4px", lineHeight: "15px" } }, mStatus === "now" ? "进行中" : "已结束") : null,
								over ? h("span", { style: { flexShrink: 0, fontSize: 10, fontWeight: 500, color: "#8a93a6", background: "#eef1f6", borderRadius: 4, padding: "0 4px", lineHeight: "15px" } }, b.start < TL_START ? "早于视图" : "晚于视图") : null
							),
							compact ? null : h("div", { style: { fontSize: 11, color: C.text1, marginTop: 1, display: "flex", gap: 8, flexWrap: "wrap", lineHeight: 1.3 } },
								h("span", null, b.m.location || ""), h("span", null, (b.m.participants || 0) + " 人")),
							(pending && mStatus === "upcoming" && fitActions) ? h("div", { style: { display: "flex", gap: 6, alignItems: "center", justifyContent: "center", marginTop: 3 }, onClick: (e) => e.stopPropagation() },
								h("span", { onClick: (e) => { e.stopPropagation(); setAttend(b.m.id, true); }, style: { width: 60, display: "inline-flex", alignItems: "center", justifyContent: "center", border: "1px solid " + C.text0, color: C.text0, background: "transparent", padding: "1px 8px", borderRadius: 5, fontSize: 11.5, fontWeight: 600, cursor: "pointer", lineHeight: "14px", whiteSpace: "nowrap" } }, "同意"),
								h("span", { onClick: (e) => { e.stopPropagation(); setAttend(b.m.id, false); }, style: { width: 60, display: "inline-flex", alignItems: "center", justifyContent: "center", border: "1px solid " + tint(C.danger, 48), color: C.danger, background: tint(C.danger, 7), padding: "1px 8px", borderRadius: 5, fontSize: 11.5, fontWeight: 500, cursor: "pointer", lineHeight: "14px", whiteSpace: "nowrap" } }, "拒绝")
							) : null,
							(on && !compact) ? h("div", { style: { fontSize: 11, color: C.text1, marginTop: 4, paddingTop: 4, borderTop: "1px dashed #b9cdff" } }, (b.m.duration || "") + " · 点击「会议」查看完整信息") : null,
							(hoverEv === b.m.id && pending && mStatus === "upcoming" && !fitActions) ? h("div", { style: { position: "absolute", inset: 0, zIndex: 2, display: "flex", gap: 6, alignItems: "center", justifyContent: "center", padding: "4px 6px", background: b.m.origin === "mail" ? tint(C.success, 14) : C.accentSoft, border: "1px solid " + (b.m.origin === "mail" ? tint(C.success, 42) : "#b9cdff"), borderRadius: 8, boxShadow: "0 4px 14px rgba(0,0,0,.14)" }, onClick: (e) => e.stopPropagation() },
								h("span", { onClick: (e) => { e.stopPropagation(); setAttend(b.m.id, true); }, style: { width: 60, display: "inline-flex", alignItems: "center", justifyContent: "center", border: "1px solid " + C.text0, color: C.text0, background: "transparent", padding: "1px 8px", borderRadius: 5, fontSize: 11.5, fontWeight: 600, cursor: "pointer", lineHeight: "14px", whiteSpace: "nowrap" } }, "同意"),
								h("span", { onClick: (e) => { e.stopPropagation(); setAttend(b.m.id, false); }, style: { width: 60, display: "inline-flex", alignItems: "center", justifyContent: "center", border: "1px solid " + tint(C.danger, 48), color: C.danger, background: tint(C.danger, 7), padding: "1px 8px", borderRadius: 5, fontSize: 11.5, fontWeight: 500, cursor: "pointer", lineHeight: "14px", whiteSpace: "nowrap" } }, "拒绝")
							) : null
						)
					);
				});

				if (!bs.length) {
					contentNodes.push(
						h("div", { key: "empty", style: { position: "absolute", left: 12, right: 12, top: Math.round(height / 2) - 11, fontSize: 12, color: C.text2, display: "flex", alignItems: "center", gap: 6 } },
							h(HIcon, { d: "focus", size: 12, style: { opacity: 0.55 } }),
							"今天没有会议，整段可专注 " + pad2(lo) + ":00 – " + pad2(hi) + ":00"
						)
					);
				}

				return h(
					"div",
					{ style: { display: "grid", gridTemplateColumns: "44px 1fr", minWidth: 0 } },
					h("div", { style: { position: "relative", height } }, hourNodes),
					h("div", { style: { position: "relative", height, borderLeft: "1px solid " + C.borderLight } }, contentNodes)
				);
			};

			// —— 本周节奏（右栏竖排：日期 · 点阵 · 文案） ——
			const renderWeek = () => {
				const days = [];
				for (let i = 0; i < 7; i++) days.push(shiftYmd(weekS, i));
				return h(
					"div",
					{ style: { display: "flex", flexDirection: "column", gap: 1 } },
					days.map((d) => {
						const dt = parseYmd(d);
						const ts = items.filter((t) => dueOf(t) === d);
						const tsDone = ts.filter((t) => t.done).length;
						const mc = (meetings || []).filter((m) => !isDeclined(m) && String(m.date || "").slice(0, 10) === d).length;
						const isToday = d === today;
						const dots = ts.slice(0, 5);
						const label = ts.length ? tsDone + "/" + ts.length + " 项" + (mc ? " · " + mc + " 会" : "") : mc ? mc + " 场会议" : "空闲";
						return h(
							"div",
							{ key: d, style: { display: "flex", alignItems: "center", gap: 8, padding: "6px 6px", borderRadius: 7, background: isToday ? C.accentSoft : "transparent" } },
							h("span", { style: { fontSize: 11.5, color: isToday ? C.accent : C.text2, width: 62, flexShrink: 0, whiteSpace: "nowrap" } }, HOME_WEEK[dt.getDay()].slice(1) + " " + (dt.getMonth() + 1) + "/" + dt.getDate()),
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", gap: 4, minWidth: 34, flexShrink: 0 } },
								dots.length
									? dots.map((t, i) => h("span", { key: i, title: t.title, style: { width: 9, height: 9, borderRadius: 2, background: t.done ? C.accent : "transparent", border: "1.5px solid " + (t.done ? C.accent : isLate(t) ? C.danger : C.text2), boxSizing: "border-box" } }))
									: h("span", { style: { fontSize: 10, color: "#c9ced8" } }, "—"),
								ts.length > 5 ? h("span", { style: { fontSize: 9, color: C.text2 } }, "+" + (ts.length - 5)) : null
							),
							h("span", { style: { fontSize: 10.5, color: isToday ? C.accent : C.text2, marginLeft: "auto", whiteSpace: "nowrap" } }, label)
						);
					})
				);
			};

			// —— 进度环 ——
			const ringR = 44;
			const ringC = 2 * Math.PI * ringR;
			// M02-D2：进度统计行；flag on 用本周口径，flag off 用全量口径
			const progressStats = h(
				"div",
				{ style: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 } },
				h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12 } },
					h("span", { style: { color: C.text1 } }, diffOn ? "本周已完成 / 本周待办" : "已完成 / 全部"),
					h("span", { style: { fontWeight: 600 } }, diffOn ? weekDoneN + " / " + weekItems.length : doneN + " / " + totalN)),
				h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12 } }, h("span", { style: { color: C.text1 } }, "今天待办"), h("span", { style: { fontWeight: 600 } }, todayCount + " 条")),
				h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12 } }, h("span", { style: { color: C.text1 } }, "逾期未完成"), h("span", { style: { fontWeight: 600, color: lateN ? C.danger : C.text0 } }, lateN + " 条")),
				h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12 } }, h("span", { style: { color: C.text1 } }, "本周会议"), h("span", { style: { fontWeight: 600 } }, weekMeets.length + " 场"))
			);

			// M02-D5：flag on 对齐 3.42 顺序（近期首）；flag off 保持当前顺序（今天首）
			const tabDefs = diffOn
				? [["recent", "近期"], ["today", "今天"], ["late", "逾期"], ["week", "本周"], ["all", "全部"]]
				: [["today", "今天"], ["recent", "近期"], ["week", "本周"], ["late", "逾期"], ["all", "全部"]];

			return h(
				"div",
				{ style: { flex: 1, display: "flex", flexDirection: "column", height: "100%", background: C.page, color: C.text0, fontFamily: FONT, fontSize: 14, boxSizing: "border-box", minHeight: 0, overflowY: "auto" } },

				// 顶栏。data-window-drag 是 macOS 桌面端的窗口拖拽标记：
				// DSH 只认 html[data-platform='darwin'] [data-window-drag] 这一条规则，
				// 没标记的行拖不动窗口；标记后按钮会被宿主的全局规则自动减除，照常可点。
				h(
					"div",
					{ "data-window-drag": true, style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "calc(14px + var(--dsh-frame-top-clearance, 0px)) 20px 10px", flexShrink: 0, borderBottom: "1px solid " + C.borderLight, background: C.main } },
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 6 } },
						h("div", { style: { fontSize: 16, fontWeight: 600, display: "flex", alignItems: "center" } }, h("span", { style: { color: C.text0 } }, "Tidy"), h("span", { style: { color: C.accent } }, "Work")),
						h("span", { style: { fontSize: 12, color: C.text2, marginLeft: 4 } }, "工作台")
					),
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 8 } },
						// M18：顶栏飞书入口（点开是配置弹窗），未配置时灰点、连上后绿点
						h(FeishuBar, { onDone: () => {} }),
						// v3.16：下拉与「开始对话」一并去掉 —— 三个分项都进同一个今日会话、用的是同一段系统提示，
						// 留着只是三个按钮做同一件事。现在点它 = 回到今天的 TidyWork 会话。
						h(
							"button",
							{
								id: "tw-new-btn",
								onClick: () => { if (props.openTodayWork) props.openTodayWork(() => setFallbackOpen(true)); },
								style: Object.assign({}, S.btnPrimary, { display: "flex", alignItems: "center", gap: 5 })
							},
							"＋ 新建工作项"
						)
					)
				),

				// 标题行
				h(
					"div",
					{ style: { display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16, padding: "18px 20px 14px", flexWrap: "wrap", flexShrink: 0 } },
					h(
						"div",
						{ style: { minWidth: 0 } },
						h("div", { style: { fontSize: 24, fontWeight: 600, letterSpacing: -0.3, display: "flex", alignItems: "baseline", gap: 8 } }, parseYmd(today).getMonth() + 1 + "月" + parseYmd(today).getDate() + "日", h("span", { style: { fontSize: 13, fontWeight: 400, color: C.text2 } }, HOME_WEEK[parseYmd(today).getDay()])),
						h(
							"div",
							{ style: { fontSize: 12.5, color: C.text1, marginTop: 5, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
							h("span", null, "今天 " + todayMeets.length + " 场会议 · " + openN + " 项待办未完成"),
							lateN ? h("span", { style: { color: C.danger, background: tint(C.danger, 12), borderRadius: 5, padding: "1px 7px", fontSize: 11, fontWeight: 500 } }, lateN + " 项逾期") : null
						)
					)
				),

				// 加载失败警示条（保留上次数据，不假装是空数据）
				!err
					? null
					: h(
						"div",
						{ style: { margin: "0 20px 10px", padding: "8px 12px", borderRadius: 8, background: tint(C.danger, 10), border: "1px solid " + tint(C.danger, 26), color: C.danger, fontSize: 12, display: "flex", alignItems: "center", gap: 8, flexShrink: 0 } },
						h("span", { style: { flex: 1, minWidth: 0 }, title: (err.todos || err.meetings || err.notes) || "" },
							(err.todos ? "待办" : err.meetings ? "会议" : "笔记") + "数据加载失败，当前显示上一次成功的数据。"),
						h(
							"button",
							{ onClick: reload, style: { border: "1px solid " + tint(C.danger, 32) + "", background: C.main, color: C.danger, fontSize: 12, fontWeight: 600, padding: "5px 12px", borderRadius: 6, cursor: "pointer", fontFamily: FONT, flexShrink: 0 } },
							"重试"
						)
					),

				// M02-D1：「正在进行 / 下一场」提示条（3.42 对齐；flag off 不渲染）
				diffOn
					? (currentMeet || nextMeet || todayMeets.length)
						? h(
							"div",
							{
								key: "nextup",
								onClick: () => open("tidywork-meetings"),
								style: { margin: "0 20px 10px", padding: "9px 14px", borderRadius: 8, background: currentMeet ? tint(C.accent, 9) : C.main, border: "1px solid " + (currentMeet ? tint(C.accent, 22) : C.border), display: "flex", alignItems: "center", gap: 10, cursor: "pointer", flexShrink: 0, fontSize: 12.5 }
							},
							h(HIcon, { d: "cal", size: 14, style: { color: C.accent, flexShrink: 0 } }),
							currentMeet
								? h("span", { style: { color: C.text2, flexShrink: 0 } }, "正在进行")
								: nextMeet
									? h("span", { style: { color: C.text2, flexShrink: 0 } }, "下一场")
									: h("span", { style: { color: C.text2, flexShrink: 0 } }, "今天"),
							h(
								"span",
								{ style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.text0, fontWeight: 600 } },
								currentMeet
									? String(currentMeet.startTime || currentMeet.time || "") + "–" + String(currentMeet.endTime || "") + " " + currentMeet.title
									: nextMeet
										? String(nextMeet.startTime || nextMeet.time || "") + " " + nextMeet.title
										: todayMeets.length + " 场会议都开完了"
							),
							h(
								"span",
								{ style: { marginLeft: "auto", color: currentMeet ? C.accent : C.text2, flexShrink: 0, fontWeight: currentMeet ? 600 : 400 } },
								currentMeet && meetBounds(currentMeet)
									? "还有 " + mmText(Math.max(0, meetBounds(currentMeet).e - nowMins)) + " 结束"
									: nextMeet && nextBounds
										? "还有 " + mmText(Math.max(0, nextBounds.s - nowMins)) + (nextMeet.location ? " · " + nextMeet.location : "")
										: "明天见"
							)
						)
						: null
					: null,

				// M02-D3：空看板三步引导（3.42 对齐；flag off 不渲染；不引入新写操作）
				diffOn && !err && todos && meetings && notes && !items.length && !(meetings || []).length && !(notes || []).length
					? h(
						"div",
						{ key: "onboard", style: { margin: "0 20px 12px", padding: "14px 16px", borderRadius: 10, border: "1px dashed " + C.border, background: C.main, flexShrink: 0 } },
						h("div", { style: { fontSize: 14, fontWeight: 600, marginBottom: 2 } }, "三步把工作台用起来"),
						h("div", { style: { fontSize: 12, color: C.text2, marginBottom: 10 } }, "TidyWork 最擅长的是把「邮件里的会」和「手上的活」放到同一屏，不用来回切。"),
						h(
							"div",
							{ style: { display: "grid", gridTemplateColumns: narrow ? "1fr" : "repeat(3, 1fr)", gap: 10 } },
							[["1", "加一条待办", "回车确认，今天到期", () => { const el = document.getElementById("tw-home-add"); if (el) el.focus(); }],
							["2", "建一场会议", "时间轴会自动排出「可专注」空档", () => open("tidywork-meetings")],
							["3", "连邮箱或导旧备份", "邮箱自动抽会；旧数据可在归档面板查看", () => { const el = document.getElementById("tw-new-btn"); if (el) el.focus(); }]].map(([n, title, desc, run]) =>
								h(
									"button",
									{ key: n, type: "button", onClick: run, style: { textAlign: "left", border: "1px solid " + C.borderLight, background: "transparent", borderRadius: 8, padding: "10px 12px", cursor: "pointer", fontFamily: FONT } },
									h("div", { style: { fontSize: 12, fontWeight: 600, color: C.text0 } }, n + ". " + title),
									h("div", { style: { fontSize: 11, color: C.text2, marginTop: 2, lineHeight: 1.45 } }, desc)
								)
							)
						)
					)
					: null,

				// 主体两栏
				h(
					"div",
					{ style: { display: "grid", gridTemplateColumns: narrow ? "1fr" : "minmax(0,1fr) 316px", gap: 14, padding: "0 20px 14px", alignItems: "start", flexShrink: 0 } },

					// 左栏
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 14, minWidth: 0 } },

						// ① 今日日程
						h(
							HCard,
							null,
							h(HCardHead, { title: "今日日程", meta: evBlocks.over ? rangeLabel + " · 含 " + evBlocks.over + " 场越界" : rangeLabel, action: h(HLink, { onClick: () => open("tidywork-meetings") }, "全部会议 →") }),
							renderTimeline()
						),

						// ② 待办
						h(
							HCard,
							null,
							h(
								HCardHead,
								{
									title: "待办",
									action: h(
										"div",
										{ style: { display: "flex", gap: 2, background: C.page, borderRadius: 7, padding: 2 } },
										tabDefs.map(([key, label]) =>
											h(
												"button",
												{
													key,
													onClick: () => setTab(key),
													style: {
														border: "none", cursor: "pointer", fontFamily: FONT, fontSize: 11.5,
														padding: "4px 8px", borderRadius: 5,
														background: tab === key ? C.main : "transparent",
														color: tab === key ? C.text0 : C.text1,
														fontWeight: tab === key ? 600 : 400,
														boxShadow: tab === key ? "0 1px 2px rgba(0,0,0,0.06)" : "none"
													}
												},
												label,
												h("span", { style: { color: C.text2, marginLeft: 2 } }, String(countTab(key)))
											)
										)
									)
								}
							),
							listItems.length
								? h(
									"div",
									{ style: { display: "flex", flexDirection: "column" } },
									listItems.map((t, i) =>
										h(
											"div",
											{
												key: t.id,
												style: { display: "flex", alignItems: "flex-start", gap: 10, padding: "8px 2px", borderBottom: i === listItems.length - 1 ? "none" : "1px solid " + C.borderLight, background: originBg(t.origin), borderRadius: 8 }
											},
											h(
												"button",
												{
													onClick: () => toggle(t),
													"aria-label": (t.done ? "标记为未完成：" : "标记为完成：") + t.title,
													style: {
														width: 34, height: 34, marginTop: -6, marginLeft: -8, flexShrink: 0,
														boxSizing: "border-box", cursor: "pointer", padding: 0, border: "none", background: "transparent",
														display: "flex", alignItems: "center", justifyContent: "center"
													}
												},
												h(
														"div",
														{ style: { width: 18, height: 18, boxSizing: "border-box", borderRadius: 5, border: "1.5px solid " + (t.done ? C.accent : C.text2), background: t.done ? C.accent : "transparent", display: "flex", alignItems: "center", justifyContent: "center", color: C.onAccent } },
														t.done ? h(HIcon, { d: "check", size: 10 }) : null
													)
											),
											h(
												"div",
												{ style: { flex: 1, minWidth: 0 } },
												h(
													"div",
													{ style: { fontSize: 13, display: "flex", alignItems: "center", gap: 7, color: t.done ? C.text2 : C.text0, textDecoration: t.done ? "line-through" : "none" } },
													h("span", { style: { width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: (PRIORITY[normPrio(t.priority)] || PRIORITY.normal).color } }),
													h("span", { title: t.title, style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, t.title)
												),
												h(
													"div",
													{ style: { fontSize: 11, color: C.text2, marginTop: 1, display: "flex", gap: 8 } },
													h("span", null, t.category || "未分类"),
													h("span", { style: isLate(t) ? { color: C.danger, fontWeight: 500 } : null }, dueLabel(t))
												)
											),
											h(
												"button",
												{ onClick: () => open("tidywork-todos"), style: { border: "none", background: "transparent", color: C.text2, fontSize: 11, cursor: "pointer", fontFamily: FONT, padding: "3px 4px", flexShrink: 0 } },
												"编辑"
											)
										)
									)
								)
								: h("div", { style: { fontSize: 12.5, color: C.text2, padding: "14px 2px" } }, todos === null ? "待办数据未加载，请点上方「重试」。" : "这个视图里还没有待办。"),

							// 行内新增
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", gap: 8, marginTop: 10, paddingTop: 10, borderTop: "1px dashed " + C.border } },
								h(HIcon, { d: "plus", size: 14, style: { color: C.accent } }),
								h("input", {
									id: "tw-home-add",
									value: draft,
									onChange: (e) => setDraft(e.target.value),
									onKeyDown: (e) => { if (e.key === "Enter") addTodo(); },
									placeholder: "添加一条待办，回车确认",
									style: { flex: 1, minWidth: 0, border: "none", outline: "none", background: "transparent", fontSize: 13, color: C.text0, fontFamily: FONT, padding: "5px 0" }
								}),
								h(DuePicker, { compact: true, value: addDue, onChange: setAddDue }),
								h(
									"button",
									{ onClick: addTodo, style: { border: "none", background: "transparent", color: C.accent, fontSize: 12, cursor: "pointer", fontFamily: FONT, padding: "4px 6px", borderRadius: 5, flexShrink: 0 } },
									"添加"
								)
							)
						)
					),

					// 右栏
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 14, minWidth: 0 } },

						// ④ 本周进度
						h(
							HCard,
							null,
							h(HCardHead, { title: "本周进度", meta: (parseYmd(weekS).getMonth() + 1) + "月" + parseYmd(weekS).getDate() + "日 – " + (parseYmd(weekE).getMonth() + 1) + "月" + parseYmd(weekE).getDate() + "日" }),
							diffOn
								? h(
									"div",
									{ style: { display: "flex", flexDirection: "column", gap: 14 } },
									// M02-D2：3.42 口径「大数字 + 2px 量尺」
									h(
										"div",
										{ style: { display: "flex", alignItems: "baseline", gap: 8 } },
										h("div", { style: { fontSize: 46, fontWeight: 600, letterSpacing: "-0.045em", lineHeight: 1 } }, String(weekRate)),
										h("span", { style: { fontSize: 12, color: C.text2 } }, "% 完成")
									),
									h(
										"div",
										{ style: { position: "relative", height: 2, background: C.border, flexShrink: 0 } },
										h("div", { style: { position: "absolute", left: 0, top: 0, height: 2, width: weekRate + "%", background: C.accent, transition: "width .4s ease" } })
									),
									progressStats
								)
								: h(
									"div",
									{ style: { display: "flex", alignItems: "center", gap: 14 } },
									h(
										"div",
										{ style: { position: "relative", width: 100, height: 100, flexShrink: 0 } },
										h(
											"svg",
											{ width: 100, height: 100, viewBox: "0 0 104 104" },
											h("circle", { cx: 52, cy: 52, r: ringR, fill: "none", stroke: C.hover, strokeWidth: 10 }),
											h("circle", {
												cx: 52, cy: 52, r: ringR, fill: "none", stroke: C.accent, strokeWidth: 10,
												strokeLinecap: "round",
												strokeDasharray: String(ringC),
												strokeDashoffset: String(ringC * (1 - rate / 100)),
												transform: "rotate(-90 52 52)",
												style: { transition: "stroke-dashoffset .45s ease" }
											})
										),
										h("div", { style: { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, fontWeight: 600, letterSpacing: -0.5 } }, String(rate), h("span", { style: { fontSize: 11, fontWeight: 400, color: C.text2, marginLeft: 1 } }, "%"))
									),
									progressStats
								),
							h("div", { style: { marginTop: 10, paddingTop: 9, borderTop: "1px solid " + C.borderLight, fontSize: 11, color: C.text2 } },
								totalN === 0 ? "还没有待办，先加一条吧。" : openN ? "还剩 " + openN + " 条未完成" + (lateN ? "，其中 " + lateN + " 条已逾期。" : "。") : "待办全部完成，今天可以收尾了。")
						),

						// ⑤ 最近笔记
						h(
							HCard,
							null,
							h(HCardHead, { title: "最近笔记", action: h(HLink, { onClick: () => open("tidywork-notes") }, "全部 →") }),
							recentNotes.length
								? recentNotes.map((n) =>
									h(
										"button",
										{
											key: n.id,
											onClick: () => open("tidywork-notes"),
											style: { display: "block", width: "100%", textAlign: "left", border: "none", background: "transparent", cursor: "pointer", fontFamily: FONT, padding: "7px 6px", borderRadius: 6 }
										},
										h(
											"div",
											{ style: { fontSize: 12.5, fontWeight: 500, color: C.text0, display: "flex", alignItems: "center", gap: 6 } },
											h("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, n.title || "无标题"),
											h("span", { style: { fontSize: 10.5, color: C.text2, fontWeight: 400, flexShrink: 0 } }, relTime(n.updatedAt || ""))
										),
										h("div", { style: { fontSize: 11, color: C.text2, marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, n.preview || "")
									)
								)
								: h("div", { style: { fontSize: 12.5, color: C.text2, padding: "12px 2px" } }, "还没有笔记，去创建一篇吧")
						),

						// ⑥ 本周节奏（原底部全宽点阵改为右栏竖排，一屏更紧凑）
						h(
							HCard,
							null,
							h(HCardHead, { title: "本周节奏", meta: "实心已完成 · 空心未完成 · 红边逾期" }),
							renderWeek()
						)
					)
				),

				// M01-D1：服务不可用页内 fallback 弹窗（3.42 链路；flag off 链路不触发）
				h(Modal, { open: fallbackOpen, title: "今日工作项暂时不可用", onClose: () => setFallbackOpen(false) },
					h("div", { style: { fontSize: 13, color: C.text1, lineHeight: 1.7 } },
						"当前环境拿不到宿主会话 / 工作区服务，无法新建今日工作项会话。你仍可以直接打开下面的看板继续处理："
					),
					h("div", { style: { display: "flex", flexDirection: "column", gap: 8, marginTop: 14 } },
						[["tidywork-todos", "待办看板"], ["tidywork-meetings", "会议日程"], ["tidywork-notes", "笔记"], ["tidywork-archive", "邮件归档"]].map(([pid, label]) =>
							h(Btn, { key: pid, style: { justifyContent: "flex-start" }, onClick: () => { setFallbackOpen(false); open(pid); } }, label)
						)
					)
				)

			);
		}

		// ===== 本地邮件归档（独立静态页，与会话工具共用 Python 引擎） =====
		// 归档导航草稿 → iframe 哈希：带 fields 时为 #prefill=<编码 JSON>（表单预填），
		// 仅带邮件编号时保持既有 #item=<id>（定位邮件）。纯函数，便于离线校验映射。
		function archiveNavHash(d) {
			if (!d) return "#";
			const id = String(d.raw_text || "").trim();
			const fields = d.fields && typeof d.fields === "object" ? d.fields : null;
			if (id && !fields) return "#item=" + encodeURIComponent(id);
			if (!fields) return "#";
			const payload = { raw_text: String(d.raw_text || ""), fields: fields || {}, nonce: d.nonce || "" };
			return "#prefill=" + encodeURIComponent(JSON.stringify(payload));
		}
		// ===== M07-D1：回收站页面（仅 flag on 注册；只读列表 + 恢复，无手工永久删除入口） =====
		function TrashPage() {
			const [items, setItems] = useState([]);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const load = () => {
				setLoading(true);
				api("/tidywork-api/trash")
					.then((d) => { setItems(d || []); setError(""); })
					.catch((e) => setError((e && e.message) || "加载回收站失败"))
					.finally(() => setLoading(false));
			};
			useEffect(load, []);
			const restore = (entry) => {
				restoreTrashEntry(entry.trashId, () => { toast("已恢复"); load(); });
			};
			const TYPE_LABEL = { todo: "待办", meeting: "会议", note: "笔记" };
			const fmt = (iso) => {
				const d = new Date(iso);
				if (isNaN(d.getTime())) return "";
				const p = (n) => String(n).padStart(2, "0");
				return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
			};
			const rows = items.map((entry) =>
				h("div", {
					key: entry.trashId,
					style: { display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: `1px solid ${C.borderLight}` }
				},
					h("span", { style: Object.assign({}, S.chip, { flexShrink: 0 }) }, TYPE_LABEL[entry.type] || entry.type),
					h("div", { style: { flex: 1, minWidth: 0 } },
						h("div", { style: { color: C.text0, fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, entry.title),
						h("div", { style: { color: C.text2, fontSize: 12, marginTop: 2 } },
							`删除于 ${fmt(entry.deletedAt)}${entry.expireAt ? " · 保留至 " + fmt(entry.expireAt) : ""}`)
					),
					h(Btn, { style: { flexShrink: 0 }, onClick: () => restore(entry) }, "恢复")
				)
			);
			return h("div", { style: { padding: "16px", background: C.page, minHeight: "100%" } },
				h("div", { style: { marginBottom: 4, color: C.text0, fontSize: 15, fontWeight: 700 } }, "回收站"),
				h("div", { style: { marginBottom: 12, color: C.text2, fontSize: 12 } }, "已删除条目保留 7 天，恢复后回到原列表；超期自动清除。"),
				loading ? h("div", { style: { color: C.text2, fontSize: 13, padding: "24px 0" } }, "加载中…")
					: error ? h("div", { style: { color: C.danger, fontSize: 13, padding: "24px 0" } }, error)
						: items.length === 0 ? h("div", { style: { color: C.text2, fontSize: 13, padding: "24px 0" } }, "回收站为空")
							: h("div", { style: { background: C.main, border: `1px solid ${C.borderLight}`, borderRadius: 10 } }, rows)
			);
		}

		// ===== M09-D1：邮箱配置 / 状态 / 本地自检页面（仅 flag on 注册；复用外置引擎，不起第二引擎） =====
		function SettingsPage() {
			const [cfg, setCfg] = useState(null);
			const [completeness, setCompleteness] = useState(null);
			const [engine, setEngine] = useState(null);
			const [checks, setChecks] = useState(null);
			const [form, setForm] = useState(null);
			const [busy, setBusy] = useState(false);
			const [errors, setErrors] = useState([]);
			const [health, setHealth] = useState(null);
			const [healthErr, setHealthErr] = useState("");

			const loadHealth = async () => {
				try {
					const d = await api("/tidywork-api/health");
					setHealth(d);
				} catch (e) {
					setHealthErr((e && e.message) || "健康诊断加载失败");
				}
			};

			const load = async () => {
				try {
					const d = await api("/tidywork-api/mail-config");
					setCfg(d.config);
					setCompleteness(d.completeness);
					setEngine(d.engine);
					setForm({
						email: d.config.account.email,
						display_name: d.config.account.display_name,
						auth_code: "",
						imap_host: d.config.imap.host,
						imap_port: String(d.config.imap.port),
						imap_ssl: d.config.imap.ssl,
						smtp_host: d.config.smtp.host,
						smtp_port: String(d.config.smtp.port),
						smtp_ssl: d.config.smtp.ssl,
						caldav_enabled: d.config.caldav.enabled,
						caldav_url: d.config.caldav.url,
						carddav_enabled: d.config.carddav.enabled,
						carddav_url: d.config.carddav.url,
						archive_root: d.config.storage.archive_root
					});
				} catch (e) {
					toast("读取配置失败：" + ((e && e.message) || "网络不可用"));
				}
			};
			useEffect(() => { load(); }, []);
			useEffect(() => { loadHealth(); }, []);

			const set = (key, value) => setForm((f) => Object.assign({}, f, { [key]: value }));

			const onSave = async () => {
				if (busy) return;
				setBusy(true); setErrors([]);
				try {
					const d = await api("/tidywork-api/mail-config", { method: "POST", body: JSON.stringify(form) });
					setCfg(d.config);
					setCompleteness(d.completeness);
					setForm((f) => Object.assign({}, f, { auth_code: "" }));
					toast("配置已保存");
					await load();
				} catch (e) {
					setErrors((e && e.payload && e.payload.errors) || [{ field: "config", reason: (e && e.message) || "保存失败" }]);
				} finally {
					setBusy(false);
				}
			};

			const onSelfCheck = async () => {
				if (busy) return;
				setBusy(true); setErrors([]);
				try {
					const d = await api("/tidywork-api/mail-selfcheck", { method: "POST" });
					setChecks(d.checks);
					toast(d.ok ? "本地自检通过" : "自检存在未通过项");
				} catch (e) {
					toast("自检失败：" + ((e && e.message) || ""));
				} finally {
					setBusy(false);
				}
			};

			if (!form) return h("div", { style: { padding: 16, color: C.text2, fontSize: 13 } }, "加载邮箱配置…");

			const missing = completeness && completeness.missing || [];
			const engineCounts = engine && engine.counts || { total: 0, declined: 0, by_tag: {} };
			const statusColor = completeness && completeness.status === "configured" ? C.success : C.warning;
			const fieldErr = (f) => (errors.find((x) => x.field === f) || {}).reason;

			const checkRow = (c, i) => h("div", { key: "c" + i, style: { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", fontSize: 13 } },
				h("span", { style: { width: 18, fontWeight: 700, color: c.skipped ? C.text2 : c.ok ? C.success : C.danger } }, c.skipped ? "·" : c.ok ? "✓" : "✕"),
				h("span", { style: { color: C.text0, width: 120 } }, c.label),
				h("span", { style: { color: C.text2, fontSize: 12 } }, c.detail || ""));

			return h("div", { style: { padding: 16, background: C.page, minHeight: "100%" } },
				h("div", { style: { marginBottom: 12, color: C.text0, fontSize: 15, fontWeight: 700 } }, "邮箱设置"),

				h("div", { style: { display: "flex", gap: 12, marginBottom: 16 } },
					h("div", { style: Object.assign({}, S.statCard, { flex: 1 }) },
						h("div", { style: S.statLabel }, "配置完整性"),
						h("div", { style: { fontSize: 16, fontWeight: 600, color: statusColor } }, completeness && completeness.status === "configured" ? "已配置" : "未配置完整"),
						missing.length ? h("div", { style: { color: C.warning, fontSize: 12, marginTop: 4 } }, "缺少：" + missing.join("、")) : null),
					h("div", { style: Object.assign({}, S.statCard, { flex: 1 }) },
						h("div", { style: S.statLabel }, "引擎待办条目"),
						h("div", { style: S.statValue }, String(engineCounts.total)),
						h("div", { style: { color: C.text2, fontSize: 12, marginTop: 4 } }, "已忽略 " + engineCounts.declined + " 条")),
					h("div", { style: Object.assign({}, S.statCard, { flex: 1 }) },
						h("div", { style: S.statLabel }, "最近扫描"),
						h("div", { style: { fontSize: 13, color: C.text0, marginTop: 2 } }, engine && engine.updated_at ? engine.updated_at : "尚未扫描"))),

				// ---- M11-D1：运行状态 / 诊断分区（复用本设置面板；仅 on 面板可达；GET 只读，不联网不回显 secret） ----
				health || healthErr ? h("div", { style: Object.assign({}, S.card, { marginBottom: 12 }) },
					h("div", { style: { padding: "10px 14px", fontSize: 13, fontWeight: 600, color: C.text0, borderBottom: "1px solid " + C.border } }, "运行状态 / 诊断"),
					h("div", { style: { padding: 14 } },
						healthErr ? h("div", { style: { color: C.danger, fontSize: 12 } }, healthErr) : null,
						health ? h("div", { style: { display: "flex", gap: 12, marginBottom: 10 } },
							h("div", { style: Object.assign({}, S.statCard, { flex: 1 }) },
								h("div", { style: S.statLabel }, "插件版本"),
								h("div", { style: S.statValue }, String((health.plugin && health.plugin.version) || "—"))),
							h("div", { style: Object.assign({}, S.statCard, { flex: 1 }) },
								h("div", { style: S.statLabel }, "数据目录"),
								h("div", { style: { fontSize: 12, color: C.text2, marginTop: 2 } }, health.data_root || "—")),
							h("div", { style: Object.assign({}, S.statCard, { flex: 1 }) },
								h("div", { style: S.statLabel }, "引擎条目"),
								h("div", { style: S.statValue }, String((health.engine && health.engine.counts && health.engine.counts.total) || 0)))
						) : null,
						health ? (health.checks || []).map((c, i) => checkRow(c, "h" + i)) : null,
						health && health.network && health.network.skipped ? h("div", { style: { marginTop: 8, color: C.text2, fontSize: 12, lineHeight: 1.6 } }, "连通性检查在生产环境跳过；诊断仅读取本地配置、引擎入口、解释器与启动留痕，不联网、不发信、不删信。") : null
					))
				: h("div", { style: { padding: "10px 14px", color: C.text2, fontSize: 13 } }, "加载运行状态…"),

				h("div", { style: Object.assign({}, S.card, { marginBottom: 12 }) },
					h("div", { style: { padding: "10px 14px", fontSize: 13, fontWeight: 600, color: C.text0, borderBottom: "1px solid " + C.border } }, "账户"),
					h("div", { style: { padding: 14, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } },
						h(Field, { label: "邮箱地址" }, h("input", { style: S.input, value: form.email, placeholder: "name@qq.com", onChange: (e) => set("email", e.target.value) })),
						h(Field, { label: "发件人显示名" }, h("input", { style: S.input, value: form.display_name, placeholder: "留空使用账号名", onChange: (e) => set("display_name", e.target.value) })),
						h(Field, { label: "授权码（留空不改动）" }, h("input", { style: S.input, type: "password", value: form.auth_code, placeholder: cfg.account.auth_code === "masked" ? "已配置（掩码）" : "未配置", onChange: (e) => set("auth_code", e.target.value) })))),

				h("div", { style: Object.assign({}, S.card, { marginBottom: 12 }) },
					h("div", { style: { padding: "10px 14px", fontSize: 13, fontWeight: 600, color: C.text0, borderBottom: "1px solid " + C.border } }, "IMAP / SMTP"),
					h("div", { style: { padding: 14, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } },
						h(Field, { label: "IMAP 主机" }, h("input", { style: S.input, value: form.imap_host, onChange: (e) => set("imap_host", e.target.value) })),
						h(Field, { label: "IMAP 端口" }, h("input", { style: S.input, value: form.imap_port, onChange: (e) => set("imap_port", e.target.value) })),
						h(Field, { label: "SMTP 主机" }, h("input", { style: S.input, value: form.smtp_host, onChange: (e) => set("smtp_host", e.target.value) })),
						h(Field, { label: "SMTP 端口" }, h("input", { style: S.input, value: form.smtp_port, onChange: (e) => set("smtp_port", e.target.value) })),
						h(Field, { label: "IMAP SSL" }, h("input", { type: "checkbox", checked: !!form.imap_ssl, onChange: (e) => set("imap_ssl", e.target.checked) })),
						h(Field, { label: "SMTP SSL" }, h("input", { type: "checkbox", checked: !!form.smtp_ssl, onChange: (e) => set("smtp_ssl", e.target.checked) })))),

				h("div", { style: Object.assign({}, S.card, { marginBottom: 12 }) },
					h("div", { style: { padding: "10px 14px", fontSize: 13, fontWeight: 600, color: C.text0, borderBottom: "1px solid " + C.border } }, "日历 / 联系人"),
					h("div", { style: { padding: 14, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } },
						h(Field, { label: "CalDAV 启用" }, h("input", { type: "checkbox", checked: !!form.caldav_enabled, onChange: (e) => set("caldav_enabled", e.target.checked) })),
						h(Field, { label: "CalDAV 地址" }, h("input", { style: S.input, value: form.caldav_url, onChange: (e) => set("caldav_url", e.target.value) })),
						h(Field, { label: "CardDAV 启用" }, h("input", { type: "checkbox", checked: !!form.carddav_enabled, onChange: (e) => set("carddav_enabled", e.target.checked) })),
						h(Field, { label: "CardDAV 地址" }, h("input", { style: S.input, value: form.carddav_url, onChange: (e) => set("carddav_url", e.target.value) })))),

				h(Field, { label: "归档库目录" }, h("input", { style: S.input, value: form.archive_root, onChange: (e) => set("archive_root", e.target.value) })),

				errors.length ? h("div", { style: { margin: "8px 0", color: C.danger, fontSize: 12 } }, errors.map((x, i) => h("div", { key: "e" + i }, `· ${x.field}：${x.reason}`))) : null,

				h("div", { style: { display: "flex", gap: 8, marginTop: 12 } },
					h(Btn, { primary: true, onClick: onSave, disabled: busy }, "保存配置"),
					h(Btn, { onClick: onSelfCheck, disabled: busy }, "运行本地自检")),

				checks && checks.length ? h("div", { style: Object.assign({}, S.card, { marginTop: 12 }) },
					h("div", { style: { padding: "10px 14px", fontSize: 13, fontWeight: 600, color: C.text0, borderBottom: "1px solid " + C.border } }, "自检结果"),
					h("div", { style: { padding: 14 } }, checks.map(checkRow))) : null,

				h("div", { style: { marginTop: 12, color: C.text2, fontSize: 12, lineHeight: 1.6 } },
					"自检优先检查本地配置、引擎入口与扫描清单；IMAP/SMTP 连通性仅在隔离 mock 环境执行，生产环境不联网测试、不发信、不删信。授权码保存后仅以掩码展示，不回显明文。"));
		}

		// ===== M08-D1：数据迁移页面（仅 flag on 注册；整库导出 / 预览碰撞 → 显式导入，默认不覆盖） =====
		function TransferPage() {
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [fileName, setFileName] = useState("");
			const [preview, setPreview] = useState(null);
			const [result, setResult] = useState(null);
			const [pkg, setPkg] = useState(null);
			const inputRef = useRef(null);

			const readTextFallback = (file) => new Promise((res, rej) => {
				const reader = new FileReader();
				reader.onload = () => res(reader.result);
				reader.onerror = () => rej(new Error("读取文件失败"));
				reader.readAsText(file);
			});

			const onExport = () => {
				setBusy(true); setError(""); setResult(null);
				api("/tidywork-api/export")
					.then((data) => {
						try {
							const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
							const url = URL.createObjectURL(blob);
							const a = document.createElement("a");
							const stamp = String((data && data.exportedAt) || "export").replace(/[:.]/g, "-");
							a.href = url;
							a.download = "tidywork-export-" + stamp + ".json";
							document.body.appendChild(a);
							a.click();
							a.remove();
							URL.revokeObjectURL(url);
						} catch (e) { /* 测试桩无 Blob/URL：仅保留请求与提示 */ }
						toast("已导出整库");
					})
					.catch((e) => setError((e && e.message) || "导出失败"))
					.finally(() => setBusy(false));
			};

			const onFile = async (e) => {
				const file = e && e.target && e.target.files && e.target.files[0];
				if (!file) return;
				setBusy(true); setError(""); setPreview(null); setResult(null);
				try {
					const text = file.text ? await file.text() : await readTextFallback(file);
					let body;
					try { body = JSON.parse(text); } catch (_) { setError("导入包不是合法 JSON"); setBusy(false); return; }
					setPkg(body);
					setFileName(file.name || "导入包");
					const d = await api("/tidywork-api/import/preview", { method: "POST", body: JSON.stringify(body) });
					setPreview(d);
				} catch (err) {
					setError((err && err.message) || "预览失败");
				} finally { setBusy(false); }
			};

			const onImport = async () => {
				if (!pkg || busy) return;
				setBusy(true); setError("");
				try {
					const d = await api("/tidywork-api/import", { method: "POST", body: JSON.stringify(pkg) });
					setResult(d);
				} catch (err) {
					setError((err && err.message) || "导入失败");
				} finally { setBusy(false); }
			};

			const TYPE_LABEL = { todo: "待办", meeting: "会议", note: "笔记" };
			const att = preview && preview.attachments;
			const resAtt = result && result.attachments;
			const resC = result && result.counts;
			const collisionRows = (preview && preview.collisions || []).map((c, i) =>
				h("div", { key: "c" + i, style: { color: C.text2, fontSize: 12, padding: "4px 0" } },
					`碰撞跳过：[${TYPE_LABEL[c.type] || c.type}] ${c.title || c.id || c.mail_key || ""}（${c.reason}）`));
			const invalidRows = (preview && preview.invalid || []).map((c, i) =>
				h("div", { key: "i" + i, style: { color: C.danger, fontSize: 12, padding: "4px 0" } },
					`无效条目：[${TYPE_LABEL[c.type] || c.type}] #${c.index} ${c.reason}`));

			return h("div", { style: { padding: "16px", background: C.page, minHeight: "100%" } },
				h("div", { style: { marginBottom: 4, color: C.text0, fontSize: 15, fontWeight: 700 } }, "数据迁移"),
				h("div", { style: { marginBottom: 12, color: C.text2, fontSize: 12 } }, "导出整库全字段 JSON；导入前先预览碰撞与无效条目，确认后才写入，默认不覆盖任何既有记录。"),
				h("div", { style: { marginBottom: 12, background: C.main, border: `1px solid ${C.borderLight}`, borderRadius: 10, padding: 16 } },
					h("div", { style: { color: C.text0, fontSize: 13, fontWeight: 600, marginBottom: 8 } }, "导出"),
					h(Btn, { style: { flexShrink: 0 }, onClick: onExport, disabled: busy }, "导出整库 JSON")
				),
				h("div", { style: { background: C.main, border: `1px solid ${C.borderLight}`, borderRadius: 10, padding: 16 } },
					h("div", { style: { color: C.text0, fontSize: 13, fontWeight: 600, marginBottom: 8 } }, "导入"),
					h("input", {
						ref: inputRef, type: "file", accept: "application/json,.json",
						style: { display: "none" }, onChange: onFile
					}),
					h(Btn, { style: { flexShrink: 0 }, onClick: () => { if (inputRef.current && inputRef.current.click) inputRef.current.click(); } }, "选择导入包"),
					fileName ? h("div", { style: { color: C.text2, fontSize: 12, marginTop: 8 } }, `已选择：${fileName}`) : null,
					preview ? h("div", { style: { marginTop: 10 } },
						h("div", { style: { color: C.text0, fontSize: 12, fontWeight: 600 } },
							`候选：待办 ${preview.candidates.todos} · 会议 ${preview.candidates.meetings} · 笔记 ${preview.candidates.notes}`),
						att ? h("div", { style: { color: C.text2, fontSize: 12, marginTop: 4 } },
							`附件：待恢复 ${att.included} · 已存在 ${att.existing} · 跳过 ${(att.skipped || []).length}`) : null,
						preview.checksumOk === false ? h("div", { style: { color: C.danger, fontSize: 12, marginTop: 4 } }, "校验和不一致，请核对包来源") : null,
						collisionRows, invalidRows,
						h(Btn, { style: { flexShrink: 0, marginTop: 10 }, onClick: onImport, disabled: busy }, "确认导入")
					) : null,
					result ? h("div", { style: { marginTop: 10, color: C.text0, fontSize: 12 } },
						`导入完成：新增 待办 ${resC.imported.todos} / 会议 ${resC.imported.meetings} / 笔记 ${resC.imported.notes}；跳过 待办 ${resC.skipped.todos} / 会议 ${resC.skipped.meetings} / 笔记 ${resC.skipped.notes}`,
						resAtt ? h("div", { style: { color: C.text2, fontSize: 12, marginTop: 4 } },
							`附件：恢复 ${resAtt.restored} · 已存在 ${resAtt.existing} · 跳过 ${(resAtt.skipped || []).length}`) : null
					) : null,
					error ? h("div", { style: { color: C.danger, fontSize: 12, marginTop: 8 } }, error) : null
				)
			);
		}

		function ArchivePage() {
			const [hash, setHash] = useState("#");
			useEffect(() => twNav.subscribe("archive", (d) => {
				if (!d) return;
				setHash(archiveNavHash(d));
			}), []);
				return h("iframe", {
					title: "邮件归档",
					src: "/tidywork-api/ui/archive.html" + hash,
					style: { display: "block", width: "100%", height: "calc(100vh - 56px)", minHeight: 560, border: 0, background: "#f4f6f8" }
				});
			}

			// ===== 侧边栏图标（16×16 填充 SVG） =====
		function makeIcon(path) {
			return function SideIcon() {
				return h(
					"svg",
					{ width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", xmlns: "http://www.w3.org/2000/svg", style: { flexShrink: 0 } },
					h("path", { d: path, fill: "currentColor" })
				);
			};
		}
		const Icons = {
			home: makeIcon("M1 8l7-6 7 6v7a1 1 0 0 1-1 1h-4v-5H6v5H2a1 1 0 0 1-1-1V8z"),
			todos: makeIcon("M2 3h9v2H2V3zm0 4h9v2H2V7zm0 4h6v2H2v-2zm9-1l2 2 3.5-3.5L16 9.5 13 12.5 11 10.5l1-1z"),
			meetings: makeIcon("M3 2h2v2h6V2h2v2h2v9H1V4h2V2zm-1 7h12V6H2v3zm3 4v2H3v-2h2zm8 0v2h-2v-2h2z"),
			notes: makeIcon("M2 2h12v2H2V2zm0 4h12v2H2V6zm0 4h8v2H2v-2zm10 0h2v5h-2v-5zm-3 0h2v3H9v-3z"),
			archive: makeIcon("M2 3h12v3H2V3zm1 4h10v7H3V7zm4 2v2h2V9H7z"),
			trash: makeIcon("M3 4h10v10H3V4zm2-2h6v2H5V2zm1 4v6h1.5V6H6zm3 0v6h1.5V6H9z"),
			transfer: makeIcon("M1 8h5V4l6 4-6 4V8H1zm7-6h6v2H8V2zm0 4h6v2H8V6zm0 4h6v2H8v-2z"),
			settings: makeIcon("M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.4 4l1.5 1.5-1.7 1.7-1.8-.7a7 7 0 0 1-2.8 1.6L15.4 17h-2.8l-.2-1.9a7 7 0 0 1-2.8-1.6l-1.8.7-1.7-1.7L7.6 12 6.1 10.5l1.7-1.7 1.8.7a7 7 0 0 1 2.8-1.6L12.6 6h2.8l.2 1.9a7 7 0 0 1 2.8 1.6l1.8-.7 1.7 1.7L20.4 12z")
		};

		// ===== 客户端插件注册 =====
		const inject = ["slots", "locale", "layout", "workspaces", "uiWorkspace"];
		const NS = "tidywork";
		const HOME = { id: "tidywork-home", order: -10, labelKey: "home" };
		const PANELS = [
			{ id: "tidywork-todos", kind: "todos", labelKey: "todos", order: -8 },
			{ id: "tidywork-meetings", kind: "meetings", labelKey: "meetings", order: -7 },
			{ id: "tidywork-notes", kind: "notes", labelKey: "notes", order: -6 },
			{ id: "tidywork-archive", kind: "archive", labelKey: "archive", order: -5 }
		];
		// 导航事件总线：按目标面板分别订阅和暂存，避免旧页面忽略其他 kind 后吞掉草稿。
		// selectPanel 是异步渲染；目标页面尚未挂载时保留完整 fields，订阅后再补发。
		const twNav = {
			handlers: [],
			pending: {},
			subscribe(kind, fn) {
				const entry = { kind, fn };
				this.handlers.push(entry);
				const pending = this.pending[kind];
				if (pending) {
					delete this.pending[kind];
					try { fn(pending); } catch (e) { this.pending[kind] = pending; }
				}
				return () => { this.handlers = this.handlers.filter((item) => item !== entry); };
			},
			emit(payload) {
				const kind = payload && payload.kind;
				if (!kind) return false;
				const handlers = this.handlers.filter((item) => item.kind === kind);
				if (!handlers.length) {
					this.pending[kind] = payload;
					return false;
				}
				let handled = false;
				handlers.forEach((entry) => {
					try { entry.fn(payload); handled = true; } catch (e) {}
				});
				if (handled) delete this.pending[kind];
				else this.pending[kind] = payload;
				return handled;
			}
		};

		// ===== 页面样式注入（不再改宿主的 title / favicon）=====
		// v3.23：侧边栏品牌连文字一起交回宿主后，标签页标题与图标也恢复 DSH 原样（DeepSeek Harness + 鲸鱼），
		// 这里只负责把主题变量和笔记 Markdown 样式注入 head；DSH 路由切换会重建 head，
		// 用 MutationObserver 守着，并在内部做幂等判断，避免自己改自己形成死循环。

		function applyBranding() {
			if (typeof document === "undefined") return () => {};
			// 主题变量：强调色/状态色的深浅两套，一次性注入 head；DSH 路由切换会重建 head，
			// 所以跟着下面的观察器一起补回（已有就跳过，避免自触发循环）。
			// v3.24：分隔线 CSS 并入 tidywork-theme 这张 <style> 一起注入——
			// 旧版把它挂在 brand.mark 槽位里，v3.23 品牌交回宿主后不再注册该槽位，
			// 导致分隔线样式没有任何节点挂载；打点脚本照常跑，但样式进不了页面，线就出不来。
			const setTheme = () => {
				if (document.getElementById("tidywork-theme")) return;
				const st = document.createElement("style");
				st.id = "tidywork-theme";
				// 分隔线样式并入主题 <style> 一起注入，避免依赖 brand.mark 槽位挂载
				st.textContent = THEME_CSS;
				document.head.appendChild(st);
				// 笔记的 Markdown 样式也随 head 一起补回（DSH 路由切换会重建 head）
				ensureMdCss();
			};
			setTheme();

			let scheduled = false;
			const schedule = () => {
				if (scheduled) return;
				scheduled = true;
				// 不用 rAF：后台标签页里 rAF 会被浏览器节流，修正就永远不执行。setTimeout 不受此限。
				const raf = (fn) => setTimeout(fn, 0);
				raf(() => {
					scheduled = false;
					ensureMdCss();
					setTheme();
				});
			};
			const mo = new MutationObserver(schedule);
			if (document.head) mo.observe(document.head, { childList: true, subtree: true, characterData: true });
			return () => mo.disconnect();
		}

		/** 应用主体：工作台主面板 + 3 组侧边栏入口/主面板（品牌保持宿主原样）。 */
		function apply(ctx) {
			// M01：UI 差异总开关；off（默认）= 4.8.21 基线，on = 仅启用登记过的 3.42 差异。
			const diffOn = uiDiffOn();
			// 主题与 Markdown 样式注入（跟随页面生命周期）
			ctx.effect(() => applyBranding(), "tidywork: branding");
			// M01-D2：普通新会话路由；仅宿主服务可用时安全接入，缺服务有回退。
			if (diffOn) {
				ctx.effect(() => installNewSessionRouting(ctx), "tidywork: new-session-routing");
			}

			const dict = { home: "工作台", todos: "待办", meetings: "会议", notes: "笔记", archive: "邮件归档", trash: "回收站", transfer: "数据迁移", settings: "邮箱设置" };
			ctx.effect(() => ctx.locale.register(NS, { zh: dict, en: dict }), "tidywork: locale");
			const t = ctx.locale.bind(NS);
			const pages = { todos: TodosPage, meetings: MeetingsPage, notes: NotesPage, archive: ArchivePage, trash: TrashPage, transfer: TransferPage, settings: SettingsPage };

			// —— 品牌：v3.26 起换成 TidyWork 连体字标 ——
			// 侧边栏顶部 mark（图标）+ name（文字）两个槽位用 priority -100 遮蔽宿主默认：
			// mark 渲染蓝底圆角 TW 图标，name 渲染「Tidy 黑 / Work 蓝」双色连体字标；
			// 折叠窄栏只留 mark。分隔线仍由下方打点脚本标 .tw-panel-native，样式随 THEME_CSS 注入。
			// 官方 logo 完整版（图形 + TidyWork 字标，240px 高透明 WebP）：
			// 源文件 assets/logo-full.webp；内联 data URI，避免插件静态资源路径差异导致不显示。
			const TW_LOGO_URI = "data:image/webp;base64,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";
			// M01-D3：flag off 保留当前 TidyWork 连体字标；flag on 品牌槽位交回宿主（3.42 口径），不再遮蔽。
			if (!diffOn) {
				ctx.slots.inject("sidebar.brand.mark", () =>
					// 整张 logo（图形 + 字标）一次渲染，宽度按高度等比展开，不再单独拼文字
					ctx.slots.register({ name: "sidebar.brand.mark", priority: -100 }, (owner) => {
						const size = (owner && owner.size) || 24;
						return h("img", {
							src: TW_LOGO_URI,
							alt: "TidyWork",
							draggable: false,
							style: { height: Math.round(size * 1.15), width: "auto", maxWidth: "100%", display: "block", flexShrink: 0, objectFit: "contain", userSelect: "none" }
						});
					})
				);
				ctx.slots.inject("sidebar.brand.name", () =>
					// 字标已并入 logo 图，name 槽位留空占位（保持槽位注册，避免宿主回落默认名）
					ctx.slots.register({ name: "sidebar.brand.name", priority: -100 }, () =>
						h("span", { style: { display: "none" }, "aria-hidden": "true" })
					)
				);
			}

			// —— 侧边栏分组分隔线打点 ——
			// 宿主面板行（button.panelRow）不把面板 id 写进 DOM（按钮上只有 aria-label），CSS
			// 选不到 tidywork-* 行；旧版按 aria-label="插件" 匹配，既依赖中文文案，又会锚错。
			// TidyWork 四个入口 order 恒为 -10..-6（最靠前），运行时按标签把它们标成 .tw-panel，
			// 其后第一条原生行标成 .tw-panel-native（分隔线锚点），与宿主文案/排序/未固定状态解耦；
			// MutationObserver 跟随面板/会话增删与折叠重建 DOM 后重新打点，幂等不重复。
			const TW_LABELS = ["工作台", "待办", "会议", "笔记", "邮件归档", "回收站"];
			function paintSidebarDivider() {
				if (typeof document === "undefined") return;
				const navs = Array.from(document.querySelectorAll("nav"));
				for (const nav of navs) {
					// 只认面板行 button.panelRow；「新会话」等按钮不是面板行，避免误判进分组。
					const rows = Array.from(nav.querySelectorAll("button.panelRow"));
					if (rows.length === 0) continue;
					let sawTw = false;
					for (const row of rows) {
						const label = (row.getAttribute("aria-label") || row.textContent || "").trim();
						const isTw = TW_LABELS.some((tw) => label === tw || label.indexOf(tw + " ") === 0 || label.indexOf(tw + "：") === 0 || label.indexOf(tw + ":") === 0);
						row.classList.remove("tw-panel", "tw-panel-native");
						if (isTw) {
							sawTw = true;
							row.classList.add("tw-panel");
						} else if (sawTw) {
							row.classList.add("tw-panel-native");
							break;
						}
					}
				}
			}
			let dividerObserver = null;
			function setupDivider() {
				paintSidebarDivider();
				if (dividerObserver) return;
				if (typeof document === "undefined" || !document.body) return;
				dividerObserver = new MutationObserver(() => {
					if (setupDivider._timer) clearTimeout(setupDivider._timer);
					setupDivider._timer = setTimeout(paintSidebarDivider, 120);
				});
				dividerObserver.observe(document.body, { childList: true, subtree: true });
			}
			ctx.effect(() => {
				setupDivider();
				return () => {
					if (dividerObserver) { dividerObserver.disconnect(); dividerObserver = null; }
					if (setupDivider._timer) clearTimeout(setupDivider._timer);
				};
			}, "tidywork: sidebar divider");

			// —— 工作台主面板（order 最前，默认首屏） ——
			ctx.slots.inject("sidebar.panellist", () =>
				ctx.slots.register({ name: "sidebar.panellist", id: HOME.id, order: HOME.order, locale: NS, label: () => t("home") }, Icons.home)
			);
			ctx.slots.inject("main", () =>
				ctx.slots.register(
					{ name: "main", key: HOME.id, locale: NS, inject: () => ({
						openConversation: () => ctx.layout.selectPanel(null),
						openPanel: (id) => ctx.layout.selectPanel(id),
						// 新建工作项 = 回到今天的 TidyWork 会话；flag on 走 3.42 链路并接收页内 fallback，flag off 保持基线链路
						openTodayWork: (fallback) => diffOn
							? openTodayWorkItemV342(ctx, fallback)
							: openTodayWorkItemLegacy(ctx)
					}) },
					HomePage
				)
			);

			// —— 工作区面板；M07-D1：回收站入口仅 flag on 注册，off 严格保持原五入口 ——
			const panelList = diffOn
				? PANELS.concat([
					{ id: "tidywork-trash", kind: "trash", labelKey: "trash", order: -4 },
					{ id: "tidywork-transfer", kind: "transfer", labelKey: "transfer", order: -3 },
						{ id: "tidywork-settings", kind: "settings", labelKey: "settings", order: -2 }
				])
				: PANELS;
			for (const panel of panelList) {
				const id = panel.id;
				const key = panel.kind;
				ctx.slots.inject("sidebar.panellist", () =>
					ctx.slots.register({ name: "sidebar.panellist", id, order: panel.order, locale: NS, label: () => t(panel.labelKey) }, Icons[key])
				);
				ctx.slots.inject("main", () =>
					ctx.slots.register({ name: "main", key: id, locale: NS, inject: () => ({ openPanel: (pid) => ctx.layout.selectPanel(pid) }) }, pages[key])
				);
			}

			// —— 表单草稿轮询：导航是第一优先级，预填只是可选增强 ——
			let draftLastNonce = null;
			let draftNavigationStarted = false;
			const pollDraft = () => {
				api("/tidywork-api/draft")
					.then((d) => {
						if (!d || !d.nonce || d.nonce === draftLastNonce) return;
						const kind = ["meeting", "note", "archive", "meeting-list"].includes(d.kind) ? d.kind : "todo";
						const target = kind === "meeting" || kind === "meeting-list" ? "tidywork-meetings" : kind === "note" ? "tidywork-notes" : kind === "archive" ? "tidywork-archive" : "tidywork-todos";
						draftNavigationStarted = true;
						// 先选择看板；选择失败时保留草稿和 nonce，下一秒继续重试。
						try { ctx.layout.selectPanel(target); } catch (e) { return; }
						draftLastNonce = d.nonce;
						if (kind !== "note") {
							// 投递完整草稿，包括 fields；目标页面未挂载时由 twNav 按 kind 暂存。
							twNav.emit(Object.assign({}, d, { kind: kind }));
						}
						api("/tidywork-api/draft", { method: "DELETE" }).catch(() => {});
					})
					.catch(() => {});
			};
			setInterval(pollDraft, 1000);
			pollDraft();

			// M01-D4：flag on 时记住并恢复上次停留的有效面板；flag off 保持基线（默认落工作台）。
			const LAST_PANEL_KEY = "tidywork:lastPanel";
			const validPanels = [HOME.id].concat(PANELS.map((p) => p.id));
			if (diffOn) {
				const rememberPanel = (id) => {
					try { localStorage.setItem(LAST_PANEL_KEY, id || HOME.id); } catch (e) { /* 隐私模式忽略 */ }
				};
				ctx.effect(() => {
					// panelInfo 是 ObservableSnapshot：getSnapshot() + subscribe(fn)（宿主 ui-layout 的稳定契约）
					const src = ctx.layout && ctx.layout.panelInfo;
					if (!src || !src.subscribe) return () => {};
					const read = () => {
						try {
							const snap = src.getSnapshot ? src.getSnapshot() : null;
							const id = snap && snap.activePanelId;
							if (id && validPanels.indexOf(id) !== -1) rememberPanel(id);
						} catch (e) { /* 快照读取失败不影响主流程 */ }
					};
					read();
					return src.subscribe(read);
				}, "tidywork: remember-panel");
			}

			// —— 默认打开工作台主面板；AI 已开始导航时不得抢回首页 ——
			setTimeout(() => {
				if (draftNavigationStarted) return;
				let want = HOME.id;
				if (diffOn) {
					try { const saved = localStorage.getItem(LAST_PANEL_KEY); if (saved && validPanels.indexOf(saved) !== -1) want = saved; } catch (e) { /* ignore */ }
				}
				try {
					ctx.layout.selectPanel(want);
				} catch (e) {
					/* layout 未就绪则保持 DSH 默认对话页 */
				}
			}, 150);
		}

		globalThis.__tidyworkArchiveNavHash = archiveNavHash;
		// 周条标题判定纯函数（离线测试出口）
		globalThis.__tidyworkMeetingUi = { stripTitleForWeek, weekMondayOf };
		// M01：UI 差异开关与清单（只读自检出口；flag 默认 off）
		globalThis.__tidyworkUiDiff = { key: UI_FLAG_KEY, enabled: uiDiffOn(), diffs: UI_DIFFS };
	exports.apply = apply;
		exports.inject = inject;
		exports.uiDiff = { key: UI_FLAG_KEY, diffs: UI_DIFFS };
		return module.exports;
	}
});