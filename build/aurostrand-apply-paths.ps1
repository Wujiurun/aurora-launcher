# Apply data paths chosen in the NSIS path page.
# - Copies old category data to new locations when paths changed (old data is kept).
# - Writes bootstrap.json (dataRoot + paths) and config.json (gameDir + instance mappings).
# - Updates HKCU\Software\Aurostrand\InstallPaths.
$ErrorActionPreference = 'Stop'
$reg = 'HKCU:\Software\Aurostrand\InstallPaths'
$log = Join-Path $env:TEMP 'aurostrand-apply-paths.log'

function Val([string]$name) {
  $item = Get-ItemProperty -Path $reg -Name $name -ErrorAction SilentlyContinue
  if ($null -eq $item) { return '' }
  return [string]$item.$name
}
function Norm([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return '' }
  try { return [IO.Path]::GetFullPath($p.Trim().Trim('"')) } catch { return '' }
}
function Overlaps([string]$a, [string]$b) {
  if (-not $a -or -not $b) { return $false }
  $aa = [IO.Path]::GetFullPath($a).TrimEnd('\')
  $bb = [IO.Path]::GetFullPath($b).TrimEnd('\')
  if ($aa -ieq $bb) { return $true }
  return $aa.StartsWith($bb + '\', [StringComparison]::OrdinalIgnoreCase) -or $bb.StartsWith($aa + '\', [StringComparison]::OrdinalIgnoreCase)
}
function CopyDir([string]$old, [string]$new, [string]$label) {
  if (-not $old -or -not $new -or ($old -ieq $new)) { return }
  if (-not (Test-Path -LiteralPath $old)) { return }
  if (Overlaps $old $new) {
    throw "Old and new $label directories overlap: $old -> $new"
  }
  if (Test-Path -LiteralPath $new) {
    $existing = @(Get-ChildItem -LiteralPath $new -Force -ErrorAction SilentlyContinue)
    if ($existing.Count -gt 0) {
      throw "Target $label directory is not empty: $new"
    }
    Remove-Item -LiteralPath $new -Recurse -Force
  }
  $parent = Split-Path -Parent $new
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  Copy-Item -LiteralPath $old -Destination $new -Recurse -Force -ErrorAction Stop
}
function CommonRoot([string[]]$paths) {
  $full = @()
  foreach ($p in $paths) {
    if ($p) { $full += ([IO.Path]::GetFullPath($p).TrimEnd('\')) }
  }
  if ($full.Count -eq 0) { return '' }
  $parts = $full[0].Split('\')
  for ($i = 1; $i -lt $full.Count; $i += 1) {
    $other = $full[$i].Split('\')
    $max = [Math]::Min($parts.Count, $other.Count)
    $n = 0
    while ($n -lt $max -and ($parts[$n] -ieq $other[$n])) { $n += 1 }
    if ($n -eq 0) { return '' }
    $parts = $parts[0..($n - 1)]
  }
  if ($parts.Count -eq 0) { return '' }
  return ($parts -join '\')
}

try {
  $newGame = Norm (Val 'Game')
  $newInstances = Norm (Val 'Instances')
  $newData = Norm (Val 'Data')
  $newServers = Norm (Val 'Servers')
  $oldGame = Norm (Val 'OldGame')
  $oldInstances = Norm (Val 'OldInstances')
  $oldData = Norm (Val 'OldData')
  $oldServers = Norm (Val 'OldServers')

  foreach ($pair in @(@('game', $newGame), @('instances', $newInstances), @('data', $newData), @('servers', $newServers))) {
    if (-not $pair[1] -or -not [IO.Path]::IsPathRooted($pair[1])) {
      throw "Invalid $($pair[0]) directory: $($pair[1])"
    }
  }
  $installDir = Norm (Val 'InstallDir')
  if ($installDir) {
    foreach ($pair in @(@('game', $newGame), @('instances', $newInstances), @('data', $newData), @('servers', $newServers))) {
      if (Overlaps $installDir $pair[1]) {
        throw "Data directory cannot be inside the installation directory: $($pair[1])"
      }
    }
  }

  # Copy old category data when the selected directory changed. Old data is kept.
  CopyDir $oldGame $newGame 'game'
  CopyDir $oldInstances $newInstances 'instances'
  CopyDir $oldData $newData 'data'
  CopyDir $oldServers $newServers 'servers'

  foreach ($p in @($newGame, $newInstances, $newData, $newServers)) {
    if (-not (Test-Path -LiteralPath $p)) {
      New-Item -ItemType Directory -Force -Path $p | Out-Null
    }
  }

  $app = Join-Path $env:LOCALAPPDATA 'Aurostrand'
  $appOld = Join-Path $env:LOCALAPPDATA 'AuroraLauncher'
  if ((Test-Path $appOld) -and -not (Test-Path (Join-Path $app 'config.json')) -and -not (Test-Path (Join-Path $app 'bootstrap.json'))) {
    New-Item -ItemType Directory -Force -Path $app | Out-Null
    foreach ($name in 'config.json', 'bootstrap.json') {
      $src = Join-Path $appOld $name
      if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $app $name) -Force }
    }
  }
  if (-not (Test-Path -LiteralPath $app)) { New-Item -ItemType Directory -Force -Path $app | Out-Null }

  # config.json: keep everything, only update gameDir and remap instance dirs under old instances root.
  $cfgPath = Join-Path $app 'config.json'
  $cfg = $null
  if (Test-Path -LiteralPath $cfgPath) {
    try { $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
  }
  if ($null -eq $cfg) {
    $cfg = [pscustomobject]@{ version = 1; gameDir = $newGame }
  } else {
    $cfg | Add-Member -NotePropertyName gameDir -NotePropertyValue $newGame -Force
  }
  if ($oldInstances -and $newInstances -and ($oldInstances -ine $newInstances)) {
    $mapProp = $cfg.PSObject.Properties['instanceGameDirs']
    if ($mapProp -and $null -ne $mapProp.Value) {
      $map = [ordered]@{}
      foreach ($prop in $mapProp.Value.PSObject.Properties) {
        $v = [string]$prop.Value
        if ($v -ieq $oldInstances) {
          $v = $newInstances
        } elseif ($v.StartsWith($oldInstances + '\', [StringComparison]::OrdinalIgnoreCase)) {
          $v = Join-Path $newInstances $v.Substring($oldInstances.Length + 1)
        }
        $map[$prop.Name] = $v
      }
      $cfg.PSObject.Properties.Remove('instanceGameDirs')
      $cfg | Add-Member -NotePropertyName instanceGameDirs -NotePropertyValue ([pscustomobject]$map) -Force
    }
  }
  [IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 20), (New-Object System.Text.UTF8Encoding($false)))

  # bootstrap.json: dataRoot + four explicit paths.
  $cr = CommonRoot @($newGame, $newInstances, $newData, $newServers)
  $newDataRoot = $cr
  if (-not $newDataRoot -or ($newDataRoot -match '^[A-Za-z]:\\?$')) {
    $parent = Split-Path -Parent $newData
    if ($parent -and ($parent -notmatch '^[A-Za-z]:\\?$')) { $newDataRoot = $parent } else { $newDataRoot = $newData }
  }
  $boot = [pscustomobject]@{
    version = 2
    dataRoot = $newDataRoot
    paths = [pscustomobject]@{
      game = $newGame
      instances = $newInstances
      data = $newData
      servers = $newServers
    }
    updatedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
  }
  $bootPath = Join-Path $app 'bootstrap.json'
  [IO.File]::WriteAllText($bootPath, ($boot | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))

  foreach ($pair in @(@('Game', $newGame), @('Instances', $newInstances), @('Data', $newData), @('Servers', $newServers), @('DataRoot', $newDataRoot))) {
    Set-ItemProperty -Path $reg -Name $pair[0] -Value ([string]$pair[1])
    Set-ItemProperty -Path $reg -Name ('Old' + $pair[0]) -Value ([string]$pair[1])
  }
  Set-ItemProperty -Path $reg -Name 'Found' -Value '1'
  Add-Content -LiteralPath $log -Value ("[" + (Get-Date).ToString('s') + "] OK dataRoot=$newDataRoot") -Encoding UTF8
  Write-Output "OK $newDataRoot"
  exit 0
} catch {
  $msg = $_.Exception.Message
  try { Add-Content -LiteralPath $log -Value ("[" + (Get-Date).ToString('s') + "] ERROR " + $msg) -Encoding UTF8 } catch {}
  Write-Output $msg
  exit 1
}
