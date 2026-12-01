[CmdletBinding()]
param(
    [string]$UserHome = $env:USERPROFILE,
    [switch]$WithASR
)

$ErrorActionPreference = "Stop"
$SourceRoot = $PSScriptRoot
$PluginSource = Join-Path $SourceRoot "dsh-plugin\plugin"
$InstallRoots = @(
    (Join-Path $UserHome ".dsh\plugins\tidywork-plugin"),
    (Join-Path $UserHome ".dsh\profiles\desktop\node_modules\@tidywork\dsh-plugin")
)

function Copy-CodeTree {
    param([string]$Source, [string]$Destination)
    if (-not (Test-Path -LiteralPath $Source)) {
        throw "缺少必需目录：$Source"
    }
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    & robocopy $Source $Destination /E /NFL /NDL /NJH /NJS /NP `
        /XD __pycache__ .venv /XF *.pyc config.ini contacts.json | Out-Null
    if ($LASTEXITCODE -gt 7) {
        throw "复制失败（robocopy=$LASTEXITCODE）：$Source"
    }
}

function Copy-ConfigIfMissing {
    param([string]$Preferred, [string]$Example, [string]$Destination)
    if (Test-Path -LiteralPath $Destination) { return }
    $Input = if (Test-Path -LiteralPath $Preferred) { $Preferred } else { $Example }
    if (-not (Test-Path -LiteralPath $Input)) { throw "缺少配置模板：$Example" }
    Copy-Item -LiteralPath $Input -Destination $Destination
}

if (-not (Test-Path -LiteralPath (Join-Path $PluginSource "package.json"))) {
    throw "请在完整仓库根目录运行 install.ps1。"
}

$Python = Get-Command python -ErrorAction SilentlyContinue
if (-not $Python) { $Python = Get-Command py -ErrorAction SilentlyContinue }
if (-not $Python) {
    throw "未找到 Python。请先安装 Python 3.10 或更高版本，并勾选 Add Python to PATH。"
}
$PythonPath = if ($Python.Path) { $Python.Path } elseif ($Python.Source) { $Python.Source } else { $Python.Definition }

$ProfileDir = Join-Path $UserHome ".dsh\profiles\desktop"
$ProfilePackage = Join-Path $ProfileDir "package.json"
if (-not (Test-Path -LiteralPath $ProfilePackage)) {
    throw "未找到 DSH desktop 配置：$ProfilePackage。请先安装并至少打开一次 DSH，再运行本脚本。"
}

foreach ($Root in $InstallRoots) {
    New-Item -ItemType Directory -Path $Root -Force | Out-Null

    foreach ($Dir in @("lib", "locale", "ui", "tencent-meeting")) {
        Copy-CodeTree (Join-Path $PluginSource $Dir) (Join-Path $Root $Dir)
    }
    foreach ($File in @("package.json", "cordis.patch.yml", "icon.svg")) {
        Copy-Item -LiteralPath (Join-Path $PluginSource $File) -Destination (Join-Path $Root $File) -Force
    }

    Copy-CodeTree (Join-Path $SourceRoot "engine") (Join-Path $Root "engine")
    Copy-CodeTree (Join-Path $SourceRoot "meeting-minutes") (Join-Path $Root "meeting-minutes")

    Copy-ConfigIfMissing `
        (Join-Path $SourceRoot "config.ini") `
        (Join-Path $SourceRoot "config.example.ini") `
        (Join-Path $Root "config.ini")
    Copy-ConfigIfMissing `
        (Join-Path $PluginSource "tencent-meeting\config.ini") `
        (Join-Path $PluginSource "tencent-meeting\config.example.ini") `
        (Join-Path $Root "tencent-meeting\config.ini")
    Copy-ConfigIfMissing `
        (Join-Path $PluginSource "tencent-meeting\contacts.json") `
        (Join-Path $PluginSource "tencent-meeting\contacts.example.json") `
        (Join-Path $Root "tencent-meeting\contacts.json")

    if ($WithASR) {
        $VenvPython = Join-Path $Root ".venv\Scripts\python.exe"
        if (-not (Test-Path -LiteralPath $VenvPython)) {
            & $PythonPath -m venv (Join-Path $Root ".venv")
            if ($LASTEXITCODE -ne 0) { throw "创建 Python 虚拟环境失败：$Root" }
        }
        & $VenvPython -m pip install -r (Join-Path $SourceRoot "requirements-minutes.txt")
        if ($LASTEXITCODE -ne 0) { throw "安装会议纪要语音识别依赖失败：$Root" }
    }

    $Required = @(
        "lib\index.js", "engine\run.py", "meeting-minutes\run.py",
        "tencent-meeting\tencent_meeting.py", "tencent-meeting\mcp_client.py"
    )
    foreach ($Relative in $Required) {
        if (-not (Test-Path -LiteralPath (Join-Path $Root $Relative))) {
            throw "安装校验失败，缺少：$Root\$Relative"
        }
    }
    Write-Host "安装完成：$Root"
}

$ProfileBackup = "$ProfilePackage.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
Copy-Item -LiteralPath $ProfilePackage -Destination $ProfileBackup
$PreviousUserHome = $env:TIDYWORK_USER_HOME
try {
    $env:TIDYWORK_USER_HOME = $UserHome
    & $PythonPath (Join-Path $SourceRoot "engine\patch_dsh_package.py")
    if ($LASTEXITCODE -ne 0) { throw "登记 DSH 插件失败；原配置已备份：$ProfileBackup" }
} finally {
    $env:TIDYWORK_USER_HOME = $PreviousUserHome
}
Write-Host "DSH 插件登记完成；原 profile 配置已备份：$ProfileBackup"

$Package = Get-Content -LiteralPath (Join-Path $PluginSource "package.json") -Raw | ConvertFrom-Json
Write-Host "TidyWork $($Package.version) 已安装到两个 DSH 位置。"
Write-Host "已有 config.ini、contacts.json 和业务数据均未覆盖。请完全退出并重新启动 DSH。"
if (-not $WithASR) {
    Write-Host "基础功能已就绪；音频转写需要再运行：.\install.ps1 -WithASR"
}
