/**
 * 语音链路（渲染层）的纯逻辑：帧封装、自适应抖动缓冲、码率决策。
 *
 * 放在单独模块里是为了能在 node --test 里直接跑，不用起 Electron。
 * 这里不碰 WebAudio / WebCodecs，只做数学和字节。
 *
 * 帧格式（二进制帧，WS 直接透传）：
 *   [0]      编解码器标记，0xa0 = Opus，0xa1 = PCM16 LE
 *   [1..2]   序号（uint16 小端，回绕），用来发现丢帧/乱序
 *   [3..]    负载
 *
 * 老版本启动器发的是不带头的裸 PCM16（16 kHz），parseFrame 会把它标成
 * legacy，交给调用方按 16 kHz 播，避免新旧客户端混用时直接没声音。
 */

export const SAMPLE_RATE = 48000;
export const FRAME_MS = 20;
export const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 960
export const LEGACY_SAMPLE_RATE = 16000;

export const CODEC = {
  opus: 0xa0,
  pcm16: 0xa1,
};

export const BITRATE = {
  min: 12000,
  start: 24000,
  max: 32000,
  step: 4000,
};

/** 把负载包成带标记与序号的帧。 */
export function wrapFrame(codec, seq, payload) {
  const body = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const out = new Uint8Array(3 + body.length);
  out[0] = codec === CODEC.opus ? CODEC.opus : CODEC.pcm16;
  out[1] = seq & 0xff;
  out[2] = (seq >> 8) & 0xff;
  out.set(body, 3);
  return out;
}

/**
 * 拆帧。返回 { codec, seq, payload, legacy }。
 * legacy 为真时 payload 是整段裸 PCM16（16 kHz）。
 */
export function parseFrame(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length === 0) return { codec: CODEC.pcm16, seq: 0, payload: bytes, legacy: false };
  const tag = bytes[0];
  if ((tag === CODEC.opus || tag === CODEC.pcm16) && bytes.length >= 3) {
    return {
      codec: tag,
      seq: bytes[1] | (bytes[2] << 8),
      payload: bytes.subarray(3),
      legacy: false,
    };
  }
  // 旧客户端：整段就是 PCM16 采样，没有头
  return { codec: CODEC.pcm16, seq: 0, payload: bytes, legacy: true };
}

/** 纯 PCM16 转成可发送的字节（不带头）。 */
export function pcm16Bytes(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return new Uint8Array(out.buffer);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * 自适应抖动缓冲。
 *
 * 目标延迟 = 基础值 + 2 × 到达间隔抖动（EWMA）+ 欠载惩罚，夹在 [minMs, maxMs]。
 * 收到帧时喂 noteArrival()，播放断流时喂 noteUnderrun()，帧太晚被丢时喂 noteLate()。
 * 所有时间参数都是毫秒，由调用方传，方便测试里用假时钟。
 */
export class VoiceJitter {
  constructor({ minMs = 60, maxMs = 400, frameMs = FRAME_MS } = {}) {
    this.minMs = minMs;
    this.maxMs = maxMs;
    this.frameMs = frameMs;
    this.jitterMs = 0;
    this.penaltyMs = 0;
    this.lastArrival = null;
    this.lastUnderrun = -Infinity;
    this.underruns = 0;
    this.lateDrops = 0;
    this.frames = 0;
    this._alpha = 0.125;
  }

  noteArrival(nowMs) {
    this.frames += 1;
    // 稳定一段时间后慢慢把欠载惩罚降下来，别让一次卡顿永久抬高延迟
    if (this.penaltyMs > 0 && nowMs - this.lastUnderrun > 5000) {
      this.penaltyMs = Math.max(0, this.penaltyMs - 10);
    }
    if (this.lastArrival !== null) {
      const gap = nowMs - this.lastArrival;
      // 中间空了一大段（静音/挂起）不该把抖动估上天，直接重同步
      if (gap > 0 && gap < this.frameMs * 12) {
        const deviation = Math.abs(gap - this.frameMs);
        this.jitterMs = this.jitterMs + this._alpha * (deviation - this.jitterMs);
      } else if (gap >= this.frameMs * 12) {
        this.lastArrival = nowMs;
        return this.targetMs;
      }
    }
    this.lastArrival = nowMs;
    return this.targetMs;
  }

  noteUnderrun(nowMs) {
    this.underruns += 1;
    this.lastUnderrun = nowMs;
    this.penaltyMs = Math.min(this.maxMs, this.penaltyMs + 25);
    return this.targetMs;
  }

  noteLate() {
    this.lateDrops += 1;
  }

  get targetMs() {
    const wanted = this.minMs + this.jitterMs * 2 + this.penaltyMs;
    return Math.round(clamp(wanted, this.minMs, this.maxMs));
  }

  stats() {
    return {
      targetMs: this.targetMs,
      jitterMs: Math.round(this.jitterMs),
      penaltyMs: Math.round(this.penaltyMs),
      underruns: this.underruns,
      lateDrops: this.lateDrops,
      frames: this.frames,
    };
  }
}

/**
 * 根据对端回传的接收状况决定下一档码率。
 * 抖动大或欠载多就降码率，链路干净就慢慢升回去，永远夹在 BITRATE 区间内。
 */
export function adaptBitrate(current, { jitterMs = 0, underruns = 0, lateDrops = 0 } = {}) {
  const base = clamp(Number(current) || BITRATE.start, BITRATE.min, BITRATE.max);
  const stressed = jitterMs > 70 || underruns > 0 || lateDrops > 3;
  const clean = jitterMs < 20 && underruns === 0 && lateDrops === 0;
  let next = base;
  if (stressed) next = base - BITRATE.step;
  else if (clean) next = base + BITRATE.step / 2;
  return Math.round(clamp(next, BITRATE.min, BITRATE.max) / 1000) * 1000;
}

/** 判断帧序号是否连续，返回中间缺了几帧（0 表示连续或重复/乱序）。 */
export function seqGap(prev, next) {
  if (prev === null || prev === undefined) return 0;
  const diff = (next - prev) & 0xffff;
  if (diff === 0) return 0; // 重复包
  if (diff > 0x8000) return 0; // 乱序的旧包
  return diff - 1;
}
