'use strict';

/**
 * 平台差异层：Linux 版能不能跑，全看这几处有没有分清「哪些是 Windows 专属」。
 * 这些断言在 Linux 上跑，Windows 上会走另一支（用 process.platform 判，不写死）。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const platform = require(path.join(__dirname, '..', 'src', 'main', 'platform.js'));

test('配置/数据目录按平台分开，且尊重 XDG 环境变量', () => {
  const oldCfg = process.env.XDG_CONFIG_HOME;
  const oldData = process.env.XDG_DATA_HOME;
  process.env.XDG_CONFIG_HOME = '/tmp/xdg-cfg-test';
  process.env.XDG_DATA_HOME = '/tmp/xdg-data-test';
  try {
    const cfg = platform.configHome();
    const data = platform.dataHome();
    if (platform.isWin) {
      assert.ok(/AuroraLauncher$/.test(cfg), cfg);
    } else {
      assert.strictEqual(cfg, '/tmp/xdg-cfg-test/aurora-launcher');
      assert.strictEqual(data, '/tmp/xdg-data-test/aurora-launcher');
    }
  } finally {
    if (oldCfg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldCfg;
    if (oldData === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = oldData;
  }
});

test('可执行文件名按平台取（Linux 不带 .exe）', () => {
  if (platform.isWin) {
    assert.strictEqual(platform.JAVA_BIN, 'java.exe');
    assert.strictEqual(platform.ARIA2_BIN, 'aria2c.exe');
  } else {
    assert.strictEqual(platform.JAVA_BIN, 'java');
    assert.strictEqual(platform.ARIA2_BIN, 'aria2c');
  }
});

test('Java 候选目录：Linux 认 /usr/lib/jvm，Windows 认 Program Files', () => {
  const roots = platform.javaRoots();
  if (platform.isWin) assert.ok(roots.some((r) => /Program Files/.test(r)));
  else assert.ok(roots.includes('/usr/lib/jvm'), roots.join(','));
});

test('findOnPath 能在 PATH 里找到 sh/java', () => {
  const sh = platform.findOnPath(platform.isWin ? 'cmd' : 'sh');
  assert.ok(sh && fs.existsSync(sh), `期望找到可执行文件，实际：${sh}`);
  const java = platform.findOnPath(platform.JAVA_BIN);
  // 本机可能真的没装 Java，允许为空，但找不到时必须是空字符串而不是报错
  assert.ok(java === '' || fs.existsSync(java));
});

test('killTree 拒绝非法 pid，不误伤 init/自己', () => {
  assert.strictEqual(platform.killTree(0), false);
  assert.strictEqual(platform.killTree(1), false);
  assert.strictEqual(platform.killTree(-5), false);
  assert.strictEqual(platform.killTree('abc'), false);
});

test('防火墙：Windows 用 netsh；Linux 有 ufw/firewalld 时自动管，没有则给命令提示', () => {
  const support = platform.firewallSupport();
  if (platform.isWin) {
    assert.strictEqual(support.supported, true);
  } else if (platform.isLinux && platform.linuxFirewallBackend()) {
    assert.strictEqual(support.supported, true);
    assert.ok(support.backend === 'ufw' || support.backend === 'firewalld');
  } else {
    assert.strictEqual(support.supported, false);
    assert.match(support.hint, /ufw|firewall-cmd|nft/);
  }
});

test('自更新：Windows 静默安装；Linux 在 AppImage 运行方式下原地替换并重启', () => {
  const up = platform.updaterSupport();
  if (platform.isWin) {
    assert.strictEqual(up.autoApply, true);
  } else if (platform.isLinux && process.env.APPIMAGE) {
    assert.strictEqual(up.autoApply, true);
    assert.strictEqual(up.appImage, process.env.APPIMAGE);
  } else {
    assert.strictEqual(up.autoApply, false);
    assert.ok(up.hint.length > 0);
  }
});

test('组网客户端路径按平台给（Linux 找 /usr/bin/tailscale）', () => {
  const paths = platform.vpnClientPaths();
  if (platform.isWin) {
    assert.ok(paths.tailscale.some((p) => p.includes('Tailscale')));
  } else {
    assert.ok(paths.tailscale.some((p) => p.includes('/usr/bin/tailscale')));
    assert.ok(paths.zerotier.some((p) => p.includes('zerotier-cli')));
  }
});

test('跨平台配置迁移：Windows 路径不会长出 /TASK/12/D:\\ 这种鬼路径', () => {
  if (platform.isWin) return; // 只在非 Windows 上验证迁移
  const { ConfigStore } = require(path.join(__dirname, '..', 'src', 'main', 'config.js'));
  const file = path.join(os.tmpdir(), `aurora-cfg-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      gameDir: '/TASK/12/D:\\我的世界\\.minecraft',
      javaPath: 'E:\\jdk\\JDK\\bin\\java.exe',
      aria2Path: 'D:\\tools\\aria2c.exe',
      instanceGameDirs: { '1.20.1': 'D:\\我的世界\\instances\\1.20.1' },
    }),
    'utf8'
  );
  try {
    const cfg = new ConfigStore(file);
    assert.ok(!cfg.get('gameDir').includes('\\'), cfg.get('gameDir'));
    assert.ok(path.isAbsolute(cfg.get('gameDir')));
    assert.strictEqual(cfg.get('javaPath'), '');
    assert.strictEqual(cfg.get('aria2Path'), '');
    assert.deepStrictEqual(cfg.get('instanceGameDirs'), {});
  } finally {
    fs.rmSync(file, { force: true });
  }
});
