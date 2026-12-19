'use strict';

/**
 * UDP 投递诊断：
 *   node tools/udp-probe.js announce 20     只发不收（原始 dgram，不绑 4445）
 *   node tools/udp-probe.js listen 20      绑 4445 收广播，打印收到的条数
 * 用来判断「同一台机器上多个进程同时监听 4445 时，多播是否都能收到」。
 */

const dgram = require('dgram');
const { LanScanner, encodeBeacon, LAN_PORT, LAN_GROUP } = require('../src/main/launcher/lan');

const mode = process.argv[2] || 'listen';
const secs = Number(process.argv[3]) || 10;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function announce() {
  const sock = dgram.createSocket('udp4');
  sock.bind(() => {
    sock.setBroadcast(true);
    sock.setMulticastTTL(1);
  });
  const id = 'probe-' + Math.random().toString(36).slice(2, 10);
  let n = 0;
  const timer = setInterval(() => {
    const buf = Buffer.from(encodeBeacon({ id, kind: 'voice', port: 25919, name: '探针' }), 'utf8');
    for (const addr of [LAN_GROUP, '255.255.255.255']) {
      sock.send(buf, 0, buf.length, LAN_PORT, addr);
    }
    n += 1;
    console.log(`[announce] 第 ${n} 轮`);
  }, 1000);
  await sleep(secs * 1000);
  clearInterval(timer);
  console.log(`[announce] 共发送 ${n} 轮 x 2 通道`);
  sock.close();
}

async function listen() {
  const scanner = new LanScanner({ logger: { info() {}, warn: (m) => console.log('[warn]', m), error() {} } });
  scanner.start();
  await sleep(500);
  let seen = 0;
  const timer = setInterval(() => {
    const list = scanner.listSessions();
    if (list.length > seen) {
      seen = list.length;
      console.log(`[listen] 收到 ${list.length} 条：` + list.map((s) => s.address + ':' + s.port).join(', '));
    }
  }, 500);
  await sleep(secs * 1000);
  clearInterval(timer);
  const final = scanner.listSessions();
  console.log(`[listen] 结束，累计 ${final.length} 个会话`);
  scanner.stop();
  process.exitCode = final.length ? 0 : 1;
}

if (mode === 'announce') announce();
else listen();
