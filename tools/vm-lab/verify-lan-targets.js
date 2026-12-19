'use strict';

// 验证「多网卡广播」修复在真机上是否生效。
// 对照：旧行为（只发 255.255.255.255 + 多播） vs 新行为（每块网卡补定向广播）。
// 判据：本机监听 0.0.0.0:4445，看收到的包「源地址」落在哪些网卡上。

const dgram = require('dgram');
const { LanScanner, encodeBeacon, announceTargets, ipv4Interfaces, LAN_GROUP, LAN_PORT } = require('../../src/main/launcher/lan');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = [];

function nameOf(text) {
  try {
    const end = text.lastIndexOf('[/AURORA]');
    return JSON.parse(text.slice('[AURORA]'.length, end)).name || '?';
  } catch {
    return '?';
  }
}

async function main() {
  const ifaces = ipv4Interfaces();
  console.log('=== 本机 IPv4 网卡 ===');
  for (const i of ifaces) {
    const bc = announceTargets([i]).slice(2).join(',') || '(无广播地址)';
    console.log(`  ${i.name}  ${i.address}/${i.netmask}  ->  ${bc}`);
  }
  const targets = announceTargets(ifaces);
  console.log(`=== 修好后一条广播的目标（${targets.length} 个）===`);
  console.log('  ' + targets.join('   '));

  const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  listener.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8');
    if (!text.startsWith('[AURORA]')) return;
    hits.push({ src: rinfo.address, name: nameOf(text) });
  });
  await new Promise((res) => listener.bind(LAN_PORT, '0.0.0.0', res));

  // ---------- 阶段 1：旧行为 ----------
  hits.length = 0;
  const legacy = dgram.createSocket('udp4');
  const legacyBuf = Buffer.from(
    encodeBeacon({ id: 'legacy01', kind: 'session', port: 25599, name: 'LEGACY' }),
    'utf8',
  );
  await new Promise((res) => legacy.bind(res));
  legacy.setBroadcast(true);
  legacy.send(legacyBuf, 0, legacyBuf.length, LAN_PORT, LAN_GROUP);
  legacy.send(legacyBuf, 0, legacyBuf.length, LAN_PORT, '255.255.255.255');
  await sleep(2500);
  const oldSrc = [...new Set(hits.map((h) => h.src))].sort();
  const oldN = hits.length;
  legacy.close();

  // ---------- 阶段 2：修好后的行为 ----------
  hits.length = 0;
  const logger = { info() {}, warn() {}, error() {} };
  const scanner = new LanScanner({ logger });
  scanner.start();
  await sleep(400);
  const bound = !!scanner.socket;
  scanner.startAnnounce({ kind: 'session', port: 25600, name: 'PATCHED', room: 'AB' });
  await sleep(2500);
  let newSrc = [...new Set(hits.map((h) => h.src))].sort();
  let newN = hits.length;
  const scannerError = scanner.error;
  scanner.stop();

  // 扫描器自己占着 4445 时，监听 socket 可能收不到包（Windows 上同端口只有一个能收）。
  // 这时退化成「用同一套目标地址直接发」，仍然能验证接口选择。
  let mode = 'scanner';
  if (newN === 0) {
    mode = 'plain-sender(fallback)';
    hits.length = 0;
    const plain = dgram.createSocket('udp4');
    const buf = Buffer.from(
      encodeBeacon({ id: 'patched1', kind: 'session', port: 25600, name: 'PATCHED' }),
      'utf8',
    );
    await new Promise((res) => plain.bind(res));
    plain.setBroadcast(true);
    for (const t of targets) plain.send(buf, 0, buf.length, LAN_PORT, t);
    await sleep(2500);
    newSrc = [...new Set(hits.map((h) => h.src))].sort();
    newN = hits.length;
    plain.close();
  }

  listener.close();

  console.log('=== 阶段 1：旧行为（只发多播 + 255.255.255.255）===');
  console.log(`  收到 ${oldN} 条，来源网卡地址：${oldSrc.join(', ') || '(无)'}`);
  console.log(`=== 阶段 2：新行为（${mode}）===`);
  console.log(`  收到 ${newN} 条，来源网卡地址：${newSrc.join(', ') || '(无)'}`);
  if (scannerError) console.log(`  扫描器错误：${scannerError}`);

  const lanAddrs = ifaces
    .filter((i) => !i.address.startsWith('127.') && !i.address.startsWith('169.254.'))
    .map((i) => i.address);
  const capOld = lanAddrs.filter((a) => oldSrc.includes(a));
  const capNew = lanAddrs.filter((a) => newSrc.includes(a));
  console.log('=== 结论 ===');
  console.log(`  旧行为覆盖到的网卡数：${capOld.length}/${lanAddrs.length}`);
  console.log(`  新行为覆盖到的网卡数：${capNew.length}/${lanAddrs.length}`);
  const gained = capNew.filter((a) => !capOld.includes(a));
  if (gained.length > 0) {
    console.log(`  ✅ 修复后新增覆盖：${gained.join(', ')}`);
  } else {
    console.log('  ⚠ 未观察到新增网卡（可能本机只有一块有效网卡，或监听端口被占用）');
  }
}

main().catch((e) => {
  console.error('FAILED:', e && e.stack || e);
  process.exitCode = 1;
});
