param([string]$Out = 'D:\vm-lab-check\vm-now.png', [string]$VmName = 'Aurora-A')
$ErrorActionPreference = 'Continue'
$ns = 'root\virtualization\v2'
$vmObj = Get-CimInstance -Namespace $ns -ClassName Msvm_ComputerSystem -Filter "ElementName='$VmName'"
$svc = Get-CimInstance -Namespace $ns -ClassName Msvm_VirtualSystemManagementService
$w = 1024; $h = 768
$res = Invoke-CimMethod -InputObject $svc -MethodName GetVirtualSystemThumbnailImage -Arguments @{ TargetSystem = [CimInstance]$vmObj; WidthPixels = [UInt16]$w; HeightPixels = [UInt16]$h }
if ($res.ImageData) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
  $bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  [System.Runtime.InteropServices.Marshal]::Copy($res.ImageData, 0, $bd.Scan0, $res.ImageData.Length)
  $bmp.UnlockBits($bd)
  $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output "saved $Out"
} else { Write-Output 'no image data' }
