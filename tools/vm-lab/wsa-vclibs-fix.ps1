# Why does WsaSettings.exe complain about VCRUNTIME140_APP.dll / MSVCP140_APP.dll?
# The UWP variant of the VC++ runtime lives in the Microsoft.VCLibs.140.00.UWPDesktop
# framework package; list what is actually in it, and repair from the bundle that
# shipped with the WSA sideload folder if the DLLs are missing.
$ErrorActionPreference = 'Continue'
$log = 'D:\vm-lab-check\wsa-vclibs.txt'
function Note($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value ('[start] ' + (Get-Date -Format 'HH:mm:ss')) -Encoding UTF8

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
Note ('admin=' + (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))

foreach ($name in 'Microsoft.VCLibs.140.00.UWPDesktop','Microsoft.VCLibs.140.00','Microsoft.UI.Xaml.2.8') {
  $p = Get-AppxPackage -Name $name -ErrorAction SilentlyContinue
  foreach ($one in $p) {
    $loc = $one.InstallLocation
    Note ("--- {0} {1} {2} -> {3}" -f $one.Name, $one.Version, $one.Architecture, $loc)
    if (Test-Path $loc) {
      $dlls = Get-ChildItem $loc -Filter '*APP.dll' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
      if ($dlls) { Note ('    *_APP.dll: ' + ($dlls -join ', ')) } else { Note '    没有 *_APP.dll' }
    } else { Note '    目录不可访问' }
  }
}

# 尝试用 WSA 目录里自带的包修复
$src = 'E:\phi\downloads\wsa\WSA_2407.40000.4.0_x64\Microsoft.VCLibs.140.00.UWPDesktop_x64.appx'
if (Test-Path $src) {
  Note ('--- Add-AppxPackage ' + $src)
  $out = & powershell.exe -NoProfile -Command "Add-AppxPackage -Path '$src' -ForceUpdateFromAnyVersion -ErrorAction Continue; 'exit=' + `$LASTEXITCODE" 2>&1
  ($out | ForEach-Object { Note ('    ' + "$_".Trim()) })
} else { Note '  自带 VCLibs 包不存在' }

Note '--- 修复后状态 ---'
foreach ($one in (Get-AppxPackage -Name 'Microsoft.VCLibs.140.00.UWPDesktop')) {
  Note ("  {0} {1} {2} Status={3}" -f $one.Name, $one.Version, $one.Architecture, $one.Status)
}
Note '--- end ---'
