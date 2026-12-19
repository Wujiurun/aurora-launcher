'use strict';

/** 下载中心版本分区：远古版不能被「只筛渲染出来的 90 行」漏掉；愚人节版按官方 id 认。 */

const test = require('node:test');
const assert = require('node:assert');

async function load() {
  return import('../src/renderer/js/ui/version-filter.js');
}

const SAMPLE = [
  { id: '26.4.1', type: 'release', releaseTime: '2026-12-17T00:00:00+00:00' },
  { id: '26w14a', type: 'snapshot', releaseTime: '2026-04-01T12:13:30+00:00' },
  { id: '1.20.1', type: 'release', releaseTime: '2023-06-12T00:00:00+00:00' },
  { id: '20w14infinite', type: 'snapshot', releaseTime: '2020-04-01T12:47:08+00:00' },
  { id: '20w14a', type: 'snapshot', releaseTime: '2020-04-02T14:28:06+00:00' },
  { id: 'a1.2.6', type: 'old_alpha', releaseTime: '2010-12-03T00:00:00+00:00' },
  { id: 'b1.7.3', type: 'old_beta', releaseTime: '2011-07-08T00:00:00+00:00' },
];

test('categoryOf：正式版 / 测试版 / 远古版 / 愚人节版 互不串', async () => {
  const { categoryOf } = await load();
  assert.equal(categoryOf(SAMPLE[0]), 'release');
  assert.equal(categoryOf(SAMPLE[1]), 'aprilfools');
  assert.equal(categoryOf(SAMPLE[3]), 'aprilfools');
  assert.equal(categoryOf(SAMPLE[4]), 'snapshot', '20w14a 是普通快照，不是愚人节版');
  assert.equal(categoryOf(SAMPLE[5]), 'old');
  assert.equal(categoryOf(SAMPLE[6]), 'old');
});

test('filteredVersions：远古版/愚人节版在完整清单里能筛出来（旧实现只筛前 90 行会是 0 个）', async () => {
  const { filteredVersions } = await load();
  assert.deepEqual(filteredVersions(SAMPLE, { type: 'old' }).map((v) => v.id), ['a1.2.6', 'b1.7.3']);
  assert.deepEqual(filteredVersions(SAMPLE, { type: 'aprilfools' }).map((v) => v.id), ['26w14a', '20w14infinite']);
  assert.deepEqual(filteredVersions(SAMPLE, { type: 'snapshot' }).map((v) => v.id), ['20w14a'], '愚人节版单列，不再重复算进测试版');
  assert.equal(filteredVersions(SAMPLE, { type: 'all' }).length, SAMPLE.length);
});

test('filteredVersions：年份 + 搜索可叠加，且大小写不敏感', async () => {
  const { filteredVersions } = await load();
  assert.deepEqual(filteredVersions(SAMPLE, { type: 'all', year: '2020' }).map((v) => v.id), ['20w14infinite', '20w14a']);
  assert.deepEqual(filteredVersions(SAMPLE, { type: 'all', query: ' 20W14 ' }).map((v) => v.id), ['20w14infinite', '20w14a']);
  assert.deepEqual(filteredVersions(SAMPLE, { type: 'all', year: '2020', query: 'infinite' }).map((v) => v.id), ['20w14infinite']);
  assert.equal(filteredVersions(SAMPLE, { type: 'old', year: '2010' }).length, 1);
});
