'use strict';

/** 陶瓦联机集成：URL 拼装、回环限制、官方 HTTP API 客户端的协议行为。 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const tc = require('../src/main/launcher/terracotta');

function fakeServer() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (u.pathname === '/meta') return json(200, { version: '0.4.2', easytier_version: 'v2.5.0-terracotta.2' });
    if (u.pathname === '/state') return json(200, { state: 'waiting', index: 1 });
    if (u.pathname === '/state/scanning') return json(200, {});
    if (u.pathname === '/state/guesting') {
      if (!u.searchParams.get('room')) return json(400, {});
      return json(200, {});
    }
    if (u.pathname === '/state/ide' || u.pathname === '/panic') return json(200, {});
    return json(404, {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen })));
}

test('buildHostUrl / buildJoinUrl：参数会被正确编码（邀请码含 / 和空格）', () => {
  const host = new URL(tc.buildHostUrl('http://127.0.0.1:1234/', { player: '小明 Ming' }));
  assert.equal(host.pathname, '/state/scanning');
  assert.equal(host.searchParams.get('player'), '小明 Ming');
  const join = new URL(
    tc.buildJoinUrl('http://127.0.0.1:1234', { room: 'U/AB12-CD34-EF56-GH78', player: '小明' })
  );
  assert.equal(join.pathname, '/state/guesting');
  assert.equal(join.searchParams.get('room'), 'U/AB12-CD34-EF56-GH78');
  assert.equal(join.searchParams.get('player'), '小明');
  assert.throws(() => tc.buildJoinUrl('http://127.0.0.1:1234', { room: '' }), /邀请码/);
});

test('只允许访问 127.0.0.1 的回环地址（陶瓦 API 无鉴权）', () => {
  assert.equal(tc.isLoopbackUrl('http://127.0.0.1:12345/state'), true);
  assert.equal(tc.isLoopbackUrl('http://192.168.1.5:12345/state'), false);
  assert.equal(tc.isLoopbackUrl('http://example.com:12345/state'), false);
});

test('createClient：host / join / state / reset / panic 走通官方 HTTP API', async () => {
  const { server, port, seen } = await fakeServer();
  try {
    const c = tc.createClient(`http://127.0.0.1:${port}`);
    const meta = await c.meta();
    assert.equal(meta.ok, true);
    assert.equal(meta.data.version, '0.4.2');
    assert.equal((await c.state()).data.state, 'waiting');
    assert.equal((await c.host({ player: 'A B' })).ok, true);
    assert.equal((await c.join({ room: 'U/AAAA-BBBB-CCCC-DDDD', player: 'A B' })).ok, true);
    assert.equal((await c.join({ room: 'U/AAAA-BBBB-CCCC-DDDD', player: 'A B' })).ok, true);
    assert.equal((await c.reset()).ok, true);
    assert.equal((await c.panic()).ok, true);
    assert.ok(seen.some((u) => u.startsWith('/state/scanning?')));
    assert.ok(seen.some((u) => u.startsWith('/state/guesting?')));
    assert.ok(seen.includes('/state/ide'));
    assert.ok(seen.includes('/panic?peaceful=true'));
  } finally {
    server.close();
  }
});

test('随包二进制可启动并就绪到 waiting（真机集成，存在二进制才跑）', async (t) => {
  const bin = path.join(__dirname, '..', 'tools', 'terracotta', process.platform === 'win32' ? 'terracotta.exe' : 'terracotta');
  if (!fs.existsSync(bin)) return t.skip('没有随包 terracotta 二进制');
  const started = await tc.start();
  try {
    assert.equal(started.ok, true, started.error);
    assert.ok(started.port > 0);
    const st = await tc.status();
    assert.equal(st.available, true);
    assert.equal(st.running, true);
    assert.equal(st.state?.state, 'waiting');
    // 没有 Minecraft 局域网世界时，房主流程应停在 host-scanning（不会误报 host-ok）
    const hosted = await tc.host({ player: 'tester' });
    assert.equal(hosted.ok, true);
    const after = await tc.status();
    assert.ok(['host-scanning', 'host-starting'].includes(after.state?.state), JSON.stringify(after.state));
    await tc.reset();
    const back = await tc.status();
    assert.equal(back.state?.state, 'waiting');
  } finally {
    await tc.stop();
  }
});
