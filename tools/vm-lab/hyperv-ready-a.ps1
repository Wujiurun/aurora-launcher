# Wait for Aurora-A to come up, then verify via PowerShell Direct and drop the portable launcher in.
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
$log = 'D:\vm-lab-check\hyperv-ready-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$user   = 'aurora'
$pass   = 'Aurora!2026'
$secure = ConvertTo-SecureString $pass -AsPlainText -Force
$cred   = New-Object System.Management.Automation.PSCredential($user, $secure)
$portable = 'D:\极光启动器-便携版\极光启动器-1.0.0-便携版.exe'
$deadline = (Get-Date).AddMinutes(25)
$ok = $false

while ((Get-Date) -lt $deadline) {
  $vm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
  if (-not $vm) { Note 'VM missing, exit'; break }
  Note ("state={0} cpu={1:N0}s mem={2:N0}MB" -f $vm.State, $vm.CPUUsage, ($vm.MemoryAssigned / 1MB))
  try {
    $h = Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock { hostname } -ErrorAction Stop
    Note ("PowerShell Direct OK -> guest=" + $h)
    $ok = $true
    break
  } catch {
    $msg = $_.Exception.Message
    if ($msg.Length -gt 140) { $msg = $msg.Substring(0, 140) }
    Note ("  PD: " + $msg)
  }
  Start-Sleep -Seconds 20
}

if (-not $ok) { Note 'TIMEOUT: PowerShell Direct never answered'; exit 1 }

# guest info
$info = Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  $os = (Get-CimInstance Win32_OperatingSystem).Caption
  $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
         Where-Object { $_.InterfaceAlias -notlike 'Loopback*' } | Select-Object -First 1).IPAddress
  $ready = Test-Path 'C:\aurora-ready.txt'
  "$os | ip=$ip | ready=$ready | user=$env:USERNAME"
} -ErrorAction SilentlyContinue
Note ("guest info: " + $info)

# wait for first-logon marker (up to 10 min)
$t0 = Get-Date
while (((Get-Date) - $t0).TotalMinutes -lt 10) {
  $r = Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock { Test-Path 'C:\aurora-ready.txt' } -ErrorAction SilentlyContinue
  if ($r) { Note 'aurora-ready.txt present'; break }
  Start-Sleep -Seconds 15
}
Note ('ready marker check done: ' + [bool]$r)

# copy portable launcher
try {
  $s = New-PSSession -VMName $vmName -Credential $cred -ErrorAction Stop
  New-Item -Path 'C:\Users\aurora\Desktop' -ItemType Directory -Force -ErrorAction SilentlyContinue | Out-Null
  Copy-Item -LiteralPath $portable -Destination 'C:\Users\aurora\Desktop\Aurora.exe' -ToSession $s -ErrorAction Stop
  $sz = Invoke-Command -Session $s -ScriptBlock { (Get-Item 'C:\Users\aurora\Desktop\Aurora.exe').Length }
  Note ("portable copied, size=" + $sz)
  Remove-PSSession $s
} catch { Note ('copy failed: ' + $_.Exception.Message) }

# screenshot via Msvm thumbnail
$ns = 'root\virtualization\v2'
$vmObj = Get-CimInstance -Namespace $ns -ClassName Msvm_ComputerSystem -Filter "ElementName='$vmName'"
$svc = Get-CimInstance -Namespace $ns -ClassName Msvm_VirtualSystemManagementService
$w = 1024; $h = 768
try {
  $res = Invoke-CimMethod -InputObject $svc -MethodName GetVirtualSystemThumbnailImage -Arguments @{ TargetSystem = [CimInstance]$vmObj; WidthPixels = [UInt16]$w; HeightPixels = [UInt16]$h }
  if ($res.ImageData) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
    $bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    [System.Runtime.InteropServices.Marshal]::Copy($res.ImageData, 0, $bd.Scan0, $res.ImageData.Length)
    $bmp.UnlockBits($bd)
    $bmp.Save('D:\vm-lab-check\aurora-a-ready.png', [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Note 'screenshot saved aurora-a-ready.png'
  } else { Note 'thumbnail: no image data' }
} catch { Note ('thumbnail failed: ' + $_.Exception.Message) }

Set-Content -LiteralPath 'D:\vm-lab-check\aurora-a-ready.txt' -Value ('ready ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8
Note 'READY'
