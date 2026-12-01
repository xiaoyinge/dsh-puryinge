#Requires -Version 5.1
<#
.SYNOPSIS
  清理 DSH 桌面版在 127.0.0.1 上累积的 dsh-auth-* cookie。

.DESCRIPTION
  DSH 桌面每次启动都会给 127.0.0.1 发一个新随机名的 dsh-auth-* cookie，
  旧的不过期、按 host 累积且不分端口。攒到约 70 条时请求头超过宿主 Node 的
  默认上限，启动阶段报 431 -> "desktop welcome: Web authentication failed"。

  症状：DSH 一启动就弹崩溃对话框，关掉所有插件也一样。

  本脚本会先检查宿主是否已退出（Cookies 被独占时无法清理），
  备份后删除 loopback 下的全部 cookie，再报告结果。

.PARAMETER Force
  宿主仍在运行时也继续（会失败，仅用于确认诊断）。

.EXAMPLE
  .\clean-cookies.ps1
  .\clean-cookies.ps1 -Force
#>

[CmdletBinding()]
param(
    # 宿主仍在运行时也继续（仅用于确认诊断，清理会失败）。
    [switch]$Force,

    # 指定 Cookies 数据库路径，默认取 APPDATA 下的桌面版位置。
    # 用于测试，或 DSH 装在别处时手动指定。
    [string]$DbPath = ''
)

$ErrorActionPreference = "Stop"

$__prev = $null
try { $__prev = [Console]::OutputEncoding } catch { }
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

if ($DbPath) {
    $db = $DbPath
} else {
    $db = Join-Path $env:APPDATA "@deepseek-ai\dsh-desktop\Network\Cookies"
}
$HOST_NAMES = @("127.0.0.1", "localhost", "::1")

function Write-Head($t) { Write-Host ""; Write-Host "== $t ==" -ForegroundColor Cyan }
function Write-Ok($t)   { Write-Host "  [OK]   $t" -ForegroundColor Green }
function Write-Warn2($t){ Write-Host "  [WARN] $t" -ForegroundColor Yellow }
function Write-Err2($t) { Write-Host "  [ERR]  $t" -ForegroundColor Red }
function Write-Note($t) { Write-Host "  $t" -ForegroundColor DarkGray }

Write-Head "DSH cookie 清理"

if (-not (Test-Path $db)) {
    Write-Err2 "找不到 Cookies 数据库：$db"
    Write-Note "DSH 桌面版可能没装过，或用了别的 APPDATA。"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 1
}
Write-Note "数据库：$db"
Write-Note "大小  ：$((Get-Item $db).Length) 字节"

# 1. 宿主必须已退出，否则文件被独占
$running = @()
foreach ($n in @("DeepSeek Harness", "dsh", "electron")) {
    $running += @(Get-Process -Name $n -ErrorAction SilentlyContinue)
}
if ($running.Count -gt 0 -and -not $Force -and -not $DbPath) {
    Write-Err2 "DSH 仍在运行（PID $(($running | Select-Object -ExpandProperty Id) -join ", ")）"
    Write-Note "Cookies 被独占，必须先完全退出 DSH（托盘退出，不是关窗口）再跑本脚本。"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 2
}
if ($running.Count -gt 0) { Write-Warn2 "宿主仍在运行，-Force 继续（预计会失败）" }

# 2. 找 python
$py = $null
foreach ($c in @("python", "python3", "py")) {
    $g = Get-Command $c -ErrorAction SilentlyContinue
    if ($g) { $py = $g.Source; break }
}
if (-not $py) {
    Write-Err2 "PATH 里没有 python，无法操作 sqlite。"
    Write-Note "自行清理：用任意 sqlite 工具执行"
    Write-Note "  delete from cookies where host_key in ('" + ($HOST_NAMES -join "','") + "');"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 3
}

# 3. 备份
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$bak = "$db.bak-$stamp"
try {
    Copy-Item -LiteralPath $db -Destination $bak -Force
    Write-Ok "已备份：$bak"
} catch {
    Write-Err2 "备份失败（文件被占用？）：$($_.Exception.Message)"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 4
}

# 4. 统计 + 清理（脚本落到临时文件，避免引号嵌套）
$pyBody = @"
import sqlite3, sys, shutil

db, bak = sys.argv[1], sys.argv[2]
hosts = ("127.0.0.1", "localhost", "::1")

try:
    c = sqlite3.connect(db)
except Exception as e:
    print("OPENFAIL|" + str(e))
    sys.exit(1)

q = "select count(*) from cookies where host_key in (?,?,?)"
before = c.execute(q, hosts).fetchone()[0]
total_before = c.execute("select count(*) from cookies").fetchone()[0]
print("BEFORE|%d|%d" % (before, total_before))

if before == 0:
    print("NOSKIP|0")
    c.close()
    sys.exit(0)

c.execute("delete from cookies where host_key in (?,?,?)", hosts)
c.commit()

after = c.execute(q, hosts).fetchone()[0]
total_after = c.execute("select count(*) from cookies").fetchone()[0]
print("AFTER|%d|%d" % (after, total_after))
c.execute("vacuum")
c.close()
"@

$tmp = Join-Path $env:TEMP "dsh-clean-cookies-$stamp.py"
try {
    [System.IO.File]::WriteAllText($tmp, $pyBody, (New-Object System.Text.UTF8Encoding($false)))
    $out = & $py $tmp $db $bak 2>&1
    $code = $LASTEXITCODE
} finally {
    if (Test-Path $tmp) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
}

Write-Head "结果"
$failed = $false
foreach ($line in @($out)) {
    $s = [string]$line
    if ($s -match "^BEFORE\|(\d+)\|(\d+)") {
        Write-Note "清理前：loopback $($Matches[1]) 条 / 全部 $($Matches[2]) 条"
        if ([int]$Matches[1] -ge 50) {
            Write-Warn2 "已接近触发上限（约 70 条会 431），这次清得很及时。"
        }
    } elseif ($s -match "^AFTER\|(\d+)\|(\d+)") {
        Write-Ok "清理后：loopback $($Matches[1]) 条 / 全部 $($Matches[2]) 条"
    } elseif ($s -match "^NOSKIP\|") {
        Write-Ok "没有 loopback cookie，无需清理"
    } elseif ($s -match "^OPENFAIL\|(.+)$") {
        Write-Err2 "打不开数据库：$($Matches[1])"
        Write-Note "宿主的文件锁可能仍未释放，稍等几秒重试。"
        $failed = $true
    } elseif ($s.Trim()) {
        Write-Note $s
    }
}

if ($code -ne 0) { $failed = $true }

Write-Host ""
if ($failed) {
    Write-Err2 "清理未完成。备份保留在：$bak"
    if ($__prev) { [Console]::OutputEncoding = $__prev }
    exit 5
}
Write-Ok "完成。现在可以启动 DSH 了。"
Write-Note "备份保留：$bak（确认没问题后可删）"

if ($__prev) { [Console]::OutputEncoding = $__prev }
