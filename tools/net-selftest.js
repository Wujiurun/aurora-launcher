'use strict';

/**
 * 联机广播自测：两个独立扫描器，一个播、一个收。
 * 同时记录双通道（多播 224.0.2.60 + 全网广播 255.255.255.255）是否真的发出去了。
 * 用法：node tools/net-selftest.js [等待秒数]
 */

const { LanScanner } = require('../src/main/launcher/lan');

const logger = {
  info: (m) => console.log(`[info] ${m}`),
  warn: (m) => console.log(`[warn] ${m}`),
  error: (m) => console.log(`[error] ${m}`),
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const waitSec = Number(process.argv[2]) || 8;
  const announcer = new LanScanner({ logger });
  const listener = new LanScanner({ logger });

  announcer.start();
  listener.start();
  await sleep(600);

  // 记录每一发去了哪里、回调有没有报错
  const sends = [];
  const origSend = announcer.socket.send.bind(announcer.socket);
  announcer.socket.send = (buf, off, len, port, addr, cb) => {
    const record = { addr, port, error: null };
    sends.push(record);
    return origSend(buf, off, len, port, addr, (err) => {
      record.error = err ? err.message : null;
      if (cb) cb(err);
    });
  };

  console.log('--- 开始广播：voice / 端口 25919 / 房间 TEST1 ---');
  announcer.startAnnounce({ kind: 'voice', port: 25919, room: 'TEST1', name: '自测房间' });

  let found = null;
  const deadline = Date.now() + waitSec * 1000;
  // 一直播到时间结束：早退会让「边播边截图」这类验证拿不到广播
  while (Date.now() < deadline) {
    await sleep(300);
    if (found) continue;
    const list = listener.listSessions();
    const hit = list.find((s) => s.kind === 'voice' && s.port === 25919);
    if (hit) found = hit;
  }

  console.log('--- 接收方看到 ---');
  const sessions = listener.listSessions();
  if (!sessions.length) {
    console.log('（没收到任何广播）');
  }
  for (const s of sessions) {
    console.log(`  ${s.kind} ${s.name || ''} ${s.address}:${s.port} room=${s.room || '-'}`);
  }

  const multicast = sends.filter((s) => s.addr === '224.0.2.60');
  const broadcast = sends.filter((s) => s.addr === '255.255.255.255');
  console.log('--- 发送通道 ---');
  console.log(`  多播 224.0.2.60   发出 ${multicast.length} 条，错误 ${multicast.filter((s) => s.error).length}`);
  console.log(`  广播 255.255.255.255 发出 ${broadcast.length} 条，错误 ${broadcast.filter((s) => s.error).length}`);
  for (const s of sends) {
    if (s.error) console.log(`    ! ${s.addr}: ${s.error}`);
  }

  console.log('--- 本机地址（排序后）---');
  for (const a of announcer.localAddresses()) {
    console.log(`  ${String(a.kind).padEnd(8)} ${a.address.padEnd(16)} ${a.name}`);
  }

  announcer.stopAnnounce();
  announcer.stop();
  listener.stop();

  const bothAttempted = multicast.length > 0 && broadcast.length > 0;
  const broadcastOk = broadcast.every((s) => !s.error);
  if (found && bothAttempted && broadcastOk) {
    console.log(`\nPASS：联机广播被另一进程收到（${found.address}:${found.port}），多播与广播两路都发出成功`);
    process.exit(0);
  }
  if (found && !bothAttempted) console.log('\nFAIL：只发了一路，双通道没有生效');
  else if (found && !broadcastOk) console.log('\nFAIL：广播通道发送报错');
  else console.log('\nFAIL：没有收到广播');
  process.exit(1);
}

main().catch((e) => {
  console.error('自测异常：', e);
  process.exit(1);
});
