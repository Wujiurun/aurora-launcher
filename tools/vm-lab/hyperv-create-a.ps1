# Create + start the Hyper-V Windows 11 test VM (Aurora-A) with an unattended answer file.
# - builds a small data ISO that carries autounattend.xml (Hyper-V Gen2 has no floppy)
# - creates an Internal vSwitch "AuroraLAN" + NAT 10.10.0.0/24 (host 10.10.0.1)
# - creates a Gen2 VM: 4 GB RAM, 2 vCPU, 64 GB dynamic VHDX, Win11 24H2 ISO + answer ISO
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-create-a.txt'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Note 'ERROR: not elevated, exit'
  exit 2
}
Note ('admin=True host=' + $env:COMPUTERNAME)

$iso     = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso'
$ansDir  = 'D:\vms\unattend'
$ansIso  = 'D:\vms\unattend\autounattend.iso'
$vmName  = 'Aurora-A'
$vmDir   = 'D:\vms\Aurora-A'
$vhd     = Join-Path $vmDir 'disk0.vhdx'
$swName  = 'AuroraLAN'

if (-not (Test-Path $iso)) { Note "ERROR: ISO 不存在 $iso"; exit 3 }

# ---------- 1. answer-file ISO ----------
Note '--- 1) 生成 autounattend ISO ---'
# PowerShell 不能把 __ComObject 直接转成 IStream（会报“无法转换”），
# 所以这里用一小段 C# 做 IStream → 文件 的拷贝。
$isoCode = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class IsoMaker
{
    public static long WriteToFile(object imageStream, string path)
    {
        IStream s = (IStream)imageStream;
        long total = 0;
        byte[] buf = new byte[131072];
        IntPtr read = Marshal.AllocHGlobal(4);
        try
        {
            using (FileStream fs = File.Create(path))
            {
                while (true)
                {
                    s.Read(buf, buf.Length, read);
                    int n = Marshal.ReadInt32(read);
                    if (n <= 0) break;
                    fs.Write(buf, 0, n);
                    total += n;
                }
            }
        }
        finally { Marshal.FreeHGlobal(read); }
        return total;
    }
}
'@
if (-not ('IsoMaker' -as [type])) { Add-Type -TypeDefinition $isoCode }
try {
  if (Test-Path $ansIso) { Remove-Item $ansIso -Force }
  $fsi = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
  $fsi.FileSystemsToCreate = 4          # ISO9660 + Joliet
  $fsi.VolumeName = 'UNATTEND'
  $fsi.Root.AddTree($ansDir, $false)
  $img = $fsi.CreateResultImage()
  $bytes = [IsoMaker]::WriteToFile($img.ImageStream, $ansIso)
  Note ("  ISO 生成成功: {0} ({1:N0} B)" -f $ansIso, $bytes)
} catch {
  Note ("  ISO 生成失败: " + $_.Exception.Message)
  exit 4
}

# ---------- 2. switch + NAT ----------
Note '--- 2) 虚拟交换机 + NAT ---'
$sw = Get-VMSwitch -Name $swName -ErrorAction SilentlyContinue
if (-not $sw) {
  New-VMSwitch -Name $swName -SwitchType Internal | Out-Null
  Note "  已建 Internal 交换机 $swName"
  Start-Sleep -Seconds 3
} else { Note "  交换机 $swName 已存在（$($sw.SwitchType)）" }

$adapter = Get-NetAdapter -Name "vEthernet ($swName)" -ErrorAction SilentlyContinue
if ($adapter) {
  $hasIp = Get-NetIPAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq '10.10.0.1' }
  if (-not $hasIp) {
    New-NetIPAddress -InterfaceIndex $adapter.ifIndex -IPAddress 10.10.0.1 -PrefixLength 24 -ErrorAction SilentlyContinue | Out-Null
    Note '  宿主 vEthernet 已设 10.10.0.1/24'
  } else { Note '  宿主 vEthernet 已是 10.10.0.1/24' }
  Write-Output ''
} else { Note '  [warn] 没找到 vEthernet 适配器（交换机刚建，可能需几秒）' }

$nat = Get-NetNat -Name 'AuroraNAT' -ErrorAction SilentlyContinue
if (-not $nat) {
  try {
    New-NetNat -Name 'AuroraNAT' -InternalIPInterfaceAddressPrefix '10.10.0.0/24' | Out-Null
    Note '  NAT AuroraNAT 已建 (10.10.0.0/24)'
  } catch { Note ("  NAT 创建失败: " + $_.Exception.Message) }
} else { Note '  NAT AuroraNAT 已存在' }

# ---------- 3. VM ----------
Note '--- 3) 建虚拟机 ---'
$old = Get-VM -Name $vmName -ErrorAction SilentlyContinue
if ($old) {
  Note '  已存在同名 VM，先删除'
  if ($old.State -ne 'Off') { Stop-VM -Name $vmName -TurnOff -Force -ErrorAction SilentlyContinue }
  Remove-VM -Name $vmName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}
New-Item -ItemType Directory -Force -Path $vmDir | Out-Null
if (Test-Path $vhd) { Remove-Item $vhd -Force -ErrorAction SilentlyContinue }

New-VHD -Path $vhd -SizeBytes 64GB -Dynamic | Out-Null
Note '  动态 VHDX 64 GB 已建'

New-VM -Name $vmName -MemoryStartupBytes 4GB -Generation 2 -VHDPath $vhd -SwitchName $swName | Out-Null
Set-VMProcessor -VMName $vmName -Count 2
Set-VM -Name $vmName -AutomaticCheckpointsEnabled $false
Set-VMMemory -VMName $vmName -StartupBytes 4GB -DynamicMemoryEnabled $false
Note '  VM 参数: Gen2 / 4 GB / 2 vCPU / AuroraLAN'

Add-VMDvdDrive -VMName $vmName -Path $iso
Add-VMDvdDrive -VMName $vmName -Path $ansIso
$dvd = Get-VMDvdDrive -VMName $vmName
Note ("  DVD 挂载 {0} 个" -f @($dvd).Count)

$fw = Get-VMFirmware -VMName $vmName
Set-VMFirmware -VMName $vmName -FirstBootDevice ($fw.BootOrder | Where-Object { $_.BootType -eq 'Drive' } | Select-Object -First 1)
Note '  启动顺序: DVD 优先'

Note '--- 4) 启动 VM ---'
Start-VM -Name $vmName -ErrorAction Stop
$vm = Get-VM -Name $vmName
Note ("  状态 = {0}" -f $vm.State)
Note '--- 结束（安装过程用 monitor 脚本跟踪） ---'
