'use strict';

/**
 * 联机广播「恶劣网络」极限测试（协议级 + 真实本机回环投递）。
 *
 * 模拟：
 *   1) 50% 丢包（每 5 秒一播、丢一半，收端仍应能发现）
 *   2) 高延迟/抖动（随机 0~1.5s 才投递，乱序）
 *   3) 重复包（同一条重复 3 次）
 *   4) 伪造 / 垃圾 / 超长 / 半包 / 原型污染包 洪泛（5000 条）
 *   5) TTL 过期清理
 *   6) 自己发的包被忽略
 *   7) 会话上限（伪造广播刷 key 不会撑爆）
 *
 * 用法：node tools/net-harsh.js
 */

const assert = require('node:assert');
const dgram = require('dgram');
const { LanScanner, encodeBeacon, LAN_PORT } = require('../src/main/launcher/lan');

const silentLogger = { info() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  FAIL  ${name} -> ${e.message}`);
  }
}

async function main() {
  console.log(`[net-harsh] 开始 ${new Date().toLocaleTimeString()}，UDP ${LAN_PORT}`);

  const scanner = new LanScanner({ logger: silentLogger });
  scanner.start();
  await sleep(300);

  const raw = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise((resolve) => raw.bind(0, '127.0.0.1', resolve));

  // 模拟「从局域网某台机器收到一包」：直接进扫描器的收包回调。
  // 不走 127.0.0.1 真实投递，因为本机同时开着启动器实例时，
  // SO_REUSEADDR 下 4445 的 unicast 只会落到其中一个 socket，测不出协议行为。
  const PEER_IP = '192.168.1.50';
  const simulateReceive = (text, address = PEER_IP) =>
    new Promise((resolve) => {
      scanner.socket.emit('message', Buffer.from(text, 'utf8'), { address, port: LAN_PORT });
      resolve();
    });

  const sendToLocal = simulateReceive;

  // ---------- 1) 50% 丢包 + 抖动 + 重复 ----------
  console.log('\n[1] 50% 丢包 + 0~1500ms 抖动 + 每包重复一次');
  const peerBeacon = encodeBeacon({ id: 'lossy001', kind: 'voice', port: 25919, room: 'LOSSY', name: '丢包房' });
  let sent = 0;
  let delivered = 0;
  const pending = [];
  for (let i = 0; i < 20; i += 1) {
    if (Math.random() < 0.5) {
      sent += 1;
      const delay = Math.random() * 1500;
      pending.push(sleep(delay).then(async () => { await sendToLocal(peerBeacon); delivered += 1; await sendToLocal(peerBeacon); }));
    }
  }
  await Promise.all(pending);
  await sleep(500);
  const list1 = scanner.listSessions();
  check(`丢了 ${sent - delivered}/20 包后仍能发现对端`, () => {
    assert.ok(list1.some((s) => s.room === 'LOSSY'), `没发现，收到 ${list1.length} 条`);
  });

  // ---------- 2) 洪泛：伪造 / 垃圾 / 超长 / 半包 / 原型污染 ----------
  console.log('\n[2] 5000 条恶意/畸形包洪泛');
  const hostile = [
    '[AUROSTRAND]{bad json}[/AUROSTRAND]',
    '[AUROSTRAND]{"v":1,"port":0}[/AUROSTRAND]',
    '[AUROSTRAND]{"v":2,"port":25565}[/AUROSTRAND]',
    '[AUROSTRAND]{"v":1,"port":65535}[/AUROSTRAND]',
    '[AUROSTRAND]{"__proto__":{"x":1},"v":1,"port":25565}[/AUROSTRAND]',
    '[AUROSTRAND]{"constructor":{"prototype":{"y":2}},"v":1,"port":25565}[/AUROSTRAND]',
    'x'.repeat(9000),
    '[AUROSTRAND]',
    '[/AUROSTRAND]',
    Buffer.from([0xff, 0xfe, 0x00, 0x01]).toString('latin1'),
  ];
  const t0 = Date.now();
  for (let i = 0; i < 5000; i += 1) await sendToLocal(hostile[i % hostile.length]);
  const floodMs = Date.now() - t0;
  await sleep(800);
  const list2 = scanner.listSessions();
  check(`洪泛 ${floodMs}ms 内完成、扫描器不崩`, () => {
    assert.ok(scanner.sessions instanceof Map);
  });
  check(`会话数不超过上限 ${100}（实际 ${list2.length}）`, () => {
    assert.ok(list2.length <= 100, `会话数 ${list2.length} 超限`);
  });
  check('洪泛后正常广播仍能收到', () => {
    assert.ok(list2.some((s) => s.room === 'LOSSY'), '正常会话丢了');
  });

  // ---------- 3) 伪造广播不能占满会话表（刷 key 攻击） ----------
  console.log('\n[3] 用 300 个不同 id 刷会话表');
  const pending3 = [];
  for (let i = 0; i < 300; i += 1) {
    pending3.push(sendToLocal(encodeBeacon({ id: `fake${String(i).padStart(4, '0')}`, kind: 'server', port: 25565 })));
  }
  await Promise.all(pending3);
  await sleep(500);
  const list3 = scanner.listSessions();
  check(`300 条伪造会话被截到 <=100（实际 ${list3.length}）`, () => {
    assert.ok(list3.length <= 100, `会话数 ${list3.length}`);
  });
  check('真正的对端还在（不是把有用的挤掉）', () => {
    assert.ok(list3.some((s) => s.room === 'LOSSY'), 'LOSSY 会话被挤掉了');
  });

  // ---------- 4) 自己发的包必须忽略 ----------
  console.log('\n[4] 自己发的包被忽略');
  const mine = encodeBeacon({ id: scanner.instanceId, kind: 'voice', port: 25919, room: 'SELF' });
  await sendToLocal(mine);
  await sleep(300);
  const selfHit = scanner.listSessions().some((s) => s.room === 'SELF');
  check('自己的广播不进会话表', () => {
    assert.ok(!selfHit, '自己的包被记成对端了');
  });

  // ---------- 5) TTL 过期清理 ----------
  console.log('\n[5] TTL 过期清理');
  const before = scanner.listSessions().length;
  for (const item of scanner.sessions.values()) item.lastSeen = Date.now() - 60000;
  scanner._prune();
  const after = scanner.listSessions().length;
  check(`过期后会话被清空（${before} -> ${after}）`, () => {
    assert.equal(after, 0, `还剩 ${after} 条`);
  });

  // ---------- 6) 乱序：同一 key 只保留一条，后到的覆盖先到的 ----------
  console.log('\n[6] 乱序：先发 NEW1 再发 OLD1（同一 id/地址/端口）');
  await sendToLocal(encodeBeacon({ id: 'order001', kind: 'voice', port: 25919, room: 'NEW1' }));
  await sleep(120);
  await sendToLocal(encodeBeacon({ id: 'order001', kind: 'voice', port: 25919, room: 'OLD1' }));
  await sleep(300);
  const orderList = scanner.listSessions().filter((s) => s.id === 'order001');
  check(`同一 key 只保留一条（实际 ${orderList.length}）`, () => {
    assert.equal(orderList.length, 1, '出现了重复条目');
  });
  check('后到的覆盖先到的（无序列号时只能如此），不崩', () => {
    assert.equal(orderList[0]?.room, 'OLD1', `实际 room=${orderList[0]?.room}`);
  });

  raw.close();
  scanner.stop();

  // ---------- 7) 真实双通道广播仍能互通（本机回环）----------
  console.log('\n[7] 真实扫描器互发（多播 + 全网广播通道）');
  const a = new LanScanner({ logger: silentLogger });
  const b = new LanScanner({ logger: silentLogger });
  a.start();
  b.start();
  await sleep(400);
  a.startAnnounce({ kind: 'voice', port: 25919, room: 'HARSH', name: '极限房' });
  let found = null;
  for (let i = 0; i < 20 && !found; i += 1) {
    await sleep(300);
    found = b.listSessions().find((s) => s.room === 'HARSH') || null;
  }
  check('本机双进程仍能收到多播/广播', () => {
    assert.ok(found, '没收到真实广播');
  });
  a.stopAnnounce();
  a.stop();
  b.stop();

  console.log(`\n[net-harsh] 结束：PASS ${pass} / FAIL ${fail}`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('[net-harsh] 异常：', e);
  process.exit(2);
});
