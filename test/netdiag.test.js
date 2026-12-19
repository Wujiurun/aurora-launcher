'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { diagnose, classifyInterface, hotspotHint, isPrivateV4 } = require('../src/main/launcher/netdiag');

test('内网地址判断', () => {
  assert.equal(isPrivateV4('192.168.1.5'), true);
  assert.equal(isPrivateV4('10.2.3.4'), true);
  assert.equal(isPrivateV4('172.16.0.1'), true);
  assert.equal(isPrivateV4('172.32.0.1'), false);
  assert.equal(isPrivateV4('8.8.8.8'), false);
  assert.equal(isPrivateV4('not-an-ip'), false);
});

test('网卡归类：物理 / 虚拟 / VPN', () => {
  assert.deepEqual(classifyInterface('WLAN', '192.168.43.211'), { kind: 'lan' });
  assert.deepEqual(classifyInterface('ZeroTier One [abc]', '10.147.20.5'), {
    kind: 'vpn',
    tool: 'zerotier',
    label: 'ZeroTier',
  });
  assert.deepEqual(classifyInterface('Tailscale', '100.101.102.103'), {
    kind: 'vpn',
    tool: 'tailscale',
    label: 'Tailscale',
  });
  assert.deepEqual(classifyInterface('VMware Network Adapter VMnet8', '192.168.133.1'), { kind: 'virtual' });
  assert.deepEqual(classifyInterface('以太网', '8.8.8.8'), { kind: 'public' });
});

test('热点识别', () => {
  assert.equal(hotspotHint('192.168.43.211').weak, false);
  assert.equal(hotspotHint('172.20.10.2').weak, false);
  assert.equal(hotspotHint('192.168.0.12').weak, true);
  assert.equal(hotspotHint('10.0.0.5'), null);
});

test('诊断：手机热点判为高风险并给出建议', () => {
  const fake = {
    WLAN: [{ family: 'IPv4', address: '192.168.43.211', netmask: '255.255.255.0', internal: false }],
  };
  const res = diagnose(fake);
  assert.equal(res.risk, 'high');
  assert.ok(res.hotspot, '应该识别出热点');
  assert.ok(res.advice.some((a) => a.includes('双重 NAT')), '应提示双重 NAT');
  assert.ok(res.advice.some((a) => a.includes('ZeroTier')), '应建议 ZeroTier');
});

test('诊断：有 ZeroTier 网卡时优先提示用虚拟 IP', () => {
  const fake = {
    WLAN: [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false }],
    'ZeroTier One [8056c2e21c000001]': [
      { family: 'IPv4', address: '10.147.20.5', netmask: '255.255.255.0', internal: false },
    ],
  };
  const res = diagnose(fake);
  assert.equal(res.risk, 'low');
  assert.equal(res.vpn.length, 1);
  assert.ok(res.advice.some((a) => a.includes('10.147.20.5')));
});

test('诊断：没有可用地址时判为高风险', () => {
  const res = diagnose({});
  assert.equal(res.risk, 'high');
  assert.ok(res.advice.some((a) => a.includes('禁用')));
});
