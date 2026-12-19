'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LICENSES = path.join(ROOT, 'LICENSES');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('LICENSES 清单存在且格式正确', () => {
  const manifest = readJson(path.join(LICENSES, 'manifest.json'));
  assert.ok(Array.isArray(manifest.components), 'components 应该是数组');
  assert.ok(manifest.components.length > 0, '至少要有组件');
  for (const c of manifest.components) {
    assert.ok(c.name, '组件要有名字');
    assert.ok(c.license, `${c.name} 缺少协议标识`);
    assert.ok(['runtime', 'build', 'optional'].includes(c.scope), `${c.name} 的 scope 不合法`);
  }
});

test('每个生产依赖都在清单里且随包分发', () => {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  const manifest = readJson(path.join(LICENSES, 'manifest.json'));
  const byName = new Map(manifest.components.map((c) => [c.name, c]));
  for (const name of Object.keys(pkg.dependencies || {})) {
    const entry = byName.get(name);
    assert.ok(entry, `生产依赖 ${name} 没进 LICENSES 清单`);
    assert.equal(entry.scope, 'runtime', `${name} 应标记为随包分发`);
    assert.equal(entry.shipped, true, `${name} 的 shipped 应为 true`);
  }
});

test('随包组件的协议原文都在 LICENSES 目录里', () => {
  const manifest = readJson(path.join(LICENSES, 'manifest.json'));
  const runtime = manifest.components.filter((c) => c.scope === 'runtime' && (c.licenseFiles || []).length);
  assert.ok(runtime.length >= 2, '至少要收录 adm-zip 和 ws 的协议原文');
  for (const c of runtime) {
    for (const rel of c.licenseFiles) {
      const file = path.join(ROOT, rel);
      assert.ok(fs.existsSync(file), `${c.name} 的协议文件不存在：${rel}`);
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(text.length > 100, `${c.name} 的协议文本太短，可能是空文件`);
    }
  }
});

test('THIRD-PARTY.md 覆盖所有组件', () => {
  const manifest = readJson(path.join(LICENSES, 'manifest.json'));
  const md = fs.readFileSync(path.join(LICENSES, 'THIRD-PARTY.md'), 'utf8');
  for (const c of manifest.components) {
    assert.ok(md.includes(c.name), `THIRD-PARTY.md 漏了 ${c.name}`);
  }
});

test('随包外部程序（aria2 / ZeroTier / Tailscale）已登记且协议随包', () => {
  const manifest = readJson(path.join(LICENSES, 'manifest.json'));
  const byName = new Map(manifest.components.map((c) => [c.name, c]));
  const cases = [
    { re: /aria2/i, spdx: 'GPL-2.0-or-later' },
    { re: /ZeroTier/i, spdx: 'BSL-1.1' },
    { re: /Tailscale/i, spdx: 'BSD-3-Clause' },
  ];
  for (const { re, spdx } of cases) {
    const entry = manifest.components.find((c) => re.test(c.name));
    assert.ok(entry, `缺少 ${re} 的协议登记`);
    assert.equal(entry.scope, 'runtime', `${entry.name} 现在是随包分发，scope 应为 runtime`);
    assert.equal(entry.shipped, true, `${entry.name} 的 shipped 应为 true`);
    assert.equal(entry.license, spdx, `${entry.name} 的协议标识应为 ${spdx}`);
    assert.ok((entry.licenseFiles || []).length > 0, `${entry.name} 必须附带协议原文`);
    for (const rel of entry.licenseFiles) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `${entry.name} 的协议文件不存在：${rel}`);
    }
  }
  // 不要留下「optional」的旧分组（用户已改成随包）
  assert.equal(manifest.components.filter((c) => c.scope === 'optional').length, 0, '不应再有未随包的 optional 组件');
});
