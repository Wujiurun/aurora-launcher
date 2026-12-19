import test from 'node:test';
import assert from 'node:assert';

import {
  BITRATE,
  CODEC,
  FRAME_MS,
  FRAME_SAMPLES,
  SAMPLE_RATE,
  VoiceJitter,
  adaptBitrate,
  parseFrame,
  pcm16Bytes,
  seqGap,
  wrapFrame,
} from '../src/renderer/js/voice/jitter.js';

test('帧封装：Opus 与 PCM16 都带标记和序号，拆回来完全一致', () => {
  const opusPayload = new Uint8Array([9, 8, 7, 6, 5]);
  const opus = wrapFrame(CODEC.opus, 0x1234, opusPayload);
  assert.equal(opus.length, 3 + opusPayload.length);
  assert.equal(opus[0], CODEC.opus);
  const parsedOpus = parseFrame(opus);
  assert.equal(parsedOpus.codec, CODEC.opus);
  assert.equal(parsedOpus.seq, 0x1234);
  assert.equal(parsedOpus.legacy, false);
  assert.deepEqual([...parsedOpus.payload], [...opusPayload]);

  const pcm = wrapFrame(CODEC.pcm16, 65535, new Uint8Array([1, 2, 3]));
  const parsedPcm = parseFrame(pcm);
  assert.equal(parsedPcm.codec, CODEC.pcm16);
  assert.equal(parsedPcm.seq, 65535);
  assert.deepEqual([...parsedPcm.payload], [1, 2, 3]);
});

test('旧客户端发的裸 PCM16 被识别成 legacy，不能当 Opus 解', () => {
  const raw = new Uint8Array(640);
  raw[0] = 0x11;
  raw[1] = 0x22;
  const frame = parseFrame(raw);
  assert.equal(frame.legacy, true);
  assert.equal(frame.codec, CODEC.pcm16);
  assert.equal(frame.payload.length, 640, '整段都是音频，不能被切掉 3 字节');
});

test('序号跳变能算出丢了几帧，乱序包不算丢', () => {
  assert.equal(seqGap(null, 5), 0);
  assert.equal(seqGap(5, 6), 0);
  assert.equal(seqGap(5, 5), 0, '重复包不算丢');
  assert.equal(seqGap(5, 8), 2);
  assert.equal(seqGap(65535, 1), 1, '序号回绕要连续');
  assert.equal(seqGap(10, 3), 0, '旧包晚到不能算丢帧');
});

test('PCM16 转换把超范围样本夹住，不溢出', () => {
  const bytes = pcm16Bytes(new Float32Array([0, 2, -2, 0.5]));
  const out = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
  assert.equal(out[0], 0);
  assert.equal(out[1], 32767);
  assert.equal(out[2], -32768);
  assert.equal(out[3], 16383);
});

test('抖动缓冲：稳定到达时目标延迟停在最小值', () => {
  const jitter = new VoiceJitter();
  for (let i = 0; i < 60; i += 1) jitter.noteArrival(i * FRAME_MS);
  assert.equal(jitter.stats().jitterMs, 0);
  assert.equal(jitter.targetMs, jitter.minMs);
});

test('抖动缓冲：到达间隔忽长忽短时目标延迟自动抬高', () => {
  const jitter = new VoiceJitter();
  let now = 0;
  for (let i = 0; i < 80; i += 1) {
    now += i % 2 === 0 ? FRAME_MS : FRAME_MS * 2;
    jitter.noteArrival(now);
  }
  const stats = jitter.stats();
  assert.ok(stats.jitterMs > 5, `抖动估计应大于 5ms，实际 ${stats.jitterMs}`);
  assert.ok(stats.targetMs > jitter.minMs, `目标延迟应高于 ${jitter.minMs}ms，实际 ${stats.targetMs}`);
  assert.ok(stats.targetMs <= jitter.maxMs);
});

test('抖动缓冲：断流会加惩罚、稳定 5 秒后慢慢回落', () => {
  const jitter = new VoiceJitter();
  for (let i = 0; i < 30; i += 1) jitter.noteArrival(i * FRAME_MS);
  const base = jitter.targetMs;
  jitter.noteUnderrun(600);
  assert.equal(jitter.stats().underruns, 1);
  assert.equal(jitter.targetMs, base + 25, '断流一次抬 25ms');
  // 断流后 6 秒仍在正常收帧 → 惩罚开始衰减
  jitter.noteArrival(6600);
  assert.ok(jitter.targetMs < base + 25, '稳定后惩罚要回落，不能永久抬高延迟');
});

test('抖动缓冲：连续断流不会把目标延迟顶过上限', () => {
  const jitter = new VoiceJitter({ maxMs: 200 });
  for (let i = 0; i < 40; i += 1) jitter.noteUnderrun(i * 100);
  assert.equal(jitter.targetMs, 200);
});

test('码率决策：抖动/断流时降档，链路干净时升档，永远在区间内', () => {
  const low = adaptBitrate(24000, { jitterMs: 90, underruns: 2 });
  assert.ok(low < 24000, `应降档，实际 ${low}`);
  assert.ok(low >= BITRATE.min);

  const high = adaptBitrate(24000, { jitterMs: 5, underruns: 0, lateDrops: 0 });
  assert.ok(high > 24000, `应升档，实际 ${high}`);
  assert.ok(high <= BITRATE.max);

  assert.equal(adaptBitrate(1, { jitterMs: 0 }), BITRATE.min + BITRATE.step / 2, '低于下限先拉回下限再升档');
  assert.equal(adaptBitrate(1, { jitterMs: 100 }), BITRATE.min, '低到离谱时降档也不能低于下限');
  assert.equal(adaptBitrate(999999, { jitterMs: 100 }), BITRATE.max - BITRATE.step, '超上限先去上限再降');
});

test('采样常量与帧长对齐：20ms = 960 样本 @48k', () => {
  assert.equal(SAMPLE_RATE, 48000);
  assert.equal(FRAME_MS, 20);
  assert.equal(FRAME_SAMPLES, 960);
});
