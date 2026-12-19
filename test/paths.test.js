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
} = require('../src/main/paths');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-paths-'));
// 用绝对临时目录代替 `F:\env` 这种盘符：Windows 和 Linux 上都成立
const basePath = (name) => path.resolve(os.tmpdir(), 'aurora-base', name);

test('数据根优先级：环境变量 > bootstrap > 老目录 > exe 旁 > 系统默认', () => {
  const base = { isPackaged: true, packagedExeDir: basePath('app'), packagedExeWritable: true };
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
  // 程序装在 D 盘且目录可写：数据跟着程序走
  assert.equal(chooseDataRoot({ ...base, systemDefaultDir: basePath('system') }), basePath('app'));
  // 程序目录不可写（例如 Program Files）：退回系统目录
  assert.equal(
    chooseDataRoot({ ...base, packagedExeWritable: false, systemDefaultDir: basePath('system') }),
    basePath('system')
  );
  // 开发模式：工程根目录
  assert.equal(chooseDataRoot({ isPackaged: false, projectRoot: basePath('work') }), basePath('work'));
});

test('bootstrap.json 读写往返，坏文件按未配置处理', () => {
  const dir = tmp();
  const file = path.join(dir, 'bootstrap.json');
  assert.deepEqual(readBootstrap(file), {});

  writeBootstrap(file, path.join(dir, 'data-root'));
  const parsed = readBootstrap(file);
  assert.equal(parsed.dataRoot, path.join(dir, 'data-root'));

  fs.writeFileSync(file, '{bad json', 'utf8');
  assert.deepEqual(readBootstrap(file), {});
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
