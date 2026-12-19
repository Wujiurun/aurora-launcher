# Gen2 refused to boot either DVD ("No bootable image found" from the Hyper-V UEFI),
# so rebuild the same VM as Generation 1 (BIOS/IDE), where the ISO's BIOS El Torito
# entry is used. Gen1 asks "Press any key to boot from CD" -> send Space via
# Msvm_Keyboard while the prompt is up, then grab a screen capture to confirm.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-gen1-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$vhd    = 'D:\vms\Aurora-A\disk1.vhdx'
$iso    = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso'
$ansIso = 'D:\vms\unattend\autounattend.iso'
$sw     = 'AuroraLAN'

$old = Get-VM -Name $vmName -ErrorAction SilentlyContinue
if ($old) {
  if ($old.State -ne 'Off') { Stop-VM -Name $vmName -TurnOff -Force; Start-Sleep -Seconds 5 }
  Remove-VM -Name $vmName -Force
  Note '旧 Gen2 VM 已删除'
}
if (Test-Path $vhd) { Remove-Item $vhd -Force -ErrorAction SilentlyContinue }
New-VHD -Path $vhd -SizeBytes 64GB -Dynamic | Out-Null

New-VM -Name $vmName -MemoryStartupBytes 4GB -Generation 1 -VHDPath $vhd -SwitchName $sw | Out-Null
Set-VMProcessor -VMName $vmName -Count 2
Set-VM -Name $vmName -AutomaticCheckpointsEnabled $false
$bios = Set-VMBios -VMName $vmName -StartupOrder @('CD','IDE','LegacyNetworkAdapter')
Note ('BIOS 启动顺序: ' + ((Get-VMBios -VMName $vmName).StartupOrder -join ' > '))

Add-VMDvdDrive -VMName $vmName -ControllerNumber 1 -ControllerLocation 0 -Path $iso
Add-VMDvdDrive -VMName $vmName -ControllerNumber 1 -ControllerLocation 1 -Path $ansIso
foreach ($d in (Get-VMDvdDrive -VMName $vmName)) { Note ("  dvd IDE {0}/{1} -> {2}" -f $d.ControllerNumber, $d.ControllerLocation, $d.Path) }

Start-VM -Name $vmName
Start-Sleep -Seconds 2
Note ('state=' + (Get-VM -Name $vmName).State)

# ---- 敲空格过 "Press any key to boot from CD or DVD" ----
$vmObj = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
$kb = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_Keyboard -Filter ("SystemName='" + $vmObj.Name + "'")
Note ('keyboard instance = ' + [bool]$kb)
for ($i = 0; $i -lt 25; $i++) {
  try { Invoke-CimMethod -InputObject $kb -MethodName TypeKey -Arguments @{ key = [byte]0x20 } | Out-Null } catch { }
  Start-Sleep -Milliseconds 400
}
Note '已敲 25 次空格'
Start-Sleep -Seconds 20
Note ('state=' + (Get-VM -Name $vmName).State + ' vhdx=' + ('{0:N2}' -f ((Get-Item $vhd).Length / 1GB)) + ' GB')
Note '--- end ---'
