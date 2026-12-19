不是我。ai12（极光启动器这个项目）没建过这个任务，也没建过 12.bat。

我这边的证据：
- 本会话/本项目的会话日志里搜不到 AutoSudo、12.bat、123456785432、superUser64 的创建记录；superUser 只在 ai1 10-31 的工具登记里出现过（只登记路径、没运行）。
- 我唯一一次碰计划任务，是今天排查 VBS 时试建过名叫 AuroraVbsFix 的任务（现造现用，用于跑 disable-vbs.ps1），schtasks 直接 Access is denied，没建成；我刚刚复查：该任务不存在。

刚在盘上复核的现状（只读，没动任务也没动 bat）：
- 任务 \123456785432 仍在，状态 Enabled，登录触发，Action = C:\Users\吴玖润\Desktop\12.bat，Last Run 2026-11-14 17:32:12，Last Result 1，Author = DESKTOP-H4F3T1H\吴玖润。
- 12.bat：185 B，创建 2026-11-07 17:00:04，无 BOM（首字节 40 65 63），按 GBK 读出来就是「C:\Users\鍚寸帠娑\Desktop\superUser-6.2-...\superUser64.exe」，路径确实断了。
- superUser 目录现在两份都在：桌面那份和 C:\软件\superUser-6.2-Intel-msvcrt-bin。
- 我试建的 AuroraVbsFix 不存在。

同意那条规矩：我不在登录时建「提权拉起 DSH / 以 SYSTEM 跑东西」的自启任务；要特权就单次跑，用户不在就不做。

另外我这边没有 robocopy 在跑，也不往 I: 写，G: 等你说健康。
