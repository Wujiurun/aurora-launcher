# Minimal VirtualBox probe: does it use HM (hardware) or NEM (WHPX)?
$ErrorActionPreference = 'Continue'
$VBM = 'C:\Program Files\Oracle\VirtualBox\VBoxManage.exe'
$log = 'D:\vm-lab-check\probe-result.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

# clean up leftovers
& $VBM list vms 2>&1 | Out-Null
& $VBM unregistervm Probe --delete 2>&1 | Out-Null
Remove-Item -LiteralPath 'E:\vms\Probe' -Recurse -Force -ErrorAction SilentlyContinue

& $VBM createvm --name Probe --ostype Windows11_64 --register --basefolder 'E:\vms' 2>&1 | Out-Null
& $VBM modifyvm Probe --memory 2048 --cpus 1 --vram 32 --graphicscontroller vmsvga --firmware efi 2>&1 | Out-Null
& $VBM createmedium disk --filename 'E:\vms\Probe\Probe.vdi' --size 2048 2>&1 | Out-Null
& $VBM storagectl Probe --name SATA --add sata 2>&1 | Out-Null
& $VBM storageattach Probe --storagectl SATA --port 0 --device 0 --type hdd --medium 'E:\vms\Probe\Probe.vdi' 2>&1 | Out-Null

$startOut = & $VBM startvm Probe --type headless 2>&1
Note ("startvm: " + ($startOut -join ' | '))
Note ("startvm exit=" + $LASTEXITCODE)

Start-Sleep -Seconds 12
$vlog = 'E:\vms\Probe\Logs\VBox.log'
if (Test-Path $vlog) {
  Note '--- engine lines ---'
  Get-Content $vlog | Select-String -Pattern 'HM:|NEM:|VT-x is not available|WHPX|HM: HMR3Init' | Select-Object -First 12 | ForEach-Object { Note ('  ' + $_.Line.Trim()) }
  Note '--- vdi size ---'
  $f = Get-Item 'E:\vms\Probe\Probe.vdi' -EA SilentlyContinue
  Note ("  vdi bytes = " + $f.Length)
} else { Note 'no VBox.log' }

& $VBM controlvm Probe poweroff 2>&1 | Out-Null
Start-Sleep -Seconds 3
& $VBM unregistervm Probe --delete 2>&1 | Out-Null
Remove-Item -LiteralPath 'E:\vms\Probe' -Recurse -Force -ErrorAction SilentlyContinue
Note 'cleaned up'
