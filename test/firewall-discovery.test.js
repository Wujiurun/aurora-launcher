'use strict';

const test = require('node:test');
const assert = require('node:assert');
const firewall = require('../src/main/launcher/firewall');

test('局域网发现规则名与端口固定', () => {
  assert.equal(firewall.DISCOVERY_PORT, 4445);
  assert.equal(firewall.ruleName(4445, firewall.DISCOVERY_RULE_PREFIX), 'Aurora Launcher discovery 4445');
  assert.equal(firewall.ruleName(4445), 'Aurora Launcher server 4445');
});

test('局域网发现按 UDP 入站放行', () => {
  const args = firewall.buildAddArgs(4445, { protocol: 'UDP', prefix: firewall.DISCOVERY_RULE_PREFIX });
  assert.deepEqual(args, [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    'name=Aurora Launcher discovery 4445',
    'dir=in',
    'action=allow',
    'protocol=UDP',
    'localport=4445',
    'profile=any',
    'enable=yes',
  ]);
});

test('服务端规则仍默认 TCP，不因加 UDP 而改变', () => {
  const args = firewall.buildAddArgs(25565);
  assert.ok(args.includes('protocol=TCP'));
  assert.ok(args.includes('name=Aurora Launcher server 25565'));
  assert.ok(args.includes('localport=25565'));
});

test('删除规则按前缀区分，不会删掉服务端规则', () => {
  assert.deepEqual(firewall.buildDeleteArgs(4445, { prefix: firewall.DISCOVERY_RULE_PREFIX }), [
    'advfirewall',
    'firewall',
    'delete',
    'rule',
    'name=Aurora Launcher discovery 4445',
  ]);
  assert.deepEqual(firewall.buildDeleteArgs(4445), [
    'advfirewall',
    'firewall',
    'delete',
    'rule',
    'name=Aurora Launcher server 4445',
  ]);
});

test('协议只接受 TCP / UDP', () => {
  assert.equal(firewall.normalizeProtocol('udp'), 'UDP');
  assert.equal(firewall.normalizeProtocol(''), 'TCP');
  assert.throws(() => firewall.normalizeProtocol('ICMP'), /TCP \/ UDP/);
  assert.throws(() => firewall.buildAddArgs(4445, { protocol: 'any' }), /TCP \/ UDP/);
});

// 回归：提权时 Start-Process -ArgumentList 只做空格拼接、不给元素补引号，
// 含空格的规则名会被截断成 "Aurora"，导致 netsh 建了规则但按全名查不到。
test('提权脚本给含空格的规则名补双引号', () => {
  const args = firewall.buildAddArgs(4445, { protocol: 'UDP', prefix: firewall.DISCOVERY_RULE_PREFIX });
  const script = firewall.buildElevatedScript(args);
  assert.ok(script.includes('"name=Aurora Launcher discovery 4445"'), '规则名必须整体被双引号包住');
  assert.ok(!script.includes('ArgumentList @('), '不能再把数组交给 -ArgumentList 二次拼接');
});

test('winQuoteArg 只给含空白的参数加引号', () => {
  assert.equal(firewall.winQuoteArg('dir=in'), 'dir=in');
  assert.equal(firewall.winQuoteArg('name=Aurora Launcher'), '"name=Aurora Launcher"');
  assert.equal(firewall.winQuoteArg(''), '""');
});
