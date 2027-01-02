'use strict';

/**
 * 「服务器活着吗」的判据。
 * 背景：本机装了 Clash TUN（mihomo），任何出向 SYN 都被本地回 SYN-ACK，
 * 连 198.51.100.1 这种不可路由地址都报「连上」——所以判活必须真握手拿 JSON，
 * 并且要能把「被 TUN 接管」这件事单独说清楚。
 */

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');

const d = require(path.join(__dirname, '..', 'src', 'main', 'diagnostics.js'));

test('Varint 编码与协议一致（0 / 127 / 128 / 300）', () => {
  assert.deepStrictEqual([...d.encodeVarint(0)], [0x00]);
  assert.deepStrictEqual([...d.encodeVarint(127)], [0x7f]);
  assert.deepStrictEqual([...d.encodeVarint(128)], [0x80, 0x01]);
  assert.deepStrictEqual([...d.encodeVarint(300)], [0xac, 0x02]);
  for (const n of [0, 1, 127, 128, 300, 25565, 70000]) {
    const buf = d.encodeVarint(n);
    assert.strictEqual(d.decodeVarint(buf).value, n, `往返失败：${n}`);
  }
});

test('status 请求：先 handshake 再 request，长度前缀正确', () => {
  const buf = d.buildStatusRequest('mc.example.com', 25565, 767);
  const first = d.decodeVarint(buf, 0);
  assert.ok(first && first.value > 0, '第一个字段是 handshake 包长');
  const body = buf.subarray(first.size, first.size + first.value);
  assert.strictEqual(d.decodeVarint(body, 0).value, 0x00, 'handshake packet id');
  // 末尾两个字节是 status request：len=1, id=0
  assert.deepStrictEqual([...buf.subarray(buf.length - 2)], [0x01, 0x00]);
});

test('解析状态 JSON：版本/MOTD/在线数', () => {
  const json = JSON.stringify({
    version: { name: '1.21.4', protocol: 769 },
    players: { online: 3, max: 20, sample: [{ name: 'Steve' }, { name: 'Alex' }] },
    description: { text: '§aAurostrand服', extra: [{ text: ' · 欢迎' }] },
  });
  const payload = Buffer.from(json, 'utf8');
  const body = Buffer.concat([Buffer.from([0x00]), d.encodeVarint(payload.length), payload]);
  const packet = Buffer.concat([d.encodeVarint(body.length), body]);
  const parsed = d.parseStatusResponse(packet);
  assert.strictEqual(parsed.version, '1.21.4');
  assert.strictEqual(parsed.players.online, 3);
  assert.deepStrictEqual(parsed.players.names, ['Steve', 'Alex']);
  assert.ok(parsed.motd.includes('Aurostrand服'), parsed.motd);
  assert.ok(!parsed.motd.includes('§'), '颜色码要剥掉');
});

test('数据不完整时解析返回 null（不能把半个包当结果）', () => {
  const json = Buffer.from('{"version":{"name":"x"}}', 'utf8');
  const body = Buffer.concat([Buffer.from([0x00]), d.encodeVarint(json.length), json]);
  const packet = Buffer.concat([d.encodeVarint(body.length), body]);
  for (let cut = 1; cut < packet.length; cut += 1) {
    assert.strictEqual(d.parseStatusResponse(packet.subarray(0, cut)), null, `截到 ${cut} 字节不该解析成功`);
  }
});

test('真握手：本地假服务器回 status 包 → alive-mc', async () => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {}); // 客户端读够就断，假服务器别被 ECONNRESET 带崩
    socket.once('data', () => {
      const json = Buffer.from(
        JSON.stringify({ version: { name: '1.20.1', protocol: 763 }, players: { online: 1, max: 8 }, description: 'hi' }),
        'utf8'
      );
      const body = Buffer.concat([Buffer.from([0x00]), d.encodeVarint(json.length), json]);
      socket.write(Buffer.concat([d.encodeVarint(body.length), body]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const res = await d.mcStatus('127.0.0.1', port, 2000);
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  assert.strictEqual(res.version, '1.20.1');
  assert.strictEqual(res.players.max, 8);

  const probe = await d.probeServer('127.0.0.1', port, { timeoutMs: 2000, tun: { hijacked: false } });
  assert.strictEqual(probe.verdict, 'alive-mc');
  server.close();
  server.unref();
});

test('端口开着但不是 MC：verdict = tcp-open-no-mc（不冒充活着）', async () => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    // 写完就关：不是 MC 的服务不会等我们，客户端要靠 'close' 收尾
    socket.end('HTTP/1.0 400 Bad Request\r\n\r\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const probe = await d.probeServer('127.0.0.1', port, { timeoutMs: 1500, tun: { hijacked: false } });
  assert.strictEqual(probe.verdict, 'tcp-open-no-mc');
  // 不 await close：客户端是主动 destroy 的，server.close 的回调可能在半关连接上等很久
  server.close();
  server.unref();
});

test('TUN 自证：不可路由地址「连上」就判被劫持', async () => {
  const hijacked = await d.tunSelfTest({
    probe: async () => ({ ok: true, ms: 0, error: null }),
  });
  assert.strictEqual(hijacked.hijacked, true);
  assert.ok(hijacked.evidence.length >= 1);

  const clean = await d.tunSelfTest({
    probe: async () => ({ ok: false, ms: 1200, error: 'ETIMEDOUT' }),
  });
  assert.strictEqual(clean.hijacked, false);
});

test('probeServer 在 TUN 劫持下仍不把假阳性报成 alive-mc', async () => {
  const res = await d.probeServer('198.51.100.1', 25565, {
    timeoutMs: 800,
    tun: { hijacked: true, evidence: [{ target: '198.51.100.1', connected: true }] },
  });
  assert.notStrictEqual(res.verdict, 'alive-mc');
  assert.strictEqual(res.tun.hijacked, true);
});
