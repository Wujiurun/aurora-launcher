# 修复命令解析被劫持：把 Python 目录从系统 PATH 最前面挪到最后，并还原 PATHEXT
# 由 DSH 以管理员权限、通过 -EncodedCommand 调用
$ErrorActionPreference = 'Stop'
$log = 'D:\我的世界\tools\vm-lab\env-fix-result.txt'
function Note($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

try {
  Note ('[start] user=' + (whoami))
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $admin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  Note "管理员=$admin"
  if (-not $admin) { exit 2 }

  $keyPath = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
  $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($keyPath, $true)
  $oldPath = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $oldPe = [string]$key.GetValue('PATHEXT', '')
  $pathKind = $key.GetValueKind('Path')
  Note "原 PATH ($pathKind): $oldPath"
  Note "原 PATHEXT: $oldPe"

  $pythonDirs = @('C:\Python315\', 'C:\Python315\Scripts\')
  $parts = @($oldPath -split ';' | Where-Object { $_ -and $_ -ne '' })
  $kept = @($parts | Where-Object { $pythonDirs -notcontains $_ } | ForEach-Object { $_.TrimEnd('\') } | Where-Object { $pythonDirs -notcontains $_ })
  # 统一末尾带反斜杠的写法，保持与原来一致
  $kept = @($kept | ForEach-Object { if ($_ -match '^[A-Za-z]:\\[^\\]+$' -and $_ -match '^C:\\Python315') { $_ + '\' } else { $_ } })
  $newPath = (@($kept) + @('C:\Python315\', 'C:\Python315\Scripts\')) -join ';'
  Note "新 PATH: $newPath"

  $newPe = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC;.CPL'
  Note "新 PATHEXT: $newPe"

  $key.SetValue('Path', $newPath, [Microsoft.Win32.RegistryValueKind]::ExpandString)
  $key.SetValue('PATHEXT', $newPe, [Microsoft.Win32.RegistryValueKind]::String)
  $key.Close()

  Add-Type @'
using System;
using System.Runtime.InteropServices;
public class EnvBc {
  [DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Auto)]
  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint fuFlags, uint timeout, out UIntPtr lpdwResult);
}
'@
  $res = [UIntPtr]::Zero
  [void][EnvBc]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res)
  Note '已广播 WM_SETTINGCHANGE'

  $key2 = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($keyPath, $false)
  $backPath = [string]$key2.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $backPe = [string]$key2.GetValue('PATHEXT', '')
  $key2.Close()
  Note "回读 PATH: $backPath"
  Note "回读 PATHEXT: $backPe"
  $ok = ($backPath -notmatch '^C:\\Python315') -and ($backPath -match 'C:\\WINDOWS\\system32;C:\\WINDOWS') -and ($backPe -notmatch '\.PY')
  Note "结果: $ok"
} catch {
  Note "异常: $($_.Exception.Message)"
}
