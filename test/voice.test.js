'use strict';

const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { VoiceServer } = require('../src/main/voice/server');

const silentLogger = { info() {}, warn() {}, error() {} };

function waitMessage(ws, type, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`timeout waiting ${type}`));
    }, timeout);
    const onMessage = (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString());
      if (msg.type === type) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(msg);
      }
    };
    ws.on('message', onMessage);
  });
}

test('voice server relays audio and state', async (t) => {
  const server = new VoiceServer({ logger: silentLogger });
  const status = await server.start({ port: 28124, room: 'TEST1', password: 'pw' });
  t.after(async () => server.stop());
  assert.equal(status.running, true);

  const a = new WebSocket('ws://127.0.0.1:28124/voice?room=TEST1&pass=pw&name=A');
  const welcomeA = await waitMessage(a, 'welcome');
  assert.equal(welcomeA.peers.length, 0);

  const b = new WebSocket('ws://127.0.0.1:28124/voice?room=TEST1&pass=pw&name=B');
  const welcomeB = await waitMessage(b, 'welcome');
  assert.equal(welcomeB.peers.length, 1);

  const join = await waitMessage(a, 'peer-join');
  assert.equal(join.peer.name, 'B');

  const audio = new Promise((resolve) => b.once('message', (data, isBinary) => resolve({ len: data.length, isBinary })));
  a.send(Buffer.from([1, 2, 3, 4, 5]));
  assert.deepEqual(await audio, { len: 5, isBinary: true });

  b.send(JSON.stringify({ type: 'speaking', value: true }));
  const stateMsg = await waitMessage(a, 'peer-state');
  assert.equal(stateMsg.speaking, true);

  a.close();
  b.close();
});

test('voice server rejects wrong room', async (t) => {
  const server = new VoiceServer({ logger: silentLogger });
  await server.start({ port: 28125, room: 'ROOM1' });
  t.after(async () => server.stop());
  const ws = new WebSocket('ws://127.0.0.1:28125/voice?room=WRONG&name=X');
  const error = await waitMessage(ws, 'error');
  assert.match(error.message, /房间号/);
  ws.close();
});

function connect(port, room, name) {
  return new WebSocket(`ws://127.0.0.1:${port}/voice?room=${room}&name=${name}`);
}

test('编解码能力会广播给对端，welcome 里也带上已有成员的码流', async (t) => {
  const server = new VoiceServer({ logger: silentLogger });
  await server.start({ port: 28126, room: 'CODEC', password: '' });
  t.after(async () => server.stop());

  const a = connect(28126, 'CODEC', 'A');
  await waitMessage(a, 'welcome');
  const b = connect(28126, 'CODEC', 'B');
  const welcomeB = await waitMessage(b, 'welcome');
  assert.equal(welcomeB.peers[0].codec, null, '还没声明能力时不能假装是 Opus');

  a.send(JSON.stringify({ type: 'codec', codec: 'opus' }));
  const codecAtB = await waitMessage(b, 'peer-codec');
  assert.equal(codecAtB.codec, 'opus');

  b.send(JSON.stringify({ type: 'codec', codec: 'pcm' }));
  const codecAtA = await waitMessage(a, 'peer-codec');
  assert.equal(codecAtA.codec, 'pcm', '只声明 PCM 的对端要如实转发');

  a.close();
  b.close();
});

test('接收侧统计会转发给发送侧，数值被夹紧、不回显给自己', async (t) => {
  const server = new VoiceServer({ logger: silentLogger });
  await server.start({ port: 28127, room: 'STATS', password: '' });
  t.after(async () => server.stop());

  const a = connect(28127, 'STATS', 'A');
  await waitMessage(a, 'welcome');
  const b = connect(28127, 'STATS', 'B');
  await waitMessage(b, 'welcome');
  await waitMessage(a, 'peer-join');

  const echoed = [];
  a.on('message', (data, isBinary) => {
    if (!isBinary) {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'voice-stats') echoed.push(msg);
    }
  });
  b.on('message', (data, isBinary) => {
    if (!isBinary) {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'voice-stats') echoed.push(msg);
    }
  });

  b.send(
    JSON.stringify({
      type: 'voice-stats',
      jitterMs: 42.4,
      targetMs: -5,
      underruns: '3',
      lateDrops: 1e9,
    })
  );
  const stats = await waitMessage(a, 'voice-stats');
  assert.equal(stats.jitterMs, 42);
  assert.equal(stats.targetMs, 0, '负数被夹到 0');
  assert.equal(stats.underruns, 3);
  assert.equal(stats.lateDrops, 100000, '异常大值也要夹紧');

  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(echoed.length, 1, '统计只转发给对端，不回显给自己');

  a.close();
  b.close();
});

test('带标记的音频帧能原样透传，序号字节不被改', async (t) => {
  const server = new VoiceServer({ logger: silentLogger });
  await server.start({ port: 28128, room: 'FRAME', password: '' });
  t.after(async () => server.stop());

  const a = connect(28128, 'FRAME', 'A');
  await waitMessage(a, 'welcome');
  const b = connect(28128, 'FRAME', 'B');
  await waitMessage(b, 'welcome');

  const frame = Buffer.alloc(1923);
  frame[0] = 0xa0;
  frame[1] = 0x07;
  frame[2] = 0x00;
  const received = new Promise((resolve) => b.once('message', (data, isBinary) => resolve({ data, isBinary })));
  a.send(frame);
  const got = await received;
  assert.equal(got.isBinary, true);
  assert.equal(got.data.length, frame.length);
  assert.equal(got.data[0], 0xa0);
  assert.equal(got.data[1], 0x07);

  a.close();
  b.close();
});
