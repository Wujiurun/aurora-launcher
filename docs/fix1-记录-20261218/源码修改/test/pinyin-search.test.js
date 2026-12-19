'use strict';

/**
 * 搜索内核的行为契约。
 * 新界面的搜索栏必须同时吃：中文、全拼连写、空格分词拼音、首字母、英文，
 * 而且设置项要排在整页条目前面（搜「内存」应该先给「最大内存」而不是「设置」）。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const url = (rel) => pathToFileURL(path.join(__dirname, '..', rel)).href;
const load = () => Promise.all([import(url('src/renderer/js/ui/registry.js')), import(url('src/renderer/js/ui/pinyin.js'))]);

test('中文子串命中条目本身', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const hits = searchItems('联机', ITEMS);
  assert.ok(hits.length > 0, '至少有一条');
  assert.strictEqual(hits[0].item.id, 'multiplayer');
});

test('全拼连写命中：qidong → 启动相关条目', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const hits = searchItems('qidong', ITEMS);
  assert.ok(hits.length > 0);
  assert.ok(hits.slice(0, 2).some((h) => h.item.route === 'versions' || h.item.id === 'home'));
});

test('空格分词拼音命中：qi dong / she zhi', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const settings = searchItems('she zhi', ITEMS);
  assert.strictEqual(settings[0].item.id, 'settings');
  const launch = searchItems('qi dong', ITEMS);
  assert.ok(launch.length > 0);
  assert.ok(launch.slice(0, 2).some((h) => h.item.route === 'versions' || h.item.id === 'home'));
});

test('单个字间空格与连写等价', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const a = searchItems('lianji', ITEMS).map((h) => h.item.id);
  const b = searchItems('lian ji', ITEMS).map((h) => h.item.id);
  assert.strictEqual(a[0], 'multiplayer');
  assert.strictEqual(b[0], 'multiplayer');
});

test('首字母命中', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const hits = searchItems('qd', ITEMS);
  assert.ok(hits.some((h) => h.item.id === 'home' || h.item.route === 'versions'));
});

test('英文搜索大小写不敏感', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const lower = searchItems('easytier', ITEMS);
  const upper = searchItems('EasyTier', ITEMS);
  assert.strictEqual(lower[0].item.id, 'multiplayer');
  assert.deepStrictEqual(lower.map((h) => h.item.id), upper.map((h) => h.item.id));
});

test('设置项排在整页之前：搜「内存」先给最大内存', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const hits = searchItems('内存', ITEMS);
  assert.strictEqual(hits[0].item.id, 'set-mem');
  const pinyin = searchItems('nei cun', ITEMS);
  assert.strictEqual(pinyin[0].item.id, 'set-mem');
});

test('拼音命中面板条目：ri zhi → 软件日志 / 游戏日志', async () => {
  // 两个日志方向：软件日志=启动器 launcher.log（带级别过滤），游戏日志=实例里最近一次游戏输出。
  // 两个都该被「ri zhi」命中；谁排第一不作硬约束（标签长度不同，评分会浮动）。
  const [{ ITEMS }, { searchItems }] = await load();
  const hits = searchItems('ri zhi', ITEMS);
  const ids = hits.map((h) => h.item.id);
  assert.ok(ids.includes('panel-logs'), `「ri zhi」应命中软件日志，实际：${ids.join(',')}`);
  assert.ok(ids.includes('panel-trace'), `「ri zhi」应命中游戏日志，实际：${ids.join(',')}`);
  assert.ok(['logs', 'trace'].includes(hits[0].item.panel), `首条应是日志类面板，实际：${hits[0].item.id}`);
});

test('空查询不返回任何结果；无匹配返回空数组', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  assert.deepStrictEqual(searchItems('', ITEMS), []);
  assert.deepStrictEqual(searchItems('   ', ITEMS), []);
  assert.deepStrictEqual(searchItems('zzzzzzqqqq', ITEMS), []);
});

test('搜索结果保持稳定：同分按注册表顺序', async () => {
  const [{ ITEMS }, { searchItems }] = await load();
  const first = searchItems('e', ITEMS).map((h) => h.item.id);
  const second = searchItems('e', ITEMS).map((h) => h.item.id);
  assert.deepStrictEqual(first, second);
});
