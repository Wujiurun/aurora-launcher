'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { scan, importFrom } = require('../src/main/launcher/importers');

function makeSource() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-import-src-'));
  fs.mkdirSync(path.join(root, 'versions', '1.20.1-fabric'), { recursive: true });
  fs.writeFileSync(path.join(root, 'versions', '1.20.1-fabric', '1.20.1-fabric.json'), '{}');
  fs.mkdirSync(path.join(root, 'mods'), { recursive: true });
  fs.writeFileSync(path.join(root, 'mods', 'a.jar'), 'x');
  fs.writeFileSync(path.join(root, 'mods', 'readme.txt'), 'x');
  fs.mkdirSync(path.join(root, 'resourcepacks'), { recursive: true });
  fs.writeFileSync(path.join(root, 'resourcepacks', 'p.zip'), 'z');
  fs.mkdirSync(path.join(root, 'shaderpacks'), { recursive: true });
  fs.writeFileSync(path.join(root, 'shaderpacks', 's.zip'), 'z');
  fs.mkdirSync(path.join(root, 'saves', 'world1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'saves', 'world1', 'level.dat'), 'x');
  return root;
}

test('扫描另一个启动器目录：统计各区域数量，忽略非 jar/zip', async () => {
  const src = makeSource();
  const info = await scan(src);
  const map = Object.fromEntries(info.areas.map((a) => [a.key, a.count]));
  assert.deepEqual(map, { versions: 1, mods: 1, resourcepacks: 1, shaderpacks: 1, saves: 1 });
  assert.equal(info.total, 5);
  await assert.rejects(scan(path.join(src, 'missing')), /不存在/);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-import-empty-'));
  await assert.rejects(scan(empty), /没有找到/);
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
});

test('导入：复制版本/Mod/资源包/光影；同名版本跳过；存档默认不导入', async () => {
  const src = makeSource();
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-import-dst-'));
  fs.mkdirSync(path.join(target, 'versions', '1.20.1-fabric'), { recursive: true });

  const res = await importFrom(src, target);
  assert.equal(res.copied.versions, 0);
  assert.equal(res.skipped.versions, 1);
  assert.equal(res.copied.mods, 1);
  assert.equal(res.skipped.mods, 0);
  assert.equal(res.copied.resourcepacks, 1);
  assert.equal(res.copied.shaderpacks, 1);
  assert.equal(res.copied.saves || 0, 0);
  assert.equal(fs.existsSync(path.join(target, 'saves', 'world1')), false);
  assert.ok(fs.existsSync(path.join(target, 'mods', 'a.jar')));

  const withSaves = await importFrom(src, target, { includeSaves: true });
  assert.equal(withSaves.copied.saves, 1);
  assert.equal(withSaves.skipped.mods, 1, '再次导入时同名 Mod 会跳过并另存');
  assert.ok(fs.existsSync(path.join(target, 'saves', 'world1', 'level.dat')));
  fs.rmSync(src, { recursive: true, force: true });
  fs.rmSync(target, { recursive: true, force: true });
});
