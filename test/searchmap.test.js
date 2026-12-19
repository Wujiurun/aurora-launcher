'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { translateQuery, hasChinese } = require('../src/main/launcher/searchmap');

test('中文关键词换成英文，连锁挖矿 → vein mining', () => {
  const r = translateQuery('连锁挖矿');
  assert.equal(r.used, 'vein mining');
  assert.equal(r.translated, true);
  assert.equal(r.original, '连锁挖矿');
});

test('长词优先：连锁挖矿 不会被拆成「连锁」+ 残留', () => {
  const r = translateQuery('连锁挖掘');
  assert.equal(r.used, 'vein mining');
});

test('本来就是英文的查询原样返回，不算翻译', () => {
  const r = translateQuery('sodium');
  assert.equal(r.used, 'sodium');
  assert.equal(r.translated, false);
});

test('空查询返回空串', () => {
  const r = translateQuery('   ');
  assert.equal(r.used, '');
  assert.equal(r.translated, false);
});

test('表里没有的中文退回原文，不硬凑英文', () => {
  const r = translateQuery('量子纠缠机');
  assert.equal(r.used, '量子纠缠机');
  assert.equal(r.translated, false);
});

test('中英混写：中文部分翻译，未收录的中文词被丢掉只留英文', () => {
  const r = translateQuery('小地图 minimap 这种东西');
  assert.equal(r.translated, true);
  assert.ok(!/[\u4e00-\u9fff]/.test(r.used), `还应残留中文：${r.used}`);
  assert.ok(r.used.includes('minimap'), r.used);
});

test('hasChinese 认得中日韩统一表意文字', () => {
  assert.equal(hasChinese('砍树'), true);
  assert.equal(hasChinese('timber'), false);
  assert.equal(hasChinese(''), false);
});
