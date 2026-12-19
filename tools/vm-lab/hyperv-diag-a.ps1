# Diagnose Aurora-A: state, firmware boot order, worker events, and a screen capture
# (Hyper-V has no screenshot API, so we pull the video thumbnail via Msvm WMI and
#  turn the raw BGRA buffer into a PNG).
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-diag-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$vm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
if (-not $vm) { Note 'VM 不存在'; exit 1 }
Note ("state={0} uptime={1} cpu={2:N0}s" -f $vm.State, $vm.Uptime, $vm.CPUUsage)

Note '--- firmware boot order ---'
$fw = Get-VMFirmware -VMName $vmName
$i = 0
foreach ($b in $fw.BootOrder) { $i++; Note ("  {0}. {1} {2}" -f $i, $b.BootType, $b.Device) }
Note ("SecureBoot={0} Template={1}" -f $fw.SecureBoot, $fw.SecureBootTemplate)
foreach ($d in (Get-VMDvdDrive -VMName $vmName)) { Note ("  dvd {0} -> {1}" -f $d.ControllerNumber, $d.Path) }
foreach ($h in (Get-VMHardDiskDrive -VMName $vmName)) { Note ("  disk -> {0}" -f $h.Path) }

Note '--- Hyper-V-Worker / Hyper-V-VMMS events ---'
Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Hyper-V-Worker-Admin'; StartTime=(Get-Date).AddMinutes(-20)} -MaxEvents 15 -ErrorAction SilentlyContinue |
  ForEach-Object { Note ("  {0} id={1} {2}" -f $_.TimeCreated.ToString('HH:mm:ss'), $_.Id, (($_.Message -split "`r?`n")[0])) }

# ---- screen capture through Msvm_VirtualSystemManagementService ----
Note '--- capture screen ---'
try {
  $ns = 'root\virtualization\v2'
  $vmObj = Get-CimInstance -Namespace $ns -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
  $svc = Get-CimInstance -Namespace $ns -ClassName Msvm_VirtualSystemManagementService
  $w = 1024; $h = 768
  $res = Invoke-CimMethod -InputObject $svc -MethodName GetVirtualSystemThumbnailImage -Arguments @{
    TargetSystem = [CimInstance]$vmObj
    WidthPixels  = [UInt16]$w
    HeightPixels = [UInt16]$h
  }
  Note ("  ReturnValue={0} image bytes={1}" -f $res.ReturnValue, $(if ($res.ImageData) { $res.ImageData.Length } else { 0 }))
  if ($res.ImageData) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
    $bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    [System.Runtime.InteropServices.Marshal]::Copy($res.ImageData, 0, $bd.Scan0, $res.ImageData.Length)
    $bmp.UnlockBits($bd)
    $bmp.Save('D:\vm-lab-check\vm-screen-a.png', [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Note '  已保存 D:\vm-lab-check\vm-screen-a.png'
  }
} catch {
  Note ('  截图失败: ' + $_.Exception.Message)
}
Note '--- end ---'
