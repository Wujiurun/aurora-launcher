# Aurostrand

Aurostrand 是一款面向 Windows 与 Linux 的 Minecraft Java 版启动器：**能下载、能启动、能管理整合包与 Mod、能联机、能语音**。界面是自研的「数据流 Deck」：功能区树 + 搜索栏 + 独立面板 + 实时遥测，中文 UI，深色主题。

Aurostrand is a Minecraft: Java Edition launcher for Windows and Linux — download and launch game versions, manage modpacks and mods, play over LAN, and use built-in voice chat. Its custom "Dataflow Deck" UI combines a feature tree, search bar, dockable panels and live telemetry. Chinese UI, dark theme.

本项目为独立开发，与 PCL2、HMCL、Modrinth 等第三方项目没有关联，也未获得其认可或授权；文中提到的第三方名称仅用于说明兼容性。
This is an independent project, not affiliated with or endorsed by PCL2, HMCL, Modrinth or any other third-party project; third-party names are used only to describe compatibility.

![首页](docs/screenshots/home.png)

---

## 界面（DECK）

主窗口不是「左边栏 + 一页」的老结构，而是 **功能区树 + 搜索栏 + 主面板 + 遥测栏 + 日志流**：
左边按「启动 / 内容 / 联机 / 系统」分组折叠，顶部一个搜索框同时吃中文、拼音（`qi dong`，字间加空格）、
拼音连写（`qidong`）、首字母（`qd`）和英文，命中直接跳页或开面板；右边一竖条实时遥测（CPU / 内存 / 磁盘 / 网络
+ 操作状态）；底部是启动器日志流，背景的数据流画布会把真实日志切字流过去。

「系统状态 / 软件日志 / 软件状态」是三个**独立小窗**，可以拖到副屏常驻。详见 [docs/DECK-UI.md](docs/DECK-UI.md)。

| | |
|---|---|
| ![主界面](docs/screenshots/deck-home.png) | ![搜索](docs/screenshots/deck-search.png) |
| ![设置项直达](docs/screenshots/deck-settings.png) | ![联机 / EasyTier](docs/screenshots/deck-multiplayer.png) |

要回到旧界面：`config.json` 里 `uiVariant: "classic"`。

## 平台支持

| | Windows | Linux / Kali |
|---|---|---|
| 启动器本体 | ✅ 主发布目标（NSIS 安装包） | ✅ 同一份源码直接跑（`npm start`），可出 AppImage / deb |
| 防火墙自动放行 | ✅ netsh + UAC | ➖ 不自动改，给 ufw / firewalld / nft 命令 |
| 静默自更新 | ✅ NSIS `/S` | ➖ 只提示新版本，手动装 |
| Java 自动下载 | Temurin `.zip` | Temurin `.tar.gz`（linux-x64 / aarch64） |

平台差异集中在 `src/main/platform.js`，其余模块只调它。Linux 上的具体改动、跑法与实测记录见
[docs/LINUX.md](docs/LINUX.md)。

Linux 产物（本轮在 Kali 上出的）：`release/Aurostrand-1.0.3.AppImage`、`release/aurostrand_1.0.3_amd64.deb`。

## 虚拟局域网（EasyTier）

联机页内置 EasyTier 卡片：填房间名（+ 可选密码）就能把两台机器放进同一张虚拟局域网，跨网也能直连。
二进制自己放 `tools/easytier/`（见该目录 README），启动器负责检测、拉起、读对端、退出时收干净；
没装时只显示「未安装 + 放哪儿」，不影响其它功能。

## 功能

| 模块 | 说明 |
| --- | --- |
| 版本安装 | 原版、Fabric、Forge、NeoForge 一键安装；按 version.json 的 rules 补全依赖库、natives、资源文件（assets），支持完整性检查与修复、删除版本（移到回收站） |
| Java 环境 | 自动扫描本机 JDK/JRE（JAVA_HOME、各盘 `\jdk\JDK`、常见安装目录、启动器自带 runtime）；找不到时自动下载 Temurin JRE 到 `data/runtime`，自动尝试南京大学 / 南阳理工 / 清华 TUNA 的 Adoptium 镜像 |
| 下载源 | Mojang 官方 / BMCLAPI 官方镜像 / MC 光速（HKMC）/ 中科大（USTC）/ 南京大学（NJU）/ 哈工大（HIT）/ 浙江大学（ZJU）/ 上海交大（SJTU）/ 齐鲁工大（QLU）/ 南阳理工（NYIST）等；支持自定义镜像地址并自动保存；设置页可一键测速，自动模式按测速结果选最快源，失败自动回退官方；带 SHA1 校验、断点重试、`.part` 原子改名 |
| 启动 | 自己拼 JVM 参数和游戏参数（classpath 去重、rules 判定、natives 解压、日志配置），支持离线账号、选择内存/窗口大小/额外 JVM 参数 |
| 游戏日志 | 实时抓取 stdout/stderr 并格式化显示，退出时给出崩溃原因提示 |
| Mod 管理 | 从 Modrinth 搜索、按版本与加载器过滤后一键安装；本地 Mod 列表可启用/禁用/删除；**检查更新**（用 jar 的 sha1 在 Modrinth 反查来源，支持单个/全部更新） |
| 资源包 / 光影 | 扫描 `resourcepacks` / `shaderpacks`，`.zip` 一键安装（重名自动加后缀）、删除到回收站、打开文件夹；**可在线搜索 Modrinth 并直接安装**；资源包在游戏内启用，光影配 Iris/OptiFine |
| 整合包 / 版本隔离 | 导入 Modrinth `.mrpack`：自动装好对应 Minecraft + 加载器，**并给这个整合包复制一份独立版本条目**（版本列表里一个版本对应一个整合包，切换不用再点「使用」）；mods/配置进 `<数据根>/instances/<名字>`，不污染其他版本；同目录下已经下好的同名 mod/光影校验后直接复用，不重复下载；也支持「完整整合包 .zip」一键离线导出/导入（包含实例、版本、libraries、assets 和 Java 运行时） |
| 实例导入 / 导出 | 选一个别的启动器的 `.minecraft`（HMCL / PCL2 / 官方 / MultiMC），复制版本、Mod、资源包、光影；也可以把当前实例导出成 zip 发给别人；Mod 管理里还能导出「完整整合包」离线环境 |
| 下载可视化 | aria2 风格的分块进度矩阵 + 实时吞吐波形：真实字节流驱动的速度/剩余时间/并发数，左下角常驻浮层；顶栏信号条实时显示 Mojang / Modrinth / BMCLAPI 的握手延迟，下载时直接显示实时速度 |
| 存档 | 列出存档、从文件夹或 zip 导入、导出为 zip、打开存档目录 |
| 本机开服 | 一键下载官方服务端、生成 `eula.txt` / `server.properties`，起一个离线验证的服务器；控制台实时输出、可发命令（`list` / `op` / `whitelist`），自动统计在线人数，界面直接给出给朋友用的 `IP:端口`；一键放行防火墙端口（UAC 提权加 `netsh` 入站规则） |
| 联机 | 监听 UDP 4445 抓取局域网世界广播（`[MOTD]…[/MOTD][AD]…[/AD]`），列出可加入的世界并直接快速加入；**没扫到世界时显示扫描雷达**（真实监听状态，扫到即切换成世界列表）；**开了语音房或本机服务器后，每 5 秒主动广播一次自己的状态**（`[AUROSTRAND]{…}[/AUROSTRAND]`），同时走多播 `224.0.2.60` 和全网广播 `255.255.255.255` 两条路；**扫不到世界时雷达下方直接给出「跨网/没扫到 → 直接填 IP:端口」入口**（点一下滚动并高亮直接连接框，跨网场景不用等雷达空转）；联机页可一键放行 UDP 4445 入站（UAC） |
| 语音 | 独立语音窗口，房间码 + 主机地址；**WebCodecs Opus 编码（48 kHz，12–32 kbps 自适应，实测约 20 kbps）**，对端不支持时自动回落 16 kHz PCM16；WebSocket 中继，无需 STUN；**自适应抖动缓冲**（60–400 ms，按到达抖动自动升降），窗口里直接显示「语音链路：Opus X kbps · 抖动 · 缓冲」；**游戏里默认开麦，按 F9 一键关/开**（Minecraft 默认不占用 F9，Windows 也没有 F9 全局动作，打字聊天不会误触） |
| 存储位置 | 数据根可选任意盘（默认跟着 exe 走），设置页可改、可迁移；C 盘只留几 KB 配置 |
| 自动更新（OTA） | 设置页填一个 JSON 清单地址（版本 / 下载链接 / SHA256 / 大小），启动时可自动检查；点「检查 → 下载 → 安装」：下载走内置连接池与重试、**SHA256 校验不过就删包不装**，安装器静默运行并重启启动器 |
| 随包外部程序 | aria2 1.37.0（下载加速，未接引擎时自动回退内置分片）、ZeroTier One、Tailscale 的**官方未修改安装包**随包分发，联机页/设置页可直接用 UAC 拉起安装；协议原文收在 `LICENSES/`，aria2 源码获取地址写在 `LICENSES/THIRD-PARTY.md` |

## 截图

| 下载中心 | 版本管理 |
| --- | --- |
| ![下载](docs/screenshots/download.png) | ![版本](docs/screenshots/versions.png) |

| Mod 管理 | 资源包 / 光影 |
| --- | --- |
| ![Mod](docs/screenshots/mods.png) | ![资源包 / 光影](docs/screenshots/assets.png) |

| 存档 | 联机 |
| --- | --- |
| ![存档](docs/screenshots/saves.png) | ![联机](docs/screenshots/multiplayer.png) |

| 开服 | 语音房间 |
| --- | --- |
| ![开服](docs/screenshots/server.png) | ![语音](docs/screenshots/voice.png) |

| 设置 | 关于 · 开源许可 |
| --- | --- |
| ![设置](docs/screenshots/settings.png) | ![关于](docs/screenshots/about.png) |

| 下载任务详情（分块进度） | 网络体检（三源延迟尺） |
| --- | --- |
| ![下载任务详情](docs/screenshots/download-panel.png) | ![网络体检](docs/screenshots/netcheck.png) |

## 环境要求

- Windows 10/11 x64（打包脚本只做了 Windows）
- Node.js 18+（开发用）
- 首次安装版本、首次启动新版本时需要联网

## 开发与运行

```powershell
npm install      # 安装依赖（Electron 约 160 MB）
npm start        # 启动，数据写在项目目录下的 data/ 和 .minecraft/
npm run dev      # 同上，带开发者工具
npm test         # 单元测试（node:test，130 个用例）
```

## 打包成安装包 / 便携版

```powershell
npm run dist            # 安装包（推荐发给别人）：release/Aurostrand-Setup-1.0.1.exe
npm run dist:portable   # 便携单文件：release/Aurostrand-1.0.3-portable.exe
npm run dist:all        # 两个都打
npm run pack            # 只解包不压缩，release/win-unpacked/，调试用
```

- **安装包**：双击 → 选目录 → 装完桌面有快捷方式，开始菜单也有；按用户安装（per-user），不需要管理员权限。
  安装目录**默认优先非 C 盘**（D: / E: / F: 里第一个固定盘），也可以自己改；升级安装沿用原目录。
- **便携版**：单文件，双击直接跑，不安装、不写注册表。
- **Windows on ARM**：`electron-builder --config build/builder-arm64.json` 产出
  `release-arm64/Aurostrand-1.0.3-portable-arm64.exe`（需把 build/builder-arm64.json 里的版本一起改）。内层应用是 ARM64
  （PE machine = 0xAA64，已核对），外壳仍是 x86 自解压桩，在 Windows 11 Arm 上由系统 x86 模拟启动后再拉起原生 ARM64 进程。
  依赖只有 `ws` 与 `adm-zip`，都是纯 JS，没有需要重编的原生模块。

## 数据放在哪

大文件（游戏、版本、Java、缓存）都放在**数据根**里，C 盘只留一门小配置：

```
<数据根>/.minecraft/             游戏目录（versions / libraries / assets / mods / saves）
<数据根>/instances/<整合包>/     隔离实例：自己的 mods / config / saves / resourcepacks
<数据根>/data/cache/            版本 JSON、安装包、Java 包的缓存
<数据根>/data/logs/             运行日志
<数据根>/data/runtime/          自动下载的 Java 运行时
<数据根>/servers/               你自己开的服务器（server.jar / server.properties / world / logs）
<C 盘配置目录>/config.json      账号、内存、窗口位置（几 KB）
<C 盘配置目录>/bootstrap.json   你选的数据根（几 KB）
```

数据根的确定顺序：`AUROSTRAND_DATA_DIR` → 设置里选过的目录（`bootstrap.json`）→ 老版本默认目录（升级用户）→ exe 旁边（可写时）→ `%LOCALAPPDATA%\Aurostrand\data`。便携版直接跟着 exe 走，把一个文件夹拷给同学就是完整一套。

**设置 → 存储位置** 里能看到数据目录和配置文件的实际路径，点「更改」可以把整个数据根切到别的盘（可选“把现有数据复制过去”，切完自动重启）。

## 目录结构

```
src/
  main/                 主进程
    index.js            应用入口、单实例、启动参数
    windows.js          主窗口 + 语音窗口
    ipc.js              IPC 白名单（所有渲染进程能力都从这里进）
    config.js           配置读写（C 盘配置目录里的 config.json，原子写）
    paths.js            数据根选择（环境变量 / bootstrap / 老目录 / exe 旁 / 系统默认）
    static-server.js    本地静态服务器（127.0.0.1 随机端口，给渲染进程供页面）
    logger.js           日志（data/logs/aurostrand-*.log）
    launcher/
      manifest.js       版本清单、已安装版本扫描
      installer.js      原版 / Fabric / Forge / NeoForge 安装
      launch.js         参数拼装与进程管理
      java.js           Java 探测与 Temurin 下载
      mods.js           Mod 扫描、Modrinth 搜索与安装
      assets.js         资源包 / 光影管理
      modpacks.js       Modrinth 整合包（.mrpack）导入、本地文件复用、完整环境离线导出/导入
      instances.js      版本隔离（游戏目录解析、实例映射）
      saves.js          存档导入导出
      server.js         本机开服
      lan.js            局域网发现 + 主动广播
      firewall.js       Windows 防火墙放行（netsh 入站规则，UAC 提权）
      netdiag.js        网络体检（网卡归类、热点识别）
  preload/index.js      预加载脚本（contextBridge 暴露 window.aurostrand）
  renderer/             渲染进程（原生 ES Module，无打包器）
    js/pages/           首页 / 版本 / 下载 / Mod / 资源包光影 / 存档 / 联机 / 开服 / 语音 / 设置
  main/voice/server.js  语音中继服务（ws）
tools/                  构建辅助（许可清单生成、联机自测、打包核对）
  LICENSES/               第三方协议原文与清单（随安装包分发）
test/                   单元测试
build/                  图标与安装器自定义脚本
```

## 基本用法

1. **设置**里确认数据目录、游戏目录、内存（默认 4096 MB）、Java。
   Java 有两种指定方式：点「选择」直接从文件对话框挑某个 `java.exe`；或从下方「检测到的 Java」列表里点「使用这个」一键切换（列表会自动扫 `JAVA_HOME`、各盘 `\jdk\JDK`、Program Files 下的常见发行版）。不指定就按版本自动挑 8 / 17 / 21，缺了自动下 Temurin。
2. **下载中心**选版本（可选 Fabric / Forge / NeoForge），等待安装完成。
3. **首页**选账号和版本，点启动。离线账号直接输名字，UUID 是名字的 MD5（v3），同一名字每次一致。
4. **Mod / 资源包光影**页可以从 Modrinth 装 Mod、把本地 zip 放进对应目录。
5. **下载中心 → 整合包** 可导入 `.mrpack`：自动装版本和加载器，mods/配置进独立实例（版本页会标「独立目录」）；同一目录下已有的同名 mod/光影会校验后复用。需要整台环境搬走时，用 **Mod 管理 → 导出完整整合包（.zip）** / **下载中心 → 导入完整整合包（.zip）**，包含实例、版本、libraries、assets 和 `data/runtime` 里的 Java，导入不下载游戏或 Java 文件。
   **版本管理**每行的层叠图标可以手动给某个版本指定独立游戏目录，或取消隔离（文件保留）。
6. **版本管理 → 导入现有实例** 可以从 HMCL / PCL2 等目录复制版本与 Mod；**Mod 管理 → 导出 Mods 包** 导出轻量的 mods/config 包，**导出完整整合包（.zip）** 导出含游戏环境和 Java 的完整压缩包。
7. **联机**页在同一 Wi-Fi 下会自动发现别人开的局域网世界；跨网络用 ZeroTier / Tailscale。
8. 想语音：主机在**语音**页开房间（记住端口和房间码），其他人填主机地址 + 端口 + 房间码加入。进游戏后不用切窗口：**默认就是开麦**，想静一下按 **F9** 关麦，再按一下开（也可以把语音窗口置顶，用窗口里的按钮）。

## 和其他启动器一起玩

原则很简单：**联机是游戏本体的事，启动器只负责把 JVM 拉起来**。所以能不能一起玩，取决于版本/Mod 是否一致、网络能不能通，而不是谁用哪个启动器。

| 场景 | 能不能 | 说明 |
| --- | --- | --- |
| 同一 Wi-Fi，别人开局域网世界 | ✅ | 世界广播（UDP 4445）是游戏发的，本启动器、PCL2、HMCL、官方启动器互相都能看到 |
| 我们开局域网世界，别人用别的启动器 | ✅ | 同上；局域网世界不验证账号，离线账号也能进 |
| 离线验证的服务器（`online-mode=false`） | ✅ | 填 `IP:端口` 直接连接，和对方用什么启动器无关 |
| 正版验证的服务器（`online-mode=true`） | ❌ | 本启动器只有离线账号，过不了 Mojang 会话验证 |
| 虚拟局域网（ZeroTier / Tailscale） | ✅ | 用「直接连接」填虚拟网 IP:端口。多播/广播一般不过 VPN，自动发现只在同一网段有效 |
| PCL2「联机」、HMCL 内置联机的房间号 | ❌ | 那是它们自己的虚拟局域网实现，只有本家启动器能加进去 |
| 存档、服务器列表 | ✅ | 存档是标准格式直接互拷；`servers.dat` 也是标准 NBT，加入服务器时本启动器会写进去 |

- **离线 UUID 与 vanilla / HMCL / PCL2 完全一致**（`MD5("OfflinePlayer:" + 名字)` 取 v3），同一个名字在任何启动器里都是同一个身份，玩家数据、OP 名单能对上。
- 最省事的跨启动器方案：一个人在同一 Wi-Fi 下开局域网世界；或者大家一起挂 ZeroTier / Tailscale，然后填 `虚拟网IP:端口`；再不行就走公网服务器。
- **跨网的边界（写清楚，别让用户期待落空）**：本启动器**不自建中继节点、也不自研 UDP 打洞**。自动发现是 UDP 4445 二层广播，只在同一网段有效；跨网段、手机热点（运营商 CGNAT）、只放行 TCP 的代理/VPN 环境下，**入站方向通常不可达**，这是网络环境决定的，不是启动器能修的。跨网请自备 ZeroTier / Tailscale 这类免费虚拟局域网，或在自己有公网 IP 的机器上做端口映射；CGNAT 下开服可以对接 playit.gg 之类的免费隧道。启动器负责把 JVM、端口、地址串起来，网络路径由你选。
- 多网卡机器（装了 Hyper-V / WSL / WSA / VMware）上，「全网广播」只会从默认路由那块网卡出去，所以启动器**对每块 IPv4 网卡各发一条子网定向广播**，接收端也逐网卡加入多播组；联机页会显示「本机广播：N 块网卡入组 · M 个目标地址」，M 明显小于网卡数就说明有网卡没启用。

## 开源许可

本项目采用 **GNU General Public License v3.0**（GPL-3.0-only）许可，协议原文见仓库根目录 [`LICENSE`](LICENSE)，源码托管在 https://github.com/Wujiurun/aurostrand 。第三方组件的许可与义务如下：

### 免责声明 / Disclaimer

本软件按「现状（AS IS）」提供，不附带任何明示或暗示的担保，包括但不限于适销性、特定用途适用性与不侵权担保。在适用法律允许的最大范围内，作者与贡献者不对因使用或无法使用本软件产生的任何直接、间接、附带、特殊、惩罚性或后果性损失承担责任（包括但不限于数据丢失、存档损坏、设备故障或第三方索赔）。完整法律条款见 `LICENSE`（GPLv3 第 15、16 条）。

本软件不是 Minecraft 官方产品，未获 Mojang / Microsoft 认可或关联；Minecraft 归 Mojang / Microsoft 所有，使用须遵守 Minecraft EULA。随包分发的第三方程序（aria2、ZeroTier、Tailscale、EasyTier、Terracotta 等）各自遵循其自身许可，见 `LICENSES/` 与 `tools/*/LICENSE`。

This software is provided "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, including but not limited to the warranties of merchantability, fitness for a particular purpose and noninfringement. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE for any claim, damages or other liability, whether in an action of contract, tort or otherwise, arising from, out of or in connection with the software or the use or other dealings in the software — including but not limited to data loss, world corruption, device failure or third-party claims. See `LICENSE` (GPLv3 sections 15 and 16) for the full terms.

This is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft. Third-party programs bundled in the release (aria2, ZeroTier, Tailscale, EasyTier, Terracotta, ...) remain under their own licenses; see `LICENSES/` and `tools/*/LICENSE`.

第三方组件清单：

- `npm run licenses` 扫描生产依赖，把每个包的协议原文复制到 `LICENSES/<包名>@<版本>/`，并生成 `LICENSES/manifest.json` 与 `LICENSES/THIRD-PARTY.md`。
- 安装包会带上整个 `LICENSES/` 目录（`build.files` 里已配置），分发时协议原文随包走。
- **关于 → 开源许可** 页面直接读 `manifest.json`，列出随包组件、构建工具、以及尚未接入的可选外部程序（aria2 GPL-2.0-or-later、ZeroTier BSL-1.1、Tailscale BSD-3-Clause），点「看原文」可以就地查看协议全文。
- 将来若真的把 aria2 / ZeroTier / Tailscale 打进安装包，必须把它们各自的协议原文补进 `LICENSES/`：aria2 是 GPL 程序，作为独立可执行文件调用属于聚合（aggregate），不会让本项目变成 GPL，但**必须随包提供其源码获取方式**。
- Minecraft 本体、资源、Mod 不随启动器分发，版权归 Mojang 与各作者，使用需遵守 Minecraft EULA。

## 联机自测

```powershell
node tools/net-selftest.js 8
```

起两个独立扫描器，一个每 5 秒广播 `[AUROSTRAND]` 包（多播 + 全网广播各一条），另一个负责收，最后打印两条通道的发送数量与错误数、以及本机地址排序结果。
本机实测：接收方在 1 秒内看到 `voice 自测房间 …:25919 room=TEST1`，两条通道各发出 1 条、0 错误，说明「开联机 → 别人能扫到」这条链路是通的。

想验证**打包版启动器**能不能发现广播，用只发不收的探针（它不占 4445，避免和被测程序抢端口）：

```powershell
node tools/udp-probe.js announce 30
```

然后在 30 秒内启动打包版并打开联机页，应能在「附近的联机广播」里看到「探针」。
2026-11-14 实测：打包版 `Aurostrand.exe` 在 5 秒内显示「发现 1 个正在开联机的启动器 · 探针 26.37.34.124:25919 · 语音」。

## 已知限制

- **只支持离线账号**，没有微软正版登录（OAuth）实现；需要正版验证的服务器连不上。
- **开服只支持原版服务端**（官方 `server.jar`）。Fabric / Forge 服务端要各自的服务端安装器，还没做；开 Mod 服请先手动装好再指过来。
- 开服时端口必须对对方可达：同局域网直接可用；跨网要挂虚拟局域网或做端口映射。Windows 防火墙默认丢弃入站，**不点「放行端口」对方就连不上**；放行是按端口加一条入站规则（规则名 `Aurostrand server <端口>`），换端口要重新放行，也可以在界面里「撤销放行」。
- **对方扫不到你的联机广播**时，先看联机页「网络体检」里的「局域网发现 · UDP 4445」：默认防火墙同样会静默丢弃入站广播，点「放行（需管理员）」加一条 `Aurostrand discovery 4445` 的 UDP 入站规则即可，不需要重开启动器。
- 语音是"房主开端口、其他人直连"的模式，跨公网需要自己做端口映射；走虚拟局域网（ZeroTier / Tailscale 等）最省事。采样率 16 kHz，够聊天，不是音乐级。
- Forge 安装器要求游戏目录里存在 `launcher_profiles.json`，启动器会自动补一个空的（否则 Forge 安装器会直接退出）。
- Mod 只索引 Modrinth，不处理 CurseForge；Mod 依赖关系不自动解析。
- **整合包只支持 Modrinth `.mrpack`**（CurseForge 的 zip 需要 CurseForge API key，暂不支持）；Quilt 加载器还没有安装实现，遇到会明确报错。完整整合包导出为 Aurostrand 专属 `.zip`（含游戏环境与 Java），不是 Modrinth 标准格式。
- 打包只配了 Windows：x64 安装版 + 便携版；Arm64 另有便携版（`build/builder-arm64.json`），macOS / Linux 端还没做。

## 安全设计

- 渲染进程 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，只能通过 preload 暴露的白名单 IPC 调主进程。
- 页面由本地静态服务器提供，只绑 `127.0.0.1`；带 CSP（`frame-ancestors` / `base-uri` / `object-src` 全禁）、`X-Frame-Options: DENY`、`nosniff`。
- 外部跳转只允许 http/https，`will-navigate` 与 `setWindowOpenHandler` 一律拦截，交给系统浏览器打开。
- 存档导入：zip-slip 路径校验 + 条目数（2 万）与展开体积（4 GB）上限，防路径穿越和 zip 炸弹。
- `server.properties` 键名校验、值里的换行压平，避免通过 MOTD 注入 `online-mode=true` 之类配置。
- 局域网发现对单包大小（4 KB）、世界数量（200）、联机会话数量（100）设上限并节流刷新，防伪造广播刷爆内存与界面；收到的广播 12 秒（世界）/ 16 秒（会话）没刷新就自动清掉。
- 资源包 / 光影安装只接受 `.zip`，文件名校验拒绝路径分隔符与 `..`，删除走系统回收站。
- 服务端 jar 按官方 sha1 校验；Java 运行时按 Adoptium sha256 校验后才解压。
- 整合包：`modrinth.index.json` 里的文件路径与 `overrides/` 条目都做穿越校验（拒绝 `..`、绝对路径、盘符），限制条目数（2 万）与展开体积（4 GB）；任一文件下载失败会回滚实例目录与隔离映射，不留下半成品。

## 测试情况

`npm test` 覆盖：地址归一化（含 IPv6）、版本比较、rules 求值、启动参数拼装（离线、快速加入、旧版 `--server/--port`）、classpath 去重、servers.dat 编解码、离线 UUID（含与 vanilla 一致的已知向量）、局域网广播解析（颜色代码、空 MOTD、端口越界）、`server.properties` 生成与未知键保留、端口校验与占用检测、服务器名字校验、服务端下载信息提取、防火墙 `netsh` 参数（TCP 服务端 / UDP 4445 发现，规则名按前缀区分）与中英文输出解析、数据根优先级与 bootstrap 读写、资源包/光影安装与路径校验、Mod 版本选择与路径校验、Modrinth 资源类型映射、版本隔离目录解析与实例读写、mrpack 清单解析与路径校验、其他启动器实例扫描与导入冲突处理、实例导出 zip、日志美化、崩溃原因分析、语音中继（含错误房间拒绝、编解码能力协商、接收侧统计转发与数值夹紧）、语音帧封装与序号回绕、自适应抖动缓冲（稳定 / 抖动 / 断流 / 上限）、码率自适应决策、弱网损伤代理（延迟生效与字节统计）。**共 130 个用例。**

真实环境验收（本机 2026-11）：

- 原版 `26.3`：安装 → 启动 → 进入主菜单（Java 25）
- `fabric-loader-0.20.1-26.3` + Sodium `0.9.3-beta.3`：安装、加载 14 个 Mod、进入游戏
- `26.3-forge-66.1.0`：安装器打补丁 → 启动 → 进入主菜单
- `26.3` 服务端：下载官方 server.jar → 生成 eula/server.properties → 启动到 `Done` → 控制台执行 `list` → `stop` 正常退出
- 防火墙放行：开服页实测读到「入站 TCP 未放行」状态（渲染进程 → IPC → `netsh` 全链路），单元测试覆盖规则名 / 参数 / 中英文输出解析
- 存档导入/导出、局域网发现（UDP 4445）、语音房间（中继 + 截图）均已实测
- 联机广播：双通道各 9 条、0 错误；打包版启动器在 5 秒内发现探针广播
- Mod 更新：本机 Sodium `0.9.3-beta.3` 用 sha1 反查到 Modrinth，自动更新到 `0.9.3-beta.5` 并删除旧 jar（临时目录实测）
- 资源包/光影：Modrinth 搜索 Faithful / Complementary 命中，实际下载安装 `Faithful 64x`（19.4 MB）成功
- 整合包：本地构造 .mrpack（下载 1 个文件 + 1 个 overrides 配置）导入成功，文件与配置落到实例目录，隔离映射生效；下载失败会回滚
- 实例导入：从本机 `.minecraft` 实测导入到临时目录，3 个版本 + 1 个 Mod 全部复制、数量一致
- 实例导出：隔离实例的 mods/config/选项被打进 zip（条目校验通过）
- 下载可视化：真实下载采集到逐文件传输统计（`files[].received/total`，渲染层据此把矩阵切成「每条连接一段」），三源延迟探测实测 BMCLAPI 128–149 ms、Modrinth 约 1.2 s、Mojang 约 1.15 s；分块浮层组件与真实统计同源，截图数据用 `--demo-download` 注入
- 版本隔离：临时配置里给 `26.3` 指定独立目录后，版本页出现「独立目录」标记，Mod 页只显示实例里的 Mod，不碰全局 mods
- 安装包：静默装到 `D:\Aurostrand`（非 C 盘默认，用产品名）→ 卸载干净
- 存储位置：模拟全新机器运行打包版，数据落在 exe 旁（D 盘），只有 `config.json` 写进 C 盘配置目录
- 便携版与安装版都实机启动过（渲染、静态服务器、语音服务、开服页正常）
- 语音 Opus 与弱网（本机 2026-11-21）：两条启动器实例走 `tools/vm-lab/netem.js` 注入 **120 ms 延迟 + 40 ms 抖动**，同一个假麦克风音频（`--use-file-for-fake-audio-capture`）下，Opus 上行 **2.1–3.9 KB/s（约 17–31 kbps）**、抖动缓冲自动从 60 ms 抬到 **85–90 ms**、链路状态显示「Opus 12–28 kbps」；强制回落 PCM16 的对照则是 **32–33 KB/s（约 257 kbps）**，约 10 倍差距。两实例联调靠 `--user-data=<目录>` 绕开单实例锁，命令见 `tools/vm-lab/README.md`。

> 注：验证过程中出现的 `Realms 401 / InvalidCredentialsException` 是离线账号访问 Realms 的正常噪声，不影响单人游戏。
