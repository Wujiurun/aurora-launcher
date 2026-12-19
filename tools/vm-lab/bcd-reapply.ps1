# Re-apply hypervisorlaunchtype off AFTER a reboot, then verify it is really stored.
# Background: the value disappeared from BCD between 17:37 and 17:49 (the DISM feature
# removal finalized at the 17:46 boot and dropped the loader value, reverting to default
# Auto, which starts the Hyper-V hypervisor).
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\bcd-reapply.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("admin=" + $admin)
if (-not $admin) { exit 2 }

Note '--- pending servicing / reboot flags ---'
foreach ($k in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending',
               'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootInProgress',
               'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\PackagesPending',
               'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') {
  Note ("  {0} = {1}" -f ($k -replace '^HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\', ''), (Test-Path $k))
}

Note '--- before ---'
& bcdedit /enum '{current}' 2>&1 | Where-Object { "$_" -match 'hypervisor' } | ForEach-Object { Note ('  ' + "$_".Trim()) }

Note '--- set hypervisorlaunchtype off ---'
$o = & bcdedit /set '{current}' hypervisorlaunchtype off 2>&1
Note ('  exit=' + $LASTEXITCODE + ' out=' + ($o -join ' '))

Note '--- after (must show Off) ---'
$line = (& bcdedit /enum '{current}' 2>&1 | Where-Object { "$_" -match 'hypervisorlaunchtype' })
if ($line) { Note ('  ' + "$line".Trim()) } else { Note '  MISSING - value still not stored!' }

Note '--- also check enum ALL ---'
(& bcdedit /enum ALL 2>&1 | Where-Object { "$_" -match 'hypervisor' }) | ForEach-Object { Note ('  ' + "$_".Trim()) }

Note '--- features (should all be Disabled) ---'
foreach ($f in 'VirtualMachinePlatform','HypervisorPlatform','Microsoft-Hyper-V-All','Microsoft-Hyper-V-Hypervisor') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}
Note '--- REBOOT REQUIRED ---'
