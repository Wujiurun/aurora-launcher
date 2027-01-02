param(
  [string]$InstallDir = '',
  [string]$SafeRoot = ''
)
# 升级前：把旧版 config.json / bootstrap.json 指向、且落在安装目录里的【自定义数据目录】
# 搬到安装目录外的安全根（保持相对路径）。默认 5 个顶层目录由 NSIS 的 AurostrandMoveUserDir 搬。
# 返回 0 = 没有需要搬的或全部搬完；1 = 有目录搬不动（被占用/目标已存在），安装器应中止。
$ErrorActionPreference = 'SilentlyContinue'

function Norm([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return '' }
  try { return [IO.Path]::GetFullPath($p.Trim().Trim('"')) } catch { return '' }
}

if (-not $InstallDir -or -not $SafeRoot) { exit 2 }
$install = Norm $InstallDir
$safe = Norm $SafeRoot
if (-not $install -or -not $safe) { exit 2 }
if ($install -ieq $safe) { exit 0 }

$app = Join-Path $env:LOCALAPPDATA 'Aurostrand'
$appOld = Join-Path $env:LOCALAPPDATA 'AuroraLauncher'
if (-not (Test-Path (Join-Path $app 'config.json')) -and -not (Test-Path (Join-Path $app 'bootstrap.json')) -and (Test-Path $appOld)) {
  $app = $appOld
}
$cfgPath = Join-Path $app 'config.json'
$bootPath = Join-Path $app 'bootstrap.json'
$cfg = $null
$boot = $null
try {
  if (Test-Path -LiteralPath $cfgPath) { $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json }
} catch { $cfg = $null }
try {
  if (Test-Path -LiteralPath $bootPath) { $boot = Get-Content -LiteralPath $bootPath -Raw -Encoding UTF8 | ConvertFrom-Json }
} catch { $boot = $null }

$cands = New-Object System.Collections.ArrayList
function AddCand([string]$p) {
  $n = Norm $p
  if ($n -and -not $cands.Contains($n)) { [void]$cands.Add($n) }
}
if ($cfg) {
  if ($cfg.gameDir) { AddCand ([string]$cfg.gameDir) }
  if ($cfg.instanceGameDirs -and $cfg.instanceGameDirs.PSObject) {
    foreach ($prop in $cfg.instanceGameDirs.PSObject.Properties) {
      if ($prop.Value) { AddCand ([string]$prop.Value) }
    }
  }
}
if ($boot) {
  if ($boot.dataRoot) { AddCand ([string]$boot.dataRoot) }
  if ($boot.paths -and $boot.paths.PSObject) {
    foreach ($name in 'game', 'instances', 'data', 'servers') {
      $v = $boot.paths.$name
      if ($v) { AddCand ([string]$v) }
    }
  }
}

$sorted = $cands | Sort-Object { $_.Length }
$failed = $false
foreach ($p in $sorted) {
  $x = Norm $p
  if (-not $x) { continue }
  if ($x -ieq $install) { continue }
  if (-not $x.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase)) { continue }
  if (-not (Test-Path -LiteralPath $x)) { continue }
  $rel = $x.Substring($install.Length + 1)
  $dst = Join-Path $safe $rel
  if (Test-Path -LiteralPath $dst) {
    Write-Output ("CONFLICT " + $x)
    $failed = $true
    continue
  }
  $parent = Split-Path -Parent $dst
  if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  $moved = $false
  for ($i = 0; $i -lt 30; $i++) {
    try {
      Move-Item -LiteralPath $x -Destination $dst -Force -ErrorAction Stop
      $moved = $true
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  if ($moved) {
    Write-Output ("MOVED " + $x + " -> " + $dst)
  } else {
    Write-Output ("FAILED " + $x)
    $failed = $true
  }
}

if ($failed) { exit 1 }
exit 0
