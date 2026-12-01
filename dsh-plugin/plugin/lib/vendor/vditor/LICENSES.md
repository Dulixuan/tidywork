# Vditor 并行编辑器静态资源来源与许可证说明（M06）

- 来源：`TidyWork-DSH桌面插件-v3.42.0.zip` 内 `plugin/lib/vendor/vditor/`，原样复制，未改造。
- 分发目录：`lib/vendor/vditor/`；本地路由 `/tidywork-api/vendor/vditor/*`，离线可用，不访问公网 CDN。
- 本期只提取 ir 模式 + 中文 + 代码高亮 + 明暗内容主题的最小集，清单见 `ASSETS.json`。

## 上游许可证（待与公网上游核对）

| 组件 | 许可证 | 备注 |
|---|---|---|
| Vditor | MIT | 3.42.0 包内未随附独立 LICENSE 文件，包内未声明精确上游版本号；仅复制静态产物 |
| Lute | MIT | Vditor 内置 Markdown 引擎 |
| highlight.js | BSD-3-Clause | 包内标注 11.7.0 |
| third-languages.js | highlight.js 补充 | 包内标注 1.0.1 |

## 未提取（排除）

- dist/js/katex/**（公式块渲染；本期笔记范围不引入数学公式，缺失时公式块按源码展示）
- dist/js/katex/fonts/**（随 katex 排除）
- dist/images/emoji/**（自定义表情图库；表情字符仍按普通文本渲染）
- dist/js/icons/material.js（未选用 material 图标集）
- dist/js/i18n/*.js 除 zh_CN.js 外的 11 个语言包
- dist/js/highlight.js/styles/** 除 github / atom-one-dark 外的全部主题与 base16 目录
- echarts / abcjs / smiles-drawer（图表/乐谱/化学式，3.42 包内未随附，本期不引入）
