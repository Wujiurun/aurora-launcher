'use strict';

/**
 * 诊断数据源：面板窗口全靠它，所以至少要保证
 * ①采样字段齐全 ②日志尾部只读末尾不炸 ③TCP 探测对「有人听/没人听」两种结果都给得出来。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const diagnostics = require(path.join(__dirname, '..', 'src', 'main', 'diagnostics.js'));

test('采样返回 CPU / 内存 / 磁盘 / 进程字段', async () => {
  diagnostics.sample({ dataDir: os.tmpdir() });
  await new Promise((r) => setTimeout(r, 120));
  const s = diagnostics.sample({ dataDir: os.tmpdir() });
  assert.ok(s.at > 0);
  assert.ok(s.cores >= 1);
  assert.ok(s.memTotal > 0);
  assert.ok(Number.isFinite(s.cpuPercent));
  assert.ok(s.proc && s.proc.pid > 0);
  assert.ok(s.disk === null || (s.disk.total > 0 && s.disk.free >= 0));
  // Linux 走 /proc/net/dev，Windows 走 netstat -e；取不到时返回 null/空值，面板显示「—」。
  assert.ok(s.net === null || (s.net && (s.net.rxBps === null || typeof s.net.rxBps === 'number')));
});

test('解析 netstat -e 的收发字节（英文 / 中文输出）', () => {
  const en = [
    'Interface Statistics',
    '',
    '                           Received            Sent',
    '',
    'Bytes                     933345882      3808179800',
    'Unicast packets             5631306         1700054',
    'Non-unicast packets          482950          283804',
  ].join('\r\n');
  assert.deepStrictEqual(diagnostics.parseNetstatBytes(en), {
    rx: 933345882,
    tx: 3808179800,
  });
  const zh = [
    '接口统计',
    '',
    '                           接收            发送',
    '',
    '字节                     123456          654321',
    '单播数据包                  100              20',
  ].join('\r\n');
  assert.deepStrictEqual(diagnostics.parseNetstatBytes(zh), { rx: 123456, tx: 654321 });
  assert.equal(diagnostics.parseNetstatBytes('nothing useful'), null);
});

test('tailLog 只取最后 N 行且能解析级别', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-log-'));
  const file = path.join(dir, 'launcher.log');
  const lines = [];
  for (let i = 0; i < 50; i += 1) {
    lines.push(`[2026-12-05T09:00:${String(i % 60).padStart(2, '0')}.000Z] [INFO] 第 ${i} 行`);
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  const tail = diagnostics.tailLog(5, file);
  assert.strictEqual(tail.lines.length, 5);
  assert.strictEqual(tail.lines.at(-1).text, '第 49 行');
  assert.strictEqual(tail.lines.at(-1).level, 'info');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tailLog 对不存在的文件给空结果而不是抛错', () => {
  const tail = diagnostics.tailLog(10, path.join(os.tmpdir(), 'definitely-missing-launcher.log'));
  assert.deepStrictEqual(tail.lines, []);
  assert.ok(tail.error);
});

test('tailLog 能解析游戏日志的 [时间] [线程/级别] 格式', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-gamelog-'));
  const file = path.join(dir, 'aurostrand.log');
  fs.writeFileSync(
    file,
    [
      '# Aurostrand launch log',
      '[22:27:06] [main/INFO] [mixin/]: SpongePowered MIXIN ready',
      '[22:27:29] [main/WARN] [ne.mi.fm.lo.mo.ModFileParser/LOADING]: missing mods.toml',
      '[22:27:38] [Render thread/ERROR] [minecraft/Minecraft]: boom',
      'at some.Stack.trace(Some.java:1)',
    ].join('\r\n'),
    'utf8'
  );
  try {
    const tail = diagnostics.tailLog(10, file);
    assert.strictEqual(tail.lines.length, 5);
    assert.strictEqual(tail.lines[1].level, 'info');
    assert.strictEqual(tail.lines[1].time, '22:27:06');
    assert.strictEqual(tail.lines[2].level, 'warn');
    assert.strictEqual(tail.lines[3].level, 'error');
    assert.strictEqual(tail.lines[4].level, 'raw');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tcpProbe 对监听端口报通、对关闭端口报不通', async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const ok = await diagnostics.tcpProbe('127.0.0.1', port, 1500);
  assert.strictEqual(ok.ok, true);
  assert.ok(ok.ms >= 0);
  await new Promise((resolve) => server.close(resolve));

  const closed = await diagnostics.tcpProbe('127.0.0.1', port, 800);
  assert.strictEqual(closed.ok, false);
  assert.ok(closed.error);
});
