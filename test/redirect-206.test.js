'use strict';

/**
 * 回归测试：BMCLAPI 的「入口 302 → 节点 206」链路。
 *
 * 背景（外机实测，2026-11-16）：
 *   httpRequest() 跟随 302 时把 acceptPartial 丢了，节点对 Range 请求回 206
 *   被当成错误，错误信息还把 jar 的二进制正文拼进去，界面上显示
 *   「下载依赖库失败：HTTP 206 Partial Content … + 一堆乱码」。
 *
 * 这里用本地 HTTP 服务复现：/download 302 → /node，/node 对 Range 回 206。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const net = require('../src/main/util/net');

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, base: `http://127.0.0.1:${port}` });
    });
  });
}

test('跟随 302 后仍保留 acceptPartial（节点回 206 不算错误）', async () => {
  const data = crypto.randomBytes(4096);
  const { server, base } = await startServer((req, res) => {
    if (req.url === '/download') {
      res.writeHead(302, { Location: '/node' });
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const from = Number(m[1]);
      const to = m[2] ? Number(m[2]) : data.length - 1;
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${from}-${to}/${data.length}`,
        'Content-Length': to - from + 1,
      });
      res.end(data.subarray(from, to + 1));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(data);
  });
  try {
    const { res, url } = await net.httpRequest(`${base}/download`, {
      acceptPartial: true,
      headers: { Range: 'bytes=0-1' },
    });
    const chunks = [];
    for await (const c of res) chunks.push(c);
    assert.equal(res.statusCode, 206, '302 之后的节点响应必须保留 206 语义');
    assert.ok(String(url).includes('/node'), '应解析到 302 之后的地址');
    assert.equal(Buffer.concat(chunks).length, 2);
  } finally {
    server.close();
  }
});

test('分片下载走「302 → 206 节点」：逐字节一致、sha1 正确、切成多片', async () => {
  const data = crypto.randomBytes(3 * 1024 * 1024);
  const sha1 = crypto.createHash('sha1').update(data).digest('hex');
  let segments = 0;
  const { server, base } = await startServer((req, res) => {
    if (req.url === '/download') {
      res.writeHead(302, { Location: '/node' });
      res.end();
      return;
    }
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(data);
      return;
    }
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : data.length - 1;
    segments += 1;
    res.writeHead(206, {
      'Content-Type': 'application/octet-stream',
      'Content-Range': `bytes ${from}-${to}/${data.length}`,
      'Content-Length': to - from + 1,
    });
    res.end(data.subarray(from, to + 1));
  });
  const dest = path.join(os.tmpdir(), `aurostrand-302-206-${process.pid}.bin`);
  try {
    const result = await net.downloadFileSegmented(`${base}/download`, dest, {
      sha1,
      size: data.length,
      source: 'direct',
    });
    const got = fs.readFileSync(dest);
    assert.ok(got.equals(data), '下载内容必须逐字节一致');
    assert.equal(result.sha1, sha1);
    assert.ok(segments > 1, `应切成多个分片，实际 ${segments}`);
  } finally {
    fs.rmSync(dest, { force: true });
    fs.rmSync(`${dest}.${process.pid}.seg.part`, { force: true });
    server.close();
  }
});

test('错误信息不回显二进制正文（不再出现乱码方块）', async () => {
  const junk = crypto.randomBytes(512);
  const { server, base } = await startServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/octet-stream' });
    res.end(junk);
  });
  try {
    await assert.rejects(
      () => net.httpRequest(`${base}/bin`, {}),
      (err) => {
        assert.ok(err.message.startsWith('HTTP 500'));
        assert.ok(!err.message.includes('\uFFFD'), '错误信息里不能有替换字符');
        assert.ok(err.message.length < 300, `错误信息过长：${err.message.length}`);
        return true;
      }
    );
  } finally {
    server.close();
  }
});

test('文本错误正文照旧回显（429/503 能看到原因）', async () => {
  const { server, base } = await startServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body>Rate limited: too many requests</body></html>');
  });
  try {
    await assert.rejects(
      () => net.httpRequest(`${base}/text`, {}),
      (err) => {
        assert.equal(err.status, 503);
        assert.ok(err.message.includes('Rate limited'), `实际信息：${err.message}`);
        return true;
      }
    );
  } finally {
    server.close();
  }
});
