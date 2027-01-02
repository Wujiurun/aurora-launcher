'use strict';

/** 自动更新（OTA）的纯逻辑与校验测试：不联网，全部用本地 HTTP 与桩。 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const updater = require('../src/main/launcher/updater');

function serve(buffer) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buffer.length });
      res.end(buffer);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('版本号比较：新版本才算可更新', () => {
  assert.equal(updater.compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(updater.compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(updater.compareVersions('1.0.0', '1.0.1'), -1);
  assert.equal(updater.compareVersions('v1.2.0', '1.1.9'), 1);
  assert.equal(updater.compareVersions('1.10.0', '1.9.9'), 1, '10 要按数字比而不是字符串');
  assert.equal(updater.compareVersions('2.0.0-beta.1', '2.0.0'), -1);
});

test('清单校验：缺 sha256 / 假链接 / 版本不变都按规则处理', () => {
  const good = {
    version: '1.0.1',
    url: 'https://example.com/aurostrand.exe',
    sha256: 'a'.repeat(64),
    size: 2048,
    notes: '修下载',
  };
  const m = updater.normalizeManifest(good, { currentVersion: '1.0.0' });
  assert.equal(m.available, true);
  assert.equal(m.version, '1.0.1');
  assert.equal(m.notes, '修下载');

  assert.throws(
    () => updater.normalizeManifest({ ...good, sha256: 'xyz' }, { currentVersion: '1.0.0' }),
    /sha256/
  );
  assert.throws(
    () => updater.normalizeManifest({ ...good, url: 'file:///c:/x.exe' }, { currentVersion: '1.0.0' }),
    /http/
  );
  assert.throws(
    () => updater.normalizeManifest({ ...good, size: 10 }, { currentVersion: '1.0.0' }),
    /size/
  );
  assert.equal(updater.normalizeManifest(good, { currentVersion: '1.0.1' }).available, false);
});

test('check()：没配更新源时不报错但说明原因', async () => {
  const r = await updater.check({ url: '', currentVersion: '1.0.0' });
  assert.equal(r.ok, false);
  assert.equal(r.configured, false);
  assert.match(r.error, /更新源/);
});

test('download()：sha256 对得上才留下文件，对不上删掉并报错', async () => {
  const data = crypto.randomBytes(4096);
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  const { server, port } = await serve(data);
  const dir = path.join(os.tmpdir(), `aurostrand-update-test-${process.pid}`);
  try {
    const saved = await updater.download({
      manifest: {
        version: '9.9.9',
        url: `http://127.0.0.1:${port}/aurostrand.exe`,
        sha256: sha,
        size: data.length,
      },
      destDir: dir,
    });
    assert.equal(saved.sha256, sha);
    assert.ok(fs.existsSync(saved.path));
    assert.equal(fs.readFileSync(saved.path).length, data.length);

    // 故意给错的哈希：必须删掉下载文件
    const bad = path.join(dir, 'bad');
    await assert.rejects(
      () =>
        updater.download({
          manifest: {
            version: '9.9.9',
            url: `http://127.0.0.1:${port}/aurostrand.exe`,
            sha256: 'b'.repeat(64),
            size: data.length,
          },
          destDir: bad,
        }),
      /校验失败/
    );
    assert.ok(!fs.existsSync(path.join(bad, 'Aurostrand-Setup-9.9.9.exe')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
});

test('download()：Linux AppImage / deb 清单按链接后缀命名（Windows 仍是 Setup-x.exe）', async () => {
  const data = crypto.randomBytes(4096);
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  const { server, port } = await serve(data);
  const dir = path.join(os.tmpdir(), `aurostrand-update-name-${process.pid}`);
  try {
    const appimage = await updater.download({
      manifest: { version: '9.9.9', url: `http://127.0.0.1:${port}/Aurostrand-9.9.9.AppImage`, sha256: sha, size: data.length },
      destDir: dir,
    });
    assert.equal(path.basename(appimage.path), 'Aurostrand-9.9.9.AppImage');
    const deb = await updater.download({
      manifest: { version: '9.9.9', url: `http://127.0.0.1:${port}/aurostrand_9.9.9_amd64.deb`, sha256: sha, size: data.length },
      destDir: dir,
    });
    assert.equal(path.basename(deb.path), 'Aurostrand-9.9.9.deb');
    const exe = await updater.download({
      manifest: { version: '9.9.9', url: `http://127.0.0.1:${port}/aurostrand.exe`, sha256: sha, size: data.length },
      destDir: dir,
    });
    assert.equal(path.basename(exe.path), 'Aurostrand-Setup-9.9.9.exe');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
});

test('applyAppImageUpdate：ELF 更新包原子替换当前 AppImage 并保留可执行位；非 ELF 拒绝', (t) => {
  if (process.platform !== 'linux') return t.skip('AppImage 自更新仅 Linux 使用；Windows 上 chmod 语义不适用');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-appimage-'));
  try {
    const target = path.join(dir, 'Aurostrand-new.AppImage');
    // 假 AppImage：ELF 魔数 + 占位内容
    fs.writeFileSync(target, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), crypto.randomBytes(4096)]));
    const appImage = path.join(dir, 'Aurostrand-1.0.0.AppImage');
    fs.writeFileSync(appImage, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(2048, 1)]));

    const ok = updater.applyAppImageUpdate({ target, appImage });
    assert.equal(ok.ok, true, ok.error);
    assert.deepStrictEqual(fs.readFileSync(appImage), fs.readFileSync(target));
    assert.equal(fs.statSync(appImage).mode & 0o111, 0o111, '替换后的 AppImage 必须可执行');

    const deb = path.join(dir, 'aurostrand.deb');
    fs.writeFileSync(deb, crypto.randomBytes(4096));
    const bad = updater.applyAppImageUpdate({ target: deb, appImage });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /不是 AppImage/);
    assert.deepStrictEqual(fs.readFileSync(appImage), fs.readFileSync(target), '拒绝时不能改动当前文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
