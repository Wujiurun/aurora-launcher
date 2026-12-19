# Aurora launcher LAN beacon, same wire format as src/main/launcher/lan.js encodeBeacon().
# ASCII only: Windows PowerShell 5.1 reads non-BOM UTF-8 as GBK and mangles quotes.
param(
  [int]$Port = 25565,
  [string]$Name = 'Aurora Beacon',
  [string]$Room = 'TEST1',
  [string]$Kind = 'session',
  [int]$Seconds = 0,
  [string]$Broadcast = '10.10.0.255',
  [string]$OutFile = ''
)

$ErrorActionPreference = 'Stop'
$udp = New-Object System.Net.Sockets.UdpClient
$udp.EnableBroadcast = $true

$id = [guid]::NewGuid().ToString('N').Substring(0, 8)
$payload = '[AURORA]' + (@{
    v       = 1
    id      = $id
    kind    = $Kind
    name    = $Name
    port    = $Port
    room    = $Room
    version = '1.0.0'
    ts      = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  } | ConvertTo-Json -Compress) + '[/AURORA]'
$bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
$ep = New-Object System.Net.IPEndPoint ([System.Net.IPAddress]::Parse($Broadcast)), 4445

Write-Host ("beacon id={0} target={1}:4445" -f $id, $Broadcast)
if ($OutFile) { Set-Content -LiteralPath $OutFile -Value ("id=" + $id + " target=" + $Broadcast) -Encoding ASCII }
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while ($true) {
  $null = $udp.Send($bytes, $bytes.Length, $ep)
  Write-Host ("sent " + $payload)
  if ($Seconds -gt 0 -and $sw.Elapsed.TotalSeconds -ge $Seconds) { break }
  Start-Sleep -Seconds 5
}
$udp.Close()
