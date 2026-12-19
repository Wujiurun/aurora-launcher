# 关闭 VBS / Hyper-V 监控程序，让 VirtualBox 回到 HM（硬件虚拟化）
# 由 DSH 以管理员权限、通过 -EncodedCommand 调用（避免中文路径/引号在命令行里被吞）
$ErrorActionPreference = 'Stop'
$log = 'D:\我的世界\tools\vm-lab\vbs-fix-result.txt'
function Note($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
  Write-Host $line
}
Set-Content -LiteralPath $log -Value ('[start] user={0}' -f (whoami)) -Encoding UTF8

try {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  Note "管理员=$admin 会话=$((Get-Process -Id $PID).SessionId)"
  if (-not $admin) { Note '不是管理员，终止'; exit 2 }

  # 1) 策略层：VBS 仍运行的真凶（策略优先于系统键）
  $policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DeviceGuard'
  if (Test-Path $policy) {
    New-ItemProperty -Path $policy -Name EnableVirtualizationBasedSecurity -Value 0 -PropertyType DWord -Force | Out-Null
    Note '策略 EnableVirtualizationBasedSecurity -> 0'
    $hvciPolicy = Join-Path $policy 'Scenarios\HypervisorEnforcedCodeIntegrity'
    if (Test-Path $hvciPolicy) {
      New-ItemProperty -Path $hvciPolicy -Name Enabled -Value 0 -PropertyType DWord -Force | Out-Null
      Note '策略 HVCI Enabled -> 0'
    }
  } else {
    Note '策略键不存在，跳过'
  }

  # 2) 系统层
  $dg = 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard'
  New-ItemProperty -Path $dg -Name EnableVirtualizationBasedSecurity -Value 0 -PropertyType DWord -Force | Out-Null
  $hvci = Join-Path $dg 'Scenarios\HypervisorEnforcedCodeIntegrity'
  New-ItemProperty -Path $hvci -Name Enabled -Value 0 -PropertyType DWord -Force | Out-Null
  Note '系统 DeviceGuard 键 -> 0'

  # 3) BCD：关闭 hypervisor 启动
  $r = & bcdedit /set '{current}' hypervisorlaunchtype off 2>&1
  Note "bcdedit /set 退出码=$LASTEXITCODE 输出=$($r -join ' ')"

  $r2 = & bcdedit /enum '{current}' 2>&1
  $hv = ($r2 | Select-String 'hypervisorlaunchtype').Line
  if (-not $hv) { $hv = '(未找到 hypervisorlaunchtype 行)' }
  Note "核对: $($hv.Trim())"

  # 4) 回读注册表
  $p1 = (Get-ItemProperty $policy -ErrorAction SilentlyContinue).EnableVirtualizationBasedSecurity
  $p2 = (Get-ItemProperty $dg -ErrorAction SilentlyContinue).EnableVirtualizationBasedSecurity
  Note "回读: 策略=$p1 系统=$p2"
  Note '完成，需重启生效'
} catch {
  Note "异常: $($_.Exception.Message)"
}
