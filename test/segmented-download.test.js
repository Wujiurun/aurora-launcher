'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const net = require('../src/main/util/net');

test('分片不重叠、不漏字节，正好覆盖整个文件', () => {
  const size = 12 * 1024 * 1024 + 12345;
  for (const slots of [1, 4, 16, 32]) {
    const plan = net.planSegments(size, slots);
    assert.ok(plan.length >= 1);
    assert.equal(plan[0].from, 0);
    assert.equal(plan[plan.length - 1].to, size - 1);
    for (let i = 1; i < plan.length; i += 1) {
      assert.equal(plan[i].from, plan[i - 1].to + 1, '必须首尾相接');
    }
    const covered = plan.reduce((a, s) => a + (s.to - s.from + 1), 0);
    assert.equal(covered, size);
  }
});

test('分片不会被切得太碎（每片不低于下限）', () => {
  const size = 40 * 1024 * 1024;
  const plan = net.planSegments(size, 16);
  for (const seg of plan) {
    const len = seg.to - seg.from + 1;
    assert.ok(len >= net.SEGMENT_MIN_BYTES, `分片 ${len} 小于下限`);
    assert.ok(len <= net.SEGMENT_MAX_BYTES, `分片 ${len} 超过上限`);
  }
  // 每个连接至少要分到 CHUNKS_PER_LANE 片，尾部才不会让连接闲着；
  // 但片数受「单片不低于 SEGMENT_MIN_BYTES」约束，40 MB 最多只有 40 片。
  const lanes = 16;
  const maxByMin = Math.floor(size / net.SEGMENT_MIN_BYTES);
  const want = Math.min(lanes * net.CHUNKS_PER_LANE, maxByMin);
  assert.ok(plan.length >= want, `只切了 ${plan.length} 片，至少要有 ${want} 片`);
});

test('小文件不切分片', () => {
  assert.deepEqual(net.planSegments(1024, 16), [{ from: 0, to: 1023 }]);
  assert.deepEqual(net.planSegments(0, 16), []);
});

test('分片下载：本地 Range 服务器能拼出正确文件', async () => {
  const size = 6 * 1024 * 1024;
  const body = crypto.randomBytes(size);
  let rangeRequests = 0;

  const server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { 'Content-Length': size });
      res.end(body);
      return;
    }
    rangeRequests += 1;
    const from = Number(m[1]);
    const to = Number(m[2]);
    const slice = body.subarray(from, to + 1);
    res.writeHead(206, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': slice.length,
      'Content-Range': `bytes ${from}-${to}/${size}`,
    });
    res.end(slice);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-seg-'));
  const dest = path.join(dir, 'file.bin');
  const sha1 = crypto.createHash('sha1').update(body).digest('hex');

  try {
    net.downloadSlots.setCapacity(8);
    const result = await net.downloadFileSegmented(`http://127.0.0.1:${port}/file.bin`, dest, {
      sha1,
      size,
      source: 'official',
    });
    assert.equal(result.size, size);
    assert.ok(result.segments > 1, '应该切成多片走多请求');
    assert.ok(rangeRequests > 1, '服务器应该收到多个 Range 请求');
    const got = fs.readFileSync(dest);
    assert.equal(got.length, size);
    assert.ok(got.equals(body), '拼出来的内容和源文件必须逐字节一致');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('服务器不支持 Range 时，分片下载要明确报错交给上层回退', async () => {
  const size = 4 * 1024 * 1024;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': size });
    res.end(Buffer.alloc(size, 7));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-seg2-'));
  try {
    net.downloadSlots.setCapacity(4);
    await assert.rejects(
      () =>
        net.downloadFileSegmented(`http://127.0.0.1:${port}/x.bin`, path.join(dir, 'x.bin'), {
          size,
          source: 'official',
        }),
      /不支持分片/
    );
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('连接池容量受并发设置约束，不会超发', async () => {
  const sem = new net.Semaphore(3);
  let peak = 0;
  let active = 0;
  const run = async () => {
    await sem.acquire();
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
    sem.release();
  };
  await Promise.all(Array.from({ length: 12 }, () => run()));
  assert.ok(peak <= 3, `同时占用 ${peak} 个连接，超过容量 3`);
});

// 2026-12-13 回归：分片下载必须「本地已有同尺寸文件就跳过」。
// 少了这条，TaskPool 里所有 >1.5 MB 的对象（资源包里几十个 2~20 MB 的）每轮启动都会被重下，
// 实测真机一次白下 78 个文件 / 279 MB —— 用户看到的就是「每次启动都在下载」。
test('分片下载：本地已有且大小一致 → 跳过，不发任何请求', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-segskip-'));
  const dest = path.join(dir, 'big.bin');
  const size = 4 * 1024 * 1024;
  fs.writeFileSync(dest, Buffer.alloc(size, 7));

  // 地址故意指向一个必然连不上的端口：只要它真的去下载，就会抛错
  const res = await net.downloadFileSegmented('http://127.0.0.1:1/none.bin', dest, { size });
  assert.equal(res.skipped, true, '已有同尺寸文件必须跳过');
  assert.equal(res.size, size);
  assert.equal(fs.statSync(dest).size, size, '文件不能被改动');

  // 大小不一致时要继续下载（这里只看它会尝试发请求 → 连不上就抛错，说明没被误跳过）
  fs.truncateSync(dest, size - 1024);
  await assert.rejects(
    () => net.downloadFileSegmented('http://127.0.0.1:1/none.bin', dest, { size, timeout: 800 }),
    /./,
    '尺寸不符时不能被当成"已完成"'
  );

  fs.rmSync(dir, { recursive: true, force: true });
});
