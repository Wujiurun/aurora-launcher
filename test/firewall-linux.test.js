'use strict';

/**
 * Linux 防火墙后端（与 Windows 的 netsh 对齐）：参数拼装与 ufw 状态解析。
 * 这些是纯函数，不碰系统防火墙；真机放行/撤销仍走 pkexec 由用户授权。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const firewall = require(path.join(__dirname, '..', 'src', 'main', 'launcher', 'firewall.js'));

test('buildLinuxArgs：ufw 放行/删除按 端口/协议', () => {
  assert.deepStrictEqual(firewall.buildLinuxArgs('ufw', 'add', 25565), ['allow', '25565/tcp']);
  assert.deepStrictEqual(firewall.buildLinuxArgs('ufw', 'add', 4445, { protocol: 'UDP' }), ['allow', '4445/udp']);
  assert.deepStrictEqual(firewall.buildLinuxArgs('ufw', 'delete', 25565), ['delete', 'allow', '25565/tcp']);
});

test('buildLinuxArgs：firewalld 先改永久配置（随后 reload）', () => {
  assert.deepStrictEqual(firewall.buildLinuxArgs('firewalld', 'add', 8080), ['--permanent', '--add-port=8080/tcp']);
  assert.deepStrictEqual(firewall.buildLinuxArgs('firewalld', 'delete', 4445, { protocol: 'UDP' }), [
    '--permanent',
    '--remove-port=4445/udp',
  ]);
});

test('buildLinuxArgs：后端/端口/协议不合法要抛错（不猜）', () => {
  assert.throws(() => firewall.buildLinuxArgs('nftables', 'add', 1), /不支持的 Linux 防火墙后端/);
  assert.throws(() => firewall.buildLinuxArgs('ufw', 'add', 0), /端口不合法/);
  assert.throws(() => firewall.buildLinuxArgs('ufw', 'add', 70000), /端口不合法/);
  assert.throws(() => firewall.buildLinuxArgs('ufw', 'add', 80, { protocol: 'SCTP' }), /只支持 TCP \/ UDP/);
});

test('parseUfwStatus：active + ALLOW 规则（含 v6 行与 only-port 规则）', () => {
  const parsed = firewall.parseUfwStatus(`Status: active

To                         Action      From
--                         ------      ----
25565/tcp                  ALLOW       Anywhere
4445/udp                   ALLOW       Anywhere
4445/udp (v6)              ALLOW       Anywhere (v6)
80                         ALLOW       Anywhere
22/tcp                     DENY        Anywhere
`);
  assert.strictEqual(parsed.status, 'active');
  assert.deepStrictEqual(
    parsed.rules.map((r) => `${r.port}/${r.proto || '*'} ${r.action}`),
    ['25565/tcp ALLOW', '4445/udp ALLOW', '4445/udp ALLOW', '80/* ALLOW', '22/tcp DENY']
  );
});

test('parseUfwStatus：inactive 与本地化/空输出不会误判成 active', () => {
  assert.strictEqual(firewall.parseUfwStatus('Status: inactive').status, 'inactive');
  assert.strictEqual(firewall.parseUfwStatus('').status, '');
  assert.strictEqual(firewall.parseUfwStatus('ERROR: You need to be root').status, '');
});
