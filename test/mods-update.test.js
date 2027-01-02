'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { pickLatest, primaryFile, ModManager } = require('../src/main/launcher/mods');

test('版本列表选取：优先 primary 文件，跳过没有文件的版本', () => {
  const v1 = { id: 'a', files: [{ url: 'u1', primary: false }, { url: 'u2', primary: true }] };
  const v2 = { id: 'b', files: [] };
  const v3 = { id: 'c', files: [{ url: 'u3' }] };
  assert.deepEqual(primaryFile(v1), { url: 'u2', primary: true });
  assert.deepEqual(primaryFile(v3), { url: 'u3' });
  assert.equal(primaryFile({ id: 'x' }), null);
  assert.equal(pickLatest([v2, v3]), v3);
  assert.equal(pickLatest([v1, v3]), v1);
  assert.equal(pickLatest([]), null);
  assert.equal(pickLatest(null), null);
});

test('Mod 路径校验：拒绝越界文件名', () => {
  const manager = new ModManager({
    config: { get: () => 'D:\\game' },
    logger: { info() {}, warn() {} },
    shell: {},
  });
  assert.throws(() => manager.modPath('../evil.jar'), /不合法/);
  assert.throws(() => manager.modPath('a/b.jar'), /不合法/);
  assert.throws(() => manager.modPath(''), /不合法/);
});

test('隔离版本读写自己的 mods 目录，不碰全局', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-mods-instance-'));
  const gameDir = path.join(root, 'game');
  const instance = path.join(root, 'instances', 'pack');
  fs.mkdirSync(gameDir, { recursive: true });
  fs.mkdirSync(path.join(instance, 'mods'), { recursive: true });
  fs.writeFileSync(path.join(instance, 'mods', 'a.jar'), 'not-a-real-jar');
  const data = { gameDir, selectedVersionId: '', instanceGameDirs: { 'fabric-1.20.1': instance } };
  const config = {
    get(key) {
      return key ? data[key] : data;
    },
  };
  const manager = new ModManager({ config, logger: { info() {}, warn() {} }, shell: {} });

  const isolated = await manager.list('fabric-1.20.1');
  assert.equal(isolated.length, 1);
  assert.equal(isolated[0].file, 'a.jar');

  const global = await manager.list('other-version');
  assert.equal(global.length, 0, '未隔离版本不应看到实例里的 mod');

  // 写操作同样走实例目录
  fs.writeFileSync(path.join(root, 'b.jar'), 'x');
  const added = await manager.add([path.join(root, 'b.jar')], 'fabric-1.20.1');
  assert.deepEqual(added, ['b.jar']);
  assert.ok(fs.existsSync(path.join(instance, 'mods', 'b.jar')));
  assert.equal(fs.existsSync(path.join(gameDir, 'mods', 'b.jar')), false);
  fs.rmSync(root, { recursive: true, force: true });
});
