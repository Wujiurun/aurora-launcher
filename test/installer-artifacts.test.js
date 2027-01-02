'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { Installer } = require('../src/main/launcher/installer');
const { buildClasspath } = require('../src/main/launcher/launch');

function makeInstaller() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-lib-'));
  const config = {
    get: (key) => (key === 'gameDir' ? root : key === 'downloadSource' ? 'auto' : ''),
  };
  return { inst: new Installer({ config, logger: { info() {}, warn() {}, error() {} }, versions: {}, java: {} }), root };
}

// 1.8~1.12 的官方版本里 net.java.jinput:jinput-platform:2.0.5 只提供 natives classifiers，
// 没有主 jar。以前按 Maven 坐标拼出 jinput-platform-2.0.5.jar 去下载，官方源 404，
// 导致「下载依赖库失败 (1/31 个文件)」整包安装失败。
const jinputPlatform = {
  name: 'net.java.jinput:jinput-platform:2.0.5',
  natives: { windows: 'natives-windows', linux: 'natives-linux', osx: 'natives-osx' },
  downloads: {
    classifiers: {
      'natives-linux': {
        path: 'net/java/jinput/jinput-platform/2.0.5/jinput-platform-2.0.5-natives-linux.jar',
        url: 'https://libraries.minecraft.net/net/java/jinput/jinput-platform/2.0.5/jinput-platform-2.0.5-natives-linux.jar',
        sha1: 'aa',
        size: 1,
      },
      'natives-windows': {
        path: 'net/java/jinput/jinput-platform/2.0.5/jinput-platform-2.0.5-natives-windows.jar',
        url: 'https://libraries.minecraft.net/net/java/jinput/jinput-platform/2.0.5/jinput-platform-2.0.5-natives-windows.jar',
        sha1: 'bb',
        size: 1,
      },
    },
  },
  extract: { exclude: ['META-INF/'] },
};
const jinput = {
  name: 'net.java.jinput:jinput:2.0.5',
  downloads: {
    artifact: {
      path: 'net/java/jinput/jinput/2.0.5/jinput-2.0.5.jar',
      url: 'https://libraries.minecraft.net/net/java/jinput/jinput/2.0.5/jinput-2.0.5.jar',
      sha1: 'cc',
      size: 2,
    },
  },
};

test('只有 classifiers 的库不再拼不存在的 jinput-platform-2.0.5.jar，正常库照常下载', () => {
  const { inst } = makeInstaller();
  const { jobs, natives } = inst._collectLibraries({ libraries: [jinputPlatform, jinput] });
  const files = jobs.map((j) => path.relative(inst.librariesDir, j.dest).replace(/\\/g, '/'));
  assert.ok(!files.includes('net/java/jinput/jinput-platform/2.0.5/jinput-platform-2.0.5.jar'));
  assert.ok(files.includes('net/java/jinput/jinput/2.0.5/jinput-2.0.5.jar'));
  assert.ok(jobs.some((j) => /jinput-platform-2\.0\.5-natives-/.test(j.dest)));
  assert.ok(natives.length > 0);
});

test('启动 classpath 不再包含不存在的 jinput-platform 主 jar', () => {
  const cp = buildClasspath({ libraries: [jinputPlatform, jinput] }, '/tmp/libs', '1.20.1');
  const entries = cp.split(path.delimiter);
  assert.ok(!entries.some((e) => /jinput-platform-2\.0\.5\.jar$/.test(e)), cp);
  assert.ok(entries.some((e) => /jinput-2\.0\.5\.jar$/.test(e)), cp);
});

test('已取消的 signal 会让安装立刻拒绝', async () => {
  const { inst } = makeInstaller();
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => inst.installVanilla('1.20.1', { signal: ac.signal }), /已取消/);
});
