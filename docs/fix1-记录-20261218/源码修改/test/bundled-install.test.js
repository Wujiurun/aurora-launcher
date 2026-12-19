'use strict';

const test = require('node:test');
const assert = require('node:assert');
const bundled = require('../src/main/launcher/bundled.js');

test('winQuoteArg 只给需要保护的参数加引号', () => {
  assert.equal(bundled.winQuoteArg('C:\\ZeroTier\\ZeroTierOne.msi'), 'C:\\ZeroTier\\ZeroTierOne.msi');
  assert.equal(
    bundled.winQuoteArg('C:\\Program Files\\aurora-mc-launcher\\ZeroTierOne.msi'),
    '"C:\\Program Files\\aurora-mc-launcher\\ZeroTierOne.msi"'
  );
  assert.equal(bundled.winQuoteArg(''), '""');
});

test('ZeroTier 安装脚本把带空格的 MSI 路径整体引用，并作为单个 ArgumentList 传入', () => {
  const target = 'C:\\Program Files\\aurora-mc-launcher\\resources\\app.asar.unpacked\\tools\\zerotier\\ZeroTierOne.msi';
  const script = bundled.buildInstallScript('zerotier', target);

  assert.ok(
    script.includes(`-ArgumentList '/i "${target}"'`),
    'msiexec 的两个参数必须在同一个已引用字符串里，不能留裸空格'
  );
  assert.ok(!script.includes("-ArgumentList '/i',"), '不能再把数组交给 -ArgumentList 二次拼接');
  assert.ok(script.includes('-PassThru'), '需要拿回安装器退出码');
  assert.ok(script.includes('exit $p.ExitCode'), 'PowerShell 必须把 msiexec 退出码原样交回');
  assert.ok(script.includes('exit 1312'), 'UAC 取消要映射成 1312');
});

test('无空格路径仍保持可读的原样参数', () => {
  const target = 'G:\\AI_Backup\\ai12\\release\\win-unpacked\\resources\\app.asar.unpacked\\tools\\zerotier\\ZeroTierOne.msi';
  const script = bundled.buildInstallScript('zerotier', target);
  assert.ok(script.includes(`-ArgumentList '/i ${target}'`));
});

test('普通 exe 安装包仍直接用提权进程启动', () => {
  const target = 'C:\\Program Files\\aurora-mc-launcher\\resources\\app.asar.unpacked\\tools\\tailscale\\tailscale-setup.exe';
  const script = bundled.buildInstallScript('tailscale', target);
  assert.ok(script.includes(`-FilePath '${target}'`));
  assert.ok(!script.includes('-ArgumentList'));
  assert.ok(script.includes('-PassThru'));
});
