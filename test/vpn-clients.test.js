'use strict';

const test = require('node:test');
const assert = require('node:assert');
const netdiag = require('../src/main/launcher/netdiag');

test('两个组网客户端按 ZeroTier、Tailscale 顺序返回', () => {
  const list = netdiag.vpnClients({}, () => false);
  assert.deepEqual(
    list.map((c) => c.tool),
    ['zerotier', 'tailscale']
  );
  assert.ok(list.every((c) => c.installed === false));
  assert.ok(list.every((c) => /^https:\/\//.test(c.download)), '每张卡片都要有官网地址');
});

test('网卡名字命中即算已组网，并带出虚拟 IP', () => {
  const interfaces = {
    'ZeroTier One [abcd1234ef]': [
      { family: 'IPv4', address: '10.147.20.5', netmask: '255.255.255.0', internal: false },
    ],
    Tailscale: [{ family: 'IPv4', address: '100.101.102.103', netmask: '255.255.255.255', internal: false }],
  };
  const list = netdiag.vpnClients(interfaces, () => false);
  const zt = list.find((c) => c.tool === 'zerotier');
  const ts = list.find((c) => c.tool === 'tailscale');
  assert.equal(zt.installed, true);
  assert.equal(zt.adapter, true);
  assert.deepEqual(zt.addresses, ['10.147.20.5']);
  assert.equal(ts.installed, true);
  assert.deepEqual(ts.addresses, ['100.101.102.103']);
});

test('只装了客户端、还没加入网络时，installed 为真但 adapter 为假', () => {
  const list = netdiag.vpnClients({}, (p) => /tailscale/i.test(p));
  const ts = list.find((c) => c.tool === 'tailscale');
  assert.equal(ts.installed, true);
  assert.equal(ts.adapter, false);
  assert.deepEqual(ts.addresses, []);
});

test('虚拟网地址不会混进局域网地址列表', () => {
  const interfaces = {
    'ZeroTier One [abcd]': [{ family: 'IPv4', address: '10.147.20.5', netmask: '255.255.255.0', internal: false }],
    '以太网': [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false }],
  };
  const list = netdiag.vpnClients(interfaces, () => false);
  const zt = list.find((c) => c.tool === 'zerotier');
  assert.deepEqual(zt.addresses, ['10.147.20.5']);
  assert.ok(!zt.addresses.includes('192.168.1.20'));
});

test('只装了 GUI 没有 CLI 也算已安装，并带出可启动的窗口程序路径', () => {
  // 平台不同路径不同：Windows 是 zerotier_desktop_ui.exe，Linux 是 /usr/bin/zerotier-one
  const list = netdiag.vpnClients({}, (p) => /zerotier_desktop_ui\.exe$|zerotier-one$/.test(p));
  const zt = list.find((c) => c.tool === 'zerotier');
  assert.equal(zt.installed, true, '有桌面 UI 就要算已安装');
  assert.equal(zt.cli, null);
  assert.ok(zt.ui && /zerotier_desktop_ui\.exe$|zerotier-one$/.test(zt.ui), zt.ui);
  const ts = list.find((c) => c.tool === 'tailscale');
  assert.equal(ts.installed, false);
});

test('装了但没组网时，卡片拿不到地址、ui 仍可用于「打开客户端」', () => {
  const list = netdiag.vpnClients({}, (p) => /Tailscale/i.test(p));
  const ts = list.find((c) => c.tool === 'tailscale');
  assert.equal(ts.installed, true);
  assert.equal(ts.adapter, false);
  assert.equal(ts.addresses.length, 0);
  assert.ok(ts.ui, '未组网时也要能打开客户端去登录');
});

