# 语音 / 弱网实测台（tools/vm-lab）

本目录是「在宿主机上可复现」的实验工具，不随安装包分发。

## 为什么不用 OpenWrt + tc netem

语音走 WebSocket(TCP)，需要模拟的是**延迟 / 抖动 / 带宽**这三件事。用本地 TCP 代理可以精确控制、
随时复现，也不用额外起一台 Linux 路由 VM（这台宿主的 Hyper-V 在回退家庭版后会失效）。
真正需要 UDP 丢包 / 令牌桶的跨端实验，等有独立 Linux 机器再做，结论不要混用。

## 1. 生成测试语音

Chromium 的假麦克风默认接近静音，Opus 会走 DTX，帧小到看不出码率，所以要给它一个有声文件：

```powershell
node tools/vm-lab/make-speech-wav.js
# 产出 data/vm-lab/speech-48k.wav（12 秒，48 kHz 单声道）
```

## 2. 起损伤代理

```powershell
node tools/vm-lab/netem.js --listen=28130 --target=127.0.0.1:25919 `
  --delay=120 --jitter=40 --report=data/vm-lab/voice-opus.jsonl --label=opus
```

- `--delay` 单向延迟（毫秒），往返就是 2 倍
- `--jitter` 额外随机延迟上限
- `--bandwidth` 每方向限速（kbps，省略或 0 表示不限）
- `--stall-every` / `--stall-for` 周期性卡顿
- `--report` 每秒一行 JSON：`upBps` / `downBps` / 各类计数

## 3. 两个启动器实例联调

单实例锁会挡住第二个进程，用 `--user-data=` 给第二个实例单独的配置目录：

```powershell
# 房主（直接监听 25919）
.\node_modules\.bin\electron.cmd . --use-fake-device-for-media-stream --use-fake-ui-for-media-stream `
  "--use-file-for-fake-audio-capture=$PWD\data\vm-lab\speech-48k.wav" `
  --voice-mode=host --voice-room=LAB1 --voice-hold-ms=34000 `
  --voice-screenshot=data\lab\opus-host.png

# 加入方（走代理 28130，被注入 120ms 延迟）
.\node_modules\.bin\electron.cmd . --user-data=D:\vm-lab-check\voice-join-profile `
  --use-fake-device-for-media-stream --use-fake-ui-for-media-stream `
  "--use-file-for-fake-audio-capture=$PWD\data\vm-lab\speech-48k.wav" `
  --voice-mode=join --voice-room=LAB1 --voice-host=127.0.0.1 --voice-port=28130 `
  --voice-hold-ms=12000 --voice-screenshot=data\lab\opus-join.png
```

`--voice-codec=pcm` 可以强制回落 PCM16，用来做带宽对照。

## 4. 看结果

- 语音窗口里那一行「语音链路：Opus X kbps · 抖动 Y ms · 缓冲 Z ms」就是实时状态
- `data/vm-lab/voice-*.jsonl` 里的 `upBps` / `downBps` 是代理实测的字节数

参考值（2026-11-21，本机，120 ms + 40 ms 抖动）：

| 场景 | 上行字节 | 链路显示 |
| --- | --- | --- |
| Opus（默认） | 2.1–3.9 KB/s（约 17–31 kbps） | Opus 12–28 kbps，缓冲 85–90 ms |
| 强制 PCM16 | 32–33 KB/s（约 257 kbps） | PCM16 256 kbps，缓冲 90 ms |
