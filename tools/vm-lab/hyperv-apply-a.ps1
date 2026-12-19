# Aurora-A: DISM apply-image onto a fresh VHDX (skip the stuck Windows Setup UI).
# Steps: mount ISO -> find "Windows 11 Pro" index -> create 64 GB dynamic VHDX
#        -> EFI/MSR/NTFS partitions -> Apply-Image -> bcdboot -> Panther unattend
#        -> Internal switch AuroraLAN + NAT -> create Gen2 VM and start.
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
$log = 'D:\vm-lab-check\hyperv-apply-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Note 'ERROR: not elevated, exit'
  exit 2
}
Note ('admin=True host=' + $env:COMPUTERNAME)

$iso    = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso'
$ans    = 'D:\vms\unattend\oobe-applied.xml'
$vmName = 'Aurora-A'
$vmDir  = 'D:\vms\Aurora-A'
$vhd    = Join-Path $vmDir 'disk0.vhdx'
$swName = 'AuroraLAN'

if (-not (Test-Path $iso)) { Note "ERROR: ISO missing $iso"; exit 3 }
if (-not (Test-Path $ans)) { Note "ERROR: unattend missing $ans"; exit 3 }

# ---------- 0. remove old VM ----------
$old = Get-VM -Name $vmName -ErrorAction SilentlyContinue
if ($old) {
  Note ("  old VM state=" + $old.State + ", removing")
  if ($old.State -ne 'Off') { Stop-VM -Name $vmName -TurnOff -Force -ErrorAction SilentlyContinue }
  Remove-VM -Name $vmName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}
New-Item -ItemType Directory -Force -Path $vmDir | Out-Null

# ---------- 1. mount ISO ----------
Note '--- 1) mount ISO ---'
$img = $null
try { $img = Mount-DiskImage -ImagePath $iso -PassThru -ErrorAction Stop }
catch { Note ('  ISO mount failed: ' + $_.Exception.Message); exit 4 }
Start-Sleep -Seconds 3
$vol = Get-Volume -DiskImage $img -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Select-Object -First 1
if (-not $vol) { Note '  no drive letter for ISO'; exit 4 }
$letter = $vol.DriveLetter
$wim = "${letter}:\sources\install.wim"
if (-not (Test-Path $wim)) { Note "  install.wim missing: $wim"; exit 4 }
Note ("  ISO drive " + $letter + ": wim=" + [math]::Round((Get-Item $wim).Length / 1GB, 2) + " GB")

$wimInfo = (dism.exe /English /Get-WimInfo /WimFile:$wim | Out-String)
$idx = $null
$name = $null
$best = $null
foreach ($line in ($wimInfo -split "`r?`n")) {
  if ($line -match '^Index\s*:\s*(\d+)') { $idx = [int]$Matches[1]; $name = $null }
  elseif ($line -match '^Name\s*:\s*(.+)$') {
    $name = $Matches[1].Trim()
    if ($name -eq 'Windows 11 Pro') { $best = $idx }
  }
}
if (-not $best) { Note '  no "Windows 11 Pro" index found'; Note $wimInfo; exit 4 }
Note ("  picked index " + $best + " = Windows 11 Pro")

# ---------- 2. create disk + partitions ----------
Note '--- 2) create VHDX + partitions ---'
$mounted = Get-Disk | Where-Object { $_.Location -like '*Aurora-A*' } | Select-Object -First 1
if (Test-Path $vhd) { Remove-Item $vhd -Force -ErrorAction SilentlyContinue }
New-VHD -Path $vhd -SizeBytes 64GB -Dynamic | Out-Null
$disk = Mount-VHD -Path $vhd -Passthru
Start-Sleep -Seconds 2
$diskNumber = $disk.Number
Note ("  VHDX mounted, disk number " + $diskNumber)
Initialize-Disk -Number $diskNumber -PartitionStyle GPT -ErrorAction Stop | Out-Null

$efi = New-Partition -DiskNumber $diskNumber -Size 260MB -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}' -ErrorAction Stop
$efi | Format-Volume -FileSystem FAT32 -NewFileSystemLabel 'System' -Confirm:$false | Out-Null
$efi | Add-PartitionAccessPath -AssignDriveLetter -ErrorAction Stop | Out-Null
Start-Sleep -Seconds 1
$sLetter = (Get-Partition -DiskNumber $diskNumber -PartitionNumber $efi.PartitionNumber).DriveLetter
Note ("  EFI partition = " + $sLetter + ":")

New-Partition -DiskNumber $diskNumber -Size 16MB -GptType '{e3c9e316-0b5c-4db8-817d-f92df00215ae}' -ErrorAction Stop | Out-Null
$win = New-Partition -DiskNumber $diskNumber -UseMaximumSize -ErrorAction Stop
$win | Format-Volume -FileSystem NTFS -NewFileSystemLabel 'Windows' -Confirm:$false | Out-Null
$win | Add-PartitionAccessPath -AssignDriveLetter -ErrorAction Stop | Out-Null
Start-Sleep -Seconds 1
$wLetter = (Get-Partition -DiskNumber $diskNumber -PartitionNumber $win.PartitionNumber).DriveLetter
Note ("  Windows partition = " + $wLetter + ":")

# ---------- 3. DISM apply ----------
Note '--- 3) DISM /Apply-Image (takes a few minutes) ---'
$dismLog = 'D:\vm-lab-check\dism-apply.txt'
$t0 = Get-Date
& dism.exe /English /Apply-Image /ImageFile:"$wim" /Index:$best /ApplyDir:"${wLetter}:\" /LogPath:$dismLog
$rc = $LASTEXITCODE
Note ("  dism rc=" + $rc + " elapsed=" + [math]::Round(((Get-Date) - $t0).TotalSeconds) + "s")
if ($rc -ne 0) { Note '  DISM failed, abort'; Dismount-VHD -Path $vhd -ErrorAction SilentlyContinue; exit 5 }

# ---------- 4. boot files + unattend ----------
Note '--- 4) bcdboot + unattend ---'
& bcdboot.exe "${wLetter}:\Windows" /s "${sLetter}:" /f UEFI /l en-US
Note ("  bcdboot rc=" + $LASTEXITCODE)
New-Item -ItemType Directory -Force -Path "${wLetter}:\Windows\Panther" | Out-Null
Copy-Item -LiteralPath $ans -Destination "${wLetter}:\Windows\Panther\unattend.xml" -Force
Note '  unattend copied to Panther'

Dismount-VHD -Path $vhd -ErrorAction SilentlyContinue
Note '  VHDX dismounted'

# ---------- 5. switch + NAT ----------
Note '--- 5) switch + NAT ---'
$sw = Get-VMSwitch -Name $swName -ErrorAction SilentlyContinue
if (-not $sw) {
  New-VMSwitch -Name $swName -SwitchType Internal | Out-Null
  Note ("  created Internal switch " + $swName)
  Start-Sleep -Seconds 3
} else { Note ("  switch " + $swName + " exists (" + $sw.SwitchType + ")") }

$adapter = Get-NetAdapter -Name ("vEthernet (" + $swName + ")") -ErrorAction SilentlyContinue
if ($adapter) {
  $hasIp = Get-NetIPAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq '10.10.0.1' }
  if (-not $hasIp) {
    New-NetIPAddress -InterfaceIndex $adapter.ifIndex -IPAddress 10.10.0.1 -PrefixLength 24 -ErrorAction SilentlyContinue | Out-Null
    Note '  host vEthernet set 10.10.0.1/24'
  } else { Note '  host vEthernet already 10.10.0.1/24' }
} else { Note '  [warn] vEthernet adapter not found yet' }

$nat = Get-NetNat -Name 'AuroraNAT' -ErrorAction SilentlyContinue
if (-not $nat) {
  try { New-NetNat -Name 'AuroraNAT' -InternalIPInterfaceAddressPrefix '10.10.0.0/24' | Out-Null; Note '  NAT AuroraNAT created' }
  catch { Note ('  NAT create failed: ' + $_.Exception.Message) }
} else { Note '  NAT AuroraNAT exists' }

# ---------- 6. create VM + start ----------
Note '--- 6) create VM + start ---'
New-VM -Name $vmName -MemoryStartupBytes 4GB -Generation 2 -VHDPath $vhd -SwitchName $swName | Out-Null
Set-VMProcessor -VMName $vmName -Count 2
Set-VMMemory -VMName $vmName -StartupBytes 4GB -DynamicMemoryEnabled $false
Set-VM -Name $vmName -AutomaticCheckpointsEnabled $false
Set-VMFirmware -VMName $vmName -EnableSecureBoot Off -ErrorAction SilentlyContinue | Out-Null
Note '  VM: Gen2 / 4 GB / 2 vCPU / AuroraLAN / SecureBoot Off'
Start-VM -Name $vmName -ErrorAction Stop
Start-Sleep -Seconds 5
$vm = Get-VM -Name $vmName
Note ("  state = " + $vm.State)
Note '--- done: await guest boot ---'
