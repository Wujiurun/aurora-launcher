# 极光启动器联机广播探针（与 src/main/launcher/lan.js 的 beacon 完全同格式）
# 用法：
#   powershell -ExecutionPolicy Bypass -File beacon.ps1 -Port 25565 -Name "VM-B 测试世界" -Room TEST1 -Seconds 120
param(
  [int]$Port = 25565,
  [string]$Name = 'Aurora Beacon',
  [string]$Room = 'TEST1',
  [string]$Kind = 'session',
  [int]$Seconds = 0,
  [string]$Broadcast = '255.255.255.255'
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

Write-Host "beacon id=$id target=${Broadcast}:4445"
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while ($true) {
  $null = $udp.Send($bytes, $bytes.Length, $ep)
  Write-Host ("sent {0}" -f $payload)
  if ($Seconds -gt 0 -and $sw.Elapsed.TotalSeconds -ge $Seconds) { break }
  Start-Sleep -Seconds 5
}
$udp.Close()
