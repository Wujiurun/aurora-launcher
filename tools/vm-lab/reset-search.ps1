# 搜索组件重置 + hypervisor/BCD 完整取证
$ErrorActionPreference = 'Continue'
$log = 'D:\我的世界\tools\vm-lab\search-reset-result.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note "管理员=$admin"

Note '=== bcdedit /enum all 中的 hypervisorlaunchtype ==='
$all = & bcdedit /enum all 2>&1
$i = 0
foreach ($line in $all) {
  if ($line -match 'identifier|description|hypervisorlaunchtype') { Note ('  ' + $line.Trim()) }
  $i++
  if ($i -gt 120) { break }
}

Note '=== Win32_DeviceGuard ==='
Get-CimInstance -ClassName Win32_DeviceGuard -Namespace root\Microsoft\Windows\DeviceGuard -ErrorAction SilentlyContinue |
  Select-Object VirtualizationBasedSecurityStatus, SecurityServicesConfigured, SecurityServicesRunning |
  ForEach-Object { Note ("  VBSStatus={0} Configured={1} Running={2}" -f $_.VirtualizationBasedSecurityStatus, ($_.SecurityServicesConfigured -join '-'), ($_.SecurityServicesRunning -join '-')) }

Note '=== Search 服务 ==='
$ws = Get-Service WSearch -ErrorAction SilentlyContinue
if ($ws) { Note "  WSearch=$($ws.Status) 启动类型=$($ws.StartType)" }

Note '=== Client.CBS 包 ==='
$pkgs = Get-AppxPackage -AllUsers -Name '*Client.CBS*' -ErrorAction SilentlyContinue
foreach ($p in $pkgs) { Note ("  {0} {1} Status={2} {3}" -f $p.Name, $p.Version, $p.Status, $p.InstallLocation) }
if (-not $pkgs) { Note '  未找到 Client.CBS 包' }

Note '=== 尝试 Reset-AppxPackage ==='
foreach ($p in $pkgs) {
  try {
    Reset-AppxPackage -Package $p.PackageFullName -ErrorAction Stop
    Note "  Reset OK: $($p.PackageFullName)"
  } catch {
    Note "  Reset 失败: $($_.Exception.Message)"
    try {
      Add-AppxPackage -DisableDevelopmentMode -Register (Join-Path $p.InstallLocation 'AppxManifest.xml') -ErrorAction Stop
      Note "  重新注册 OK: $($p.PackageFullName)"
    } catch { Note "  重新注册失败: $($_.Exception.Message)" }
  }
}
