# Aurora-A online discovery test (live peer <-> launcher UI).
# ASCII output, path strings may be Chinese -> file is saved with a UTF-8 BOM by the caller.
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
$log = 'D:\vm-lab-check\hyperv-online-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$user   = 'aurora'
$pass   = 'Aurora!2026'
$secure = ConvertTo-SecureString $pass -AsPlainText -Force
$cred   = New-Object System.Management.Automation.PSCredential($user, $secure)
$portable = 'D:\极光启动器-便携版\极光启动器-1.0.0-便携版.exe'
$beacon   = 'D:\我的世界\tools\vm-lab\aurora-beacon.ps1'

function Guest([scriptblock]$sb) { Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock $sb -ErrorAction Stop }

# ---------- 1. wait for desktop ----------
Note '--- 1) wait for desktop ---'
$deadline = (Get-Date).AddMinutes(15)
$desktop = $false
while ((Get-Date) -lt $deadline) {
  try {
    $ex = Guest { (Get-Process explorer -ErrorAction SilentlyContinue | Measure-Object).Count }
    if ($ex -ge 1) { $desktop = $true; Note '  explorer running, desktop ready'; break }
    Note '  waiting: no explorer yet'
  } catch { Note ('  PD: ' + $_.Exception.Message) }
  Start-Sleep -Seconds 15
}
if (-not $desktop) { Note 'TIMEOUT waiting for desktop'; exit 1 }

# ---------- 2. static IP ----------
Note '--- 2) static IP 10.10.0.2 ---'
try {
  $ipInfo = Guest {
    $nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
    if (-not $nic) { return 'no up adapter' }
    Remove-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
    Remove-NetRoute -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
    New-NetIPAddress -InterfaceIndex $nic.ifIndex -IPAddress '10.10.0.2' -PrefixLength 24 -DefaultGateway '10.10.0.1' -ErrorAction Stop | Out-Null
    Set-DnsClientServerAddress -InterfaceIndex $nic.ifIndex -ServerAddresses '10.10.0.1' -ErrorAction SilentlyContinue
    $nic.Name + ' -> ' + ((Get-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4).IPAddress -join ',')
  }
  Note ('  guest NIC: ' + $ipInfo)
} catch { Note ('  static IP failed: ' + $_.Exception.Message) }

# ---------- 3. firewall ----------
Note '--- 3) guest firewall UDP 4445 / TCP 25565 ---'
try {
  $fw = Guest {
    Remove-NetFirewallRule -DisplayName 'Aurora discovery 4445' -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'Aurora discovery 4445' -Direction Inbound -Protocol UDP -LocalPort 4445 -Action Allow -Profile Any -ErrorAction Stop | Out-Null
    Remove-NetFirewallRule -DisplayName 'Aurora tcp 25565' -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'Aurora tcp 25565' -Direction Inbound -Protocol TCP -LocalPort 25565 -Action Allow -Profile Any -ErrorAction Stop | Out-Null
    'rules ok'
  }
  Note ('  ' + $fw)
} catch { Note ('  firewall failed: ' + $_.Exception.Message) }

# ---------- 4. copy launcher + beacon ----------
Note '--- 4) copy portable + beacon ---'
Guest { New-Item -ItemType Directory -Force -Path 'C:\aurora' -ErrorAction SilentlyContinue | Out-Null } | Out-Null
$s = New-PSSession -VMName $vmName -Credential $cred -ErrorAction Stop
try {
  Copy-Item -LiteralPath $portable -Destination 'C:\aurora\Aurora.exe' -ToSession $s -ErrorAction Stop
  Copy-Item -LiteralPath $beacon   -Destination 'C:\aurora\beacon.ps1' -ToSession $s -ErrorAction Stop
} catch { Note ('  copy error: ' + $_.Exception.Message) }
$sizes = Invoke-Command -Session $s -ScriptBlock {
  $a = 0; $b = 0
  if (Test-Path 'C:\aurora\Aurora.exe') { $a = (Get-Item 'C:\aurora\Aurora.exe').Length }
  if (Test-Path 'C:\aurora\beacon.ps1') { $b = (Get-Item 'C:\aurora\beacon.ps1').Length }
  {"Aurora.exe=$a beacon.ps1=$b"}
}
Note ('  guest sizes: ' + $sizes)
Remove-PSSession $s
Note ('  host portable size=' + (Get-Item $portable).Length)

# ---------- 5. two-way beacon + screenshots ----------
Note '--- 5) two-way beacon + screenshots ---'
$ps = 'C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe'
$hb = Start-Process -FilePath $ps -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$beacon,'-Broadcast','10.10.0.255','-Name','HOST-AURORA beacon','-Port','25565','-Seconds','200') -WindowStyle Hidden -PassThru
Note ('  host beacon pid=' + $hb.Id)
try {
  $gb = Guest {
    $p = Start-Process powershell -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','C:\aurora\beacon.ps1','-Broadcast','10.10.0.255','-Name','VM-AURORA beacon','-Port','25566','-Seconds','200') -WindowStyle Hidden -PassThru
    $p.Id
  }
  Note ('  guest beacon pid=' + $gb)
} catch { Note ('  guest beacon failed: ' + $_.Exception.Message) }
Start-Sleep -Seconds 12

$hostShot = 'D:\vm-lab-check\host-mp.png'
if (Test-Path $hostShot) { Remove-Item $hostShot -Force }
Start-Process -FilePath 'D:\极光启动器\极光启动器.exe' -ArgumentList @('--route=multiplayer', "--screenshot=$hostShot", '--wait-ms=14000')
$t0 = Get-Date
while (((Get-Date) - $t0).TotalSeconds -lt 90) { if (Test-Path $hostShot) { break }; Start-Sleep -Seconds 1 }
Note ('  host screenshot: ' + (Test-Path $hostShot))

try {
  $gs = Guest {
    $p = 'C:\aurora\mp.png'
    if (Test-Path $p) { Remove-Item $p -Force -ErrorAction SilentlyContinue }
    Start-Process 'C:\aurora\Aurora.exe' -ArgumentList @('--route=multiplayer','--screenshot=C:\aurora\mp.png','--wait-ms=16000')
    $t0 = Get-Date
    while (((Get-Date) - $t0).TotalSeconds -lt 110) { if (Test-Path $p) { break }; Start-Sleep -Seconds 1 }
    if (Test-Path $p) { (Get-Item $p).Length } else { 0 }
  }
  Note ('  guest screenshot bytes: ' + $gs)
  $s2 = New-PSSession -VMName $vmName -Credential $cred -ErrorAction Stop
  Copy-Item -Path 'C:\aurora\mp.png' -Destination 'D:\vm-lab-check\guest-mp.png' -FromSession $s2 -ErrorAction SilentlyContinue
  Remove-PSSession $s2
  Note ('  guest png copied: ' + (Test-Path 'D:\vm-lab-check\guest-mp.png'))
} catch { Note ('  guest screenshot failed: ' + $_.Exception.Message) }

# ---------- 6. TCP direct-connect path ----------
Note '--- 6) TCP 10.10.0.2:25565 ---'
try {
  Guest {
    $f = 'C:\aurora\tcp-listen.ps1'
    Set-Content -LiteralPath $f -Value '$l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any,25565); $l.Start(); Start-Sleep -Seconds 40; try { $c = $l.AcceptTcpClient(); $c.Close() } catch {}; $l.Stop()' -Encoding ASCII
    (Start-Process powershell -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$f) -WindowStyle Hidden -PassThru).Id
  } | ForEach-Object { Note ('  guest listener pid=' + $_) }
  Start-Sleep -Seconds 4
  $client = New-Object System.Net.Sockets.TcpClient
  $ok = $false
  for ($i = 0; $i -lt 5 -and -not $ok; $i++) {
    try { $client.Connect('10.10.0.2', 25565); $ok = $true } catch { Start-Sleep -Seconds 1 }
  }
  Note ('  host -> guest TCP 25565: ' + $ok)
  if ($ok) { $client.Close() }
} catch { Note ('  TCP test failed: ' + $_.Exception.Message) }

Note 'DONE'
