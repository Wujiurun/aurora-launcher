'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const NETEM = path.join(__dirname, '..', 'tools', 'vm-lab', 'netem.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function waitPort(port, timeout = 5000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() - started > timeout) reject(new Error('代理没起来'));
        else setTimeout(tryOnce, 80);
      });
    };
    tryOnce();
  });
}

function once(emitter, event, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等不到 ${event}`)), timeout);
    emitter.once(event, (...args) => {
      clearTimeout(timer);
      resolve(args);
    });
  });
}

test('netem 代理：延迟按设定生效，字节统计能对上', async (t) => {
  const echoPort = await freePort();
  const proxyPort = await freePort();
  const echo = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.pipe(sock);
  });
  await new Promise((resolve) => echo.listen(echoPort, '127.0.0.1', resolve));
  t.after(() => echo.close());

  const report = path.join(os.tmpdir(), `netem-test-${Date.now()}.jsonl`);
  t.after(() => {
    try {
      fs.unlinkSync(report);
    } catch {
      /* ignore */
    }
  });

  const child = spawn(
    process.execPath,
    [NETEM, `--listen=${proxyPort}`, `--target=127.0.0.1:${echoPort}`, '--delay=60', '--jitter=0', `--report=${report}`, '--label=test'],
    { stdio: 'ignore', windowsHide: true }
  );
  t.after(() => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  });

  await waitPort(proxyPort);
  const client = net.connect(proxyPort, '127.0.0.1');
  client.on('error', () => {});
  await once(client, 'connect');

  const payload = Buffer.alloc(2048, 7);
  const started = Date.now();
  client.write(payload);
  const [data] = await once(client, 'data');
  const elapsed = Date.now() - started;
  assert.equal(data.length, payload.length);
  assert.ok(elapsed >= 110, `往返应该 ≥ 120ms（两边各 60ms），实测 ${elapsed}ms`);
  assert.ok(elapsed < 1200, `延迟不该失控，实测 ${elapsed}ms`);

  await new Promise((r) => setTimeout(r, 1300));
  const lines = fs
    .readFileSync(report, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(lines.length >= 1, '每秒要有一行统计');
  const last = lines[lines.length - 1];
  assert.ok(last.totalUp >= payload.length, `上行字节要记到，实际 ${last.totalUp}`);
  assert.ok(last.totalDown >= payload.length, `下行字节要记到，实际 ${last.totalDown}`);

  client.destroy();
});
