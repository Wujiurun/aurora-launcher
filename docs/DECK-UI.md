# DECK —— 数据流界面（2026-12-05）

> 这套外壳是 **功能区树 + 搜索栏 + 主面板**，遥测与日志流各自独立成窗。
> 既不是老的左边栏布局，也不跟任何现成启动器的界面走。
>
> **2026-12-06 改版（用户要求「一个小窗归一个管」）**：原先钉在主窗右栏的「遥测」和钉在底栏的
> 「TRACE 日志流」已经拆成独立窗口，主窗只留功能区 + 主区。理由很直白：几个东西挤在一个窗里，
> 摆位、看哪个、关哪个都不自由；拆开以后每个小窗自己管一件事，可以摆到副屏、可以单独关。

## 为什么这么排

原来的结构是「左边栏 11 个平铺按钮 + 标题栏 + 页面 + 状态条」。问题有三个：

1. 功能一多，左边栏就变成一条又长又平的清单，找不到东西只能从上往下看；
2. 想瞄一眼 CPU / 日志，必须切页面，切走就等于把正在做的事丢下；
3. 状态信息全挤在底部一条 38px 的状态栏里，远远不够用。

新结构把这三件事拆开：

```
主窗口（一格管一件事）：
┌──────────────────────── 顶栏：品牌 / 搜索栏 / 链路脉冲 / 窗口键 ────────────────────────┐
├──────────┬──────────────────────────────────────────────────────────────────────────┤
│ 功能区    │ 舞台（主面板）                                                             │
│ 01 启动   │  面包屑 + 快捷芯片（延迟 / 下载 / 系统状态 / 日志 / 遥测 / 日志流）           │
│ 02 内容   │                                                                          │
│ 03 联机   │  当前页面内容（原页面引擎渲染）                                             │
│ 04 系统   │                                                                          │
└──────────┴──────────────────────────────────────────────────────────────────────────┘

独立小窗（默认层叠错开，可拖到副屏、可单独关）：
  ┌ 遥测 340×620 ┐   CPU/MEM/DISK/NET 竖条 + 折线 + 主机/核心/进程/运行时长
  ┌ 日志流 820×340 ┐ 最近 200 行日志，跟随最新、可清空显示
  ┌ 系统状态 460×620 ┐ 四块大数字 + 折线 + 行表（原有）
  ┌ 软件日志 720×560 ┐ 400 行 + 级别过滤（原有）
  ┌ 软件状态 520×600 ┐ 版本/路径/配置摘要（原有）
```

- **功能区（左侧）**：分组树，每组带编号与英文名，可折叠（折叠状态记在 localStorage）。
  「设置项」不进功能区——它们只进搜索索引，否则功能区会被 10 多条设置项淹掉。
- **舞台（中间）**：仍然是原来的页面模块（首页 / 版本库 / 下载站 / Mod 仓 / 素材舱 / 存档匣 /
  联机 / 开服 / 语音 / 设置 / 关于），`app.js` 的路由与数据流一行没改，换的只是外壳。
- **遥测（独立窗，`kind=tele`）**：1.2 秒采样一次，折线是 CPU / 内存历史，下面是四条竖排进度
  （CPU / MEM / DISK / NET）与主机 / 核心 / 进程 / 运行时长。主窗顶栏的「遥测」按钮开窗。
- **日志流（独立窗，`kind=trace`）**：读 `data/logs/launcher.log` 尾部 200 行，1.5 秒刷新，
  默认跟随最新，可以「清空显示」但不动文件。主窗顶栏的「日志流」按钮开窗。

> 拆窗前的旧结构（右栏遥测 + 底栏 TRACE）已经删干净，`deck.html` 里不再有 `.deck-tele` /
> `.deck-ticker` 这两个区块；验收脚本 `tools/uicheck-split.mjs` 会断言它们为 0，防止又长回来。

## 搜索栏

一个输入框吃四种输入，命中后直接跳页或开面板：

| 输入 | 例子 | 说明 |
|---|---|---|
| 中文 | `联机`、`内存` | 直接子串匹配 label / 英文名 / 关键词 |
| 全拼连写 | `qidong`、`neicun` | 拼音表由 Unihan 生成，运行期不联网 |
| 拼音分词 | `qi dong`、`nei cun` | **每个字的拼音之间加空格**，按音节逐段匹配 |
| 首字母 | `qd`、`rj` | 每个汉字取首字母 |
| 英文 | `memory`、`easytier`、`lan` | 大小写不敏感 |

- 设置类条目排在整页条目前面：搜「内存」先给「最大内存」这一行，回车直接滚到那一行并闪一下。
- `Ctrl+K` 或 `/` 聚焦搜索，`↑↓` 选，`Enter` 打开，`Esc` 关掉。

拼音数据在 `src/renderer/js/ui/pinyin-data.js`，由 `tools/gen-pinyin-data.py` 从
`/usr/share/unicode/Unihan_Readings.txt.bz2`（kHanyuPinlu 频率序 + kMandarin）生成：
910 个汉字、无声调、多音字最多 3 个读音、17 KB。要加新界面文案后重新生成一次即可：

```bash
python3 tools/gen-pinyin-data.py          # 重新扫 src/renderer + src/main 里的汉字
python3 tools/gen-pinyin-data.py --stats  # 只看覆盖率
```

## 独立面板：系统状态 / 软件日志 / 软件状态 / 遥测 / 日志流

这三块**不在主窗口里**，各自是一个独立小窗（`panel.html?kind=…`），可以拖到副屏一直开着：

| 面板 | 内容 | 刷新 |
|---|---|---|
| 系统状态 `status` | CPU / 内存 / 磁盘 / 网络四块大数字 + 折线 + 主机/核心/进程/运行时长 | 1.2 秒 |
| 软件日志 `logs` | `launcher.log` 尾部 400 行，INFO/WARN/ERROR 过滤、跟随最新、打开日志文件 | 2 秒 |
| 软件状态 `app` | 版本、运行时、路径、当前配置、连接状态、已打开的面板 | 5 秒 + 手动刷新 |
| 遥测 `tele` | CPU/MEM/DISK/NET 竖条 + 折线 + 主机/核心/进程/运行时长（从主窗右栏搬出来的） | 1.2 秒 |
| 日志流 `trace` | `launcher.log` 尾部 200 行，跟随最新 / 清空显示（从主窗底栏搬出来的） | 1.5 秒 |

数据来自主进程 `src/main/diagnostics.js`（`os` / `fs.statfs` / `process.cpuUsage` / `/proc/net/dev`
/ `net.connect`），不 shell 出去调 `top`/`df`，Windows 与 Linux 行为一致（取不到的字段显示「—」）。

## 背景数据流

`src/renderer/js/ui/stream.js` 的 `DataStream` 把**真实日志**切成单字往背景里流，
日志空了才回落到十六进制噪声——所以你看到的字确实是启动器刚干过的事。
只在窗口可见时跑（`visibilitychange`），30 fps 上限，尊重 `prefers-reduced-motion`。

## 相关文件

```
src/renderer/deck.html              新外壳（主窗口）
src/renderer/css/deck.css           外壳样式 + 页面压平覆盖层
src/renderer/js/deck.js             功能区树 / 搜索 / 遥测 / 日志流 / 面板调用
src/renderer/js/ui/registry.js      面板注册表（功能区、搜索、面板窗口的唯一数据源）
src/renderer/js/ui/pinyin.js        搜索内核（中文 / 拼音 / 分词 / 首字母 / 英文）
src/renderer/js/ui/pinyin-data.js   字符→拼音表（生成物，别手改）
src/renderer/js/ui/stream.js        数据流画布 + 遥测折线
src/renderer/panel.html             独立面板窗口（kind=status|logs|app|tele|trace）
tools/uicheck-split.mjs             拆窗验收：CDP 点按钮 → xprop 数窗口 → 逐窗截图（17 项）
src/renderer/css/panel.css          面板样式
src/renderer/js/panel.js            三种面板的渲染
src/main/diagnostics.js             采样 / 日志尾部 / TCP 探测
src/main/windows.js                 Deck 主窗 + 面板窗口管理
```

老界面 `index.html` 保留，`config.json` 里把 `uiVariant` 设成 `classic` 就回到旧版。

## 截图怎么来的（没有 Windows 也能看）

Kali 上跑不了 Windows 版 Electron，所以用一个假 `window.aurostrand` 喂数据、headless Chromium 截图：

```bash
bash tools/preview/shoot.sh              # 全套：home search settings easytier panel-status panel-logs panel-app
bash tools/preview/shoot.sh home search  # 只出指定场景
```

产物在 `docs/screenshots/deck-*.png` 与 `panel-*.png`。脚本会临时把 `tools/preview/mock-api.js`
拷成 `src/renderer/preview-mock.js`、生成 `preview-deck.html` / `preview-panel.html`，截完删干净，
真实页面文件不动。无头 Chromium 的软件渲染对长动画会丢帧，所以截图时注入一段「关动画」样式。

## 已知边界

- **真机没跑过**：Linux 上的 `node_modules/electron` 是 Windows 产物（`dist/electron.exe`），
  本次只做了静态语法检查 + 单元测试 + 浏览器渲染截图。Windows 上 `npm start` 才是第一次真跑。
- **动画相关的渲染差异**：无头软件渲染会把「长动画 + 大面积渐变」整帧丢掉；真实 GPU 环境未见此问题，
  但这也说明背景画布与雷达扫掠在低端机上值得再压一压（后续可加「低功耗模式」）。
- **EasyTier 二进制没装**：面板与 IPC 都通了，`tools/easytier/` 放好 `easytier-core` + `easytier-cli` 才算真能用。
