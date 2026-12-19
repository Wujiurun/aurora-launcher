'use strict';

/**
 * 同一个大文件，单连接 vs 分片调度，实测对比。
 * 用法：node tools/vm-lab/compare-segments.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const net = require('../../src/main/util/net');

const ASSETS_DIR = path.join(process.env.LOCALAPPDATA || '', 'AuroraLauncher', '.minecraft', 'assets');

function biggestAsset() {
  const idxDir = path.join(ASSETS_DIR, 'indexes');
  const file = fs
    .readdirSync(idxDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(idxDir, f))
    .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  const index = JSON.parse(fs.readFileSync(file, 'utf8'));
  const obj = Object.entries(index.objects || {})
    .map(([name, o]) => ({ name, hash: o.hash, size: Number(o.size) || 0 }))
    .sort((a, b) => b.size - a.size)[0];
  return obj;
}

async function timed(fn) {
  const t = Date.now();
  const result = await fn();
  const ms = Date.now() - t;
  return { result, ms };
}

async function main() {
  const asset = biggestAsset();
  const url = `https://resources.download.minecraft.net/${asset.hash.slice(0, 2)}/${asset.hash}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-cmp-'));
  console.log(`对象：${asset.name}`);
  console.log(`大小：${(asset.size / 1048576).toFixed(2)} MB\n`);

  const slots = 16;

  // 单连接
  net.downloadSlots.setCapacity(1);
  const one = await timed(() =>
    net.downloadFile(url, path.join(dir, 'one.bin'), { sha1: asset.hash, size: asset.size, source: 'auto' })
  );
  const oneKb = asset.size / 1024 / (one.ms / 1000);
  console.log(`单连接      ${(one.ms / 1000).toFixed(1)}s  ${oneKb.toFixed(0)} KB/s`);

  // 分片
  net.downloadSlots.setCapacity(slots);
  const many = await timed(async () => {
    try {
      return await net.downloadFileSegmented(url, path.join(dir, 'many.bin'), {
        sha1: asset.hash,
        size: asset.size,
        source: 'auto',
      });
    } catch (e) {
      console.log(`分片失败：${e.message}`);
      return null;
    }
  });
  if (many.result) {
    const manyKb = asset.size / 1024 / (many.ms / 1000);
    console.log(
      `分片(${many.result.segments} 片) ${(many.ms / 1000).toFixed(1)}s  ${manyKb.toFixed(0)} KB/s  → 提升 ${(
        manyKb / oneKb
      ).toFixed(1)}×`
    );
  }

  // 校验两边的文件内容一致
  const a = fs.readFileSync(path.join(dir, 'one.bin'));
  const b = many.result ? fs.readFileSync(path.join(dir, 'many.bin')) : null;
  if (b) console.log(`内容逐字节一致：${a.equals(b)}`);

  fs.rmSync(dir, { recursive: true, force: true });
}

main().catch((e) => {
  console.error('失败：' + e.message);
  process.exit(1);
});
