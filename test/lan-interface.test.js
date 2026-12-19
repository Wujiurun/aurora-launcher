'use strict';

// 多网卡机器（Hyper-V / WSL / WSA / VMware 共存）上，只发 255.255.255.255 会从默认路由
// 那块网卡出去，另一段局域网永远收不到。这里锁住“按网卡补定向广播”的行为。

const test = require('node:test');
const assert = require('node:assert');
const {
  directedBroadcast,
  announceTargets,
  ipv4Interfaces,
  LanScanner,
  LAN_GROUP,
} = require('../src/main/launcher/lan');

test('定向广播地址：主机位全 1', () => {
  assert.equal(directedBroadcast('10.10.0.2', '255.255.255.0'), '10.10.0.255');
  assert.equal(directedBroadcast('192.168.1.5', '255.255.255.192'), '192.168.1.63');
  assert.equal(directedBroadcast('172.16.5.9', '255.255.0.0'), '172.16.255.255');
  assert.equal(directedBroadcast('10.0.0.1', '255.0.0.0'), '10.255.255.255');
});

test('点对点网卡（/31、/32）没有广播地址', () => {
  assert.equal(directedBroadcast('10.0.0.1', '255.255.255.255'), null);
  assert.equal(directedBroadcast('10.0.0.1', '255.255.255.254'), null);
});

test('非法地址只返回 null，不抛异常', () => {
  assert.equal(directedBroadcast('', '255.255.255.0'), null);
  assert.equal(directedBroadcast('10.10.0', '255.255.255.0'), null);
  assert.equal(directedBroadcast('10.10.0.999', '255.255.255.0'), null);
  assert.equal(directedBroadcast('10.10.0.1', 'bad'), null);
  assert.equal(directedBroadcast(undefined, undefined), null);
});

test('广播目标：保留多播与全网广播，每块网卡再补一条定向广播并去重', () => {
  const targets = announceTargets([
    { address: '10.10.0.1', netmask: '255.255.255.0' },
    { address: '192.168.0.7', netmask: '255.255.255.0' },
    { address: '10.10.0.9', netmask: '255.255.255.0' }, // 同网段，只留一条
    { address: '100.64.1.2', netmask: '255.255.255.255' }, // Tailscale /32 跳过
  ]);
  assert.equal(targets[0], LAN_GROUP);
  assert.equal(targets[1], '255.255.255.255');
  assert.equal(targets.filter((t) => t === '10.10.0.255').length, 1);
  assert.ok(targets.includes('192.168.0.255'));
  assert.ok(!targets.includes('100.64.1.2'));
});

test('没有可用网卡时退回两条默认目标', () => {
  assert.deepEqual(announceTargets([]), [LAN_GROUP, '255.255.255.255']);
  assert.deepEqual(announceTargets(null), [LAN_GROUP, '255.255.255.255']);
});

test('ipv4Interfaces 跳过 loopback 与非 IPv4', () => {
  const fake = {
    'Loopback Pseudo-Interface 1': [
      { family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true },
    ],
    Ethernet: [{ family: 'IPv4', address: '10.10.0.1', netmask: '255.255.255.0', internal: false }],
    'Wi-Fi': [
      { family: 'IPv6', address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', internal: false },
      { family: 'IPv4', address: '192.168.0.7', netmask: '255.255.255.0', internal: false },
    ],
    'vEthernet (WSL)': [{ family: 4, address: '172.28.64.1', netmask: '255.255.240.0', internal: false }],
  };
  const list = ipv4Interfaces(fake);
  assert.deepEqual(
    list.map((i) => i.address).sort(),
    ['10.10.0.1', '172.28.64.1', '192.168.0.7'],
  );
  assert.ok(list.every((i) => i.name && i.netmask));
});

test('联机页自检：监听前/后都能报出目标地址与入组网卡数', async () => {
  const scanner = new LanScanner({ logger: { info() {}, warn() {}, error() {} } });
  const before = scanner.discoveryInfo();
  assert.equal(before.listening, false);
  assert.equal(before.announcing, false);
  assert.ok(before.targets.includes(LAN_GROUP));
  assert.ok(before.targets.includes('255.255.255.255'));
  assert.ok(Array.isArray(before.interfaces));

  scanner.start();
  await new Promise((r) => setTimeout(r, 300));
  const after = scanner.discoveryInfo();
  assert.equal(after.listening, true);
  assert.ok(after.targets.length >= 2);
  assert.ok(after.interfaces.every((i) => i.address));
  if (scanner.socket) scanner.stop();
});


test('TUN/虚拟网卡不参与广播与入组（Clash Meta 在 198.18.0.0/15）', () => {
  const { isTunOrVirtual } = require('../src/main/launcher/lan');
  assert.equal(isTunOrVirtual('Meta', '198.18.0.1'), true, 'Clash TUN 接口名 Meta');
  assert.equal(isTunOrVirtual('tun0', '10.8.0.2'), true);
  assert.equal(isTunOrVirtual('veth12ab', '172.17.0.1'), true);
  assert.equal(isTunOrVirtual('docker0', '172.17.0.1'), true);
  assert.equal(isTunOrVirtual('br-9f2a', '172.18.0.1'), true);
  assert.equal(isTunOrVirtual('enp3s0', '198.18.0.9'), true, '按地址判：benchmark 网段');
  assert.equal(isTunOrVirtual('wlan0', '192.168.188.199'), false);
  assert.equal(isTunOrVirtual('ZeroTier One [abcd]', '10.147.20.5'), false, '真 VPN 不过滤');
  assert.equal(isTunOrVirtual('Tailscale', '100.101.102.103'), false);

  const targets = announceTargets([
    { name: 'wlan0', address: '192.168.188.199', netmask: '255.255.255.0' },
    { name: 'Meta', address: '198.18.0.1', netmask: '255.255.255.252' },
  ]);
  assert.ok(targets.includes('192.168.188.255'));
  assert.ok(!targets.includes('198.18.0.3'), `不该给 TUN 发定向广播：${targets.join(',')}`);
});
