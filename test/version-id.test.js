'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isSafeVersionId } = require('../src/main/util/version-id');

test('官方带空格的版本名（愚人节 / 预发布）可以通过', () => {
  for (const id of [
    '3D Shareware v1.34',
    '1.14.2 Pre-Release 4',
    '1.20.1-forge-47.4.13',
    '20w14infinite',
    '1.20.1',
  ]) {
    assert.equal(isSafeVersionId(id), true, id);
  }
});

test('版本名拒绝路径穿越和非法文件名', () => {
  for (const id of [
    '',
    '.',
    '..',
    '../x',
    'a/b',
    'a\\b',
    'C:foo',
    'a*b',
    'a?b',
    'a"b',
    'a<b',
    'a>b',
    'a|b',
    'x.',
    'x ',
    ' x',
    'a..b',
    'x\u0000y',
    'x\ny',
  ]) {
    assert.equal(isSafeVersionId(id), false, JSON.stringify(id));
  }
  assert.equal(isSafeVersionId('x'.repeat(121)), false);
});
