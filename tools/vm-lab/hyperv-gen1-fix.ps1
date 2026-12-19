# The Gen1 rebuild attached the answer ISO but left the Win11 DVD slot empty
# (IDE 1/0 had no path). Set it explicitly, restart, press Space past the boot
# prompt, then capture the screen so we can see whether Setup really starts.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-gen1-fix.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$iso    = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso'

Get-VMDvdDrive -VMName $vmName -ControllerNumber 1 -ControllerLocation 0 | Set-VMDvdDrive -Path $iso
Get-VMDvdDrive -VMName $vmName -ControllerNumber 1 -ControllerLocation 1 | Set-VMDvdDrive -Path 'D:\vms\unattend\autounattend.iso'
foreach ($d in (Get-VMDvdDrive -VMName $vmName)) { Note ("  dvd IDE {0}/{1} -> {2}" -f $d.ControllerNumber, $d.ControllerLocation, $d.Path) }

$vm = Get-VM -Name $vmName
if ($vm.State -ne 'Off') { Stop-VM -Name $vmName -TurnOff -Force; Start-Sleep -Seconds 5 }
Start-VM -Name $vmName
Start-Sleep -Seconds 1

$vmObj = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
$kb = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_Keyboard -Filter ("SystemName='" + $vmObj.Name + "'")
for ($i = 0; $i -lt 20; $i++) {
  try { Invoke-CimMethod -InputObject $kb -MethodName TypeKey -Arguments @{ key = [byte]0x20 } | Out-Null } catch { }
  Start-Sleep -Milliseconds 350
}
Note '已敲空格'

# ---- 截图 ----
function Shot($path) {
  $ns = 'root\virtualization\v2'
  $vmObj = Get-CimInstance -Namespace $ns -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
  $svc = Get-CimInstance -Namespace $ns -ClassName Msvm_VirtualSystemManagementService
  $w = 1024; $h = 768
  $res = Invoke-CimMethod -InputObject $svc -MethodName GetVirtualSystemThumbnailImage -Arguments @{ TargetSystem = [CimInstance]$vmObj; WidthPixels = [UInt16]$w; HeightPixels = [UInt16]$h }
  if ($res.ImageData) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
    $bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    [System.Runtime.InteropServices.Marshal]::Copy($res.ImageData, 0, $bd.Scan0, $res.ImageData.Length)
    $bmp.UnlockBits($bd)
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    return $true
  }
  return $false
}

$vhd = 'D:\vms\Aurora-A\disk1.vhdx'
$marks = @(15, 40, 75, 120)
$start = Get-Date
foreach ($m in $marks) {
  $wait = $m - ((Get-Date) - $start).TotalSeconds
  if ($wait -gt 0) { Start-Sleep -Seconds ([int]$wait) }
  $ok = Shot ("D:\vm-lab-check\vm-a-{0}s.png" -f $m)
  Note ("t+{0,3}s state={1} vhdx={2:N2} GB shot={3}" -f $m, (Get-VM -Name $vmName).State, ((Get-Item $vhd).Length/1GB), $ok)
}
Note '--- end ---'
