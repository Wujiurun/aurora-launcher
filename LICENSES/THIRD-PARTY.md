# 第三方组件与许可证

本项目：aurora-mc-launcher 1.0.0，自身协议 MIT。

生成时间：2026-11-21T06:11:32.490Z

## 组件清单

| 组件 | 版本 | 协议 | 说明 |
| --- | --- | --- | --- |
| adm-zip | 0.5.18 | MIT | 运行时（随包） |
| ws | 8.22.1 | MIT | 运行时（随包） |
| electron | 44.10.2 | MIT | 构建工具（不随包） |
| electron-builder | 26.18.0 | MIT | 构建工具（不随包） |
| Electron | 44.10.2 | MIT | 运行时（随包） |
| aria2 | 1.37.0 | GPL-2.0-or-later | 运行时（随包） |
| ZeroTier One | 官方安装包（随包） | BSL-1.1 | 运行时（随包） |
| Tailscale | 官方安装包（随包） | BSD-3-Clause | 运行时（随包） |

## 分发说明

- 「运行时（随包）」的组件会随安装包一起分发，其协议原文已收在本目录对应的子目录里。
- 随包的外部程序（aria2 / ZeroTier One / Tailscale）是**未修改的官方文件**，由用户在启动器里手动触发安装或调用：
  · aria2 1.37.0（GPL-2.0-or-later）：源码获取 https://github.com/aria2/aria2/tree/release-1.37.0 ，
    本项目以独立进程调用，属聚合（aggregate），不改变本项目自身协议；
  · ZeroTier One（BSL-1.1，source-available 非 OSI 开源）：随包为官方未修改安装包，不拆分、不修改；
  · Tailscale（BSD-3-Clause）：随包为官方未修改安装包，保留版权声明与免责声明。
- 「构建工具」只在本机打包时使用，不进安装包，列出仅为可追溯。
- Minecraft 游戏本体、资源与 Mod 不随本启动器分发，版权归 Mojang / 各作者所有，
  启动器只负责下载与启动，使用需遵守 Minecraft EULA。
