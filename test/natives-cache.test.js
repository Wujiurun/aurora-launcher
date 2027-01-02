'use strict';

/**
 * natives 解压不该每次启动都重来。
 *
 * 2026-12-13 修「每次启动都在下载」时顺手抓到的同类问题：`_extractNatives()` 原来
 * 每次启动先 rmrf 目标目录再全量解压，光 LWJGL 那套原生库就是十几 MB 的写盘。
 * 现在用「本地库路径/大小/mtime + 排除规则」算指纹，没变就跳过。
 *
 * 判据（这个测试钉的就是这三条）：
 *   1) 首次调用确实解压出文件；
 *   2) 第二次调用走跳过分支，文件 mtime 不变（没重写）；
 *   3) 本地 jar 变了（mtime/大小）→ 重新解压。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const { Installer } = require('../src/main/launcher/installer');

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-natives-'));
  const gameDir = path.join(root, 'mc');
  const libsDir = path.join(gameDir, 'libraries');
  const versionsDir = path.join(gameDir, 'versions');
  fs.mkdirSync(path.join(versionsDir, 'test-1'), { recursive: true });
  fs.mkdirSync(path.join(libsDir, 'org/lwjgl'), { recursive: true });

  // 造一个「原生库」jar：两个文件 + META-INF（应被排除）
  const jarPath = path.join(libsDir, 'org/lwjgl/lwjgl-native.jar');
  const zip = new AdmZip();
  zip.addFile('liblwjgl.so', Buffer.from('fake-native-binary'));
  zip.addFile('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0'));
  zip.writeZip(jarPath);

  const logs = [];
  const logger = { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]), error: (m) => logs.push(['error', m]) };
  const config = { get: (k) => (k === 'gameDir' ? gameDir : k === 'downloadSource' ? 'auto' : null) };
  const versions = {
    versionDir: (id) => path.join(versionsDir, id),
  };
  const installer = new Installer({ config, logger, versions, java: {} });
  const natives = [{ path: 'org/lwjgl/lwjgl-native.jar', extract: { exclude: ['META-INF/'] } }];
  return { root, gameDir, jarPath, installer, logs, natives };
}

test('natives：首次解压、二次跳过、jar 变了才重解压', async () => {
  const fx = makeFixture();
  const target = path.join(fx.gameDir, 'versions', 'test-1', 'natives');

  // 1) 首次：真解压
  await fx.installer._extractNatives('test-1', fx.natives);
  const so = path.join(target, 'liblwjgl.so');
  assert.ok(fs.existsSync(so), '应当解出原生库');
  assert.ok(!fs.existsSync(path.join(target, 'META-INF/MANIFEST.MF')), 'META-INF 应按排除规则跳过');
  assert.ok(fs.existsSync(path.join(target, '.extracted.json')), '应当写下指纹');

  const firstMtime = fs.statSync(so).mtimeMs;
  const firstLogCount = fx.logs.length;

  // 2) 第二次：跳过（不重写文件）
  await new Promise((r) => setTimeout(r, 30)); // 让 mtime 有区分度
  await fx.installer._extractNatives('test-1', fx.natives);
  const secondMtime = fs.statSync(so).mtimeMs;
  assert.strictEqual(secondMtime, firstMtime, '跳过时文件不能被重写（mtime 不变）');
  const skipLog = fx.logs.slice(firstLogCount).find(([, m]) => /跳过解压/.test(m));
  assert.ok(skipLog, '应当留下「跳过解压」日志，便于排查');

  // 3) 输出目录里的文件被删（杀软/手工清理）→ 必须重解压，不能因为「输入没变」就一直跳过
  fs.rmSync(so);
  await fx.installer._extractNatives('test-1', fx.natives);
  assert.ok(fs.existsSync(so), '输出被删后应当重建原生库');

  // 4) jar 变了 → 重新解压
  const afterRestore = fs.statSync(so).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(fx.jarPath, Buffer.concat([fs.readFileSync(fx.jarPath), Buffer.from([0])]));
  await fx.installer._extractNatives('test-1', fx.natives);
  assert.notStrictEqual(fs.statSync(so).mtimeMs, afterRestore, 'jar 变了就必须重新解压');

  fs.rmSync(fx.root, { recursive: true, force: true });
});
