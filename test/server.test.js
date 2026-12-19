'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const {
  buildPropertiesText,
  normalizePort,
  slugifyName,
  serverDownloadFromJson,
  isPortFree,
  PROPERTY_DEFAULTS,
} = require('../src/main/launcher/server');

test('server.properties 默认值与覆盖', () => {
  const text = buildPropertiesText({ 'server-port': 25566, motd: '测试服' });
  assert.match(text, /^server-port=25566$/m);
  assert.match(text, /^motd=测试服$/m);
  assert.match(text, /^online-mode=false$/m);
  assert.match(text, /^max-players=10$/m);
  // 每个键都只出现一次
  const keys = text
    .trim()
    .split('\n')
    .map((l) => l.split('=')[0]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys.length, Object.keys(PROPERTY_DEFAULTS).length);
});

test('server.properties 保留已有未知键', () => {
  const existing = 'server-port=25565\ncustom-key=keep-me\n# 注释行\nonline-mode=true\n';
  const text = buildPropertiesText({ 'online-mode': false }, existing);
  assert.match(text, /^custom-key=keep-me$/m);
  assert.match(text, /^online-mode=false$/m);
  assert.doesNotMatch(text, /^online-mode=true$/m);
});

test('server.properties 不会被换行注入额外配置', () => {
  const text = buildPropertiesText({
    motd: '正常MOTD\nonline-mode=true\r\nwhitelist-off=1',
    'max-players': '10\nop=坏人',
  });
  // 换行被压掉，注入的键不会成为独立行
  assert.doesNotMatch(text, /^online-mode=true$/m);
  assert.doesNotMatch(text, /^op=坏人$/m);
  assert.match(text, /^online-mode=false$/m);
  assert.equal(text.split('\n').filter((l) => l.startsWith('motd=')).length, 1);
  // 每个键仍然只出现一次
  const keys = text.trim().split('\n').map((l) => l.split('=')[0]);
  assert.equal(new Set(keys).size, keys.length);
});

test('server.properties 拒绝非法键名', () => {
  assert.throws(() => buildPropertiesText({ 'bad key': 'x' }), /键名不合法/);
  assert.throws(() => buildPropertiesText({ 'a=b': 'x' }), /键名不合法/);
});

test('端口校验', () => {
  assert.equal(normalizePort(''), 25565);
  assert.equal(normalizePort(25565), 25565);
  assert.equal(normalizePort('25566'), 25566);
  assert.throws(() => normalizePort(0), /端口/);
  assert.throws(() => normalizePort(70000), /端口/);
  assert.throws(() => normalizePort(80), /管理员/);
  assert.throws(() => normalizePort('abc'), /端口/);
});

test('服务器名字校验', () => {
  assert.equal(slugifyName('我的世界服务器'), '我的世界服务器');
  assert.equal(slugifyName('  test server.v2  '), 'test server.v2');
  assert.throws(() => slugifyName(''), /名字/);
  assert.throws(() => slugifyName('a/b'), /名字/);
  assert.throws(() => slugifyName('../etc'), /名字/);
  assert.throws(() => slugifyName('x'.repeat(41)), /名字/);
});

test('从版本 JSON 取服务端下载信息', () => {
  const json = { downloads: { server: { url: 'https://x/server.jar', sha1: 'abc', size: 1234 } } };
  assert.deepEqual(serverDownloadFromJson(json), { url: 'https://x/server.jar', sha1: 'abc', size: 1234, id: '' });
  assert.equal(serverDownloadFromJson({ downloads: { client: {} } }), null);
  assert.equal(serverDownloadFromJson(null), null);
});

test('端口占用检测', async () => {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '0.0.0.0', resolve));
  const port = srv.address().port;
  const busy = await isPortFree(port);
  assert.equal(busy.free, false);
  assert.match(String(busy.error), /占用/);
  await new Promise((resolve) => srv.close(resolve));
  const free = await isPortFree(port);
  assert.equal(free.free, true);
});

const firewall = require('../src/main/launcher/firewall');

test('防火墙规则名按端口区分', () => {
  assert.equal(firewall.ruleName(25565), 'Aurora Launcher server 25565');
  assert.notEqual(firewall.ruleName(25565), firewall.ruleName(25566));
  // 端口校验在 build*Args 和 open/close 里做
  assert.throws(() => firewall.buildDeleteArgs(0), /端口/);
});

test('防火墙 netsh 参数正确（按端口放行 TCP 入站）', () => {
  const args = firewall.buildAddArgs(25565);
  assert.deepEqual(args, [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    'name=Aurora Launcher server 25565',
    'dir=in',
    'action=allow',
    'protocol=TCP',
    'localport=25565',
    'profile=any',
    'enable=yes',
  ]);
  // 删除用同一个名字，不会误删别的规则
  assert.deepEqual(firewall.buildDeleteArgs(25565), [
    'advfirewall',
    'firewall',
    'delete',
    'rule',
    'name=Aurora Launcher server 25565',
  ]);
  assert.throws(() => firewall.buildAddArgs(70000), /端口/);
  assert.throws(() => firewall.buildAddArgs('abc'), /端口/);
});

test('解析 netsh 输出里的本地端口', () => {
  const zh = [
    '规则名称:                            Aurora Launcher server 25565',
    '----------------------------------------------------------------------',
    '已启用:                              是',
    '方向:                                入',
    '配置文件:                            任何',
    '本地端口:                            25565',
    '协议:                                TCP',
  ].join('\n');
  assert.deepEqual(firewall.parseLocalPorts(zh), ['25565']);

  const en = ['Rule Name:  Aurora Launcher server 25565', 'LocalPort:  25565', 'Protocol:   TCP'].join('\r\n');
  assert.deepEqual(firewall.parseLocalPorts(en), ['25565']);

  // 多端口 / 范围
  assert.deepEqual(firewall.parseLocalPorts('LocalPort: 25565,25566'), ['25565', '25566']);
  assert.deepEqual(firewall.parseLocalPorts('本地端口: 25565-25570'), ['25565-25570']);

  // 规则不存在时 netsh 的输出不含端口
  assert.deepEqual(firewall.parseLocalPorts('没有与指定标准相符的规则。'), []);
  assert.deepEqual(firewall.parseLocalPorts(''), []);
});

test('PowerShell 单引号转义', () => {
  assert.equal(firewall.psQuote("a'b"), "'a''b'");
  assert.equal(firewall.psQuote('plain'), "'plain'");
});
