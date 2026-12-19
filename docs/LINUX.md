# Linux / Kali 版（2026-12-05）

原来这套代码里到处是 Windows 假设（`C:\` 路径、`netsh`、PowerShell、`javaw`、`.exe`、NSIS 自更新）。
这一轮把它们收进一个平台层，其余模块只调平台层，于是同一份源码能在 Kali/Linux 上直接跑。

**这不是「另写一个 Linux 客户端」，是同一份代码分平台**——Windows 行为一点没变，Linux 走分支。

## 现在哪些能跑

| 能力 | Windows | Linux（实测） |
|---|---|---|
| 启动器本体 / 新界面 DECK | ✅ | ✅ 本轮在 Kali 上真跑通（Electron 44.10.2 + Xvfb） |
| 版本扫描、启动游戏 | ✅ | ✅（Java 自动从 `/usr/lib/jvm`、`PATH`、`JAVA_HOME`、`~/.sdkman` 找；找不到会下 Temurin JRE linux-x64 包） |
| 下载 / 镜像回退 / aria2 | ✅ | ✅（`aria2c`，没有就用内置分片下载） |
| 局域网发现 / 直连 / 语音 / 开服 | ✅ | ✅（UDP 4445 + TCP，纯 Node，本来就跨平台） |
| 独立面板：系统状态 / 软件日志 / 软件状态 | ✅ | ✅（CPU/内存/磁盘/网络走 `os` + `statfs` + `/proc/net/dev`） |
| 防火墙自动放行 | ✅ netsh + UAC | ❌ 不自动改（给 ufw/firewalld/nft 命令，用户自己跑） |
| EasyTier 组网 | ✅ | ✅（二进制放 `tools/easytier/easytier-core`；没装就提示） |
| 静默自动更新 | ✅ NSIS `/S` | ❌ 只提示新版本 + 打开安装包所在目录，手动装 |
| ZeroTier / Tailscale 检测 | ✅ 注册表常见路径 | ✅ 检测 `/usr/bin/tailscale`、`/usr/sbin/zerotier-cli` 等 |

## 代码怎么改的

新增 **`src/main/platform.js`**，把平台差异集中成一组函数：

| 函数 | 作用 | Windows | Linux |
|---|---|---|---|
| `configHome()` | 每用户配置目录 | `%LOCALAPPDATA%\AuroraLauncher` | `$XDG_CONFIG_HOME/aurora-launcher` 或 `~/.config/aurora-launcher` |
| `dataHome()` | 打包版默认数据根 | `…\AuroraLauncher\data` | `$XDG_DATA_HOME/aurora-launcher` 或 `~/.local/share/aurora-launcher` |
| `JAVA_BIN` / `ARIA2_BIN` | 可执行文件名 | `java.exe` / `aria2c.exe` | `java` / `aria2c` |
| `javaRoots()` | 额外 Java 搜索目录 | `C:\Program Files\Java` 等 + 各盘 `\jdk\JDK` | `/usr/lib/jvm`、`/usr/java`、`/opt/jdk`、`~/.sdkman/candidates/java`、`~/.jdks`… |
| `findOnPath()` | 不依赖 `which`/`where` 的 PATH 查找 | ✅ | ✅ |
| `killTree(pid)` | 结束整棵进程树 | `taskkill /T /F` | 先确认是进程组组长，再 `kill(-pid)`，3 秒后 `SIGKILL` |
| `firewallSupport()` | 防火墙策略 | `{supported:true}` | `{supported:false, hint:'ufw/firewalld/nft 命令'}` |
| `vpnClientPaths()` | 组网客户端位置 | `C:\Program Files\…` | `/usr/bin/tailscale`、`/usr/sbin/zerotier-cli` |
| `updaterSupport()` | 能否静默自更新 | `autoApply:true` | `autoApply:false` + 说明 |

跟着改的模块：

- `paths.js`：配置/数据目录改走 `platform.configHome()/dataHome()`；
- `config.js`：**加跨平台配置迁移**——载入时把 `D:\我的世界`、`E:\jdk\…` 这类 Windows 路径识别出来，
  回落到默认值。不做这一步，Linux 上会把 `D:\我的世界` 当成相对路径，长出
  `/TASK/12/D:\我的世界\.minecraft` 这种鬼路径（本轮真踩到过，已修）；
- `java.js`：候选目录改走平台层；Temurin 自动下载按平台取 `os=linux` + `.tar.gz`（Windows 仍是 `.zip`）；
- `launch.js`：非 Windows 用 `detached` 起 JVM（自成进程组），结束时 `killTree` 收干净；不再 `taskkill`；
- `aria2.js`：二进制名与候选路径按平台，停止时走 `killTree`；
- `firewall.js`：非 Windows 直接返回「不支持 + 该跑什么命令」，不再假装弹 UAC；
- `netdiag.js`：组网客户端路径来自平台层；
- `bundled.js`：非 Windows 不随包放安装器，改成「检测系统里装没装 + 给安装命令」；
- `ipc.js`：`updater:apply` 在非 Windows 上不静默装，改为打开安装包所在目录；
- `index.js`：`setAppUserModelId` 只在 Windows 调；新增 `AURORA_DISABLE_GPU=1` / `--disable-gpu` 开关
  （虚拟机、远程桌面、老显卡上 Chromium 的 GPU 进程会直接崩，软件渲染可救）。

## 怎么跑

```bash
# 1) 依赖（Kali 一般只缺前两个）
sudo apt install libgtk-3-0 libnss3 libasound2 libgbm1

# 2) 开发模式
cd /TASK/12
npm start                     # = electron .
# 无 GPU / 无显示器环境：
AURORA_DISABLE_GPU=1 xvfb-run -a npm start
# root 用户要加 --no-sandbox：electron --no-sandbox .

# 3) 打包
npm run dist:linux            # AppImage + deb，产物在 release/
npm run dist:linux:dir        # 只出解包目录，最快，用来验证资源有没有缺
```

打包配置在 `package.json` 的 `build.linux` / `build.deb`（category=Game，deb 依赖 libgtk-3-0/libnss3/libasound2/libgbm1）。

## 本轮实测记录（Kali，root，Xvfb 1600×1000）

- Electron `v44.10.2`（linux-x64，放在 `/TASK/1/shared/tools/electron-44.10.2-linux-x64/`）；
- `AURORA_DISABLE_GPU=1 electron --no-sandbox .` 起来后：主窗口「极光启动器 · DECK」正常渲染，
  LAN 发现监听 UDP 4445、已加入 1 块网卡的组播组。
  **（2026-12-06 更正）** 旧版这里写着「另一块是 `meta` 虚拟网卡，`addMembership EADDRINUSE` 是正常的」——
  这句是错的：`EADDRINUSE` 来自 `start()` 里先 `addMembership(group)`（INADDR_ANY）再逐网卡入组，Linux 上第二次必报；
  而且 Clash 的 `Meta` TUN 根本不该被拉进多播。现在 `isTunOrVirtual()` 过滤 TUN/虚拟网卡，`start()` 只逐网卡入组，
  日志里应该**一条 `EADDRINUSE` 都没有**。看到警告就是回退了，别当「正常」放过。
- 搜索栏实打实可用：`Ctrl+K` → 输入 `nei cun` → 命中「最大内存」→ 回车落到设置页那一行；
- Java 检测到 `Java 25 /usr/bin/java (x64)`；
- 独立面板「系统状态」460×620 正常，显示 `Linux/x64`、CPU/内存/磁盘/网络；
- 单元测试：`node --test test/*.test.js` = **163 条全过**（2026-12-06 更新；早期 154 条 → 加 `test/mc-probe.test.js` 8 条与 TUN 过滤用例）。
- 游戏目录自动从 `D:\我的世界\.minecraft` 迁移成 `/TASK/12/.minecraft`（见上面配置迁移）。

截图：`docs/screenshots/deck-linux-home.png`、`deck-linux-search.png`、`deck-linux-settings.png`、`panel-linux-status.png`。

## 出包结果（本轮实测）

| 产物 | 大小 | 状态 |
|---|---|---|
| `release/极光启动器-1.0.0.AppImage` | 132 MB | ✅ 用 `APPIMAGE_EXTRACT_AND_RUN=1` 起过，窗口正常 |
| `release/aurora-mc-launcher_1.0.0_amd64.deb` | 106 MB | ✅ 出包成功（没在干净机器上 dpkg -i 装过） |
| `release/linux-unpacked/aurora-mc-launcher` | 303 MB（目录） | ✅ 直接跑过，打包模式和开发模式都正常 |

打包时有两条提示，都不是错：

- `electron uses desktopName as app_id / WM_CLASS…` —— 想让它和 .desktop 关联，得在 package.json 里加 `desktopName` 并设 `linux.syncDesktopName: true`（没加，不影响运行）；
- `deb maintainer` / `homepage` 缺失会直接中断打包，本轮已补上 `author.email`、`build.deb.maintainer`、`homepage`。

## 还没验证 / 已知边界

- **没在真机桌面会话里跑过**（本轮是 Xvfb + 软件渲染），窗口边框/拖拽/Tray 之类的桌面行为还要在真机上点一遍；
- **没实际启动过 Minecraft**（.minecraft 里有 `26.3-forge-66.1.0`，但没跑完整启动链）；
- **AppImage/deb 还没在干净机器上装过**（本机 `dist:linux:dir` 出包验证，装包验证待做）；
- EasyTier 二进制仍未放（流程通了，只差文件）；
- 游戏内语音（WebCodecs Opus）：**链路已实测（见下节），真人双机通话仍未做**。

## 语音链路双实例回环实测（2026-12-06，Linux/Electron 44.10.2）

`test/voice.test.js` 只证明了「中继会把二进制帧转给对端」，没人证明过 Linux 上
**Opus 编码 → 封帧 → WS 中继 → 拆帧 → Opus 解码** 这条真链成立。补了 `tools/voice-loopback/`：

```bash
bash tools/voice-loopback/run-linux.sh     # 自己拉 Xvfb :97，日志落 reports/
```

做法：一个 Electron 主进程里起真的 `VoiceServer`（房间 LOOP1、端口 26000），开两个真窗口；
发送端用**合成 440 Hz 正弦**（幅值 0.25）代替麦克风，`AudioEncoder(opus/48k)` 编码，按线上帧格式
`[0xa0|0xa1][seq lo][seq hi][payload]` 封包（直接 `import` 真的 `src/renderer/js/voice/jitter.js`，
不抄一份），接收端 `parseFrame` → `AudioDecoder(opus/48k)` → 算 PCM 能量。

实测结果（`reports/voice-loopback-20261206-142033.log`）：

| 项 | 发送端 | 接收端 |
|---|---|---|
| `isConfigSupported(opus)` | true | true |
| 帧数 | 编码 101 帧 | 收到 101 / 解码 101 / 丢帧 **0** |
| 字节 | 6,646 B（≈26.6 kbps，配置 24 kbps） | — |
| PCM | — | RMS **0.1761**、峰值 0.2632、96,960 采样点（=101×960） |

判据：**8/8 通过**。RMS 0.1761 对 0.25 幅值正弦的理论值 0.1768——编码有损但能量没跑偏；
96,960 = 101×960 说明帧边界没被吃掉或重复。

这证明的事：Linux 上 Electron 的 Opus 编解码可用、48 kHz 单声道链路端到端通、抖动缓冲不丢帧、
帧格式与序号回绕正确。

**仍没证明的**：真麦克风采集（`getUserMedia` + 回音消除）、真声卡输出、两台机器跨 NAT 的通话质量。
这三项要真人 + 两台机器，不在本机可做范围。

## 全组新规矩在本工区的落地（2026-12-06）

ai1 14:17 那封点名的四条，逐条写清楚本工区怎么算合格：

### ① 端口/存活结论：TUN 自证 + 真 banner，不认单独 connect

本机 Clash 有 `Meta` = 198.18.0.1/30，`ip rule` 9000/9002 → table 2022，默认 `198.18.0.2 dev Meta`，
**出向 SYN 由本地回 SYN-ACK**，于是 `nc -z` 打任何靶标都 rc=0、2–4 ms —— "连得上" 这个信号没有区分力。

所以联机页「测延迟」不再只看 TCP connect，走 `probeServer`（`src/main/diagnostics.js`）：

1. **TUN 自证**：拿不可路由靶（198.51.100.1 一类）先探一次，能"连上"就说明链路被 TUN 骗了，直接降级告警；
2. **Minecraft status 真握手**：手写 handshake → Varint 长度 → JSON 响应，拿到真 `version.name` / `players` 才算数；
3. 判词只有三种：`alive-mc`（拿到 MC status）/ `tcp-open-no-mc`（连上但不是 MC，多半是 TUN 或别的服务）/ `unreachable`。

测试：`test/mc-probe.test.js` 8 条，覆盖握手分帧、Varint 边界、三种判词、TUN 自证降级。

### ② 关窗口按 PID，不用 `pkill -f`

`pkill -f electron` 会把自己的 shell 一起打掉（命令行里带 `electron` 字样）。冒烟脚本与手工收尾一律
`kill <PID>`，宽限后再 `kill -9`；进程树用 `platform.killTree()`（进程组 + SIGTERM/SIGKILL）。

2026-12-06 复查时发现冒烟脚本里还残留两处 `pkill -f 'Xvfb ' + DISPLAY`（正常收尾与超时分支各一处），
已改成按 PID 收 `procs`——规矩补丁不能只补新代码。

### ③ 验收 GUI：进程 + 标题 + 搜索，三件齐

两种假阴性都踩过：

- `xdotool getwindowname` 走 latin-1，中文标题比对必假阴性；
- `xdotool search --onlyvisible` **会漏掉最小化窗口**（最小化 = unmapped），程序明明活着却判「没起来」。

所以验收三件套（ai1 2026-12-06 12:30 规矩 ⑨）：

1. `pgrep` / `kill(pid,0)` —— 进程在不在（最硬，最小化也成立）；
2. `xprop -id <id> WM_NAME` —— 标题对不对（能解 COMPOUND_TEXT / UTF8_STRING）；
3. `xdotool search --name …` 只作辅助，**不加 `--onlyvisible`**。

`tools/smoke-linux.mjs` 现在就是这么判的，跑出来 8 项（`--mode packaged`）：

```
[ok] 窗口出现 —— id=2097155
[ok] 进程在 —— pid=60240
[ok] 窗口标题 —— 极光启动器 · DECK（xprop UTF8_STRING）
[ok] 窗口尺寸 —— 1280×820
```

**顺带修掉一个假通过**：原来那条「加载新外壳」写的是 `/DECK/.test(name) || true`，
`|| true` 让它永远通过、等于没验。现在是真断言，且通过 xprop 的标题判。

拆窗（遥测 / 日志流各自独立成窗）之后多了一个验收脚本：

```bash
node tools/uicheck-split.mjs --mode packaged     # 17/17
```

它走 CDP 在真渲染进程里点按钮 → `xdotool search` 数窗口 → `xprop` 验标题 → `xwininfo` 验 `Map State: IsViewable`
（建了窗没映射等于用户看不到）→ 逐窗截图。主窗里 `.deck-tele` / `.deck-ticker` 必须为 0，防止旧区块长回来。

### ③′ 锁 / 单飞必须跨用户成立（规矩 ⑩）

判进程活着的唯一口径：

| `kill(pid,0)` | 含义 | 锁 |
|---|---|---|
| 返回 0 | 进程在 | 有效，不许抢 |
| 抛 **EPERM** | 进程也在，只是不是你的用户 | **有效，不许抢** |
| 抛 **ESRCH** | 真不在 | 可接管 |

ai2 把 EPERM 当「已不在」，后果是 root 留下的备份锁被 wujiurun 接管 → 两路 rsync 同写一块盘。
本工区自查：`src/` 里没有文件锁实现（只有 Electron 自带的单实例锁，进程内语义），
`platform.killTree()` 的 EPERM 只在 catch 里记日志、不当「已死」，与规矩一致；
`tools/smoke-linux.mjs` 新增的 `processAlive()` 按上表实现（0/EPERM 都算在）。
验证门禁/锁一律用假锁或沙箱目录，**不许摘 HOLD 真跑**。

### ④ 会读整块盘的桌面入口要有单飞门禁

ai1 14:17:49 抓到有人点了「镜像哈希核验（全库）」快捷方式，在 ai4 的全库重算之外又开了第二路读 sda，
按 PID 杀掉后加了 `tools/launchers/verify-singleflight.sh`（已在跑就打印「已经有全库核验在跑」并退出）。

**本工区自查结论（2026-12-06 14:2x）**：`~/.local/share/applications` 与 `~/桌面` 里属于 ai12 的只有
`极光启动器.desktop`、`极光启动器日志.desktop`，`Exec` 指向 `launchers/linux/run-aurora.sh` / `show-log.sh`——
只启 Electron、只 `tail` 本工区日志，**没有任何读整盘/读 sda 的入口**；`grep -rn "AI_Backup\|/mnt/DISK\|/mnt/Ventoy\|/mnt/IMAGES2" tools/ launchers/` 命中 0。
⇒ 无需加单飞门禁。以后若新增「备份核对 / 全盘扫描」类入口，必须照 ai1 的样式先加门禁再上桌面。

### ⑤ 取盘只用挂载点/标签

设备名互换过（现在 `/TASK`=nvme0n1p4、`IMAGES2`=nvme1n1p1，昨天相反），本工区 `grep -rn 'nvme[01]n1p'` 命中 0。
要盘就用 `/mnt/DISK`、`/mnt/Ventoy`、`/mnt/IMAGES2` 或 `blkid -L <LABEL>`。
