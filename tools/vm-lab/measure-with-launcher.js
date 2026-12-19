'use strict';

/**
 * 用启动器自己的下载代码，量真实吞吐（不下真目录，写到临时目录）。
 * 用法：node tools/vm-lab/measure-with-launcher.js
 *
 * 只读源目录；写入 %TEMP%\aurora-measure，量完自动删除。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const net = require('../../src/main/util/net');

const ASSETS_DIR = path.join(process.env.LOCALAPPDATA || '', 'AuroraLauncher', '.minecraft', 'assets');
const TMP = path.join(os.tmpdir(), 'aurora-measure');

function readIndex() {
  const idxDir = path.join(ASSETS_DIR, 'indexes');
  const file = fs
    .readdirSync(idxDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(idxDir, f))
    .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  return { file, index: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

function missingObjects(index) {
  const out = [];
  for (const [name, obj] of Object.entries(index.objects || {})) {
    if (!obj || !obj.hash) continue;
    const dest = path.join(ASSETS_DIR, 'objects', obj.hash.slice(0, 2), obj.hash);
    if (!fs.existsSync(dest)) out.push({ name, hash: obj.hash, size: Number(obj.size) || 0 });
  }
  return out;
}

async function main() {
  const { file, index } = readIndex();
  const total = Object.keys(index.objects || {}).length;
  const miss = missingObjects(index);
  const missBytes = miss.reduce((a, o) => a + o.size, 0);
  console.log(`索引 ${path.basename(file)}：共 ${total} 个资源`);
  console.log(`磁盘上缺失 ${miss.length} 个，合计 ${(missBytes / 1048576).toFixed(2)} MB\n`);
  if (!miss.length) {
    console.log('已经全部下载完，没有缺失对象；改为从索引里随机取几个重下一次（只写临时目录）。\n');
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });

  const sample = (miss.length ? miss : Object.entries(index.objects || {}).map(([name, o]) => ({ name, hash: o.hash, size: Number(o.size) || 0 })))
    .sort((a, b) => b.size - a.size)
    .slice(0, 24);
  const jobs = sample.map((o) => ({
    url: `https://resources.download.minecraft.net/${o.hash.slice(0, 2)}/${o.hash}`,
    dest: path.join(TMP, o.hash),
    sha1: o.hash,
    size: o.size,
    source: 'auto',
    _name: o.name,
  }));

  const started = Date.now();
  let lastPrint = 0;
  net.resetTransferState();
  net.onTransferStats((s) => {
    const now = Date.now();
    if (now - lastPrint < 800) return;
    lastPrint = now;
    console.log(
      `  并发 ${String(s.active).padStart(2)}  ${((s.received / 1048576) || 0).toFixed(1)} MB  ${(
        (s.speed || 0) / 1024
      ).toFixed(0)} KB/s`
    );
  });

  const pool = new net.TaskPool(16);
  await pool.run(jobs, {
    label: '测量',
    onProgress: () => {},
  });
  const sec = (Date.now() - started) / 1000;
  const done = jobs.reduce((a, j) => a + (j.size || 0), 0);
  const final = net.transferSnapshot();
  console.log(
    `\n结果：${jobs.length} 个文件 / ${(done / 1048576).toFixed(1)} MB / ${sec.toFixed(1)}s = ${(
      done / 1024 / sec
    ).toFixed(0)} KB/s 平均；统计口径收到 ${(final.received / 1048576).toFixed(1)} MB`
  );
  fs.rmSync(TMP, { recursive: true, force: true });
}

main().catch((e) => {
  console.error('失败：' + e.message);
  process.exit(1);
});
