# One-shot post-reboot verification: hypervisor gone? VirtualBox on HM?
# Run after the reboot following VirtualMachinePlatform disable.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\post-reboot.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$os = Get-CimInstance Win32_OperatingSystem
Note ("boot={0} uptime_min={1:N1}" -f $os.LastBootUpTime, ((Get-Date) - $os.LastBootUpTime).TotalMinutes)

$cs = Get-CimInstance Win32_ComputerSystem
$p = Get-CimInstance Win32_Processor
Note ("HypervisorPresent = {0}" -f $cs.HypervisorPresent)
Note ("VirtualizationFirmwareEnabled = {0}" -f $p.VirtualizationFirmwareEnabled)
Note ("VMMonitorModeExtensions = {0}" -f $p.VMMonitorModeExtensions)
Note ("SLAT = {0}" -f $p.SecondLevelAddressTranslationExtensions)

Note '--- features ---'
foreach ($f in 'VirtualMachinePlatform','HypervisorPlatform','Microsoft-Hyper-V-Hypervisor','Microsoft-Hyper-V-All') {
  Note ("  {0} = {1}" -f $f, (Get-WindowsOptionalFeature -Online -FeatureName $f).State)
}

Note '--- hypervisor events this boot (expect none) ---'
$ev = Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Hyper-V-Hypervisor'; StartTime=$os.LastBootUpTime} -EA SilentlyContinue
if ($ev) { $ev | Select-Object -First 3 | ForEach-Object { Note ("  [{0}] id={1} {2}" -f $_.TimeCreated, $_.Id, ($_.Message -split "`n")[0].Trim()) } }
else { Note '  none' }

# ---- probe VM ----
$VBM = 'C:\Program Files\Oracle\VirtualBox\VBoxManage.exe'
& $VBM unregistervm Probe --delete 2>&1 | Out-Null
Remove-Item -LiteralPath 'E:\vms\Probe' -Recurse -Force -ErrorAction SilentlyContinue
& $VBM createvm --name Probe --ostype Windows11_64 --register --basefolder 'E:\vms' 2>&1 | Out-Null
& $VBM modifyvm Probe --memory 2048 --cpus 1 --vram 32 --graphicscontroller vmsvga --firmware efi 2>&1 | Out-Null
& $VBM createmedium disk --filename 'E:\vms\Probe\Probe.vdi' --size 2048 2>&1 | Out-Null
& $VBM storagectl Probe --name SATA --add sata 2>&1 | Out-Null
& $VBM storageattach Probe --storagectl SATA --port 0 --device 0 --type hdd --medium 'E:\vms\Probe\Probe.vdi' 2>&1 | Out-Null
$s = & $VBM startvm Probe --type headless 2>&1
Note ("startvm exit={0} {1}" -f $LASTEXITCODE, ($s -join ' | '))
Start-Sleep -Seconds 12
if (Test-Path 'E:\vms\Probe\Logs\VBox.log') {
  $eng = Get-Content 'E:\vms\Probe\Logs\VBox.log' | Select-String -Pattern 'HM: HMR3Init|NEM:  info|VT-x is not available' | Select-Object -First 4
  if ($eng) { $eng | ForEach-Object { Note ('  ' + $_.Line.Trim()) } } else { Note '  no engine line' }
  $hmOk = (Get-Content 'E:\vms\Probe\Logs\VBox.log' | Select-String -Pattern 'VT-x is not available' -Quiet)
  Note ('  RESULT: ' + $(if ($hmOk) { 'NEM (still blocked)' } else { 'HM (hardware virtualization OK)' }))
  Note ('  vdi bytes = ' + (Get-Item 'E:\vms\Probe\Probe.vdi').Length)
}
& $VBM controlvm Probe poweroff 2>&1 | Out-Null
Start-Sleep -Seconds 3
& $VBM unregistervm Probe --delete 2>&1 | Out-Null
Remove-Item -LiteralPath 'E:\vms\Probe' -Recurse -Force -ErrorAction SilentlyContinue
Note 'cleaned up'
