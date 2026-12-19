# 重启后核对：hypervisorlaunchtype、功能状态、DeviceGuard，并确保 hypervisorlaunchtype=off
$ErrorActionPreference = 'Stop'
$log = 'D:\我的世界\tools\vm-lab\hv-check-result.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

try {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  Note "管理员=$admin"
  if (-not $admin) { exit 2 }

  # 1) BCD
  Note '--- bcdedit /enum {current} ---'
  $bcd = & bcdedit /enum '{current}' 2>&1
  Note ("bcdedit 退出码=$LASTEXITCODE")
  $bcd | Select-String 'hypervisorlaunchtype|identifier|description|path' | ForEach-Object { Note ('  ' + $_.Line.Trim()) }

  # 2) 重新确保 off（幂等）
  $r = & bcdedit /set '{current}' hypervisorlaunchtype off 2>&1
  Note ("set 退出码=$LASTEXITCODE 输出=" + ($r -join ' '))
  $bcd2 = & bcdedit /enum '{current}' 2>&1
  Note ('核对: ' + (($bcd2 | Select-String 'hypervisorlaunchtype').Line))

  # 3) 可选功能
  Note '--- 功能状态（1=已安装 2=未安装） ---'
  foreach ($f in 'Microsoft-Hyper-V-All','Microsoft-Hyper-V-Hypervisor','VirtualMachinePlatform','HypervisorPlatform','Containers-DisposableClientVM') {
    try {
      $st = (Get-WindowsOptionalFeature -Online -FeatureName $f -ErrorAction Stop).State
      Note "  $f = $st"
    } catch { Note "  $f = (查询失败) $($_.Exception.Message)" }
  }

  # 4) DeviceGuard
  Note '--- DeviceGuard 键 ---'
  foreach ($k in 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard','HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard\Scenarios\HypervisorEnforcedCodeIntegrity','HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeviceGuard') {
    if (Test-Path $k) {
      $v = Get-ItemProperty $k -ErrorAction SilentlyContinue
      Note ("  {0}: EnableVBS={1} HVCI={2}" -f $k, $v.EnableVirtualizationBasedSecurity, $v.Enabled)
    } else { Note "  $k 不存在" }
  }

  # 5) 服务
  Note '--- 相关服务 ---'
  foreach ($s in 'HvHost','vmcompute','VBoxSDS') {
    $svc = Get-Service $s -ErrorAction SilentlyContinue
    if ($svc) { Note "  $s = $($svc.Status)" } else { Note "  $s 不存在" }
  }
} catch {
  Note "异常: $($_.Exception.Message)"
}
