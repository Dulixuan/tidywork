# TidyWork DSH 标准回归测试集

面向当前 **19 个启用工具**，以 **DeepSeek v4.1 Flash（`deepseek-flash`）** 为目标调用模型。测试资产可随项目迁移，用于集成后的功能回归、工具选择验收与性能对比。

**与其他 DSH 整合时，先读 [MIGRATION.md](MIGRATION.md)，使用统一 `migration.config.json`、`preflight.py` 和独立 ZIP 测试包；45 个用例无需随机器路径修改。**

## 1. 测试分层

| 层级 | 是否调用真实模型 | 是否连接 QQ 邮箱 | 主要目的 |
|---|---:|---:|---|
| `contract` | 否 | 否 | 验证 18 工具注册、参数转发、返回结构、导航草稿、看板同步、归档确认门槛与组合链路 |
| `dsh_headless` | 是，Flash | 否 | 验证自然语言选工具、参数完整度、多轮上下文、Token 与墙钟耗时 |

所有邮件、清单和归档写入都指向每个用例自己的模拟引擎及临时目录。测试不会修改正式清单、真实归档，也不会连接 QQ 邮箱。真实邮箱的小范围预览或真实归档不是本自动化套件的一部分，仍需单独预览和明确确认。

## 2. 文件结构

```text
DSH工具测试用例/
├─ manifest.json                 # 启用工具基线、数量与同步规则
├─ suite.json                    # 标准机器可读测试用例
├─ case-schema.json              # 用例 JSON Schema
├─ 测试用例清单.md               # 自动导出的逐工具覆盖矩阵与场景目录
├─ migration.config.json         # 跨机器路径与模型配置，不含私人绝对路径
├─ migration_config.py           # 配置合并、环境变量与 DSH 自动发现
├─ MIGRATION.md                  # 对方 DSH 的接入契约与验收顺序
├─ preflight.py                  # 迁移环境预检
├─ run_contract_tests.py         # 离线契约运行器
├─ validate_assets.py            # 注册表、覆盖与结构校验
├─ run_flash_tests.py            # DSH 原生 Flash 会话运行器
├─ export_case_catalog.py        # 从 suite.json 再生成用例目录
├─ build_test_package.py         # 生成独立 ZIP 与 SHA-256 清单
├─ verify_package.py             # 对方校验交付包完整性
├─ harness/                     # 宿主挂载、模拟引擎和模型 patch
└─ results/                     # JSON/Markdown 报告、原始 NDJSON、隔离工作目录
```

`suite.json + case-schema.json + manifest.json` 是实现无关的核心测试资产；其他测试系统可按 `driver`、 `calls`、`turns`、`expect_tools` 和 `forbidden_tools` 字段导入或适配。

## 3. 快速执行

在本目录运行：

```powershell
# 迁移预检与资产同步；安装 jsonschema 时会额外做完整 Schema 校验
python preflight.py --mode contract
python validate_assets.py

# 离线契约 + UI 日期边界：适合每次迁移和提交后的快速回归
python run_contract_tests.py

# 全量真实 Flash：顺序执行，避免账号与模型并发干扰
python run_flash_tests.py --timeout 120

# 单工具或单场景
python run_contract_tests.py --case MAIL-001
python run_flash_tests.py --case FLASH-ARC-002

# 按组执行
python run_contract_tests.py --group archive
python run_flash_tests.py --group mail

# 多轮性能与稳定性：同一批场景重复 3 次
python run_flash_tests.py --case FLASH-ARC-002 --case FLASH-ARC-004 --repeat 3 --report-name flash-archive-repeat

# 工具或用例变化后重新导出目录并生成独立迁移包
python export_case_catalog.py
python build_test_package.py

# 维护方可选：从 ZIP 在异目录跑完整契约和普通会议、腾讯建会、时间区间 Flash 冒烟
python run_migration_simulation.py --flash
```

退出码：`0` 表示全部通过，`1` 表示有用例失败，`2` 表示工具同步或环境检查失败。即使失败也会尽量写出报告。

## 4. 运行环境

- Windows、Python 3、Node.js；DSH 已安装并可运行 headless。
- Flash 测试要求当前 DSH 账号已登录，账号模型列表能返回 `deepseek-flash`。
- 测试 patch 只在 `tidywork-test` profile 的 headless 覆盖层启用账号授权与 TidyWork，不修改桌面正式 profile。
- 默认验证环境：DSH `0.2.2-rc.5`、Electron Node `v24.21.0`、系统 Node `v22.23.2`。

迁移后路径不同时，可通过环境变量指定，无需改用例：

```powershell
$env:DSH_EXE = "D:\Apps\DeepSeek Harness\DeepSeek Harness.exe"
$env:DSH_BIN_PATH = "D:\Apps\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js"
$env:TIDYWORK_PLUGIN_ENTRY = "D:\project\dsh-plugin\plugin\lib\index.js"
```

建议迁移顺序：**保留相对目录结构 → 先跑 contract → 再跑 Flash → 对比报告中的工具序列、参数、Token 和耗时**。

## 5. 报告

默认产物：

- `results/contract-report.json` / `.md`：确定性契约结果。
- `results/flash-report.json` / `.md`：真实 Flash 验收、逐轮工具调用、参数、Token 和性能统计。
- `results/flash-work/<用例>/<轮次>/turn-N/events.jsonl`：DSH 原始事件，便于复核，不依赖模型文字自述。

墙钟耗时包含 DSH/Electron 启动、账号模型列表加载、模型推理和工具执行，**不等于纯模型 API 延迟**。对比不同版本时应使用相同机器、相同用例、相同 repeat 次数。

## 6. 导航结构化预填回归

- `NAV-002` 逐字段检查待办标题、类型、优先级、分类、截止与反馈对象。
- `NAV-003/005` 检查普通会议和已有腾讯会议号都默认 `meeting_kind=note`。
- `NAV-006` 检查显式腾讯建会的主题、时间、邀请邮箱、人数，以及非白名单字段不会进入草稿。
- `NAV-007` 检查多个会议室与已有线上会议号以数组进入统一主表单。
- `FLASH-NAV-002～007` 在真实 DeepSeek Flash 会话中断言工具参数，不以模型文字自述代替字段验收。
- `FLASH-NAV-007` 检查两个会议室和已有会议号正确进入动态列表，且不触发新建腾讯会议。
- UI/API 契约同时覆盖主子表单、动态参会人、会议号追加、会前编辑、开始后只读、邮件会议默认导入和人工修改防覆盖。
- `FLASH-NAV-006` 连续覆盖 `9-11点`、`上午9点到11点`、`9:00-11:00`，三种写法都必须同时给出 `time=09:00` 和 `meeting_end=11:00`。
- `${today}` / `${tomorrow}` 是 Flash 断言内置动态日期占位符，跨日期执行无需修改用例。

## 7. 新增工具时必须同步

1. 在 `manifest.json` 增加或调整工具，更新 `tool_count`；停用工具移入 `retired_tools`，不计入启用数。
2. 在 `suite.json` 为每个启用工具至少添加一个 `contract` 用例；需要自然语言调用的工具再添加 `dsh_headless` 场景。
3. 对写操作补充隔离 fixture、关键参数断言和负向/确认门槛；对工具组补充真实用户集成链路。
4. 更新根目录统一工具清单，运行 `python export_case_catalog.py`。
5. 执行完整 contract 和 Flash。运行器会比对真实注册表与 manifest，注册多出工具但没有契约用例时直接失败。

这样可避免“工具接入了，但测试清单还停在旧版本”的隐性漏测。
