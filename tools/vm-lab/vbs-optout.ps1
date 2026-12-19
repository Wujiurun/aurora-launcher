# 关闭 Windows 11 24H2 默认启用的 VBS（opt-out），让 hypervisor 不再加载
$ErrorActionPreference = 'Continue'
$log = 'D:\我的世界\tools\vm-lab\vbs-optout-result.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note "管理员=$admin"
if (-not $admin) { exit 2 }

$dg = 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard'
function SetDword($path, $name, $value) {
  try {
    New-ItemProperty -Path $path -Name $name -Value $value -PropertyType DWord -Force -ErrorAction Stop | Out-Null
    Note "  $path :: $name = $value OK"
  } catch { Note "  $path :: $name 失败: $($_.Exception.Message)" }
}

# 24H2 的 VBS 默认启用 opt-out
SetDword $dg 'HyperVVirtualizationBasedSecurityOptout' 1
SetDword $dg 'EnableVirtualizationBasedSecurity' 0
SetDword "$dg\Scenarios\HypervisorEnforcedCodeIntegrity" 'Enabled' 0

# BCD 再确认一次
$r = & bcdedit /set '{current}' hypervisorlaunchtype off 2>&1
Note "bcdedit 退出码=$LASTEXITCODE 输出=$($r -join ' ')"
$hv = (& bcdedit /enum '{current}' 2>&1 | Select-String 'hypervisorlaunchtype').Line
Note "核对 BCD: $($hv.Trim())"

# 回读
$root = Get-ItemProperty $dg -ErrorAction SilentlyContinue
Note "回读 Optout=$($root.HyperVVirtualizationBasedSecurityOptout) EnableVBS=$($root.EnableVirtualizationBasedSecurity) RequirePFS=$($root.RequirePlatformSecurityFeatures) WasEnabledBy=$($root.WasEnabledBy)"
