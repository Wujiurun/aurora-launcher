# Enable Hyper-V + VirtualMachinePlatform (so Hyper-V VMs, WSL2 and WSA all work).
# Replaces the VirtualBox/NEM route.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-enable.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("admin=" + $admin)
if (-not $admin) { exit 2 }

Note '--- before ---'
foreach ($f in 'Microsoft-Hyper-V-All','Microsoft-Hyper-V-Management-PowerShell','Microsoft-Hyper-V-Management-Clients','VirtualMachinePlatform','HypervisorPlatform') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}

function Enable-Feature($feature) {
  Note ("--- enabling {0} ---" -f $feature)
  $out = & dism.exe /Online /Enable-Feature /FeatureName:$feature /All /NoRestart 2>&1
  Note ("  exit=" + $LASTEXITCODE)
  ($out | Where-Object { "$_" -match 'operation|error|restart|The operation' } | Select-Object -Last 3) | ForEach-Object { Note ('  ' + "$_".Trim()) }
}

Enable-Feature 'Microsoft-Hyper-V-All'
Enable-Feature 'Microsoft-Hyper-V-Management-PowerShell'
Enable-Feature 'VirtualMachinePlatform'

Note '--- after ---'
foreach ($f in 'Microsoft-Hyper-V-All','Microsoft-Hyper-V-Management-PowerShell','Microsoft-Hyper-V-Management-Clients','VirtualMachinePlatform','HypervisorPlatform') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}

Note '--- bcd hypervisorlaunchtype ---'
(& bcdedit /enum '{current}' 2>&1 | Where-Object { "$_" -match 'hypervisorlaunchtype' }) | ForEach-Object { Note ('  ' + "$_".Trim()) }
Note '--- pending reboot? ---'
foreach ($k in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') {
  Note ("  RebootPending = " + (Test-Path $k))
}
Note 'REBOOT REQUIRED'
