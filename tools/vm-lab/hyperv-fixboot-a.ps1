# Fix Aurora-A boot order (the Win11 DVD must be first; the old setting left the
# empty hard disk first, which is why the worker logged "无法启动操作系统"),
# then restart the VM and dump the resulting order.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-fixboot-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$vm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
if (-not $vm) { Note 'VM 不存在'; exit 1 }

$dvds = Get-VMDvdDrive -VMName $vmName
$winDvd  = $dvds | Where-Object { $_.Path -match '24h2' } | Select-Object -First 1
$ansDvd  = $dvds | Where-Object { $_.Path -match 'autounattend' } | Select-Object -First 1
$hdd = Get-VMHardDiskDrive -VMName $vmName | Select-Object -First 1
$net = Get-VMNetworkAdapter -VMName $vmName | Select-Object -First 1

Note ("win dvd = {0}" -f $winDvd.Path)
Note ("ans dvd = {0}" -f $ansDvd.Path)

$order = @()
if ($winDvd) { $order += $winDvd }
if ($ansDvd) { $order += $ansDvd }
if ($hdd) { $order += $hdd }
if ($net) { $order += $net }

# HDD 还是要排在 DVD 之后，但要是 DVD 都启动不了才轮到它
Set-VMFirmware -VMName $vmName -BootOrder $order
$fw = Get-VMFirmware -VMName $vmName
$i = 0
foreach ($b in $fw.BootOrder) {
  $i++
  Note ("  order {0}: {1} {2}" -f $i, $b.BootType, ($b.Device.Name -replace "`r?`n", ' '))
}

if ($vm.State -ne 'Off') {
  Note '先关机（TurnOff）'
  Stop-VM -Name $vmName -TurnOff -Force
  Start-Sleep -Seconds 4
}
Start-VM -Name $vmName
Start-Sleep -Seconds 3
Note ("启动后状态 = {0}" -f (Get-VM -Name $vmName).State)
Note '--- end ---'
