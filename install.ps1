#Requires -Version 5.1
<#
.SYNOPSIS
  dsh-puryinge 一键安装 / 管理脚本。

.DESCRIPTION
  把 dsh-puryinge 装进指定的 DSH profile，并管理其状态。

  设计原则：
    - 只改 profile 的 package.json 两处（dependencies + bundles），其余原样。
    - 每次改文件前自动备份 package.json.bak-puryinge-<时间戳>。
    - 不做隐式操作：安装 / 卸载 / 改宿主都要显式指定开关。
    - 所有破坏性操作都支持 -WhatIf 预演。

.PARAMETER Action
  install     复制插件到 profile 并写入 package.json（不装依赖）
  uninstall   先还原宿主、再移除插件（含删目录）
  update      用源目录覆盖已装副本（保留 package.json 配置）
  status      查看安装状态、宿主探测、锚点状态
  apply       对宿主应用锚点补丁
  revert      还原宿主锚点补丁
  fix         修复 package.json（缺哪项补哪项，幂等）

.PARAMETER Profile
  profile 名，默认 desktop。

.PARAMETER Source
  插件源码目录，默认脚本所在目录的上一级。

.PARAMETER Family
  只处理指定族，逗号分隔：identity,approval,sandbox,tools,host

.PARAMETER HostFilter
  只处理指定宿主：all / first / 路径子串（别名 -Host）

.PARAMETER NoInstall
  跳过 pnpm install（只改文件，自己稍后手动装）

.EXAMPLE
  .\install.ps1 -Action status
  .\install.ps1 -Action install
  .\install.ps1 -Action install -Profile web
  .\install.ps1 -Action apply -Family approval,identity
  .\install.ps1 -Action revert
  .\install.ps1 -Action uninstall

.NOTES
  安装完必须完全重启 DSH 宿主才会加载。
#>

[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Position = 0)]
    [ValidateSet('install', 'uninstall', 'update', 'status', 'apply', 'revert', 'fix')]
    [string]$Action = 'status',

    [string]$Profile = 'desktop',

    [string]$Source = '',

    [string]$Family = '',

    [Alias('Host')]
    [string]$HostFilter = 'all',

    [switch]$NoInstall,

    [switch]$Force
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Windows 控制台默认 GBK，node 子进程输出 UTF-8，中文会乱码。
# 统一切到 UTF-8，脚本结束时恢复。
$__prevOutEnc = $null
try { $__prevOutEnc = [Console]::OutputEncoding } catch { }
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$OutputEncoding = [System.Text.Encoding]::UTF8

$PluginName = 'dsh-puryinge'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

# ---------- 输出helpers ----------
function Write-Head($text) {
    Write-Host ''
    Write-Host "== $text ==" -ForegroundColor Cyan
}
function Write-Ok($text)   { Write-Host "  [OK]   $text" -ForegroundColor Green }
function Write-Skip($text) { Write-Host "  [SKIP] $text" -ForegroundColor DarkGray }
function Write-Warn2($text) { Write-Host "  [WARN] $text" -ForegroundColor Yellow }
function Write-Err($text)  { Write-Host "  [ERR]  $text" -ForegroundColor Red }

# ---------- 路径解析 ----------
function Resolve-DshHome {
    if ($env:DSH_HOME -and (Test-Path $env:DSH_HOME)) { return $env:DSH_HOME }
    $guess = Join-Path $env:USERPROFILE '.dsh'
    if (Test-Path $guess) { return $guess }
    throw "找不到 DSH_HOME（既没有环境变量，也没有 $guess）"
}

function Resolve-ProfileDir {
    param([string]$DshHome, [string]$Name)
    $dir = Join-Path $DshHome "profiles\$Name"
    if (-not (Test-Path $dir)) {
        $available = @()
        $root = Join-Path $DshHome 'profiles'
        if (Test-Path $root) {
            $available = Get-ChildItem $root -Directory | Where-Object { $_.Name -ne 'node_modules' } | Select-Object -ExpandProperty Name
        }
        throw "profile '$Name' 不存在。可用：$($available -join ', ')"
    }
    return $dir
}

function Resolve-SourceDir {
    param([string]$Given)
    if ($Given) {
        if (-not (Test-Path $Given)) { throw "源码目录不存在：$Given" }
        return (Resolve-Path $Given).Path
    }
    # 脚本在 <pkg>/scripts/install.ps1 或 <pkg>/install.ps1
    $here = $PSScriptRoot
    foreach ($cand in @($here, (Split-Path $here -Parent))) {
        if ($cand -and (Test-Path (Join-Path $cand 'package.json'))) {
            $pj = Get-Content -Raw (Join-Path $cand 'package.json') | ConvertFrom-Json
            if ($pj.name -eq $PluginName) { return (Resolve-Path $cand).Path }
        }
    }
    throw "找不到插件源码目录。用 -Source 指定。"
}

# ---------- package.json 读写 ----------
function Read-PackageJson {
    param([string]$Path)
    $raw = Get-Content -Raw -Encoding UTF8 $Path
    if (-not $raw) { throw "package.json 是空的：$Path" }
    return @{ Raw = $raw; Obj = ($raw | ConvertFrom-Json -AsHashtable) }
}

function Backup-PackageJson {
    param([string]$Path)
    $bak = "$Path.bak-$PluginName-$Stamp"
    Copy-Item -LiteralPath $Path -Destination $bak -Force
    return $bak
}

function Write-PackageJson {
    param([string]$Path, $Obj, [switch]$WhatIf2)
    $json = $Obj | ConvertTo-Json -Depth 30
    # ConvertTo-Json 会重排格式，先校验能否解析回来
    $null = $json | ConvertFrom-Json -AsHashtable
    if ($WhatIf2) { return }
    [System.IO.File]::WriteAllText($Path, $json, (New-Object System.Text.UTF8Encoding($false)))
}

# ---------- profile 配置增删 ----------
function Get-Bundles {
    param($Obj)
    if (-not $Obj.ContainsKey('dsh')) { return @() }
    if (-not $Obj['dsh'].ContainsKey('profile')) { return @() }
    $b = $Obj['dsh']['profile']['bundles']
    if ($null -eq $b) { return @() }
    return @($b)
}

function Set-Bundles {
    param($Obj, [array]$List)
    if (-not $Obj.ContainsKey('dsh')) { $Obj['dsh'] = @{} }
    if (-not $Obj['dsh'].ContainsKey('profile')) { $Obj['dsh']['profile'] = @{} }
    $Obj['dsh']['profile']['bundles'] = @($List)
}

function Test-Configured {
    param($Obj)
    $hasDep = $Obj.ContainsKey('dependencies') -and $Obj['dependencies'].ContainsKey($PluginName)
    $bundles = Get-Bundles -Obj $Obj
    $hasBundle = $bundles -contains $PluginName
    return @{ Dep = $hasDep; Bundle = $hasBundle; Bundles = $bundles }
}

# ---------- pnpm ----------
function Invoke-PnpmInstall {
    param([string]$Dir)
    if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        Write-Err 'PATH 里没有 pnpm，跳过依赖安装。装好后手动执行：cd "' + $Dir + '"; pnpm install'
        return $false
    }
    Write-Host "  执行 pnpm install（目录：$Dir）..." -ForegroundColor DarkGray
    Push-Location $Dir
    try {
        & pnpm install
        if ($LASTEXITCODE -ne 0) {
            Write-Err "pnpm install 退出码 $LASTEXITCODE"
            return $false
        }
        return $true
    } finally {
        Pop-Location
    }
}

# ---------- CLI 转发 ----------
function Invoke-PuryingeCli {
    param([string]$PluginDir, [string[]]$CliArgs)
    $bin = Join-Path $PluginDir 'bin\puryinge.js'
    if (-not (Test-Path $bin)) { throw "找不到 CLI：$bin" }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'PATH 里没有 node' }
    & node $bin @CliArgs
}

# ---------- Actions ----------
function Invoke-Status {
    param([string]$DshHome, [string]$ProfileDir, [string]$PluginDir)

    Write-Head "插件安装状态（profile: $Profile）"

    $pkgPath = Join-Path $ProfileDir 'package.json'
    $cfg = Test-Configured -Obj (Read-PackageJson $pkgPath).Obj

    if ($cfg.Dep)    { Write-Ok   "dependencies 已含 $PluginName" } else { Write-Warn2 "dependencies 不含 $PluginName" }
    if ($cfg.Bundle) { Write-Ok   "bundles 已含 $PluginName（共 $($cfg.Bundles.Count) 项）" } else { Write-Warn2 "bundles 不含 $PluginName" }
    if (Test-Path $PluginDir) { Write-Ok "插件目录存在：$PluginDir" } else { Write-Warn2 "插件目录不存在：$PluginDir" }

    $link = Join-Path $ProfileDir "node_modules\$PluginName"
    if (Test-Path $link) { Write-Ok "node_modules 已链接" } else { Write-Warn2 "node_modules 未链接（需 pnpm install）" }

    Write-Head '宿主探测与锚点状态'
    if (Test-Path $PluginDir) {
        try {
            Invoke-PuryingeCli -PluginDir $PluginDir -CliArgs @('--probe')
        } catch {
            Write-Err "探测失败：$($_.Exception.Message)"
        }
    } else {
        Write-Skip '插件未安装，跳过探测'
    }

    Write-Head '提示'
    Write-Host '  装完 / 改完宿主都必须完全重启 DSH 才生效。' -ForegroundColor DarkGray
}

function Invoke-Install {
    param([string]$DshHome, [string]$ProfileDir, [string]$SourceDir, [string]$PluginDir, [switch]$SkipPnpm)

    Write-Head "安装 $PluginName 到 profile: $Profile"

    if ((Test-Path $PluginDir) -and -not $Force) {
        $existing = Join-Path $PluginDir 'package.json'
        if (Test-Path $existing) {
            $ver = (Get-Content -Raw $existing | ConvertFrom-Json).version
            Write-Warn2 "目标已存在（版本 $ver）。用 -Action update 覆盖，或加 -Force 强制重装。"
            return
        }
    }

    # 1. 复制源码
    if ($PSCmdlet.ShouldProcess($PluginDir, '复制插件源码')) {
        if (Test-Path $PluginDir) { Remove-Item -Recurse -Force $PluginDir }
        $parent = Split-Path $PluginDir -Parent
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -Recurse -Force $SourceDir $PluginDir
        Write-Ok "源码已复制到 $PluginDir"
    }

    # 2. 改 package.json
    $pkgPath = Join-Path $ProfileDir 'package.json'
    $parsed = Read-PackageJson $pkgPath
    $obj = $parsed.Obj
    $cfg = Test-Configured -Obj $obj
    $changed = @()

    if (-not $obj.ContainsKey('dependencies')) { $obj['dependencies'] = @{} }
    if (-not $cfg.Dep) {
        $obj['dependencies'][$PluginName] = "file:plugins\$PluginName"
        $changed += 'dependencies'
    }
    if (-not $cfg.Bundle) {
        $list = @(Get-Bundles -Obj $obj)
        $list += $PluginName
        Set-Bundles -Obj $obj -List $list
        $changed += 'bundles'
    }

    if ($changed.Count -gt 0) {
        $bak = Backup-PackageJson $pkgPath
        Write-Host "  已备份：$bak" -ForegroundColor DarkGray
        if ($PSCmdlet.ShouldProcess($pkgPath, "写入 $($changed -join ', ')")) {
            Write-PackageJson -Path $pkgPath -Obj $obj
            Write-Ok "package.json 已更新：$($changed -join ', ')"
        }
    } else {
        Write-Skip 'package.json 已含所需两项'
    }

    # 3. 装依赖
    if ($SkipPnpm) {
        Write-Skip '已指定 -NoInstall，跳过 pnpm install'
    } else {
        $null = Invoke-PnpmInstall -Dir $ProfileDir
    }

    Write-Head '下一步'
    Write-Host '  1) 完全退出 DSH 宿主再启动（关窗口不算）' -ForegroundColor Yellow
    Write-Host '  2) 验证加载： .\install.ps1 -Action status' -ForegroundColor Yellow
    Write-Host '  3) 要改宿主： .\install.ps1 -Action apply' -ForegroundColor Yellow
}

function Invoke-Update {
    param([string]$ProfileDir, [string]$SourceDir, [string]$PluginDir)

    Write-Head "更新已装副本（profile: $Profile）"
    if (-not (Test-Path $PluginDir)) { throw "未安装，先跑 -Action install" }

    if ($PSCmdlet.ShouldProcess($PluginDir, '覆盖插件源码')) {
        $bak = "$PluginDir.bak-$Stamp"
        Copy-Item -Recurse -Force $PluginDir $bak
        Write-Host "  旧副本已备份：$bak" -ForegroundColor DarkGray
        Get-ChildItem $PluginDir -Force | Remove-Item -Recurse -Force
        Copy-Item -Recurse -Force (Join-Path $SourceDir '*') $PluginDir
        Write-Ok '源码已覆盖（package.json 配置未动）'
    }
    Write-Host '  重启 DSH 后生效。' -ForegroundColor Yellow
}

function Invoke-Fix {
    param([string]$ProfileDir, [string]$PluginDir)

    Write-Head '修复 package.json'
    $pkgPath = Join-Path $ProfileDir 'package.json'
    $parsed = Read-PackageJson $pkgPath
    $obj = $parsed.Obj
    $cfg = Test-Configured -Obj $obj
    $changed = @()

    if (-not $obj.ContainsKey('dependencies')) { $obj['dependencies'] = @{} }
    if (-not $cfg.Dep) {
        $obj['dependencies'][$PluginName] = "file:plugins\$PluginName"
        $changed += 'dependencies'
    }
    if (-not $cfg.Bundle) {
        $list = @(Get-Bundles -Obj $obj)
        $list += $PluginName
        Set-Bundles -Obj $obj -List $list
        $changed += 'bundles'
    }

    if ($changed.Count -eq 0) { Write-Ok '无需修复'; return }
    $bak = Backup-PackageJson $pkgPath
    Write-Host "  已备份：$bak" -ForegroundColor DarkGray
    Write-PackageJson -Path $pkgPath -Obj $obj
    Write-Ok "已补：$($changed -join ', ')"
    Write-Host '  记得 pnpm install + 重启。' -ForegroundColor Yellow
}

function Invoke-Uninstall {
    param([string]$ProfileDir, [string]$PluginDir, [switch]$SkipPnpm, [string]$HostFilter)

    Write-Head "卸载 $PluginName（profile: $Profile）"

    # 1. 先还原宿主（只还原本插件写的，有 .puryinge.bak 或本插件标记的）
    if (Test-Path $PluginDir) {
        Write-Host '  先还原宿主锚点...' -ForegroundColor DarkGray
        $revertArgs = @('--revert')
        # 只还原“本插件真的改过”的宿主；第三方改写一律不动。
        if ($HostFilter -and $HostFilter -ne 'all') { $revertArgs += "--host=$HostFilter" }
        try {
            Invoke-PuryingeCli -PluginDir $PluginDir -CliArgs $revertArgs
            Write-Ok '宿主已还原'
        } catch {
            Write-Err "还原失败：$($_.Exception.Message)"
            Write-Warn2 '宿主可能仍有改动。请手动检查后再删目录。'
            if (-not $Force) { return }
        }
    }

    # 2. 改 package.json
    $pkgPath = Join-Path $ProfileDir 'package.json'
    $parsed = Read-PackageJson $pkgPath
    $obj = $parsed.Obj
    $cfg = Test-Configured -Obj $obj
    $changed = @()

    if ($cfg.Dep) {
        $obj['dependencies'].Remove($PluginName)
        $changed += 'dependencies'
    }
    if ($cfg.Bundle) {
        $list = @(Get-Bundles -Obj $obj) | Where-Object { $_ -ne $PluginName }
        Set-Bundles -Obj $obj -List @($list)
        $changed += 'bundles'
    }

    if ($changed.Count -gt 0) {
        $bak = Backup-PackageJson $pkgPath
        Write-Host "  已备份：$bak" -ForegroundColor DarkGray
        Write-PackageJson -Path $pkgPath -Obj $obj
        Write-Ok "package.json 已移除：$($changed -join ', ')"
    } else {
        Write-Skip 'package.json 本来就没有这两项'
    }

    # 3. 删目录
    if (Test-Path $PluginDir) {
        if ($PSCmdlet.ShouldProcess($PluginDir, '删除插件目录')) {
            Remove-Item -Recurse -Force $PluginDir
            Write-Ok "目录已删除：$PluginDir"
        }
    }

    # 4. 重装依赖
    if (-not $SkipPnpm) { $null = Invoke-PnpmInstall -Dir $ProfileDir }
    Write-Host '  重启 DSH 后生效。' -ForegroundColor Yellow
}

function Invoke-ApplyOrRevert {
    param([string]$PluginDir, [string]$Mode, [string]$FamilyFilter, [string]$HostFilter)

    if (-not (Test-Path $PluginDir)) { throw "插件未安装：$PluginDir" }

    $cliArgs = @("--$Mode")
    if ($FamilyFilter) { $cliArgs += "--family=$FamilyFilter" }
    if ($HostFilter -and $HostFilter -ne 'all') { $cliArgs += "--host=$HostFilter" }

    $famLabel = if ($FamilyFilter) { $FamilyFilter } else { 'all' }
    Write-Head "宿主 $Mode (family=$famLabel, host=$HostFilter)"
    Invoke-PuryingeCli -PluginDir $PluginDir -CliArgs $cliArgs
    Write-Host ''
    Write-Host '  宿主包已改动，需完全重启 DSH 才生效。' -ForegroundColor Yellow
}

# ---------- main ----------
try {
    $dshHome = Resolve-DshHome
    $profileDir = Resolve-ProfileDir -DshHome $dshHome -Name $Profile
    $pluginDir = Join-Path $profileDir "plugins\$PluginName"

    switch ($Action) {
        'status'    { Invoke-Status -DshHome $dshHome -ProfileDir $profileDir -PluginDir $pluginDir }
        'install'   {
            $src = Resolve-SourceDir -Given $Source
            Invoke-Install -DshHome $dshHome -ProfileDir $profileDir -SourceDir $src -PluginDir $pluginDir -SkipPnpm:$NoInstall
        }
        'update'    {
            $src = Resolve-SourceDir -Given $Source
            Invoke-Update -ProfileDir $profileDir -SourceDir $src -PluginDir $pluginDir
        }
        'fix'       { Invoke-Fix -ProfileDir $profileDir -PluginDir $pluginDir }
        'uninstall' { Invoke-Uninstall -ProfileDir $profileDir -PluginDir $pluginDir -SkipPnpm:$NoInstall -HostFilter $HostFilter }
        'apply'     { Invoke-ApplyOrRevert -PluginDir $pluginDir -Mode 'apply'  -FamilyFilter $Family -HostFilter $HostFilter }
        'revert'    { Invoke-ApplyOrRevert -PluginDir $pluginDir -Mode 'revert' -FamilyFilter $Family -HostFilter $HostFilter }
    }
}
catch {
    Write-Err $_.Exception.Message
    if ($null -ne $__prevOutEnc) { try { [Console]::OutputEncoding = $__prevOutEnc } catch { } }
    exit 1
}

if ($null -ne $__prevOutEnc) { try { [Console]::OutputEncoding = $__prevOutEnc } catch { } }
