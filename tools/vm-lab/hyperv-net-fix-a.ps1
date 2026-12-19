# Fix guest DNS/NAT and verify the guest can reach the internet; compare Aurora.exe hashes.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\hyperv-net-fix-a.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$vmName = 'Aurora-A'
$cred = New-Object System.Management.Automation.PSCredential('aurora', (ConvertTo-SecureString 'Aurora!2026' -AsPlainText -Force))
function Guest([scriptblock]$sb) { Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock $sb -ErrorAction Stop }

# 1) DNS -> public resolvers, check gateway + internet
try {
  $r = Guest {
    $nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
    Set-DnsClientServerAddress -InterfaceIndex $nic.ifIndex -ServerAddresses '223.5.5.5','119.29.29.29'
    $gw = (Get-NetIPConfiguration -InterfaceIndex $nic.ifIndex).IPv4DefaultGateway.NextHop
    $gwOk = Test-Connection -ComputerName $gw -Count 1 -Quiet -ErrorAction SilentlyContinue
    $dns = (Resolve-DnsName bmclapi2.bangbang93.com -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress
    "gw=$gw gwPing=$gwOk dns=$dns"
  }
  Note ('  guest net: ' + $r)
} catch { Note ('  net fix failed: ' + $_.Exception.Message) }

# 2) http reachability from guest
try {
  $h = Guest {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
      $req = [System.Net.WebRequest]::Create('https://bmclapi2.bangbang93.com/')
      $req.Timeout = 8000
      $resp = $req.GetResponse()
      $code = [int]$resp.StatusCode
      $resp.Close()
      "bmclapi http=$code in $([int]$sw.Elapsed.TotalMilliseconds)ms"
    } catch { "bmclapi failed: " + $_.Exception.Message }
  }
  Note ('  ' + $h)
} catch { Note ('  http test failed: ' + $_.Exception.Message) }

# 3) hash compare of the portable launcher
$hostHash = (Get-FileHash 'D:\极光启动器-便携版\极光启动器-1.0.0-便携版.exe' -Algorithm SHA256).Hash
try {
  $g = Guest { (Get-FileHash 'C:\aurora\Aurora.exe' -Algorithm SHA256).Hash }
  Note ('  host  sha256=' + $hostHash)
  Note ('  guest sha256=' + $g)
  Note ('  match=' + ($g -eq $hostHash))
} catch { Note ('  hash check failed: ' + $_.Exception.Message) }

Note 'DONE'
