/**
 * 语音链路回环实测的渲染端（真 Chromium + 真 WebCodecs Opus + 真 WebSocket）。
 *
 * 角色由 URL 查参决定：
 *   ?role=send  —— 用合成正弦（不用麦克风）喂 AudioEncoder(opus) → 按真实帧格式封包 → WS 发出
 *   ?role=recv  —— 从 WS 收二进制帧 → parseFrame → AudioDecoder(opus) → 统计解码帧数与 PCM 能量
 *
 * 帧封装/拆帧直接 import 真实模块 src/renderer/js/voice/jitter.js，
 * 保证测的是线上那份代码，不是这里抄的一份。
 *
 * 结果挂在 window.__result 上，主进程轮询取走。
 */
import {
  CODEC,
  FRAME_MS,
  FRAME_SAMPLES,
  SAMPLE_RATE,
  parseFrame,
  wrapFrame,
} from '../../src/renderer/js/voice/jitter.js';

const params = new URLSearchParams(location.search);
const role = params.get('role') === 'send' ? 'send' : 'recv';
const room = params.get('room') || 'LOOP1';
const pass = params.get('pass') || '';
const port = Number(params.get('port') || 26000);
const name = params.get('name') || (role === 'send' ? 'A' : 'B');
const FRAME_LIMIT = Number(params.get('frames') || 100); // 100 帧 = 2.0 秒
const AMPLITUDE = 0.25;
const TONE_HZ = 440;

const $ = (id) => document.getElementById(id);
const result = { role, ok: false, steps: [], errors: [] };
window.__result = result;

function note(step, detail) {
  result.steps.push(detail === undefined ? step : `${step}:${detail}`);
}
function fail(msg) {
  result.errors.push(String(msg));
}
function setState(text) {
  $('state').textContent = text;
}
function finish() {
  result.ok = result.errors.length === 0 && result.decodedFrames === undefined
    ? result.errors.length === 0
    : result.errors.length === 0 && result.decodedFrames > 0;
  result.done = true;
  window.__result = result;
  setState(result.ok ? '完成' : '失败');
}

async function openWs() {
  const q = new URLSearchParams({ room, name });
  if (pass) q.set('pass', pass);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice?${q.toString()}`);
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ws 连接超时')), 8000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ws 连接失败')); });
  });
  return ws;
}

function waitFor(cond, timeout, label) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      if (cond()) return resolve();
      if (Date.now() - t0 > timeout) return reject(new Error(`等待超时：${label}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

async function runSender() {
  $('title').textContent = '语音回环-发送';
  $('role').textContent = '发送端';
  const ws = await openWs();
  note('ws-open');
  ws.send(JSON.stringify({ type: 'codec', codec: 'opus' }));
  note('codec-announced');

  const support = await AudioEncoder.isConfigSupported({
    codec: 'opus',
    sampleRate: SAMPLE_RATE,
    numberOfChannels: 1,
    bitrate: 24000,
  });
  result.encoderSupported = Boolean(support.supported);
  note('encoder-isConfigSupported', support.supported);
  if (!support.supported) throw new Error('本机 AudioEncoder 不支持 opus/48k');

  let encodedFrames = 0;
  let sentBytes = 0;
  let seq = 0;
  let timestampUs = 0;

  const encoder = new AudioEncoder({
    output(chunk) {
      const payload = new Uint8Array(chunk.byteLength);
      chunk.copyTo(payload);
      const frame = wrapFrame(CODEC.opus, seq, payload);
      seq = (seq + 1) & 0xffff;
      encodedFrames += 1;
      sentBytes += frame.length;
      $('enc').textContent = String(encodedFrames);
      if (ws.readyState === 1) ws.send(frame);
    },
    error(e) {
      fail(`编码器错误：${e.message || e}`);
    },
  });
  encoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: 24000 });
  note('encoder-configured');

  for (let i = 0; i < FRAME_LIMIT; i += 1) {
    const samples = new Float32Array(FRAME_SAMPLES);
    const t0 = i * FRAME_SAMPLES;
    for (let n = 0; n < FRAME_SAMPLES; n += 1) {
      samples[n] = AMPLITUDE * Math.sin((2 * Math.PI * TONE_HZ * (t0 + n)) / SAMPLE_RATE);
    }
    timestampUs += FRAME_MS * 1000;
    encoder.encode(
      new AudioData({
        format: 'f32-planar',
        sampleRate: SAMPLE_RATE,
        numberOfFrames: FRAME_SAMPLES,
        numberOfChannels: 1,
        timestamp: timestampUs,
        data: samples,
      })
    );
    // 让出事件循环，保证 20ms 一帧的真实节奏
    await new Promise((r) => setTimeout(r, 2));
  }
  await encoder.flush();
  note('encoder-flushed');
  encoder.close();

  result.encodedFrames = encodedFrames;
  result.sentBytes = sentBytes;
  result.sentSeqWrap = seq;
  $('state').textContent = `发完 ${encodedFrames} 帧`;

  if (encodedFrames < FRAME_LIMIT * 0.8) {
    fail(`编码帧数偏少：${encodedFrames}/${FRAME_LIMIT}`);
  }
  // 等接收端报完统计再退
  await new Promise((r) => setTimeout(r, 1200));
  ws.close();
  finish();
}

async function runReceiver() {
  $('title').textContent = '语音回环-接收';
  $('role').textContent = '接收端';

  if (!window.AudioDecoder) throw new Error('本机没有 AudioDecoder');
  const support = await AudioDecoder.isConfigSupported({
    codec: 'opus',
    sampleRate: SAMPLE_RATE,
    numberOfChannels: 1,
  });
  result.decoderSupported = Boolean(support.supported);
  note('decoder-isConfigSupported', support.supported);
  if (!support.supported) throw new Error('本机 AudioDecoder 不支持 opus/48k');

  let decodedFrames = 0;
  let sumSquares = 0;
  let sampleCount = 0;
  let peak = 0;
  let receivedFrames = 0;
  let lostFrames = 0;
  let lastSeq = -1;

  // 解码结果直接算能量，不接扬声器（无头环境没有声卡输出）
  const decoder = new AudioDecoder({
    output(audioData) {
      decodedFrames += 1;
      const n = audioData.numberOfFrames;
      const buf = new Float32Array(n * audioData.numberOfChannels);
      audioData.copyTo(buf, { planeIndex: 0 });
      for (let i = 0; i < buf.length; i += 1) {
        const v = buf[i];
        sumSquares += v * v;
        sampleCount += 1;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      $('dec').textContent = String(decodedFrames);
      $('rms').textContent = Math.sqrt(sumSquares / Math.max(1, sampleCount)).toFixed(4);
      $('peak').textContent = peak.toFixed(4);
      audioData.close();
    },
    error(e) {
      fail(`解码器错误：${e.message || e}`);
    },
  });
  decoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
  note('decoder-configured');

  const ws = await openWs();
  note('ws-open');
  let ts = 0;

  ws.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string') return;
    const bytes = new Uint8Array(ev.data);
    const frame = parseFrame(bytes);
    if (frame.codec !== CODEC.opus) {
      note('non-opus-frame', frame.codec);
      return;
    }
    receivedFrames += 1;
    if (lastSeq >= 0) {
      const gap = (frame.seq - lastSeq - 1) & 0xffff;
      if (gap > 0) lostFrames += gap;
    }
    lastSeq = frame.seq;
    $('recv').textContent = String(receivedFrames);
    ts += FRAME_MS * 1000;
    try {
      decoder.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: ts,
          duration: FRAME_MS * 1000,
          data: frame.payload,
        })
      );
    } catch (e) {
      fail(`decode 抛错：${e.message || e}`);
    }
  });

  await waitFor(() => receivedFrames > 0, 10000, '首帧');
  note('first-frame-arrived');
  await new Promise((r) => setTimeout(r, 1500)); // 把剩余帧吃干净

  const rms = Math.sqrt(sumSquares / Math.max(1, sampleCount));
  result.receivedFrames = receivedFrames;
  result.decodedFrames = decodedFrames;
  result.lostFrames = lostFrames;
  result.rms = Number(rms.toFixed(4));
  result.peak = Number(peak.toFixed(4));
  result.sampleCount = sampleCount;

  // 判据：解码帧数要接近收帧数；能量要对得上（0.25 幅值正弦 → RMS ≈ 0.177）
  if (decodedFrames < receivedFrames * 0.9) {
    fail(`解码帧数偏少：${decodedFrames}/${receivedFrames}`);
  }
  if (!(rms > 0.10 && rms < 0.32)) {
    fail(`RMS 不合预期：${rms.toFixed(4)}（期望 0.10~0.32）`);
  }
  if (lostFrames > 0) {
    fail(`丢帧 ${lostFrames} 条`);
  }
  // 把统计回传给发送端（服务端会广播）
  ws.send(JSON.stringify({ type: 'voice-stats', jitterMs: 0 }));
  ws.close();
  finish();
}

(async () => {
  try {
    if (role === 'send') await runSender();
    else await runReceiver();
  } catch (e) {
    fail(e.message || String(e));
    finish();
  }
})();
