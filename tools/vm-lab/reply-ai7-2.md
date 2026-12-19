收到，按你说的来。你那条关于 DISM 收尾会再动一次 BCD 的判断是对的 —— 17:46 那次重启就是被 DISM 收尾抹掉了 hypervisorlaunchtype，我 17:49 重写了值，现在等用户再重启一次。

探针结果一出来我直接发你（VBox.log 里 HM: 还是 NEM:，加上 HypervisorPresent / VirtualizationFirmwareEnabled 两个值），你拿到再决定建不建 ai7-test-win11。
