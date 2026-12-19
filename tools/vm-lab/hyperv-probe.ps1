# Hyper-V functional probe: create a throw-away gen2 VM with no disk, boot it,
# confirm it reaches Running, then remove it.  This is the Hyper-V equivalent of
# the old VirtualBox "HM vs NEM" probe: if this passes, the host really can run
# VMs on hardware virtualization (not the emulated NEM fallback).
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-probe.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$name = 'Aurora-Probe'
try {
  $old = Get-VM -Name $name -ErrorAction SilentlyContinue
  if ($old) {
    Note "cleanup: 已存在同名 VM，先删"
    if ($old.State -ne 'Off') { Stop-VM -Name $name -TurnOff -Force -ErrorAction SilentlyContinue }
    Remove-VM -Name $name -Force -ErrorAction SilentlyContinue
  }

  Note '--- New-VM (Gen2, 1 GB, 无虚拟盘) ---'
  New-VM -Name $name -MemoryStartupBytes 1GB -Generation 2 -NoVHD | Out-Null
  $vm = Get-VM -Name $name
  Note ("  created state={0} gen={1} mem={2}MB" -f $vm.State, $vm.Generation, [int]($vm.MemoryStartup / 1MB))

  Note '--- Start-VM ---'
  Start-VM -Name $name -ErrorAction Stop
  $ok = $false
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 2
    $vm = Get-VM -Name $name
    Note ("  t+{0,2}s state={1} cpu={2:N1}s" -f (($i + 1) * 2), $vm.State, ($vm.CPUUsage / 100))
    if ($vm.State -eq 'Running') { $ok = $true; break }
  }
  Note ("  RESULT: " + $(if ($ok) { 'Running (硬件虚拟化可用)' } else { '未能进入 Running' }))

  Note '--- 清理 ---'
  Stop-VM -Name $name -TurnOff -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  Remove-VM -Name $name -Force -ErrorAction SilentlyContinue
  $left = Get-VM -Name $name -ErrorAction SilentlyContinue
  Note ("  已删除: " + (-not [bool]$left))
} catch {
  Note ("异常: " + $_.Exception.Message)
} finally {
  Note '--- 结束 ---'
}
