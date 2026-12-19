'use strict';

/** 抓 JSON / 文本时连接提前结束：半截响应不能当完整结果交给 JSON.parse（Windows 上实测过）。 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('../src/main/util/net');

test('fetchBuffer：Content-Length 声明 1000 只收到 100 字节时必须报错，不返回半截', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 1000 });
    res.write(Buffer.alloc(100, 0x61));
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address();
    await assert.rejects(
      () => net.fetchBuffer(`http://127.0.0.1:${port}/manifest.json`, { source: 'official' }),
      /截断|长度|aborted|ECONNRESET|socket hang up/i
    );
  } finally {
    server.close();
  }
});
