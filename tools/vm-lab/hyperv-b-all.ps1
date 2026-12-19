# Aurora-B: fresh DISM install + A<->B two-box LAN discovery test.
# ASCII only on purpose: PowerShell 5.1 reads BOM-less files as GBK, so any
# non-ASCII comment would corrupt the script. All human text goes into the log.
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\vm-lab-check' | Out-Null
$log = 'D:\vm-lab-check\hyperv-b-all.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Note 'ERROR: not elevated, abort'
  return
}
Note ('admin=True user=' + $me.Name)

$iso      = 'E:\vms\iso\en-us_windows_11_consumer_editions_version_24h2_x64_dvd_1d5fcad3.iso'
$ansSrc   = 'D:\vms\unattend\oobe-applied.xml'
$ansB     = 'D:\vms\unattend\oobe-applied-b.xml'
$vmA      = 'Aurora-A'
$vmB      = 'Aurora-B'
$ipB      = '10.10.0.3'
$dirB     = 'D:\vms\Aurora-B'
$vhdB     = Join-Path $dirB 'disk0.vhdx'
$swName   = 'AuroraLAN'
$portable = 'D:\极光启动器-便携版\极光启动器-1.0.0-便携版.exe'
$beacon   = 'D:\我的世界\tools\vm-lab\aurora-beacon.ps1'
$secure   = ConvertTo-SecureString 'Aurora!2026' -AsPlainText -Force
$cred     = New-Object System.Management.Automation.PSCredential('aurora', $secure)

foreach ($p in @($iso, $ansSrc, $portable, $beacon)) {
  if (-not (Test-Path $p)) { Note ("ERROR: missing " + $p); return }
}

# ---------------- helpers ----------------
function GuestRun($vmName, [scriptblock]$Body, $ArgList = @()) {
  Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock $Body -ArgumentList $ArgList -ErrorAction Stop
}

$listenSb = {
  param($sec)
  $out = New-Object System.Collections.Generic.List[string]
  try {
    $c = New-Object System.Net.Sockets.Socket([System.Net.Sockets.AddressFamily]::InterNetwork, [System.Net.Sockets.SocketType]::Dgram, [System.Net.Sockets.ProtocolType]::Udp)
    $c.SetSocketOption([System.Net.Sockets.SocketOptionLevel]::Socket, [System.Net.Sockets.SocketOptionName]::ReuseAddress, $true)
    $c.Bind((New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 4445)))
    $c.ReceiveTimeout = 1500
    $buf = New-Object byte[] 2048
    $deadline = (Get-Date).AddSeconds($sec)
    while ((Get-Date) -lt $deadline) {
      try {
        $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
        $n = $c.ReceiveFrom($buf, [ref]$ep)
        $t = [Text.Encoding]::UTF8.GetString($buf, 0, $n)
        $line = $ep.Address.ToString() + '  ' + $t
        if (-not $out.Contains($line)) { $out.Add($line) }
      } catch { }
    }
    $c.Close()
  } catch { $out.Add('BIND-FAIL ' + $_.Exception.Message) }
  return ,$out.ToArray()
}

# ---------------- 1. B variant unattend ----------------
Note '--- 1) unattend for B (ComputerName=AURORA-B) ---'
$xml = [IO.File]::ReadAllText($ansSrc)
$xml = $xml.Replace('<ComputerName>AURORA-A</ComputerName>', '<ComputerName>AURORA-B</ComputerName>')
[IO.File]::WriteAllText($ansB, $xml, (New-Object Text.UTF8Encoding($false)))
Note ('  wrote ' + $ansB + ' size=' + (Get-Item $ansB).Length)

# ---------------- 2. mount ISO (reuse if already attached) ----------------
Note '--- 2) mount ISO ---'
$dim = Get-DiskImage -ImagePath $iso -ErrorAction SilentlyContinue
if (-not $dim -or -not $dim.Attached) {
  try { Mount-DiskImage -ImagePath $iso -ErrorAction Stop | Out-Null; Start-Sleep -Seconds 3 }
  catch { Note ('  ISO mount failed: ' + $_.Exception.Message); return }
  $dim = Get-DiskImage -ImagePath $iso
} else { Note '  ISO already attached, reusing' }
$vol = Get-Volume -DiskImage $dim -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Select-Object -First 1
if (-not $vol) { Note '  no drive letter for ISO'; return }
$wim = "$($vol.DriveLetter):\sources\install.wim"
if (-not (Test-Path $wim)) { Note ("  install.wim missing: " + $wim); return }
Note ('  ISO drive ' + $vol.DriveLetter + ':')

$wimInfo = (dism.exe /English /Get-WimInfo /WimFile:$wim | Out-String)
$idx = $null; $best = $null; $nm = $null
foreach ($line in ($wimInfo -split "`r?`n")) {
  if ($line -match '^Index\s*:\s*(\d+)') { $idx = [int]$Matches[1]; $nm = $null }
  elseif ($line -match '^Name\s*:\s*(.+)$') { $nm = $Matches[1].Trim(); if ($nm -eq 'Windows 11 Pro') { $best = $idx } }
}
if (-not $best) { Note '  no "Windows 11 Pro" index'; return }
Note ('  index ' + $best + ' = Windows 11 Pro')

# ---------------- 3. remove old B ----------------
Note '--- 3) remove old Aurora-B if any ---'
$old = Get-VM -Name $vmB -ErrorAction SilentlyContinue
if ($old) {
  Note ('  old state=' + $old.State)
  if ($old.State -ne 'Off') { Stop-VM -Name $vmB -TurnOff -Force -ErrorAction SilentlyContinue }
  Remove-VM -Name $vmB -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}
New-Item -ItemType Directory -Force -Path $dirB | Out-Null
if (Test-Path $vhdB) { Remove-Item $vhdB -Force -ErrorAction SilentlyContinue }

# ---------------- 4. VHDX + partitions ----------------
Note '--- 4) create VHDX + partitions ---'
New-VHD -Path $vhdB -SizeBytes 64GB -Dynamic | Out-Null
$disk = Mount-VHD -Path $vhdB -Passthru
Start-Sleep -Seconds 2
$dn = $disk.Number
Note ('  VHDX mounted, disk number ' + $dn)
Initialize-Disk -Number $dn -PartitionStyle GPT -ErrorAction Stop | Out-Null
$efi = New-Partition -DiskNumber $dn -Size 260MB -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}' -ErrorAction Stop
$efi | Format-Volume -FileSystem FAT32 -NewFileSystemLabel 'System' -Confirm:$false | Out-Null
$efi | Add-PartitionAccessPath -AssignDriveLetter -ErrorAction Stop | Out-Null
Start-Sleep -Seconds 1
$sL = (Get-Partition -DiskNumber $dn -PartitionNumber $efi.PartitionNumber).DriveLetter
Note ('  EFI = ' + $sL + ':')
New-Partition -DiskNumber $dn -Size 16MB -GptType '{e3c9e316-0b5c-4db8-817d-f92df00215ae}' -ErrorAction Stop | Out-Null
$win = New-Partition -DiskNumber $dn -UseMaximumSize -ErrorAction Stop
$win | Format-Volume -FileSystem NTFS -NewFileSystemLabel 'Windows' -Confirm:$false | Out-Null
$win | Add-PartitionAccessPath -AssignDriveLetter -ErrorAction Stop | Out-Null
Start-Sleep -Seconds 1
$wL = (Get-Partition -DiskNumber $dn -PartitionNumber $win.PartitionNumber).DriveLetter
Note ('  Windows = ' + $wL + ':')

# ---------------- 5. DISM apply ----------------
Note '--- 5) DISM /Apply-Image (3-5 min) ---'
$t0 = Get-Date
& dism.exe /English /Apply-Image /ImageFile:"$wim" /Index:$best /ApplyDir:"${wL}:\" /LogPath:'D:\vm-lab-check\dism-apply-b.txt'
$rc = $LASTEXITCODE
Note ('  dism rc=' + $rc + ' elapsed=' + [math]::Round(((Get-Date) - $t0).TotalSeconds) + 's')
if ($rc -ne 0) { Note '  DISM failed, abort'; Dismount-VHD -Path $vhdB -ErrorAction SilentlyContinue; return }

Note '--- 6) bcdboot + unattend ---'
& bcdboot.exe "${wL}:\Windows" /s "${sL}:" /f UEFI /l en-US | Out-Null
Note ('  bcdboot rc=' + $LASTEXITCODE)
New-Item -ItemType Directory -Force -Path "${wL}:\Windows\Panther" | Out-Null
Copy-Item -LiteralPath $ansB -Destination "${wL}:\Windows\Panther\unattend.xml" -Force
Dismount-VHD -Path $vhdB -ErrorAction SilentlyContinue
Note '  VHDX dismounted'

# ---------------- 7. VM + start ----------------
Note '--- 7) create VM + start ---'
New-VM -Name $vmB -MemoryStartupBytes 4GB -Generation 2 -VHDPath $vhdB -SwitchName $swName | Out-Null
Set-VMProcessor -VMName $vmB -Count 2
Set-VMMemory -VMName $vmB -StartupBytes 4GB -DynamicMemoryEnabled $false
Set-VM -Name $vmB -AutomaticCheckpointsEnabled $false
Set-VMFirmware -VMName $vmB -EnableSecureBoot Off -ErrorAction SilentlyContinue | Out-Null
Start-VM -Name $vmB -ErrorAction Stop
Note ('  state=' + (Get-VM -Name $vmB).State)

# ---------------- 8. wait PowerShell Direct ----------------
Note '--- 8) wait for PowerShell Direct ---'
$deadline = (Get-Date).AddMinutes(15)
$pd = $false
while ((Get-Date) -lt $deadline) {
  try {
    $h = GuestRun $vmB { hostname }
    Note ('  PD OK guest=' + $h); $pd = $true; break
  } catch { Note ('  PD: ' + $_.Exception.Message) }
  Start-Sleep -Seconds 20
}
if (-not $pd) { Note 'ABORT: no PowerShell Direct'; return }

Note '--- 9) wait for desktop ---'
$deadline = (Get-Date).AddMinutes(8)
$desk = $false
while ((Get-Date) -lt $deadline) {
  try {
    if ((GuestRun $vmB { (Get-Process explorer -ErrorAction SilentlyContinue | Measure-Object).Count }) -ge 1) {
      Note '  explorer running'; $desk = $true; break
    }
    Note '  waiting: no explorer'
  } catch { Note ('  ' + $_.Exception.Message) }
  Start-Sleep -Seconds 10
}
if (-not $desk) { Note 'ABORT: no desktop'; return }

# ---------------- 10. static IP + firewall ----------------
Note ('--- 10) static IP ' + $ipB + ' + firewall ---')
try {
  $r = GuestRun $vmB {
    param($ip, $gw)
    $nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
    if (-not $nic) { return 'no up adapter' }
    Remove-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
    Remove-NetRoute -InterfaceIndex $nic.ifIndex -AddressFamily IPv4 -Confirm:$false -ErrorAction SilentlyContinue
    New-NetIPAddress -InterfaceIndex $nic.ifIndex -IPAddress $ip -PrefixLength 24 -DefaultGateway $gw -ErrorAction Stop | Out-Null
    Set-DnsClientServerAddress -InterfaceIndex $nic.ifIndex -ServerAddresses '223.5.5.5' -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName 'Aurora discovery 4445' -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'Aurora discovery 4445' -Direction Inbound -Protocol UDP -LocalPort 4445 -Action Allow -Profile Any -ErrorAction Stop | Out-Null
    Remove-NetFirewallRule -DisplayName 'Aurora tcp 25565' -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName 'Aurora tcp 25565' -Direction Inbound -Protocol TCP -LocalPort 25565 -Action Allow -Profile Any -ErrorAction Stop | Out-Null
    $nic.Name + ' -> ' + ((Get-NetIPAddress -InterfaceIndex $nic.ifIndex -AddressFamily IPv4).IPAddress -join ',')
  } -ArgList @($ipB, '10.10.0.1')
  Note ('  guest NIC: ' + $r)
} catch { Note ('  net/firewall failed: ' + $_.Exception.Message) }

# ---------------- 11. copy launcher + beacon ----------------
Note '--- 11) copy portable + beacon ---'
try {
  GuestRun $vmB { New-Item -ItemType Directory -Force -Path 'C:\aurora' | Out-Null } -ArgList @() | Out-Null
  $s = New-PSSession -VMName $vmB -Credential $cred -ErrorAction Stop
  try {
    Copy-Item -LiteralPath $portable -Destination 'C:\aurora\Aurora.exe' -ToSession $s -ErrorAction Stop
    Copy-Item -LiteralPath $beacon   -Destination 'C:\aurora\beacon.ps1' -ToSession $s -ErrorAction Stop
  } catch { Note ('  copy error: ' + $_.Exception.Message) }
  $sz = Invoke-Command -Session $s -ScriptBlock {
    $a = 0; if (Test-Path 'C:\aurora\Aurora.exe') { $a = (Get-Item 'C:\aurora\Aurora.exe').Length }
    $b = 0; if (Test-Path 'C:\aurora\beacon.ps1') { $b = (Get-Item 'C:\aurora\beacon.ps1').Length }
    "Aurora.exe=$a beacon.ps1=$b"
  }
  Remove-PSSession $s
  Note ('  guest sizes: ' + $sz + '  host exe=' + (Get-Item $portable).Length)
} catch { Note ('  copy failed: ' + $_.Exception.Message) }

# ---------------- 12. beacons on host / A / B ----------------
Note '--- 12) start beacons (host / A / B) ---'
$ps = 'C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe'
$hb = Start-Process -FilePath $ps -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$beacon,'-Broadcast','10.10.0.255','-Name','HOST beacon','-Port','25565','-Room','AB','-Seconds','420') -WindowStyle Hidden -PassThru
Note ('  host beacon pid=' + $hb.Id)

$vmAstate = (Get-VM -Name $vmA -ErrorAction SilentlyContinue).State
Note ('  A state=' + $vmAstate)
if ($vmAstate -eq 'Running') {
  try {
    $ab = GuestRun $vmA {
      $p = Start-Process powershell -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','C:\aurora\beacon.ps1','-Broadcast','10.10.0.255','-Name','VM-A beacon','-Port','25566','-Room','AB','-Seconds','420') -WindowStyle Hidden -PassThru
      $p.Id
    }
    Note ('  A beacon pid=' + $ab)
  } catch { Note ('  A beacon failed: ' + $_.Exception.Message) }
}
try {
  $bb = GuestRun $vmB {
    $p = Start-Process powershell -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','C:\aurora\beacon.ps1','-Broadcast','10.10.0.255','-Name','VM-B beacon','-Port','25567','-Room','AB','-Seconds','420') -WindowStyle Hidden -PassThru
    $p.Id
  }
  Note ('  B beacon pid=' + $bb)
} catch { Note ('  B beacon failed: ' + $_.Exception.Message) }
Start-Sleep -Seconds 12

# ---------------- 13. who hears whom ----------------
Note '--- 13) 4445 listener on host / A / B (15 s each) ---'
$hostHeard = & $listenSb 15
Note ('  HOST heard ' + $hostHeard.Count + ' packet(s):')
foreach ($l in $hostHeard) { Note ('    ' + $l) }
if ($vmAstate -eq 'Running') {
  try {
    $aHeard = GuestRun $vmA { param($sb, $sec) & ([scriptblock]::Create($sb)) $sec } -ArgList @($listenSb.ToString(), 15)
    Note ('  A heard ' + @($aHeard).Count + ' packet(s):')
    foreach ($l in @($aHeard)) { Note ('    ' + $l) }
  } catch { Note ('  A listen failed: ' + $_.Exception.Message) }
}
try {
  $bHeard = GuestRun $vmB { param($sb, $sec) & ([scriptblock]::Create($sb)) $sec } -ArgList @($listenSb.ToString(), 15)
  Note ('  B heard ' + @($bHeard).Count + ' packet(s):')
  foreach ($l in @($bHeard)) { Note ('    ' + $l) }
} catch { Note ('  B listen failed: ' + $_.Exception.Message) }

# ---------------- 14. launcher screenshots ----------------
Note '--- 14) launcher multiplayer screenshots ---'
if ($vmAstate -eq 'Running') {
  try {
    $n = GuestRun $vmA {
      param($ms)
      Get-Process Aurora -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      $p = 'C:\aurora\mp.png'
      if (Test-Path $p) { Remove-Item $p -Force }
      Start-Process 'C:\aurora\Aurora.exe' -ArgumentList @('--route=multiplayer','--screenshot=C:\aurora\mp.png',"--wait-ms=$ms")
      $t = Get-Date
      while (((Get-Date) - $t).TotalSeconds -lt 120) { if (Test-Path $p) { break }; Start-Sleep -Seconds 1 }
      if (Test-Path $p) { (Get-Item $p).Length } else { 0 }
    } -ArgList @('16000')
    Note ('  A screenshot bytes=' + $n)
    $s = New-PSSession -VMName $vmA -Credential $cred -ErrorAction Stop
    Copy-Item -Path 'C:\aurora\mp.png' -Destination 'D:\vm-lab-check\vm-a-sees.png' -FromSession $s -ErrorAction SilentlyContinue
    Remove-PSSession $s
    Note ('  A png copied=' + (Test-Path 'D:\vm-lab-check\vm-a-sees.png'))
  } catch { Note ('  A screenshot failed: ' + $_.Exception.Message) }
}
try {
  $n = GuestRun $vmB {
    param($ms)
    Get-Process Aurora -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    $p = 'C:\aurora\mp.png'
    if (Test-Path $p) { Remove-Item $p -Force }
    Start-Process 'C:\aurora\Aurora.exe' -ArgumentList @('--route=multiplayer','--screenshot=C:\aurora\mp.png',"--wait-ms=$ms")
    $t = Get-Date
    while (((Get-Date) - $t).TotalSeconds -lt 120) { if (Test-Path $p) { break }; Start-Sleep -Seconds 1 }
    if (Test-Path $p) { (Get-Item $p).Length } else { 0 }
  } -ArgList @('16000')
  Note ('  B screenshot bytes=' + $n)
  $s = New-PSSession -VMName $vmB -Credential $cred -ErrorAction Stop
  Copy-Item -Path 'C:\aurora\mp.png' -Destination 'D:\vm-lab-check\vm-b-sees.png' -FromSession $s -ErrorAction SilentlyContinue
  Remove-PSSession $s
  Note ('  B png copied=' + (Test-Path 'D:\vm-lab-check\vm-b-sees.png'))
} catch { Note ('  B screenshot failed: ' + $_.Exception.Message) }

# ---------------- 15. TCP direct path ----------------
Note ('--- 15) host -> B TCP 25565 (' + $ipB + ') ---')
try {
  $lpid = GuestRun $vmB {
    $f = 'C:\aurora\tcp-listen.ps1'
    Set-Content -LiteralPath $f -Value '$l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any,25565); $l.Start(); Start-Sleep -Seconds 45; try { $c = $l.AcceptTcpClient(); $c.Close() } catch {}; $l.Stop()' -Encoding ASCII
    (Start-Process powershell -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$f) -WindowStyle Hidden -PassThru).Id
  }
  Note ('  B listener pid=' + $lpid)
  Start-Sleep -Seconds 5
  $ok = $false
  for ($i = 0; $i -lt 6 -and -not $ok; $i++) {
    try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect($ipB, 25565); $ok = $true; $c.Close() } catch { Start-Sleep -Seconds 1 }
  }
  Note ('  host -> B TCP 25565: ' + $ok)
} catch { Note ('  TCP test failed: ' + $_.Exception.Message) }

Note 'DONE'
