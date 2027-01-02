'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { AssetManager, kindInfo, cleanFileName, projectTypeFor, pickVersionFile } = require('../src/main/launcher/assets');

function makeManager() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-assets-'));
  const gameDir = path.join(root, 'game');
  fs.mkdirSync(gameDir, { recursive: true });
  const config = { get: () => gameDir };
  const shell = { trashItem: (p) => fs.promises.rm(p, { force: true }), openPath: async () => 'ok' };
  return { root, gameDir, manager: new AssetManager({ config, logger: { info() {}, warn() {} }, shell }) };
}

test('资源类型目录固定', () => {
  assert.equal(kindInfo('resourcepacks').dir, 'resourcepacks');
  assert.equal(kindInfo('shaderpacks').dir, 'shaderpacks');
  assert.throws(() => kindInfo('mods'), /资源类型/);
});

test('文件名校验拒绝路径穿越', () => {
  assert.equal(cleanFileName('a.zip'), 'a.zip');
  assert.throws(() => cleanFileName('../a.zip'), /不合法/);
  assert.throws(() => cleanFileName('dir/a.zip'), /不合法/);
  assert.throws(() => cleanFileName(''), /不合法/);
  const { root, manager } = makeManager();
  assert.throws(() => manager.filePath('resourcepacks', '..\\evil.zip'), /不合法/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('安装 zip：复制到对应目录，重名自动加后缀，非 zip 忽略', async () => {
  const { root, gameDir, manager } = makeManager();
  const src = path.join(root, 'MyPack.zip');
  fs.writeFileSync(src, 'zip');
  const txt = path.join(root, 'not.zip.txt');
  fs.writeFileSync(txt, 'x');

  const added = await manager.add('resourcepacks', [src, txt]);
  assert.deepEqual(added, ['MyPack.zip']);
  assert.ok(fs.existsSync(path.join(gameDir, 'resourcepacks', 'MyPack.zip')));

  const again = await manager.add('resourcepacks', [src]);
  assert.deepEqual(again, ['MyPack (2).zip']);

  const shader = path.join(root, 'S.zip');
  fs.writeFileSync(shader, 'zip');
  assert.deepEqual(await manager.add('shaderpacks', [shader]), ['S.zip']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Modrinth 项目类型映射与版本文件选择', () => {
  assert.equal(projectTypeFor('resourcepacks'), 'resourcepack');
  assert.equal(projectTypeFor('shaderpacks'), 'shader');
  assert.throws(() => projectTypeFor('mods'), /资源类型/);

  const primary = { id: 'v1', files: [{ url: 'a', primary: false }, { url: 'b', primary: true }] };
  const fallback = { id: 'v2', files: [{ url: 'c' }] };
  const empty = { id: 'v3', files: [] };
  assert.deepEqual(pickVersionFile([empty, fallback]).file, { url: 'c' });
  assert.deepEqual(pickVersionFile([primary, fallback]).file, { url: 'b', primary: true });
  assert.equal(pickVersionFile([]), null);
  assert.equal(pickVersionFile(null), null);
});

test('隔离版本的资源包落在实例目录', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-assets-instance-'));
  const gameDir = path.join(root, 'game');
  const instance = path.join(root, 'instances', 'pack');
  fs.mkdirSync(gameDir, { recursive: true });
  fs.mkdirSync(path.join(instance, 'shaderpacks'), { recursive: true });
  fs.writeFileSync(path.join(instance, 'shaderpacks', 's.zip'), 'zip');
  const data = { gameDir, selectedVersionId: '', instanceGameDirs: { 'fabric-1.20.1': instance } };
  const config = {
    get(key) {
      return key ? data[key] : data;
    },
  };
  const manager = new AssetManager({
    config,
    logger: { info() {}, warn() {} },
    shell: { trashItem: (p) => fs.promises.rm(p, { force: true }), openPath: async () => 'ok' },
  });

  const isolated = await manager.list('shaderpacks', 'fabric-1.20.1');
  assert.deepEqual(isolated.map((i) => i.file), ['s.zip']);
  const global = await manager.list('shaderpacks', 'other');
  assert.equal(global.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('列表只显示 zip，删除走回收站', async () => {
  const { root, gameDir, manager } = makeManager();
  const dir = path.join(gameDir, 'shaderpacks');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'B.zip'), 'bb');
  fs.writeFileSync(path.join(dir, 'A.zip'), 'a');
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'x');

  const list = await manager.list('shaderpacks');
  assert.deepEqual(list.map((i) => i.file).sort(), ['A.zip', 'B.zip']);
  assert.ok(list.every((i) => i.size > 0 && i.name.endsWith('.zip') === false));

  await manager.remove('shaderpacks', 'A.zip');
  assert.equal(fs.existsSync(path.join(dir, 'A.zip')), false);
  await assert.rejects(manager.remove('shaderpacks', 'A.zip'), /不存在/);
  fs.rmSync(root, { recursive: true, force: true });
});
