# 虚拟机实验台状态一览（不改变任何状态）
$VBM = 'C:\Program Files\Oracle\VirtualBox\VBoxManage.exe'
Write-Host "=== 宿主 ==="
"HypervisorPresent: {0}" -f (Get-CimInstance Win32_ComputerSystem).HypervisorPresent
$hv = bcdedit /enum "{current}" | Select-String 'hypervisorlaunchtype'
"$hv"
"LastBoot: {0}" -f (Get-CimInstance Win32_OperatingSystem).LastBootUpTime

Write-Host "`n=== 虚拟机 ==="
& $VBM list vms | ForEach-Object {
  if ($_ -match '^"(.+)" \{(.+)\}$') {
    $name = $Matches[1]
    $state = (& $VBM showvminfo $name --machinereadable 2>$null | Select-String '^VMState=') -replace 'VMState=', ''
    $state = $state -replace '"', ''
    $vdi = Get-ChildItem "E:\vms\$name\*.vdi" -ErrorAction SilentlyContinue
    $size = if ($vdi) { '{0:N2} GB' -f ($vdi.Length / 1GB) } else { '-' }
    "{0,-12} {1,-10} {2}" -f $name, $state, $size
  }
}

Write-Host "`n=== 最近的 VBox.log 执行引擎 ==="
Get-ChildItem E:\vms\*\Logs\VBox.log -ErrorAction SilentlyContinue | ForEach-Object {
  $engine = if (Select-String -LiteralPath $_.FullName -Pattern 'HM: (VT-x|AMD-V)' -Quiet) { 'HM(VT-x)' }
            elseif (Select-String -LiteralPath $_.FullName -Pattern 'NEM:' -Quiet) { 'NEM(WHPX)' }
            else { '?' }
  "{0,-40} {1}" -f $_.Directory.Parent.Name, $engine
}

Write-Host "`n=== E:\vms 占用 ==="
$sum = (Get-ChildItem E:\vms -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
"{0:N1} GB" -f ($sum / 1GB)
