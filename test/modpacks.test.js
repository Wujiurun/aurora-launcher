'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { parseIndex, normalizeRelPath, ModpackManager } = require('../src/main/launcher/modpacks');
const { zipDirectory, validateArchiveEntry } = require('../src/main/launcher/archive');

const base = {
  formatVersion: 1,
  name: 'Sodium Plus',
  versionId: '1.2.3',
  dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' },
  files: [{ path: 'mods/sodium.jar', downloads: ['https://example.invalid/sodium.jar'], fileSize: 10 }],
};

test('mrpack 清单解析：加载器与版本', () => {
  assert.deepEqual(
    (() => {
      const m = parseIndex(JSON.stringify(base));
      return { minecraft: m.minecraft, loader: m.loader, loaderVersion: m.loaderVersion, files: m.files.length };
    })(),
    { minecraft: '1.20.1', loader: 'fabric', loaderVersion: '0.15.0', files: 1 }
  );

  const forge = parseIndex(JSON.stringify({ ...base, dependencies: { minecraft: '1.12.2', forge: '14.23.5.2860' } }));
  assert.equal(forge.loader, 'forge');
  assert.equal(forge.loaderVersion, '14.23.5.2860');

  const neo = parseIndex(JSON.stringify({ ...base, dependencies: { minecraft: '1.21.1', neoforge: '21.1.0' } }));
  assert.equal(neo.loader, 'neoforge');
  assert.equal(neo.loaderVersion, '21.1.0');

  const vanilla = parseIndex(JSON.stringify({ ...base, dependencies: { minecraft: '1.20.4' } }));
  assert.equal(vanilla.loader, 'vanilla');
  assert.equal(vanilla.loaderVersion, '');

  const quilt = parseIndex(JSON.stringify({ ...base, dependencies: { minecraft: '1.20.1', 'quilt-loader': '0.26.0' } }));
  assert.equal(quilt.loader, 'quilt');
});

test('mrpack 清单非法时明确报错', () => {
  assert.throws(() => parseIndex('{bad json'), /JSON/);
  assert.throws(() => parseIndex(JSON.stringify({ formatVersion: 2, dependencies: { minecraft: '1.20.1' } })), /格式 1/);
  assert.throws(() => parseIndex(JSON.stringify({ formatVersion: 1, dependencies: {} })), /Minecraft 版本/);
});

test('zip 解压路径校验拒绝穿越、绝对路径和控制字符', () => {
  assert.doesNotThrow(() => validateArchiveEntry('./instance/mods/a.jar'));
  assert.doesNotThrow(() => validateArchiveEntry('game/versions/1.20.1/1.20.1.json'));
  assert.throws(() => validateArchiveEntry('../evil.txt'), /非法路径/);
  assert.throws(() => validateArchiveEntry('/etc/passwd'), /非法路径/);
  assert.throws(() => validateArchiveEntry('C:/windows/evil'), /非法路径/);
  assert.throws(() => validateArchiveEntry('a/b\nc'), /非法路径/);
});

test('zip 导出在扩展名大写时仍是真正的 zip 文件头', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-zip-upper-'));
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.txt'), 'hello');
    const out = path.join(root, 'PACK.ZIP');
    await zipDirectory(src, out);
    const header = fs.readFileSync(out).subarray(0, 4).toString('hex');
    assert.equal(header, '504b0304');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('整合包内路径校验拒绝穿越/绝对路径', () => {
  assert.equal(normalizeRelPath('mods/a.jar'), 'mods/a.jar');
  assert.equal(normalizeRelPath('config\\x.toml'), 'config/x.toml');
  assert.throws(() => normalizeRelPath('../evil'), /非法路径/);
  assert.throws(() => normalizeRelPath('/etc/passwd'), /非法路径/);
  assert.throws(() => normalizeRelPath('C:/windows'), /非法路径/);
  assert.throws(() => normalizeRelPath(''), /非法路径/);
  assert.throws(() => normalizeRelPath('mods/x\n  dir=C:/evil'), /非法路径/);
  assert.throws(() => normalizeRelPath('mods/CON'), /非法路径/);
  assert.throws(() => normalizeRelPath('mods/bad?.jar'), /非法路径/);
});

test('导出实例：把隔离目录里的 mods/config/选项打进 zip', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-export-'));
  const instance = path.join(root, 'instances', 'pack');
  fs.mkdirSync(path.join(instance, 'mods'), { recursive: true });
  fs.mkdirSync(path.join(instance, 'config'), { recursive: true });
  fs.writeFileSync(path.join(instance, 'mods', 'a.jar'), 'x');
  fs.writeFileSync(path.join(instance, 'config', 'x.toml'), 'a=1');
  fs.writeFileSync(path.join(instance, 'options.txt'), 'lang:zh_cn');
  const data = { gameDir: path.join(root, 'game'), selectedVersionId: '', instanceGameDirs: {} };
  const config = {
    get(key) {
      return key ? data[key] : data;
    },
    update(fn) {
      fn(data);
      return data;
    },
  };
  const manager = new ModpackManager({
    config,
    logger: { info() {}, warn() {} },
    shell: {},
    installer: {},
    dataRoot: root,
  });
  data.instanceGameDirs = { 'v1': instance };
  const out = path.join(root, 'export.zip');
  const res = await manager.export('v1', out);
  assert.equal(res.gameDir, path.resolve(instance));
  const names = new AdmZip(out).getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
  assert.ok(names.includes('mods/a.jar'), JSON.stringify(names));
  assert.ok(names.includes('config/x.toml'));
  assert.ok(names.includes('options.txt'));
  assert.ok(names.includes('.aurora-export.json'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('inspect 读取真实文件：文件数与 overrides 数', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-mrpack-'));
  const file = path.join(root, 'pack.mrpack');
  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(base), 'utf8'));
  zip.addFile('overrides/config/x.toml', Buffer.from('a=1', 'utf8'));
  zip.addFile('overrides/mods/readme.txt', Buffer.from('x', 'utf8'));
  zip.writeZip(file);

  const manager = new ModpackManager({
    config: { get: () => 'D:\\game' },
    logger: { info() {}, warn() {} },
    shell: {},
    installer: {},
    dataRoot: root,
  });
  const info = await manager.inspect(file);
  assert.equal(info.name, 'Sodium Plus');
  assert.equal(info.minecraft, '1.20.1');
  assert.equal(info.loader, 'fabric');
  assert.equal(info.fileCount, 1);
  assert.equal(info.overrideCount, 2);

  const notPack = path.join(root, 'not.zip');
  const z2 = new AdmZip();
  z2.addFile('readme.txt', Buffer.from('x'));
  z2.writeZip(notPack);
  await assert.rejects(manager.inspect(notPack), /modrinth.index.json/);
  fs.rmSync(root, { recursive: true, force: true });
});

function fakeConfig(data) {
  return {
    get(key) {
      return key ? data[key] : data;
    },
    update(fn) {
      fn(data);
      return data;
    },
  };
}

test('mrpack 导入会复用同目录下校验通过的本地文件，不联网下载', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-mrpack-local-'));
  try {
    const packDir = path.join(root, 'packs');
    fs.mkdirSync(packDir, { recursive: true });
    const content = Buffer.from('local mod content');
    const sha1 = crypto.createHash('sha1').update(content).digest('hex');
    const sha512 = crypto.createHash('sha512').update(content).digest('hex');
    const index = {
      formatVersion: 1,
      name: 'Local Reuse',
      dependencies: { minecraft: '1.20.1' },
      files: [
        {
          path: 'mods/a.jar',
          hashes: { sha1, sha512 },
          downloads: ['https://example.invalid/a.jar'],
          fileSize: content.length,
        },
      ],
    };
    const packFile = path.join(packDir, 'pack.mrpack');
    const zip = new AdmZip();
    zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index), 'utf8'));
    zip.addFile('overrides/config/x.toml', Buffer.from('a=1', 'utf8'));
    zip.writeZip(packFile);
    fs.mkdirSync(path.join(packDir, 'local', 'mods'), { recursive: true });
    fs.writeFileSync(path.join(packDir, 'local', 'mods', 'a.jar'), content);

    const data = {
      gameDir: path.join(root, 'game'),
      instanceGameDirs: {},
      downloadSource: 'auto',
      downloadConcurrency: 4,
    };
    const manager = new ModpackManager({
      config: fakeConfig(data),
      logger: { info() {}, warn() {} },
      shell: {},
      installer: { installVanilla: async () => 'v1' },
      dataRoot: root,
    });
    // 模拟原版安装把版本目录落盘（auto-fork 需要从它复制独立版本）
    fs.mkdirSync(path.join(root, 'game', 'versions', 'v1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'game', 'versions', 'v1', 'v1.json'), JSON.stringify({ id: 'v1' }));
    fs.writeFileSync(path.join(root, 'game', 'versions', 'v1', 'aurora.json'), JSON.stringify({ loader: 'vanilla' }));
    const result = await manager.install(packFile);
    assert.equal(result.localReused, 1);
    assert.equal(fs.readFileSync(path.join(result.instanceDir, 'mods', 'a.jar'), 'utf8'), 'local mod content');
    assert.equal(fs.readFileSync(path.join(result.instanceDir, 'config', 'x.toml'), 'utf8'), 'a=1');
    const meta = JSON.parse(fs.readFileSync(path.join(result.instanceDir, '.aurora-pack.json'), 'utf8'));
    assert.equal(meta.localReused, 1);
    assert.equal(meta.sourcePack, path.join(result.instanceDir, 'pack', 'pack.mrpack'));
    assert.ok(fs.existsSync(meta.sourcePack));
    // 自动为这个整合包复制独立版本（pack 是通用文件名，回退用整合包显示名 Local Reuse）
    assert.equal(result.versionId, 'Local Reuse');
    assert.equal(meta.versionId, 'Local Reuse');
    assert.equal(data.instanceGameDirs['Local Reuse'], result.instanceDir);
    assert.ok(fs.existsSync(path.join(root, 'game', 'versions', 'Local Reuse', 'Local Reuse.json')));
    // 原基础版本仍保留，供后续导入复用
    assert.ok(fs.existsSync(path.join(root, 'game', 'versions', 'v1', 'v1.json')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('完整环境导出/导入包含实例、版本、依赖库、资源、Java 和原整合包文件，导入不调用安装器', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-full-pack-'));
  try {
    const sourceRoot = path.join(root, 'source');
    const dataRoot = path.join(sourceRoot, 'dataRoot');
    const gameDir = path.join(dataRoot, '.minecraft');
    const instanceDir = path.join(dataRoot, 'instances', 'pack');
    const versionId = '1.20.1-forge-47.4.13';
    const baseVersion = '1.20.1';
    for (const id of [baseVersion, versionId]) {
      fs.mkdirSync(path.join(gameDir, 'versions', id), { recursive: true });
    }
    fs.writeFileSync(
      path.join(gameDir, 'versions', baseVersion, `${baseVersion}.json`),
      JSON.stringify({ id: baseVersion, javaVersion: { majorVersion: 17 } })
    );
    fs.writeFileSync(
      path.join(gameDir, 'versions', baseVersion, 'aurora.json'),
      JSON.stringify({ loader: 'vanilla', mcVersion: baseVersion })
    );
    fs.writeFileSync(
      path.join(gameDir, 'versions', versionId, `${versionId}.json`),
      JSON.stringify({ id: versionId, inheritsFrom: baseVersion })
    );
    fs.writeFileSync(
      path.join(gameDir, 'versions', versionId, 'aurora.json'),
      JSON.stringify({ loader: 'forge', loaderVersion: '47.4.13', mcVersion: baseVersion })
    );
    fs.mkdirSync(path.join(gameDir, 'libraries', 'a'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'libraries', 'a', 'lib.jar'), 'lib');
    fs.mkdirSync(path.join(gameDir, 'assets', 'indexes'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'assets', 'indexes', '5.json'), '{}');
    fs.mkdirSync(path.join(instanceDir, 'mods'), { recursive: true });
    fs.mkdirSync(path.join(instanceDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(instanceDir, 'mods', 'a.jar'), 'mod');
    fs.writeFileSync(path.join(instanceDir, 'config', 'x.toml'), 'a=1');
    const sourcePack = path.join(sourceRoot, 'sample.mrpack');
    fs.writeFileSync(sourcePack, 'fake mrpack');
    fs.writeFileSync(
      path.join(instanceDir, '.aurora-pack.json'),
      JSON.stringify({
        name: 'Full Pack',
        minecraft: baseVersion,
        loader: 'forge',
        loaderVersion: '47.4.13',
        versionId,
        sourcePack,
      })
    );
    fs.mkdirSync(path.join(dataRoot, 'data', 'runtime', 'jre-17', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe'), 'java');

    const sourceData = {
      gameDir,
      selectedVersionId: versionId,
      instanceGameDirs: { [versionId]: instanceDir },
      customDownloadSource: '',
    };
    const exporter = new ModpackManager({
      config: fakeConfig(sourceData),
      logger: { info() {}, warn() {} },
      shell: {},
      installer: {},
      dataRoot: dataRoot,
    });
    const exported = await exporter.exportFull(versionId, path.join(root, 'exports'));
    assert.equal(exported.metadata.format, 'aurora-full/1');
    assert.deepEqual(exported.versions, [versionId, baseVersion]);
    assert.deepEqual(exported.runtime, ['jre-17']);
    assert.equal(exported.pack, true);
    const exportDir = exported.targetDir;
    assert.ok(fs.existsSync(path.join(exportDir, 'instance', 'mods', 'a.jar')));
    assert.ok(fs.existsSync(path.join(exportDir, 'game', 'versions', baseVersion, `${baseVersion}.json`)));
    assert.ok(fs.existsSync(path.join(exportDir, 'game', 'libraries', 'a', 'lib.jar')));
    assert.ok(fs.existsSync(path.join(exportDir, 'game', 'assets', 'indexes', '5.json')));
    assert.ok(fs.existsSync(path.join(exportDir, 'runtime', 'jre-17', 'bin', 'java.exe')));
    assert.ok(fs.existsSync(path.join(exportDir, 'pack', 'sample.mrpack')));

    const targetRoot = path.join(root, 'target');
    const targetGameDir = path.join(targetRoot, '.minecraft');
    fs.mkdirSync(path.join(targetGameDir, 'libraries', 'a'), { recursive: true });
    fs.writeFileSync(path.join(targetGameDir, 'libraries', 'a', 'lib.jar'), 'OLD');
    fs.mkdirSync(path.join(targetRoot, 'data', 'runtime', 'jre-17', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(targetRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe'), 'OLDJ');
    const targetData = {
      gameDir: targetGameDir,
      selectedVersionId: '',
      instanceGameDirs: {},
      customDownloadSource: '',
    };
    const importer = new ModpackManager({
      config: fakeConfig(targetData),
      logger: { info() {}, warn() {} },
      shell: {},
      installer: new Proxy({}, { get() { throw new Error('导入完整环境不应调用安装器'); } }),
      dataRoot: targetRoot,
    });
    const imported = await importer.importFull(exportDir);
    // 导入完整环境会自动给这个整合包复制一份独立版本，原基础版本仍保留
    assert.notEqual(imported.versionId, versionId);
    assert.ok(fs.existsSync(path.join(targetGameDir, 'versions', imported.versionId, `${imported.versionId}.json`)));
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(targetGameDir, 'versions', imported.versionId, `${imported.versionId}.json`), 'utf8')).id,
      imported.versionId
    );
    assert.ok(fs.existsSync(path.join(targetGameDir, 'versions', versionId, `${versionId}.json`)));
    assert.ok(fs.existsSync(path.join(targetGameDir, 'versions', baseVersion, `${baseVersion}.json`)));
    assert.equal(fs.readFileSync(path.join(targetGameDir, 'libraries', 'a', 'lib.jar'), 'utf8'), 'lib');
    assert.ok(fs.existsSync(path.join(targetGameDir, 'assets', 'indexes', '5.json')));
    assert.equal(
      fs.readFileSync(path.join(targetRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe'), 'utf8'),
      'java'
    );
    assert.ok(fs.existsSync(path.join(imported.instanceDir, 'mods', 'a.jar')));
    assert.ok(fs.existsSync(path.join(imported.instanceDir, 'config', 'x.toml')));
    assert.equal(targetData.instanceGameDirs[imported.versionId], imported.instanceDir);
    assert.ok(fs.existsSync(path.join(imported.instanceDir, 'pack', 'sample.mrpack')));
    const importedMeta = JSON.parse(
      fs.readFileSync(path.join(imported.instanceDir, '.aurora-pack.json'), 'utf8')
    );
    assert.equal(importedMeta.sourcePack, path.join(imported.instanceDir, 'pack', 'sample.mrpack'));
    assert.equal(importedMeta.versionId, imported.versionId);

    // 跨平台完整环境必须拒绝，而且不能覆盖现有 libraries / runtime。
    const metaPath = path.join(exportDir, 'aurora-full.json');
    const origMeta = fs.readFileSync(metaPath, 'utf8');
    const badPlatform = process.platform === 'win32' ? 'linux' : 'win32';
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ ...JSON.parse(origMeta), platform: badPlatform }, null, 2)
    );
    fs.writeFileSync(path.join(targetGameDir, 'libraries', 'a', 'lib.jar'), 'KEEP-LIB');
    fs.writeFileSync(path.join(targetRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe'), 'KEEP-JAVA');
    await assert.rejects(() => importer.importFull(exportDir), /不能直接导入/);
    assert.equal(fs.readFileSync(path.join(targetGameDir, 'libraries', 'a', 'lib.jar'), 'utf8'), 'KEEP-LIB');
    assert.equal(
      fs.readFileSync(path.join(targetRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe'), 'utf8'),
      'KEEP-JAVA'
    );
    fs.writeFileSync(path.join(targetGameDir, 'libraries', 'a', 'lib.jar'), 'lib');
    fs.writeFileSync(path.join(targetRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe'), 'java');
    fs.writeFileSync(metaPath, origMeta);

    // 新的默认交付形式：完整环境导出为单个 zip，导入也从 zip 恢复。
    const zipPath = path.join(root, 'full-env.zip');
    const zipExport = await exporter.exportFullZip(versionId, zipPath);
    assert.equal(zipExport.targetZip, zipPath);
    assert.ok(fs.existsSync(zipPath));
    const zipTargetRoot = path.join(root, 'zip-target');
    const zipTargetGameDir = path.join(zipTargetRoot, '.minecraft');
    const zipTargetData = {
      gameDir: zipTargetGameDir,
      selectedVersionId: '',
      instanceGameDirs: {},
      customDownloadSource: '',
    };
    const zipImporter = new ModpackManager({
      config: fakeConfig(zipTargetData),
      logger: { info() {}, warn() {} },
      shell: {},
      installer: new Proxy({}, { get() { throw new Error('zip 导入不应调用安装器'); } }),
      dataRoot: zipTargetRoot,
    });
    const zipImported = await zipImporter.importFullZip(zipPath);
    assert.notEqual(zipImported.versionId, versionId);
    assert.ok(
      fs.existsSync(
        path.join(zipTargetGameDir, 'versions', zipImported.versionId, `${zipImported.versionId}.json`)
      )
    );
    assert.ok(fs.existsSync(path.join(zipTargetGameDir, 'versions', baseVersion, `${baseVersion}.json`)));
    assert.ok(fs.existsSync(path.join(zipTargetGameDir, 'libraries', 'a', 'lib.jar')));
    assert.ok(fs.existsSync(path.join(zipTargetRoot, 'data', 'runtime', 'jre-17', 'bin', 'java.exe')));
    assert.ok(fs.existsSync(path.join(zipImported.instanceDir, 'mods', 'a.jar')));
    assert.ok(fs.existsSync(path.join(zipImported.instanceDir, 'pack', 'sample.mrpack')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
