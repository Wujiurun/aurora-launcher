# Post-reboot check: why is the hypervisor still present, and what does BCD say now
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\check-boot-hv-result.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] user=' + (whoami)) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("admin=" + $admin)

$os = Get-CimInstance Win32_OperatingSystem
Note ("boot={0} uptime_min={1:N1}" -f $os.LastBootUpTime, ((Get-Date) - $os.LastBootUpTime).TotalMinutes)

Note '--- bcdedit /enum {current} (filtered) ---'
$cur = & bcdedit /enum '{current}' 2>&1
Note ('exit=' + $LASTEXITCODE)
foreach ($line in $cur) { if ("$line" -match 'hypervisor|vsm|vbs|safeboot|description|^path') { Note ('  ' + "$line".Trim()) } }

Note '--- bcdedit /enum ALL : hypervisor/vsm lines ---'
$all = & bcdedit /enum ALL 2>&1
$i = 0
foreach ($line in $all) { $i++; if ("$line" -match 'hypervisorlaunchtype|vsmlaunchtype') { Note ("  L{0}: {1}" -f $i, "$line".Trim()) } }

Note '--- Win32_DeviceGuard ---'
$dgc = Get-CimInstance -ClassName Win32_DeviceGuard -Namespace root\Microsoft\Windows\DeviceGuard -EA SilentlyContinue
if ($dgc) { Note ("  VBSStatus={0} Configured={1} Running={2}" -f $dgc.VirtualizationBasedSecurityStatus, ($dgc.SecurityServicesConfigured -join ','), ($dgc.SecurityServicesRunning -join ',')) }

Note '--- features ---'
foreach ($f in 'VirtualMachinePlatform','HypervisorPlatform','Microsoft-Hyper-V-All','Microsoft-Hyper-V-Hypervisor') {
  $st = (Get-WindowsOptionalFeature -Online -FeatureName $f -EA SilentlyContinue).State
  Note ("  {0} = {1}" -f $f, $st)
}

Note '--- services ---'
Get-Service HvHost,vmcompute,VBoxSDS -EA SilentlyContinue | ForEach-Object { Note ("  {0} = {1}" -f $_.Name, $_.Status) }

Note '--- machine identity ---'
$cs = Get-CimInstance Win32_ComputerSystem
Note ("  {0} / {1} HypervisorPresent={2}" -f $cs.Manufacturer, $cs.Model, $cs.HypervisorPresent)
$p = Get-CimInstance Win32_Processor
Note ("  {0} VFirmware={1} VMMonitor={2} SLAT={3}" -f $p.Name, $p.VirtualizationFirmwareEnabled, $p.VMMonitorModeExtensions, $p.SecondLevelAddressTranslationExtensions)

Note '--- hyper-v events this boot ---'
Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Hyper-V-Hypervisor'; StartTime=$os.LastBootUpTime} -EA SilentlyContinue |
  Select-Object -First 5 | ForEach-Object { Note ("  [{0}] id={1} {2}" -f $_.TimeCreated, $_.Id, ($_.Message -split "`n")[0].Trim()) }
