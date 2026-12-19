# 联机广播监听（与启动器 lan.js 相同端口 4445，收组播 + 广播）
# 用法：
#   powershell -ExecutionPolicy Bypass -File listen.ps1 -Seconds 120
param(
  [int]$Seconds = 120,
  [int]$Port = 4445
)

$ErrorActionPreference = 'Stop'
$udp = New-Object System.Net.Sockets.UdpClient
$udp.Client.SetSocketOption([System.Net.Sockets.SocketOptionLevel]::Socket, [System.Net.Sockets.SocketOptionName]::ReuseAddress, $true)
$udp.ExclusiveAddressUse = $false
$udp.Client.Bind((New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, $Port)))
try { $udp.JoinMulticastGroup([System.Net.IPAddress]::Parse('224.0.2.60')) } catch { Write-Host "组播加入失败：$($_.Exception.Message)" }
$udp.Client.ReceiveTimeout = 1000

Write-Host "listening udp/$Port ..."
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$count = 0
while ($sw.Elapsed.TotalSeconds -lt $Seconds) {
  $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
  try {
    $data = $udp.Receive([ref]$ep)
  } catch [System.Net.Sockets.SocketException] {
    continue
  }
  $count += 1
  $text = [System.Text.Encoding]::UTF8.GetString($data)
  Write-Host ("[{0}] {1}:{2} {3}" -f $count, $ep.Address, $ep.Port, $text)
}
Write-Host "total $count packets"
$udp.Close()
