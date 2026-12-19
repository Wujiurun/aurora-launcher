# Drive the Windows Setup UI with Hyper-V keyboard injection (no mouse API on Hyper-V).
# Usage: hyperv-keys.ps1 -Keys "TAB,ENTER" -Shot D:\vm-lab-check\k1.png
param(
  [string]$Keys = 'TAB,ENTER',
  [string]$Shot = '',
  [int]$AfterMs = 1500
)
$ErrorActionPreference = 'Continue'
$vmName = 'Aurora-A'
$vk = @{ TAB = 0x09; ENTER = 0x0D; SPACE = 0x20; ESC = 0x1B; UP = 0x26; DOWN = 0x28; LEFT = 0x25; RIGHT = 0x27; N = 0x4E; Y = 0x59; SHIFTTAB = 0x09 }

$vmObj = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
$kb = Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_Keyboard -Filter ("SystemName='" + $vmObj.Name + "'")

foreach ($k in ($Keys -split ',')) {
  $k = $k.Trim().ToUpper()
  if ($k -eq '') { continue }
  $code = if ($vk.ContainsKey($k)) { $vk[$k] } else { 0 }
  if ($code -eq 0) { Write-Output "skip unknown key $k"; continue }
  Invoke-CimMethod -InputObject $kb -MethodName TypeKey -Arguments @{ key = [byte]$code } | Out-Null
  Start-Sleep -Milliseconds 350
  Write-Output "sent $k"
}
Start-Sleep -Milliseconds $AfterMs

if ($Shot -ne '') {
  $ns = 'root\virtualization\v2'
  $svc = Get-CimInstance -Namespace $ns -ClassName Msvm_VirtualSystemManagementService
  $w = 1024; $h = 768
  $res = Invoke-CimMethod -InputObject $svc -MethodName GetVirtualSystemThumbnailImage -Arguments @{ TargetSystem = [CimInstance]$vmObj; WidthPixels = [UInt16]$w; HeightPixels = [UInt16]$h }
  if ($res.ImageData) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
    $bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    [System.Runtime.InteropServices.Marshal]::Copy($res.ImageData, 0, $bd.Scan0, $res.ImageData.Length)
    $bmp.UnlockBits($bd)
    $bmp.Save($Shot, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Output "shot -> $Shot"
  } else { Write-Output 'no image' }
}
$vm = Get-VM -Name $vmName
Write-Output ("state={0} vhdx={1:N2} GB" -f $vm.State, ((Get-Item 'D:\vms\Aurora-A\disk1.vhdx').Length/1GB))
