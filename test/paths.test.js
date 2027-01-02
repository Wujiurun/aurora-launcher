'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const {
  chooseDataRoot,
  writeBootstrap,
  readBootstrap,
  isWritableDir,
  migrateUserData,
  hasUserData,
  safeDataDirFor,
} = require('../src/main/paths');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-paths-'));
// 用绝对临时目录代替 `F:\env` 这种盘符：Windows 和 Linux 上都成立
const basePath = (name) => path.resolve(os.tmpdir(), 'aurostrand-base', name);

test('数据根优先级：环境变量 > bootstrap > 老目录 > 安装目录外安全目录 > 系统默认', () => {
  const base = { isPackaged: true, safeDataDir: basePath('safe'), safeDataWritable: true };
  assert.equal(
    chooseDataRoot({
      ...base,
      envDataDir: basePath('env'),
      bootstrapRoot: basePath('chosen'),
      legacyDataDir: basePath('legacy'),
      systemDefaultDir: basePath('system'),
    }),
    basePath('env')
  );
  assert.equal(
    chooseDataRoot({
      ...base,
      bootstrapRoot: basePath('chosen'),
      legacyDataDir: basePath('legacy'),
      systemDefaultDir: basePath('system'),
    }),
    basePath('chosen')
  );
  // 升级用户：旧数据在 C 盘时保持原地，避免切完看不到版本
  assert.equal(
    chooseDataRoot({ ...base, legacyDataDir: basePath('legacy'), systemDefaultDir: basePath('system') }),
    basePath('legacy')
  );
  // 默认放在安装目录外的安全数据根（不是 exe 旁边，避免 NSIS 升级清空安装目录）
  assert.equal(chooseDataRoot({ ...base, systemDefaultDir: basePath('system') }), basePath('safe'));
  // 安全目录不可写（例如 Program Files 旁边）：退回系统目录
  assert.equal(
    chooseDataRoot({ ...base, safeDataWritable: false, systemDefaultDir: basePath('system') }),
    basePath('system')
  );
  // 开发模式：工程根目录
  assert.equal(chooseDataRoot({ isPackaged: false, projectRoot: basePath('work') }), basePath('work'));
});

test('安装版安全数据根是安装目录同级目录，便携版在便携目录下', () => {
  assert.equal(
    safeDataDirFor({ packagedExeDir: basePath('app') }),
    path.join(path.dirname(basePath('app')), 'AurostrandData')
  );
  assert.equal(
    safeDataDirFor({ portableExeDir: basePath('usb') }),
    path.join(basePath('usb'), 'AurostrandData')
  );
  const exeInsideData = path.join(basePath('x'), 'AurostrandData');
  assert.notEqual(
    path.resolve(safeDataDirFor({ packagedExeDir: exeInsideData })),
    path.resolve(exeInsideData)
  );
});

test('旧安装目录用户数据迁移：同盘移动、已存在目标不覆盖', () => {
  const root = tmp();
  const oldRoot = path.join(root, 'app');
  const newRoot = path.join(root, 'data');
  fs.mkdirSync(path.join(oldRoot, '.minecraft', 'versions'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, '.minecraft', 'versions', 'a.txt'), 'old');
  fs.mkdirSync(path.join(oldRoot, 'instances', 'pack'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, 'instances', 'pack', 'b.txt'), 'inst');
  fs.mkdirSync(path.join(oldRoot, 'data', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, 'data', 'logs', 'l.log'), 'log');
  fs.mkdirSync(newRoot, { recursive: true });
  // 目标已经有一个 data，不应覆盖
  fs.mkdirSync(path.join(newRoot, 'data'), { recursive: true });
  fs.writeFileSync(path.join(newRoot, 'data', 'keep.txt'), 'keep');
  assert.equal(hasUserData(oldRoot), true);
  const res = migrateUserData(oldRoot, newRoot);
  assert.deepEqual(res.moved.sort(), ['.minecraft', 'instances']);
  assert.deepEqual(res.failed, []);
  assert.ok(fs.existsSync(path.join(newRoot, '.minecraft', 'versions', 'a.txt')));
  assert.ok(fs.existsSync(path.join(newRoot, 'instances', 'pack', 'b.txt')));
  assert.ok(fs.existsSync(path.join(newRoot, 'data', 'keep.txt')));
  assert.equal(fs.existsSync(path.join(oldRoot, '.minecraft')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('bootstrap.json 读写往返；坏主文件回退 .bak，无备份时按未配置处理', () => {
  const dir = tmp();
  const file = path.join(dir, 'bootstrap.json');
  assert.deepEqual(readBootstrap(file), {});

  writeBootstrap(file, path.join(dir, 'data-root'));
  const parsed = readBootstrap(file);
  assert.equal(parsed.dataRoot, path.join(dir, 'data-root'));

  fs.writeFileSync(file, '{bad json', 'utf8');
  assert.deepEqual(readBootstrap(file), {});

  writeBootstrap(file, path.join(dir, 'root-1'));
  writeBootstrap(file, path.join(dir, 'root-2'));
  assert.equal(readBootstrap(file).dataRoot, path.join(dir, 'root-2'));
  fs.writeFileSync(file, '{bad json', 'utf8');
  assert.equal(readBootstrap(file).dataRoot, path.join(dir, 'root-1'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('可写目录判断：能建能删为真，文件当目录为假', () => {
  const dir = tmp();
  assert.equal(isWritableDir(path.join(dir, 'sub')), true);
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'x');
  assert.equal(isWritableDir(file), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
