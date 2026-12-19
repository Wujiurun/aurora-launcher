# Watch Aurora-A's unattended install, and detect when PowerShell Direct answers.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-watch-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName  = 'Aurora-A'
$vhd     = 'D:\vms\Aurora-A\disk0.vhdx'
$user    = 'aurora'
$pass    = 'Aurora!2026'
$secure  = ConvertTo-SecureString $pass -AsPlainText -Force
$cred    = New-Object System.Management.Automation.PSCredential($user, $secure)
$deadline = (Get-Date).AddMinutes(30)
$pdOk = $false

while ((Get-Date) -lt $deadline) {
  $vm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
  if (-not $vm) { Note 'VM 不见了，退出'; break }
  $bytes = 0
  if (Test-Path $vhd) { $bytes = (Get-Item $vhd).Length }
  Note ("state={0} vhdx={1:N2} GB cpu={2:N0}s mem={3:N0}MB" -f $vm.State, ($bytes/1GB), $vm.CPUUsage, ($vm.MemoryAssigned/1MB))

  try {
    $hostName = Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock { hostname } -ErrorAction Stop
    Note ("PowerShell Direct OK -> guest=$hostName")
    $os = Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock { (Get-CimInstance Win32_OperatingSystem).Caption } -ErrorAction Stop
    Note ("guest OS = $os")
    $pdOk = $true
    break
  } catch {
    # 安装期连不上是正常的，只在日志里留一句简短的
    $msg = $_.Exception.Message
    if ($msg.Length -gt 120) { $msg = $msg.Substring(0, 120) }
    Note ("  PD: " + $msg)
  }
  Start-Sleep -Seconds 20
}

if ($pdOk) {
  Set-Content -LiteralPath 'D:\vm-lab-check\aurora-a-ready.txt' -Value ('ready ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8
  Note 'READY 标记已写'
} else {
  Note '超时：PowerShell Direct 一直没通'
}
