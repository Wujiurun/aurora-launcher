'use strict';

/**
 * 量一下资源下载链路的真实吞吐。
 * 用法：node tools/vm-lab/measure-assets.js
 *
 * 只读：只发 GET 请求收数据，不写盘，不改任何配置。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const ASSETS_DIR = path.join(
  process.env.LOCALAPPDATA || '',
  'AuroraLauncher',
  '.minecraft',
  'assets'
);

function pickObjects(n) {
  const idxDir = path.join(ASSETS_DIR, 'indexes');
  const file = fs
    .readdirSync(idxDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(idxDir, f))
    .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  const index = JSON.parse(fs.readFileSync(file, 'utf8'));
  const all = Object.entries(index.objects || {})
    .filter(([, o]) => o && o.hash && Number(o.size) > 100000)
    .map(([name, o]) => ({ name, hash: o.hash, size: Number(o.size) }))
    .sort((a, b) => b.size - a.size);
  return { indexFile: file, objects: all.slice(0, 16) };
}

function fetchOne(url) {
  return new Promise((resolve) => {
    const started = Date.now();
    let bytes = 0;
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'AuroraLauncher/1.0', 'Accept-Encoding': 'identity' }, timeout: 20000 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, bytes: 0, ms: Date.now() - started, status: res.statusCode, url });
          return;
        }
        res.on('data', (c) => {
          bytes += c.length;
        });
        res.on('end', () => resolve({ ok: true, bytes, ms: Date.now() - started, url }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ ok: false, bytes, ms: Date.now() - started, error: e.message, url }));
  });
}

function kb(bytes, ms) {
  if (!ms) return '0 KB/s';
  return `${((bytes / 1024) / (ms / 1000)).toFixed(1)} KB/s`;
}

async function main() {
  const { indexFile, objects } = pickObjects(16);
  console.log(`索引: ${path.basename(indexFile)}`);
  console.log(`挑 ${objects.length} 个大文件，合计 ${(objects.reduce((a, o) => a + o.size, 0) / 1048576).toFixed(1)} MB\n`);

  const mirror = (o) => `https://bmclapi2.bangbang93.com/assets/${o.hash.slice(0, 2)}/${o.hash}`;
  const official = (o) => `https://resources.download.minecraft.net/${o.hash.slice(0, 2)}/${o.hash}`;

  console.log('=== 1) BMCLAPI 镜像 · 串行（并发 1） ===');
  let t = Date.now();
  let bytes = 0;
  for (const o of objects.slice(0, 6)) {
    const r = await fetchOne(mirror(o));
    bytes += r.bytes;
    console.log(`  ${o.name.slice(0, 40).padEnd(40)} ${(r.bytes / 1048576).toFixed(2)} MB  ${r.ms} ms  ${kb(r.bytes, r.ms)}`);
  }
  console.log(`  合计 ${(bytes / 1048576).toFixed(2)} MB / ${((Date.now() - t) / 1000).toFixed(1)}s = ${kb(bytes, Date.now() - t)}\n`);

  console.log('=== 2) BMCLAPI 镜像 · 并发 16 ===');
  t = Date.now();
  const rs = await Promise.all(objects.map((o) => fetchOne(mirror(o))));
  bytes = rs.reduce((a, r) => a + r.bytes, 0);
  const okCount = rs.filter((r) => r.ok).length;
  const slow = rs.filter((r) => !r.ok).length;
  console.log(`  ${okCount} 成功 / ${slow} 失败，合计 ${(bytes / 1048576).toFixed(2)} MB / ${((Date.now() - t) / 1000).toFixed(1)}s = ${kb(bytes, Date.now() - t)}\n`);

  console.log('=== 3) 官方 CDN（resources.download.minecraft.net）· 并发 4 ===');
  t = Date.now();
  const os = await Promise.all(objects.slice(0, 4).map((o) => fetchOne(official(o))));
  bytes = os.reduce((a, r) => a + r.bytes, 0);
  console.log(`  ${os.filter((r) => r.ok).length} 成功，合计 ${(bytes / 1048576).toFixed(2)} MB / ${((Date.now() - t) / 1000).toFixed(1)}s = ${kb(bytes, Date.now() - t)}`);
}

main().catch((e) => {
  console.error('测量失败：' + e.message);
  process.exit(1);
});
