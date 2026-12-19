'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('../src/main/util/net');

// 回归：统计只算「正在传输」的文件时，一个文件下完就从表里消失，
// 分子分母同时变小 → 进度条往回跳、速度被钳成 0 B/s。
test('文件下完后总进度不回落，速度基准不归零', () => {
  net.resetTransferState();
  net.beginTransfer('C:/a.bin', 100);
  net.updateTransfer('C:/a.bin', 100, 100);
  net.endTransfer('C:/a.bin');
  const afterFirst = net.transferSnapshot();
  assert.equal(afterFirst.received, 100);
  assert.equal(afterFirst.total, 100);

  // 紧接着开始的第二个文件仍算同一批（顺序下载不能让进度条重来）
  net.beginTransfer('C:/b.bin', 300);
  net.updateTransfer('C:/b.bin', 50, 300);
  const afterSecond = net.transferSnapshot();
  assert.equal(afterSecond.received, 150);
  assert.equal(afterSecond.total, 400);
  assert.ok(afterSecond.received <= afterSecond.total);
  net.resetTransferState();
});

test('下完的文件留在矩阵里，段位不会消失', () => {
  net.resetTransferState();
  net.beginTransfer('C:/a.bin', 100);
  net.updateTransfer('C:/a.bin', 100, 100);
  net.endTransfer('C:/a.bin');
  net.beginTransfer('C:/b.bin', 300);
  const snap = net.transferSnapshot();
  assert.deepEqual(
    snap.files.map((f) => f.name),
    ['a.bin', 'b.bin']
  );
  assert.equal(snap.files[0].received, 100, '已完成的文件要保留最后进度');
  net.resetTransferState();
});

test('active 只统计在飞任务，完成的不算并发', () => {
  net.resetTransferState();
  net.beginTransfer('C:/a.bin', 10);
  net.beginTransfer('C:/b.bin', 10);
  assert.equal(net.transferSnapshot().active, 2);
  net.endTransfer('C:/a.bin');
  assert.equal(net.transferSnapshot().active, 1);
  net.resetTransferState();
});
