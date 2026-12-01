#Requires -Version 5.1
<#
.SYNOPSIS
  从 backups/ 里恢复被 dsh-puryinge 改过的宿主文件。

.DESCRIPTION
  dsh-puryinge 改宿主时会在原文件旁留 *.puryinge.bak。
  但 DSH 桌面版升级会覆盖 app\dsh，那些 .bak 会一起消失。
  所以本脚本用 backups/<时间戳>/ 里的独立副本做恢复，不依赖宿主目录里的 .bak。

  备份目录结构：
    backups/<stamp>/desktop-default/<pkg>/lib/index.js.puryinge.bak
    backups/<stamp>/npm-global/<pkg>/lib/index.js.puryinge.bak

.PARAMETER Stamp
  备份时间戳，缺省用最新一个。

.PARAMETER DryRun
  只报告会改哪些文件，不实际写。

.EXAMPLE
  .\restore-backups.ps1 -DryRun
  .\restore-backups.ps1
#>

[CmdletBinding()]
param(
    [string]$Stamp = "",
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$__prev = $null
try { $__prev = [Console]::OutputEncoding } catch { }
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$Root = Join-Path $PSScriptRoot "backups"

function Write-Head($t) { Write-Host ""; Write-Host "== $t ==" -ForegroundColor Cyan }
function Write-Ok($t)   { Write-Host "  [OK]   $t" -ForegroundColor Green }
function Write-Warn2($t){ Write-Host "  [WARN] $t" -ForegroundColor Yellow }
function Write-Err2($t) { Write-Host "  [ERR]  $t" -ForegroundColor Red }
function Write-Note($t) { Write-Host "  $t" -ForegroundColor DarkGray }

Write-Head "从独立备份恢复宿主文件"

if (-not (Test-Path $Root)) {
    Write-Err2 "没有 backups 目录：$Root"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 1
}

# 选备份
if ($Stamp) {
    $dir = Join-Path $Root $Stamp
    if (-not (Test-Path $dir)) { throw "备份不存在：$dir" }
} else {
    $latest = Get-ChildItem $Root -Directory | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $latest) { throw "backups 里没有备份" }
    $dir = $latest.FullName
    $Stamp = $latest.Name
}

Write-Note "备份: $Stamp"
Write-Note "路径: $dir"

$manifestPath = Join-Path $dir "manifest.json"
if (-not (Test-Path $manifestPath)) {
    Write-Err2 "缺 manifest.json，无法确定目标位置"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 2
}
$manifest = Get-Content -Raw -Encoding UTF8 $manifestPath | ConvertFrom-Json

$total = 0; $done = 0; $skip = 0; $fail = 0

foreach ($hostName in $manifest.hosts.PSObject.Properties.Name) {
    $cfg = $manifest.hosts.$hostName
    $srcRoot = $cfg.source
    Write-Head "$hostName"
    Write-Note "目标: $srcRoot"

    if (-not (Test-Path $srcRoot)) {
        Write-Warn2 "宿主目录不存在，跳过（DSH 可能已卸载或改路径）"
        $skip += $cfg.files.Count
        continue
    }

    foreach ($rel in $cfg.files) {
        $total++
        # rel 形如 dsh-xxx/lib/index.js.puryinge.bak
        $bakInBackup = Join-Path (Join-Path $dir $hostName) $rel
        if (-not (Test-Path $bakInBackup)) {
            Write-Warn2 "备份缺失: $rel"
            $fail++
            continue
        }
        # 目标 = 去掉 .puryinge.bak 后缀
        $targetRel = $rel -replace "\\.puryinge\\.bak$", ""
        $target = Join-Path $srcRoot $targetRel

        if ($DryRun) {
            Write-Note "[dry] $targetRel"
            $done++
            continue
        }

        try {
            $parent = Split-Path $target -Parent
            if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
            if (Test-Path $target) {
                Copy-Item -LiteralPath $target -Destination "$target.before-restore" -Force
            }
            Copy-Item -LiteralPath $bakInBackup -Destination $target -Force
            Write-Ok $targetRel
            $done++
        } catch {
            Write-Err2 "$targetRel -> $($_.Exception.Message)"
            $fail++
        }
    }
}

Write-Head "结果"
Write-Note "总计 $total  恢复 $done  跳过 $skip  失败 $fail"

if ($DryRun) { Write-Warn2 "这是 DryRun，未实际写入" }
elseif ($done -gt 0) { Write-Ok "恢复完成。请完全退出 DSH 再启动。" }

if ($__prev) { [Console]::OutputEncoding = $__prev }
if ($fail -gt 0) { exit 3 }
