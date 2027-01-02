'use strict';

const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const { LanScanner, encodeBeacon, parseBeacon, LAN_GROUP, LAN_PORT } = require('../src/main/launcher/lan');

const silentLogger = { info() {}, warn() {}, error() {} };

test('联机广播编码/解码往返', () => {
  const text = encodeBeacon({ id: 'abc12345', kind: 'voice', port: 25919, room: '7788', name: '我的房间' });
  assert.ok(text.startsWith('[AUROSTRAND]'));
  assert.ok(text.endsWith('[/AUROSTRAND]'));
  const parsed = parseBeacon(text);
  assert.equal(parsed.id, 'abc12345');
  assert.equal(parsed.kind, 'voice');
  assert.equal(parsed.port, 25919);
  assert.equal(parsed.room, '7788');
  assert.equal(parsed.name, '我的房间');
});

test('广播缺少端口直接拒绝', () => {
  assert.throws(() => encodeBeacon({ kind: 'voice' }), /端口/);
  assert.throws(() => encodeBeacon({ port: 70000 }), /端口/);
});

test('非法/无关的广播不被当成联机包', () => {
  assert.equal(parseBeacon(''), null);
  assert.equal(parseBeacon('[MOTD]x[/MOTD][AD]25565[/AD]'), null);
  assert.equal(parseBeacon('[AUROSTRAND]{bad json}[/AUROSTRAND]'), null);
  assert.equal(parseBeacon('[AUROSTRAND]{"v":2,"port":25565}[/AUROSTRAND]'), null);
  assert.equal(parseBeacon('[AUROSTRAND]{"v":1,"port":0}[/AUROSTRAND]'), null);
  assert.equal(parseBeacon('[AUROSTRAND]{"v":1,"port":25565}'), null);
});

test('旧版 [AURORA] 广播仍能解析（新旧版本可以互相发现）', () => {
  const legacy =
    '[AURORA]{"v":1,"id":"old1","kind":"voice","port":25919,"room":"1234","name":"旧版"}' + '[/AURORA]';
  const parsed = parseBeacon(legacy);
  assert.equal(parsed.id, 'old1');
  assert.equal(parsed.kind, 'voice');
  assert.equal(parsed.port, 25919);
  assert.equal(parseBeacon('[AURORA]{"v":1,"port":0}[/AURORA]'), null);
});

test('超长字段被截断，不会撑爆广播包', () => {
  const parsed = parseBeacon(encodeBeacon({ port: 25565, name: 'x'.repeat(500), room: 'r'.repeat(100) }));
  assert.ok(parsed.name.length <= 60);
  assert.ok(parsed.room.length <= 32);
});

test('扫描器：收到别人的广播会记录，过期会清掉', async () => {
  const scanner = new LanScanner({ logger: silentLogger });
  scanner.start();
  await new Promise((r) => setTimeout(r, 200));

  // 直接调用内部处理逻辑，避免依赖真实组播（CI/多网卡环境不一定有）
  const beacon = encodeBeacon({ id: 'peer0001', kind: 'server', port: 25577, name: '同学的服' });
  scanner.socket.emit('message', Buffer.from(beacon, 'utf8'), { address: '192.168.1.33', port: LAN_PORT });
  const list = scanner.listSessions();
  assert.equal(list.length, 1);
  assert.equal(list[0].address, '192.168.1.33');
  assert.equal(list[0].port, 25577);
  assert.equal(list[0].kind, 'server');

  // 自己发的包不记录
  const mine = encodeBeacon({ id: scanner.instanceId, kind: 'voice', port: 25919 });
  scanner.socket.emit('message', Buffer.from(mine, 'utf8'), { address: '192.168.1.10', port: LAN_PORT });
  assert.equal(scanner.listSessions().length, 1);

  // 过期清掉
  const item = scanner.sessions.values().next().value;
  item.lastSeen = Date.now() - 60000;
  scanner._prune();
  assert.equal(scanner.listSessions().length, 0);

  scanner.stop();
});

test('扫描器：广播关闭后不再发送', async () => {
  const scanner = new LanScanner({ logger: silentLogger });
  scanner.start();
  await new Promise((r) => setTimeout(r, 200));
  const sent = [];
  const origSend = scanner.socket.send.bind(scanner.socket);
  scanner.socket.send = (buf, off, len, port, addr, cb) => {
    sent.push({ port, addr, text: buf.toString('utf8', off, off + len) });
    if (cb) cb(null);
    return true;
  };

  scanner.startAnnounce({ kind: 'voice', port: 25919, room: '1234' });
  // 多播 + 全网广播，多网卡机器上每块网卡再加一条定向广播
  assert.ok(sent.length >= 2, '启动后应立刻至少各播一次');
  const addrs = sent.map((s) => s.addr);
  assert.ok(addrs.includes(LAN_GROUP), '要发多播');
  assert.ok(addrs.includes('255.255.255.255'), '要发全网广播');
  assert.ok(sent.every((s) => s.port === LAN_PORT));
  assert.ok(sent.every((s) => s.text.includes('25919')));

  scanner.stopAnnounce();
  const before = sent.length;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(sent.length, before, '停止后不应再发');

  scanner.stop();
  scanner.socket = null;
  assert.ok(origSend);
});
