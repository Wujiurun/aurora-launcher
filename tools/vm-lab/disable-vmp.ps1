# Disable VirtualMachinePlatform (the last enabled virtualization feature on 24H2)
# Reason: Windows 11 24H2 keeps loading the Hyper-V hypervisor at boot even with
# hypervisorlaunchtype Off + VBS opt-out; the remaining trigger is the
# "Virtual Machine Platform" optional feature. Disabling it frees VT-x for VirtualBox.
# NOTE: WSL2 needs VirtualMachinePlatform. Re-enable it when WSL2 is needed again.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\disable-vmp-result.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("admin=" + $admin)
if (-not $admin) { exit 2 }

Note '--- before ---'
foreach ($f in 'VirtualMachinePlatform','HypervisorPlatform','Microsoft-Hyper-V-Hypervisor','Microsoft-Hyper-V-All') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}

Note '--- disabling VirtualMachinePlatform ---'
$out = & dism.exe /Online /Disable-Feature /FeatureName:VirtualMachinePlatform /NoRestart 2>&1
Note (($out | Select-Object -Last 6) -join ' | ')
Note ("dism exit=" + $LASTEXITCODE)

Note '--- disable Hyper-V kernel launcher features if present ---'
foreach ($f in 'Microsoft-Hyper-V-Hypervisor','Microsoft-Hyper-V-All','HypervisorPlatform') {
  $st = (Get-WindowsOptionalFeature -Online -FeatureName $f).State
  if ($st -ne 'Disabled') { Note ("  disabling {0} (was {1})" -f $f, $st); & dism.exe /Online /Disable-Feature /FeatureName:$f /NoRestart 2>&1 | Out-Null }
}

Note '--- bcdedit off again ---'
& bcdedit /set '{current}' hypervisorlaunchtype off 2>&1 | Out-Null
Note ("bcdedit exit=" + $LASTEXITCODE)

Note '--- DeviceGuard values still in place ---'
$dg = 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard'
Note ("  Optout = {0}" -f (Get-ItemProperty $dg -Name HyperVVirtualizationBasedSecurityOptout -EA SilentlyContinue).HyperVVirtualizationBasedSecurityOptout)
Note ("  EnableVBS = {0}" -f (Get-ItemProperty $dg -Name EnableVirtualizationBasedSecurity -EA SilentlyContinue).EnableVirtualizationBasedSecurity)
Note ("  HVCI = {0}" -f (Get-ItemProperty "$dg\Scenarios\HypervisorEnforcedCodeIntegrity" -Name Enabled -EA SilentlyContinue).Enabled)

Note '--- after ---'
foreach ($f in 'VirtualMachinePlatform','HypervisorPlatform','Microsoft-Hyper-V-Hypervisor','Microsoft-Hyper-V-All') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}
Note '--- reboot required? ---'
Note ('  ' + ((& dism.exe /Online /Get-FeatureInfo /FeatureName:VirtualMachinePlatform 2>&1 | Select-String 'Restart Needed' | ForEach-Object { $_.Line.Trim() }) -join ' '))
