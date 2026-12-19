# Setup ignored the answer-file ISO. Next attempt: a small FAT32 VHDX holding
# autounattend.xml at its root, attached as a second IDE disk. Rebuild the Gen1 VM
# with it and boot again, then watch disk growth / PowerShell Direct.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-ansdisk.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$ansVhd = 'D:\vms\unattend\ansdisk.vhdx'
$vmName = 'Aurora-A'
$iso = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso'
$sysVhd = 'D:\vms\Aurora-A\disk1.vhdx'

# --- 1) 造一个带 autounattend.xml 的小 FAT32 盘 ---
$vm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
if ($vm -and $vm.State -ne 'Off') { Stop-VM -Name $vmName -TurnOff -Force; Start-Sleep -Seconds 5 }
if (Test-Path $ansVhd) { Remove-Item $ansVhd -Force -ErrorAction SilentlyContinue }
New-VHD -Path $ansVhd -SizeBytes 64MB -Dynamic | Out-Null
Mount-VHD -Path $ansVhd | Out-Null
Start-Sleep -Seconds 2
$disk = Get-Disk | Where-Object { $_.Location -match 'ansdisk' -or ($_.BusType -eq 'File Backed Virtual' -and $_.Size -lt 100MB) } | Select-Object -First 1
Note ('新盘: number={0} size={1} MB' -f $disk.Number, [int]($disk.Size/1MB))
Initialize-Disk -Number $disk.Number -PartitionStyle MBR -ErrorAction SilentlyContinue | Out-Null
$part = New-Partition -DiskNumber $disk.Number -UseMaximumSize -AssignDriveLetter
Start-Sleep -Seconds 2
Format-Volume -DriveLetter $part.DriveLetter -FileSystem FAT32 -NewFileSystemLabel 'ANSWERS' -Confirm:$false | Out-Null
Copy-Item 'D:\vms\unattend\autounattend.xml' ("{0}:\autounattend.xml" -f $part.DriveLetter) -Force
Note ("已写入 {0}:\autounattend.xml ({1} B)" -f $part.DriveLetter, (Get-Item ("{0}:\autounattend.xml" -f $part.DriveLetter)).Length)
Start-Sleep -Seconds 1
Dismount-VHD -Path $ansVhd
Note '答案盘已卸载'

# --- 2) 重挂到 VM（IDE 0 位置 1） ---
if (-not $vm) {
  New-VM -Name $vmName -MemoryStartupBytes 4GB -Generation 1 -VHDPath $sysVhd -SwitchName 'AuroraLAN' | Out-Null
  Set-VMProcessor -VMName $vmName -Count 2
  Set-VM -Name $vmName -AutomaticCheckpointsEnabled $false
  Set-VMBios -VMName $vmName -StartupOrder @('CD','IDE','LegacyNetworkAdapter') | Out-Null
  Add-VMDvdDrive -VMName $vmName -ControllerNumber 1 -ControllerLocation 0 | Out-Null
}
Set-VMDvdDrive -VMName $vmName -ControllerNumber 1 -ControllerLocation 0 -Path $iso
$hasAns = Get-VMHardDiskDrive -VMName $vmName | Where-Object { $_.Path -eq $ansVhd }
if (-not $hasAns) { Add-VMHardDiskDrive -VMName $vmName -ControllerNumber 0 -ControllerLocation 1 -Path $ansVhd }
foreach ($d in (Get-VMHardDiskDrive -VMName $vmName)) { Note ("  disk IDE {0}/{1} -> {2}" -f $d.ControllerNumber, $d.ControllerLocation, $d.Path) }

Start-VM -Name $vmName
Start-Sleep -Seconds 2
$vmObj = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
$kb = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_Keyboard -Filter ("SystemName='" + $vmObj.Name + "'")
for ($i = 0; $i -lt 18; $i++) {
  try { Invoke-CimMethod -InputObject $kb -MethodName TypeKey -Arguments @{ key = [byte]0x20 } | Out-Null } catch { }
  Start-Sleep -Milliseconds 300
}
Note '已敲空格过启动提示'
Start-Sleep -Seconds 30
Note ("30s 后 vhdx={0:N2} GB state={1}" -f ((Get-Item $sysVhd).Length/1GB), (Get-VM -Name $vmName).State)
Note '--- end ---'
