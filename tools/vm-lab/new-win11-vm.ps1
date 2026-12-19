# 新建一台 Windows 11 测试虚拟机（VirtualBox）
# 用法（管理员或普通权限均可，只要 VirtualBox 能写 E:\vms）：
#   powershell -ExecutionPolicy Bypass -File new-win11-vm.ps1 -Name Aurora-A -MemoryMB 4096 -Cpus 2
param(
  [string]$Name = 'Aurora-A',
  [int]$MemoryMB = 4096,
  [int]$Cpus = 2,
  [int]$DiskGB = 64,
  [string]$Iso = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso',
  [string]$BaseDir = 'E:\vms',
  [string]$NatNetwork = 'AuroraLAN',
  [switch]$Unattended
)

$ErrorActionPreference = 'Stop'
$VBM = 'C:\Program Files\Oracle\VirtualBox\VBoxManage.exe'
if (-not (Test-Path -LiteralPath $Iso)) { throw "ISO 不存在：$Iso" }

$vmDir = Join-Path $BaseDir $Name
$vdi = Join-Path $vmDir "$Name.vdi"

& $VBM createvm --name $Name --ostype Windows11_64 --register --basefolder $BaseDir
& $VBM modifyvm $Name --memory $MemoryMB --cpus $Cpus --vram 128 --graphicscontroller vmsvga `
  --firmware efi --tpm-type 2.0 --ioapic on --nestedpaging on `
  --nic1 natnetwork --nat-network1 $NatNetwork --audio-enabled off `
  --clipboard-mode bidirectional --draganddrop disabled
& $VBM createmedium disk --filename $vdi --size ([int]$DiskGB * 1024) --variant Standard
& $VBM storagectl $Name --name SATA --add sata --controller IntelAhci --portcount 2 --bootable on
& $VBM storageattach $Name --storagectl SATA --port 0 --device 0 --type hdd --medium $vdi
& $VBM storageattach $Name --storagectl SATA --port 1 --device 0 --type dvddrive --medium $Iso

if ($Unattended) {
  & $VBM unattended install $Name --iso="$Iso" --user=aurora --password='Aurora123!' `
    --full-user-name="$Name" --locale=en_US --country=US --time-zone=UTC `
    --install-additions --start-vm=headless
} else {
  & $VBM startvm $Name --type headless
}

Write-Host "VM $Name 已创建：$vmDir"
& $VBM showvminfo $Name --machinereadable | Select-String '^VMState=|^memory=|^cpus=|^nic1=|^nat-network1='
