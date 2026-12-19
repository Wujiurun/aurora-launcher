# Toggle between two host modes.
#   -Mode vm   : VirtualBox needs VT-x  -> disable VirtualMachinePlatform (WSL2 / WSA stop working)
#   -Mode app  : WSL2 / WSA need the hypervisor -> re-enable VirtualMachinePlatform
# Both directions need one reboot. WSA / WSL2 data are NOT touched.
# Usage (elevated):  powershell -NoProfile -ExecutionPolicy Bypass -File vm-mode.ps1 -Mode vm
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('vm', 'app')]
  [string]$Mode
)

$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\vm-mode-result.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] mode=' + $Mode + ' user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("admin=" + $admin)
if (-not $admin) { exit 2 }

$dg = 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceGuard'

function Show-State() {
  foreach ($f in 'VirtualMachinePlatform', 'Microsoft-Hyper-V-All', 'HypervisorPlatform') {
    Note ("  feature {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
  }
  Note ("  DeviceGuard Optout = {0}  EnableVBS = {1}" -f `
      (Get-ItemProperty $dg -Name HyperVVirtualizationBasedSecurityOptout -EA SilentlyContinue).HyperVVirtualizationBasedSecurityOptout, `
      (Get-ItemProperty $dg -Name EnableVirtualizationBasedSecurity -EA SilentlyContinue).EnableVirtualizationBasedSecurity)
  $hv = & bcdedit /enum '{current}' 2>&1 | Select-String 'hypervisorlaunchtype'
  Note ("  bcd: " + $(if ($hv) { $hv.Line.Trim() } else { '(not set = default)' }))
}

Note '--- current state ---'
Show-State

if ($Mode -eq 'vm') {
  Note '--- switching to VM mode (VirtualBox / VT-x) ---'
  & dism.exe /Online /Disable-Feature /FeatureName:VirtualMachinePlatform /NoRestart 2>&1 | Select-Object -Last 2 | ForEach-Object { Note ('  ' + $_) }
  Note ("  dism exit=" + $LASTEXITCODE)
  & bcdedit /set '{current}' hypervisorlaunchtype off 2>&1 | Out-Null
  New-ItemProperty -Path $dg -Name HyperVVirtualizationBasedSecurityOptout -Value 1 -PropertyType DWord -Force | Out-Null
  New-ItemProperty -Path $dg -Name EnableVirtualizationBasedSecurity -Value 0 -PropertyType DWord -Force | Out-Null
  Note '  note: WSL2 and WSA will not start until you switch back with -Mode app'
}
else {
  Note '--- switching to APP mode (WSL2 / WSA) ---'
  & dism.exe /Online /Enable-Feature /FeatureName:VirtualMachinePlatform /All /NoRestart 2>&1 | Select-Object -Last 2 | ForEach-Object { Note ('  ' + $_) }
  Note ("  dism exit=" + $LASTEXITCODE)
  Note '  note: VirtualBox will fall back to NEM (Windows installs hang) while VMP is on'
}

Note '--- state after change ---'
Show-State
Note '--- REBOOT REQUIRED for the change to take effect ---'
