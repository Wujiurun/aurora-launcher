# Hyper-V needs the hypervisor to load at boot. The earlier "Off" value was for the
# VirtualBox route; switch it back to auto so vmms/vmcompute can start VMs.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-bcd.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("admin=" + $admin)
if (-not $admin) { exit 2 }

Note '--- before ---'
(& bcdedit /enum '{current}' 2>&1 | Where-Object { "$_" -match 'hypervisorlaunchtype' }) | ForEach-Object { Note ('  ' + "$_".Trim()) }

Note '--- set auto ---'
$a = & bcdedit /set '{current}' hypervisorlaunchtype auto 2>&1
Note ('  exit=' + $LASTEXITCODE + ' out=' + ($a -join ' '))

Note '--- after ---'
(& bcdedit /enum '{current}' 2>&1 | Where-Object { "$_" -match 'hypervisorlaunchtype' }) | ForEach-Object { Note ('  ' + "$_".Trim()) }

Note '--- features ---'
foreach ($f in 'Microsoft-Hyper-V-All','Microsoft-Hyper-V-Management-PowerShell','VirtualMachinePlatform') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}
Note '--- will load Hyper-V after reboot ---'
