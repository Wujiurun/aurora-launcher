# 读取当前引导项完整 BCD，找 vsmlaunchtype / hypervisorloadoptions / nx 等
$log = 'D:\我的世界\tools\vm-lab\bcd-full.txt'
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Set-Content -LiteralPath $log -Value ("[admin=$admin]") -Encoding UTF8
if (-not $admin) { exit 2 }
$out = & bcdedit /enum '{current}' 2>&1
Add-Content -LiteralPath $log -Value $out -Encoding UTF8
$all = & bcdedit /enum all 2>&1 | Select-String 'hypervisorlaunchtype|vsmlaunchtype|description|identifier' | ForEach-Object { $_.Line }
Add-Content -LiteralPath $log -Value '--- all entries ---' -Encoding UTF8
Add-Content -LiteralPath $log -Value $all -Encoding UTF8
