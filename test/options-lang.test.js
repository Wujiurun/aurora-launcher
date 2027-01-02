'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseLang, withLang, ensureGameLanguage, DEFAULT_LANG } = require('../src/main/launcher/options');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-options-'));
}

test('parseLang 从 options.txt 文本里读出语言', () => {
  assert.equal(parseLang('fov:0.5\nlang:en_us\n'), 'en_us');
  assert.equal(parseLang('lang:zh_cn'), 'zh_cn');
  assert.equal(parseLang('fov:0.5'), null);
  assert.equal(parseLang(''), null);
});

test('withLang 替换已有 lang 行，且不动其它键', () => {
  const out = withLang('fov:0.5\nlang:en_us\nrenderDistance:12\n', 'zh_cn');
  assert.equal(out, 'fov:0.5\nlang:zh_cn\nrenderDistance:12\n');
});

test('withLang 在没有 lang 行时补一行', () => {
  const out = withLang('fov:0.5\n', 'zh_cn');
  assert.ok(out.startsWith('fov:0.5\n'));
  assert.equal(parseLang(out), 'zh_cn');
});

test('没有 options.txt 时新建并写中文', async () => {
  const dir = tmpDir();
  const r = await ensureGameLanguage(dir);
  assert.equal(r.changed, true);
  assert.equal(r.reason, 'created');
  const text = fs.readFileSync(path.join(dir, 'options.txt'), 'utf8');
  assert.equal(parseLang(text), DEFAULT_LANG);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('en_us 会被改成中文，其它键保留', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'options.txt'), 'fov:0.5\nlang:en_us\n', 'utf8');
  const r = await ensureGameLanguage(dir);
  assert.equal(r.changed, true);
  assert.equal(r.reason, 'flipped');
  const text = fs.readFileSync(path.join(dir, 'options.txt'), 'utf8');
  assert.equal(parseLang(text), 'zh_cn');
  assert.ok(text.includes('fov:0.5'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('用户自己选过的语言不覆盖', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'options.txt'), 'lang:ja_jp\n', 'utf8');
  const r = await ensureGameLanguage(dir);
  assert.equal(r.changed, false);
  assert.equal(r.reason, 'user-choice');
  assert.equal(parseLang(fs.readFileSync(path.join(dir, 'options.txt'), 'utf8')), 'ja_jp');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('已经是中文就不重复写', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'options.txt'), 'lang:zh_cn\n', 'utf8');
  const r = await ensureGameLanguage(dir);
  assert.equal(r.changed, false);
  assert.equal(r.reason, 'already');
  fs.rmSync(dir, { recursive: true, force: true });
});
