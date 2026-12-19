'use strict';

/**
 * 面板注册表是「功能区 / 搜索 / 面板窗口」三处的唯一数据源，
 * 这里把结构约束钉死，免得以后加条目时漏字段。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const url = (rel) => pathToFileURL(path.join(__dirname, '..', rel)).href;
const load = () => import(url('src/renderer/js/ui/registry.js'));
const ROUTES = new Set([
  'home',
  'versions',
  'download',
  'mods',
  'assets',
  'saves',
  'multiplayer',
  'server',
  'voice',
  'settings',
  'about',
]);
const PANELS = new Set(['status', 'logs', 'app', 'tele', 'trace']);

test('每个分组都有条目，id 唯一', async () => {
  const { GROUPS, ITEMS, itemsOfGroup } = await load();
  for (const group of GROUPS) {
    assert.ok(itemsOfGroup(group.id).length > 0, `${group.id} 分组不能为空`);
  }
  const ids = ITEMS.map((i) => i.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'id 必须唯一');
});

test('条目要么有 route，要么有 panel，并且值都在白名单里', async () => {
  const { ITEMS } = await load();
  for (const item of ITEMS) {
    assert.ok(item.label && item.en, `${item.id} 缺 label/en`);
    assert.ok(Array.isArray(item.keywords) && item.keywords.length > 0, `${item.id} 缺 keywords`);
    const target = item.panel ? 'panel' : item.route ? 'route' : '';
    assert.ok(target, `${item.id} 既没有 route 也没有 panel`);
    if (item.route) assert.ok(ROUTES.has(item.route), `${item.id} 的 route=${item.route} 不在页面表里`);
    if (item.panel) assert.ok(PANELS.has(item.panel), `${item.id} 的 panel=${item.panel} 未知`);
    if (item.focus) assert.ok(item.route === 'settings', `${item.id} 带 focus 就该落在设置页`);
  }
});

test('targetOf 把条目翻译成可执行目标', async () => {
  const { ITEMS, targetOf } = await load();
  const panelItem = ITEMS.find((i) => i.panel === 'status');
  const pageItem = ITEMS.find((i) => i.id === 'versions');
  const settingItem = ITEMS.find((i) => i.id === 'set-mem');
  assert.deepStrictEqual(targetOf(panelItem), { type: 'panel', panel: 'status' });
  assert.strictEqual(targetOf(pageItem).type, 'route');
  assert.strictEqual(targetOf(pageItem).route, 'versions');
  assert.strictEqual(targetOf(settingItem).focus, '最大内存');
  assert.strictEqual(targetOf(null), null);
});

test('设置子项都带 focus（整页的「设置」条目不在此列）', async () => {
  const { ITEMS } = await load();
  const settingItems = ITEMS.filter((i) => i.id.startsWith('set-'));
  assert.ok(settingItems.length >= 8, '设置项至少 8 条，方便搜索直达');
  for (const item of settingItems) {
    assert.strictEqual(item.route, 'settings', `${item.id} 应落在设置页`);
    assert.ok(item.focus, `${item.id} 缺少 focus，点了会落在页面顶部`);
  }
  const wholePage = ITEMS.find((i) => i.id === 'settings');
  assert.strictEqual(wholePage.focus, undefined, '整页条目不该带 focus');
});
