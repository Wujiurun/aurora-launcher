'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const abs = (name) => path.resolve(os.tmpdir(), 'aurostrand-inst', name);
const { resolveGameDir, isIsolated, slugify, instancePath } = require('../src/main/launcher/instances');

function fakeConfig(data) {
  return {
    data,
    get(key) {
      return key ? this.data[key] : this.data;
    },
    update(fn) {
      fn(this.data);
      return this.data;
    },
  };
}

test('没有隔离条目时用全局游戏目录', () => {
  const config = fakeConfig({ gameDir: abs('game'), instanceGameDirs: {} });
  assert.equal(resolveGameDir(config), abs('game'));
  assert.equal(resolveGameDir(config, 'fabric-1.20.1'), abs('game'));
  assert.equal(isIsolated(config), false);
});

test('隔离条目按版本生效，未登记版本仍走全局', () => {
  const config = fakeConfig({
    gameDir: abs('game'),
    instanceGameDirs: { 'fabric-1.20.1': abs('packs/sodium'), 'forge-1.20.1': 'relative\\bad' },
  });
  assert.equal(resolveGameDir(config, 'fabric-1.20.1'), abs('packs/sodium'));
  // 相对路径被视为无效，回退全局
  assert.equal(resolveGameDir(config, 'forge-1.20.1'), abs('game'));
  assert.equal(isIsolated(config, 'fabric-1.20.1'), true);
  assert.equal(isIsolated(config, 'forge-1.20.1'), false);
});

test('实例目录名：去非法字符、中文保留、空格转横线', () => {
  assert.equal(slugify('Sodium Plus 1.20'), 'sodium-plus-1.20');
  assert.equal(slugify('我的整合包 v2'), '我的整合包-v2');
  assert.equal(slugify('a/b\\c:d*?'), 'abcd');
  assert.equal(slugify(''), 'pack');
  assert.equal(instancePath(abs('data'), 'Sodium Plus'), path.join(abs('data'), 'instances', 'sodium-plus'));
});
