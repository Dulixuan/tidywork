# TidyWork

TidyWork 是运行在 **DeepSeek Harness（DSH）桌面端**的个人工作区插件，提供主工作台、待办、会议、笔记、QQ 邮箱提取与本地归档、腾讯会议和会议纪要能力。

当前插件版本：**4.8.55**。仓库同时包含插件、Python 引擎、安装脚本、配置模板和测试代码；不包含任何真实授权码、Token、邮件或本地业务数据。

## 功能

- 主工作台与今日安排
- 待办、待反馈、会议和笔记看板
- QQ 邮箱扫描、事项提取与去重
- 邮件本地归档、检索和附件保存
- 腾讯会议创建与会议信息回填
- 音视频转写、会议纪要生成与 Word 导出

## 环境要求

- Windows 10／11
- 已安装并至少打开过一次 DeepSeek Harness（DSH）桌面端，以生成 desktop 配置
- Python 3.10 或更高版本，安装时勾选 **Add Python to PATH**
- Git（仅克隆和协作需要）
- 基础邮箱和看板功能仅使用 Python 标准库；音视频转写另有可选依赖

## 第一次安装

### 1. 克隆仓库

```powershell
git clone https://github.com/Dulixuan/tidywork.git
cd tidywork
```

### 2. 配置 QQ 邮箱

```powershell
Copy-Item config.example.ini config.ini
notepad config.ini
```

在 `config.ini` 中填写：

```ini
[account]
email = 你的QQ邮箱@qq.com
auth_code = 你的16位邮箱授权码
```

授权码不是 QQ 密码，可在 QQ 邮箱网页版的“设置 → 账户 → IMAP/SMTP 服务”中生成。`config.ini` 已被 Git 忽略，不会提交。

### 3. 可选：配置腾讯会议

如果需要腾讯建会，在第一次安装前执行：

```powershell
Copy-Item dsh-plugin/plugin/tencent-meeting/config.example.ini dsh-plugin/plugin/tencent-meeting/config.ini
notepad dsh-plugin/plugin/tencent-meeting/config.ini
```

访问 <https://meeting.tencent.com/ai-skill> 登录个人账号，将 Token 填入 `token =`。也可以改用环境变量 `TENCENT_MEETING_TOKEN`。

### 4. 一键安装到 DSH

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

安装脚本会自动部署到：

- `%USERPROFILE%\.dsh\plugins\tidywork-plugin`
- `%USERPROFILE%\.dsh\profiles\desktop\node_modules\@tidywork\dsh-plugin`

插件、邮箱引擎、会议纪要引擎和腾讯组件会一起安装，不需要手工复制文件。安装完成后，**完全退出并重新启动 DSH**。

> 安装脚本不会覆盖已有的 `config.ini`、`contacts.json` 或业务数据。重复运行可用于更新程序文件。

## 可选：启用真实音视频转写

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -WithASR
```

该命令创建隔离 Python 环境并安装 `faster-whisper`。首次转写还需联网下载 Whisper 模型。可用环境变量 `TIDYWORK_WHISPER_MODEL=tiny` 降低首次下载体积；不安装这些依赖时，其他功能仍可使用。

## 日常使用

重启 DSH 后，在 TidyWork 对话或面板中使用自然语言，例如：

- “新增一条待办”
- “查询今天的会议”
- “扫描今天邮箱里的新增待办和会议”
- “归档项目相关邮件”
- “创建腾讯会议”
- “为这场会议生成会议纪要”

邮件扫描和归档会先显示结果；正式归档等写操作应按界面提示确认。请先用测试邮件验证自己的配置。

## 同事更新后，我如何升级

在仓库目录执行：

```powershell
git pull
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

然后重启 DSH。更新程序不会清空你的授权配置和本地数据。

## 协作开发

推荐每个功能使用独立分支，并通过 Pull Request 合并：

```powershell
git checkout -b feature/change-name
# 修改代码
git add <明确修改的文件>
git commit -m "feat: describe the change"
git push -u origin feature/change-name
```

随后在 GitHub 发起 Pull Request。仓库所有者检查改动并合并后，其他成员执行 `git pull` 和 `install.ps1` 即可。

提交前务必检查：

```powershell
git status
```

不要提交 `config.ini`、腾讯 Token、真实联系人、`.eml` 邮件、附件、`todo.json`、归档数据库或 `.venv`。配置示例应使用占位符。

## 源码结构

```text
dsh-plugin/plugin/       DSH 插件、面板和腾讯会议组件
engine/                  QQ 邮箱、事项提取与本地归档引擎
meeting-minutes/         转写、纪要结构与 Word 渲染引擎
tests/                   离线及契约测试
install.ps1              Windows 一键安装／更新脚本
config.example.ini       QQ 邮箱配置模板
requirements.txt         基础依赖说明
requirements-minutes.txt 可选音视频转写依赖
```

## 离线自检

以下命令不连接邮箱、不创建会议、不写业务看板：

```powershell
python -m compileall engine meeting-minutes
python engine/run.py --help
node --check dsh-plugin/plugin/lib/index.js
```

真实邮箱、腾讯会议和 DSH 界面功能仍需在各自账号与桌面环境中验收。

## 隐私与安全

- 邮箱授权码和腾讯 Token 仅保存在本机，不上传仓库。
- 本地邮件、附件、归档库和业务看板数据均不随源码发布。
- 音频转写默认使用本地 faster-whisper；文本纪要生成依赖 DSH 宿主提供的模型服务。
- 公开仓库只用于源码和文档协作，不要把他人的姓名、邮箱或会议信息写入示例配置。
