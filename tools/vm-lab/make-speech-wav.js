'use strict';

/**
 * 生成一段「像人说话」的 48 kHz 单声道 WAV，给 Chromium 的
 * --use-file-for-fake-audio-capture 用，这样弱网实测里两个实例都有
 * 真实电平的音频流，而不是接近静音导致 Opus 走 DTX（帧小到看不出码率）。
 */

const fs = require('fs');
const path = require('path');

const rate = 48000;
const seconds = 12;
const total = rate * seconds;
const data = Buffer.alloc(total * 2);
let seed = 12345;
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

for (let i = 0; i < total; i += 1) {
  const t = i / rate;
  // 音节包络：每 0.28 秒一个「音节」，避免纯正弦被 Opus 压得太狠
  const syllable = Math.max(0, Math.sin(2 * Math.PI * t * 3.4));
  const env = syllable * (0.55 + 0.45 * Math.sin(2 * Math.PI * t * 1.1));
  const base = 180 + 60 * Math.sin(2 * Math.PI * t * 0.7);
  let sample = 0;
  sample += 0.45 * Math.sin(2 * Math.PI * base * t);
  sample += 0.3 * Math.sin(2 * Math.PI * (base * 2.4) * t);
  sample += 0.15 * Math.sin(2 * Math.PI * (base * 3.9) * t);
  sample += 0.12 * (rand() * 2 - 1);
  const v = Math.max(-1, Math.min(1, sample * env * 0.7));
  data.writeInt16LE(Math.round(v * 32767), i * 2);
}

const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + data.length, 4);
header.write('WAVE', 8);
header.write('fmt ', 12);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(rate, 24);
header.writeUInt32LE(rate * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(data.length, 40);

const out = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'data', 'vm-lab', 'speech-48k.wav'));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([header, data]));
console.log(`已生成 ${out}（${(fs.statSync(out).size / 1024 / 1024).toFixed(2)} MB，${seconds}s）`);
