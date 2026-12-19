/**
 * Linux 语音链路双实例回环实测（真 Chromium、真 WebCodecs Opus、真 WebSocket 中继）。
 *
 * 为什么需要它：`test/voice.test.js` 只在 node 里验了中继转发，没人验过
 * 「Opus 编码 → 封帧 → WS 中继 → 拆帧 → Opus 解码」这条真链在 Linux 上成不成。
 * 真机双人通话要两台机器 + 麦克风；这里用合成正弦代替麦克风，两个窗口代替两台机器，
 * 把除「声卡输出/采集」以外的全链都跑真。
 *
 * 用法（无显示器也要 X，见 tools/voice-loopback/run-linux.sh）：
 *   xvfb-run -a <electron> --no-sandbox tools/voice-loopback/main.cjs
 *
 * 退出码 0 = 两端都 ok 且数字合理。
 */
'use strict';

const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { VoiceServer } = require('../../src/main/voice/server.js');

const PORT = Number(process.argv.find((a) => a.startsWith('--port='))?.split('=')[1] || 26000);
const ROOM = 'LOOP1';
const FRAMES = 100; // 2.0 秒语音

const log = {
  info: (m) => console.log(`[voice] ${m}`),
  warn: (m) => console.log(`[voice][warn] ${m}`),
  error: (m) => console.log(`[voice][error] ${m}`),
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitResult(win, label, timeoutMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    let r = null;
    try {
      r = await win.webContents.executeJavaScript('window.__result || null');
    } catch (e) {
      throw new Error(`${label} 取结果失败：${e.message}`);
    }
    if (r && r.done) return r;
    if (Date.now() - t0 > timeoutMs) {
      // 超时也把半截状态带回来，便于判断卡在哪一步
      const partial = r ? { ...r, partial: true, timedOut: true } : { partial: true, timedOut: true };
      return partial;
    }
    await sleep(200);
  }
}

async function main() {
  const server = new VoiceServer({ logger: log });
  const status = await server.start({ port: PORT, room: ROOM, password: '' });
  console.log(`[voice] 房间 ${ROOM} 起在端口 ${status.port}`);

  const page = path.join(__dirname, 'index.html');
  const mk = (role, name, title) => {
    const win = new BrowserWindow({
      width: 520,
      height: 260,
      title,
      show: true,
      backgroundColor: '#0e1116',
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    win.loadFile(page, {
      query: { role, name, room: ROOM, port: String(status.port), frames: String(FRAMES) },
    });
    return win;
  };

  const recvWin = mk('recv', 'B', '语音回环-接收');
  const sendWin = mk('send', 'A', '语音回环-发送');

  const results = {};
  try {
    results.recv = await waitResult(recvWin, '接收端');
    results.send = await waitResult(sendWin, '发送端');
  } finally {
    const peers = server.status().peers.length;
    console.log(`[voice] 会话结束时会话内还有 ${peers} 个对端`);
    await server.stop();
  }

  console.log('==== 结果 ====');
  console.log(JSON.stringify(results, null, 2));

  const r = results.recv || {};
  const s = results.send || {};
  const checks = [
    ['发送端 AudioEncoder 支持 opus', s.encoderSupported === true],
    ['接收端 AudioDecoder 支持 opus', r.decoderSupported === true],
    ['发送端编码帧数 ≈ ' + FRAMES, (s.encodedFrames || 0) >= FRAMES * 0.8],
    ['接收端收到帧', (r.receivedFrames || 0) > 0],
    ['接收端解码帧数 ≈ 收帧数', (r.decodedFrames || 0) >= (r.receivedFrames || 0) * 0.9],
    ['解码 PCM 能量对得上（RMS 0.10~0.32）', r.rms > 0.10 && r.rms < 0.32],
    ['无丢帧', (r.lostFrames || 0) === 0],
    ['两端无报错', (s.errors || []).length === 0 && (r.errors || []).length === 0],
  ];
  let pass = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? '[ok]' : '[x] '} ${name}`);
    if (ok) pass += 1;
  }
  console.log(`==== 语音回环 ${pass}/${checks.length} ====`);

  app.exit(pass === checks.length ? 0 : 1);
}

app.disableHardwareAcceleration();
app.whenReady().then(() =>
  main().catch((e) => {
    console.error(`[voice] 失败：${e.stack || e.message}`);
    app.exit(2);
  })
);
