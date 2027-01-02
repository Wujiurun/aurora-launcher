param(
  [string]$InstallDir = '',
  [string]$SafeRoot = ''
)
# Read old launcher data paths (config.json / bootstrap.json) and put them in
# HKCU\Software\Aurostrand\InstallPaths for the NSIS path page.
$ErrorActionPreference = 'SilentlyContinue'
$reg = 'HKCU:\Software\Aurostrand\InstallPaths'
New-Item -Path $reg -Force | Out-Null

function SetVal([string]$name, [string]$value) {
  Set-ItemProperty -Path $reg -Name $name -Value ([string]$value)
}
function Norm([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return '' }
  try { return [IO.Path]::GetFullPath($p.Trim().Trim('"')) } catch { return '' }
}
function SubPath([string]$p, [string]$from, [string]$to) {
  if (-not $p -or -not $from -or -not $to) { return $p }
  $f = [IO.Path]::GetFullPath($from).TrimEnd('\')
  $t = [IO.Path]::GetFullPath($to).TrimEnd('\')
  $x = [IO.Path]::GetFullPath($p)
  if ($x -ieq $f) { return $t }
  if ($x.StartsWith($f + '\', [StringComparison]::OrdinalIgnoreCase)) {
    return (Join-Path $t $x.Substring($f.Length + 1))
  }
  return $x
}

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

$dataRoot = ''
$game = ''
$instances = ''
$data = ''
$servers = ''
if ($boot) {
  if ($boot.dataRoot) { $dataRoot = Norm ([string]$boot.dataRoot) }
  if ($boot.paths) {
    if ($boot.paths.game) { $game = Norm ([string]$boot.paths.game) }
    if ($boot.paths.instances) { $instances = Norm ([string]$boot.paths.instances) }
    if ($boot.paths.data) { $data = Norm ([string]$boot.paths.data) }
    if ($boot.paths.servers) { $servers = Norm ([string]$boot.paths.servers) }
  }
}
if ($cfg -and $cfg.gameDir) { $game = Norm ([string]$cfg.gameDir) }

# customInit moves old install-dir data to SafeRoot before pages run; the old
# config still points at InstallDir, so remap the prefill to SafeRoot.
if ($InstallDir -and $SafeRoot) {
  $dataRoot = SubPath $dataRoot $InstallDir $SafeRoot
  $game = SubPath $game $InstallDir $SafeRoot
  $instances = SubPath $instances $InstallDir $SafeRoot
  $data = SubPath $data $InstallDir $SafeRoot
  $servers = SubPath $servers $InstallDir $SafeRoot
}

$found = ($null -ne $cfg) -or ($null -ne $boot)
if (-not $dataRoot -and $game) { $dataRoot = Split-Path -Parent $game }
if (-not $dataRoot -and $SafeRoot) {
  foreach ($name in '.minecraft', 'instances', 'data', 'servers') {
    if (Test-Path -LiteralPath (Join-Path $SafeRoot $name)) { $dataRoot = $SafeRoot; break }
  }
}
if (-not $dataRoot) { $dataRoot = $SafeRoot }
if (-not $game) { $game = Join-Path $dataRoot '.minecraft' }
if (-not $instances) { $instances = Join-Path $dataRoot 'instances' }
if (-not $data) { $data = Join-Path $dataRoot 'data' }
if (-not $servers) { $servers = Join-Path $dataRoot 'servers' }

foreach ($p in @($game, $instances, $data, $servers)) {
  if ($p -and (Test-Path -LiteralPath $p)) { $found = $true }
}

SetVal 'Found' ([int][bool]$found)
SetVal 'SafeRoot' ([string]$SafeRoot)
SetVal 'InstallDir' ([string]$InstallDir)
SetVal 'Game' $game
SetVal 'Instances' $instances
SetVal 'Data' $data
SetVal 'Servers' $servers
SetVal 'DataRoot' $dataRoot
if ($found) {
  SetVal 'OldGame' $game
  SetVal 'OldInstances' $instances
  SetVal 'OldData' $data
  SetVal 'OldServers' $servers
  SetVal 'OldDataRoot' $dataRoot
} else {
  SetVal 'OldGame' ''
  SetVal 'OldInstances' ''
  SetVal 'OldData' ''
  SetVal 'OldServers' ''
  SetVal 'OldDataRoot' ''
}
exit 0
