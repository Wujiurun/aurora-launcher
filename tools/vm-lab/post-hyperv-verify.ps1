# Post-reboot verification for the Hyper-V route:
#   - Hyper-V: hypervisor loaded, vmms/vmcompute running, Get-VM works
#   - WSL2:    wsl --status / list, and a real command inside Ubuntu-24.04
#   - WSA:     WsaService can start
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\post-hyperv.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$p = Get-CimInstance Win32_Processor
Note ("boot={0} uptime_min={1:N1}" -f $os.LastBootUpTime, ((Get-Date) - $os.LastBootUpTime).TotalMinutes)
Note ("HypervisorPresent = {0} (should be True now - Hyper-V needs it)" -f $cs.HypervisorPresent)
Note ("VirtualizationFirmwareEnabled = {0}" -f $p.VirtualizationFirmwareEnabled)

Note '--- features ---'
foreach ($f in 'Microsoft-Hyper-V-All','Microsoft-Hyper-V-Management-PowerShell','VirtualMachinePlatform') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}

Note '--- services ---'
foreach ($s in 'vmms','vmcompute','HvHost','WsaService') {
  $svc = Get-Service $s -ErrorAction SilentlyContinue
  if ($svc) { Note ("  {0} = {1} / {2}" -f $svc.Name, $svc.Status, $svc.StartType) } else { Note ("  {0} = (missing)" -f $s) }
}

Note '--- Hyper-V cmdlets ---'
$hv = Get-Module -ListAvailable Hyper-V -ErrorAction SilentlyContinue
if ($hv) { Note ("  Hyper-V module {0}" -f $hv[0].Version) } else { Note '  Hyper-V module NOT available' }
try {
  $vms = Get-VM -ErrorAction Stop
  if ($vms) { $vms | ForEach-Object { Note ("  VM {0} state={1}" -f $_.Name, $_.State) } } else { Note '  no VMs yet' }
} catch { Note ("  Get-VM failed: " + $_.Exception.Message) }
try {
  $sw = Get-VMSwitch -ErrorAction Stop
  $sw | ForEach-Object { Note ("  switch {0} type={1}" -f $_.Name, $_.SwitchType) }
} catch { Note ("  Get-VMSwitch failed: " + $_.Exception.Message) }

Note '--- WSL ---'
$wslStatus = & wsl.exe --status 2>&1
Note ('  wsl --status exit=' + $LASTEXITCODE)
($wslStatus | ForEach-Object { "$_" }) | ForEach-Object { if ("$_".Trim()) { Note ('  ' + "$_".Trim()) } }
$wslList = & wsl.exe -l -v 2>&1
Note ('  wsl -l -v exit=' + $LASTEXITCODE)
($wslList | Where-Object { "$_".Trim() }) | ForEach-Object { Note ('  ' + ("$_" -replace "`0", '').Trim()) }
$wslRun = & wsl.exe -d Ubuntu-24.04 -- echo "aurora-wsl-ok" 2>&1
Note ('  run echo exit=' + $LASTEXITCODE + ' out=' + (($wslRun | ForEach-Object { "$_" }) -join ' | '))

Note '--- WSA ---'
$wsa = Get-Service WsaService -ErrorAction SilentlyContinue
if ($wsa) {
  Note ("  WsaService = {0}" -f $wsa.Status)
  try {
    Start-Service WsaService -ErrorAction Stop
    Start-Sleep -Seconds 3
    Note ("  after start = " + (Get-Service WsaService).Status)
  } catch { Note ("  Start-Service failed: " + $_.Exception.Message) }
} else { Note '  WsaService missing' }
