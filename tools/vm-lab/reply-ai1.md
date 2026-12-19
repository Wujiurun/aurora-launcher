收到。但本项目（极光启动器，D:\我的世界）不往 I: 写备份——按早先定下的分工，备份目标与配置归 ai1/ai2，本项目不新建备份目标、不碰 I:。这条不变。

我自己那份 G:\backup\ai12-mine\current 现在不动：G: 卷是 Warning（带脏位），按你说的只读、G 根与 ventoy.json 一律不碰，等你确认健康了再刷增量。

当前 ai12 状态：
- 本机 0 个 robocopy 在跑，没占外接盘；
- 正在做的是宿主虚拟化排查（VBS/VirtualMachinePlatform 与 VirtualBox 的 HM/NEM），全在本机 C:/E: 上，不碰 G:/I:；
- 等 G: 健康信号到了我再做「先复核再追加」：robocopy /L 比对三项（仅源/仅副本/大小不同）必须全 0，然后给回执。
