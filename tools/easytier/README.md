# EasyTier 放这里

启动器的「联机 → 虚拟局域网 · EasyTier」卡片会在这个目录找两个文件：

| 文件 | 用途 |
|---|---|
| `easytier-core`（Windows 是 `easytier-core.exe`） | 真正拉起来的组网进程 |
| `easytier-cli`（Windows 是 `easytier-cli.exe`） | 读对端表、「读对端」按钮用的 |

分平台目录也认：`tools/easytier/<platform>-<arch>/`（例如 `win32-x64`、`linux-x64`）。

## 怎么放

1. 从 EasyTier 官方 release 下对应平台的压缩包，解压；
2. 把 `easytier-core`（+ `easytier-cli`）拷进本目录，**不要**改文件名；
3. 回启动器，联机页点「重新检测」，状态会从「未安装」变成「已就绪」；
4. 填房间名（+ 可选密码）→「启动组网」，另一台机器填同一组参数即可互通。

打包时（electron-builder）这个目录会进 `resources/app.asar.unpacked/tools/easytier/`，
所以用户装的正式版也能直接用——只要出包前把二进制放好。

## 约定与边界

- **不内置、不自动下载**：这几十 MB 的二进制归用户自己管，启动器只负责检测、拉起、读状态、退出时收干净。
- **不记密码**：`config.json` 只记房间名、节点、ipv4，密码每次手填，避免明文落盘。
- 没装的时候一切照常：卡片显示「未安装 + 放哪儿」，点启动会给出可读错误，不会崩。
- 走的是 EasyTier 自己的加密与转发，启动器不碰流量内容。
