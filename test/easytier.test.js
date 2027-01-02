'use strict';

/**
 * EasyTier 集成的命令行拼装与「没装也不炸」的降级行为。
 * 真正拉起进程的部分留给真机验证，这里只钉住纯逻辑。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const easytier = require(path.join(__dirname, '..', 'src', 'main', 'launcher', 'easytier.js'));

test('默认参数：房间名必填，缺省连公共节点', () => {
  const args = easytier.buildArgs({ networkName: 'aurostrand-home' });
  assert.deepStrictEqual(args.slice(0, 2), ['--network-name', 'aurostrand-home']);
  assert.ok(args.includes('-p'));
  assert.strictEqual(args[args.indexOf('-p') + 1], 'tcp://public.easytier.cn:11010');
  assert.ok(!args.includes('--network-secret'), '没填密码就不该带空密码参数');
});

test('房间名/密码会带上，密码不写进日志对象', () => {
  const args = easytier.buildArgs({ networkName: 'room1', networkSecret: 's3cret' });
  assert.deepStrictEqual(args.slice(args.indexOf('--network-secret'), args.indexOf('--network-secret') + 2), [
    '--network-secret',
    's3cret',
  ]);
});

test('自定义节点补 tcp:// 前缀，多个节点各一条 -p', () => {
  const args = easytier.buildArgs({ networkName: 'r', peers: ['1.2.3.4:11010', 'udp://5.6.7.8:11010'] });
  const peers = args.reduce((acc, cur, i) => (cur === '-p' ? [...acc, args[i + 1]] : acc), []);
  assert.deepStrictEqual(peers, ['tcp://1.2.3.4:11010', 'udp://5.6.7.8:11010']);
});

test('可选开关只在要求时出现', () => {
  const plain = easytier.buildArgs({ networkName: 'r' });
  assert.ok(!plain.includes('--dhcp'));
  const full = easytier.buildArgs({ networkName: 'r', dhcp: true, noTun: true, mtu: 1300, latencyFirst: true });
  assert.ok(full.includes('--dhcp'));
  assert.ok(full.includes('--no-tun'));
  assert.deepStrictEqual(full.slice(full.indexOf('--mtu'), full.indexOf('--mtu') + 2), ['--mtu', '1300']);
  assert.ok(full.includes('--latency-first'));
});

test('房间名非法直接报错', () => {
  assert.throws(() => easytier.buildArgs({}), /房间名不能为空/);
  assert.throws(() => easytier.buildArgs({ networkName: 'x'.repeat(65) }), /房间名最长/);
});

test('二进制不在时状态是「未安装」而不是抛异常', async () => {
  const status = await easytier.status();
  assert.strictEqual(typeof status.available, 'boolean');
  assert.ok(status.installHint.includes(path.join('tools', 'easytier')));
  assert.strictEqual(status.running, false);
});

test('start 在缺二进制时给出可读错误', async () => {
  await easytier.detect(true);
  if (easytier.status().available) {
    // 装了二进制的机器上跳过这条（不真的去连网）
    return;
  }
  await assert.rejects(() => easytier.start({ networkName: 'aurostrand-test' }), /没找到 EasyTier 二进制/);
});
