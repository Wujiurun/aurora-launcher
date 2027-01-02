'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');
const { buildLaunchArgs, buildClasspath, normalizeServerAddress, versionAtLeast, prettifyGameLine, analyzeCrash } = require('../src/main/launcher/launch');
const { evaluateRules } = require('../src/main/launcher/rules');
const { writeServersDat, readServersDat } = require('../src/main/launcher/nbt');
const { offlineUuid } = require('../src/main/config');
const { parseLanMessage } = require('../src/main/launcher/lan');

test('normalizeServerAddress', () => {
  assert.deepEqual(normalizeServerAddress('192.168.1.5'), { host: '192.168.1.5', port: 25565, address: '192.168.1.5:25565' });
  assert.deepEqual(normalizeServerAddress('example.com:25566'), {
    host: 'example.com',
    port: 25566,
    address: 'example.com:25566',
  });
  assert.equal(normalizeServerAddress(''), null);
  assert.equal(normalizeServerAddress('[::1]:25565').host, '::1');
});

test('versionAtLeast', () => {
  assert.equal(versionAtLeast('1.20.1', 1, 20), true);
  assert.equal(versionAtLeast('1.19.4', 1, 20), false);
  assert.equal(versionAtLeast('26.3', 1, 20), true);
});

test('rules evaluate OS and features', () => {
  // OS 规则按当前平台判定：Windows 上 windows 规则生效，Linux 上则不生效
  const isWin = process.platform === 'win32';
  assert.equal(evaluateRules([{ action: 'allow', os: { name: 'windows' } }]), isWin);
  assert.equal(evaluateRules([{ action: 'allow', os: { name: 'osx' } }]), false);
  assert.equal(evaluateRules([{ action: 'allow', features: { is_demo_user: true } }], {}), false);
  assert.equal(evaluateRules([{ action: 'allow', features: { is_demo_user: true } }], { is_demo_user: true }), true);
});

test('buildLaunchArgs offline vanilla quick play', () => {
  const resolved = {
    id: '1.20.1',
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    jar: 'D:\\game\\versions\\1.20.1\\1.20.1.jar',
    assetIndex: { id: '5' },
    libraries: [],
    arguments: {
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'],
      game: [
        '--username',
        '${auth_player_name}',
        '--version',
        '${version_name}',
        '--gameDir',
        '${game_directory}',
        '--assetsDir',
        '${assets_root}',
        '--assetIndex',
        '${assets_index_name}',
        '--uuid',
        '${auth_uuid}',
        '--accessToken',
        '${auth_access_token}',
      ],
    },
  };
  const account = { name: 'Steve', uuid: offlineUuid('Steve') };
  const out = buildLaunchArgs({
    resolved,
    versionId: '1.20.1',
    account,
    config: { memoryMB: 4096, jvmArgs: '', gameWidth: 1280, gameHeight: 720 },
    gameDir: 'D:\\game',
    librariesDir: 'D:\\game\\libraries',
    assetsDir: 'D:\\game\\assets',
    nativesDir: 'D:\\game\\natives',
    classpath: 'a.jar;b.jar',
    javaMajor: 17,
    server: normalizeServerAddress('127.0.0.1:25565'),
  });
  assert.ok(out.jvm.includes('-Xmx4096M'));
  assert.ok(out.jvm.includes('-cp'));
  assert.ok(out.jvm.includes('a.jar;b.jar'));
  assert.deepEqual(out.game.slice(-2), ['--quickPlayMultiplayer', '127.0.0.1:25565']);
  assert.ok(out.game.includes('Steve'));
  assert.equal(out.quickPlay, true);
});

test('buildLaunchArgs legacy server flags', () => {
  const resolved = {
    id: '1.12.2',
    mainClass: 'net.minecraft.client.main.Main',
    jar: 'x.jar',
    assetIndex: { id: 'legacy' },
    libraries: [],
    minecraftArguments: '--username ${auth_player_name} --gameDir ${game_directory}',
  };
  const out = buildLaunchArgs({
    resolved,
    versionId: '1.12.2',
    account: { name: 'Alex', uuid: offlineUuid('Alex') },
    config: { memoryMB: 2048, jvmArgs: '' },
    gameDir: 'D:\\game',
    librariesDir: 'D:\\game\\libraries',
    assetsDir: 'D:\\game\\assets',
    nativesDir: 'D:\\game\\natives',
    classpath: 'x.jar',
    javaMajor: 8,
    server: normalizeServerAddress('10.0.0.2'),
  });
  assert.deepEqual(out.game.slice(-4), ['--server', '10.0.0.2', '--port', '25565']);
  assert.equal(out.legacyServer, true);
});

test('classpath includes jar and dedupes', () => {
  const resolved = {
    jar: 'client.jar',
    libraries: [
      { name: 'a:b:1', downloads: { artifact: { path: 'a/b/1/b-1.jar' } } },
      { name: 'a:b:2', downloads: { artifact: { path: 'a/b/1/b-1.jar' } } },
    ],
  };
  const libs = path.join(os.tmpdir(), 'aurostrand-libs');
  assert.equal(
    buildClasspath(resolved, libs),
    [path.join(libs, 'a', 'b', '1', 'b-1.jar'), 'client.jar'].join(path.delimiter)
  );
});

test('FML/Forge 启动时不再把继承的原版客户端 jar 加进 classpath', () => {
  const resolved = {
    id: '1.20.1-forge-47.4.13',
    clientJarId: '1.20.1',
    jar: path.join('D:', 'game', 'versions', '1.20.1', '1.20.1.jar'),
    libraries: [
      { name: 'net.minecraftforge:fmlloader:1.20.1-47.4.13', downloads: { artifact: { path: 'net/minecraftforge/fmlloader/1.20.1-47.4.13/fmlloader-1.20.1-47.4.13.jar' } } },
      { name: 'net.minecraft:client:1.20.1:srg', downloads: { artifact: { path: 'net/minecraft/client/1.20.1/client-1.20.1-srg.jar' } } },
    ],
    arguments: { jvm: ['-DignoreList=bootstraplauncher,forge-', '-DlibraryDirectory=${library_directory}'] },
  };
  const libs = path.join(os.tmpdir(), 'aurostrand-forge-libs');
  const cp = buildClasspath(resolved, libs).split(path.delimiter);
  assert.ok(cp.some((p) => p.endsWith('fmlloader-1.20.1-47.4.13.jar')));
  assert.ok(cp.some((p) => p.endsWith('client-1.20.1-srg.jar')));
  assert.equal(cp.some((p) => p.endsWith('1.20.1.jar')), false);
});

test('servers.dat roundtrip', () => {
  const buf = writeServersDat([{ name: '测试', ip: '127.0.0.1:25565' }]);
  const list = readServersDat(buf);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, '测试');
  assert.equal(list[0].ip, '127.0.0.1:25565');
});

test('offline uuid is deterministic and v3', () => {
  const a = offlineUuid('Steve');
  assert.equal(a, offlineUuid('Steve'));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('offline uuid matches vanilla/其他启动器', () => {
  // 与 vanilla 服务端 UUID.nameUUIDFromBytes("OfflinePlayer:" + name) 一致，
  // 也就是 HMCL / PCL2 生成的离线 UUID，跨启动器玩家数据才能对上。
  assert.equal(offlineUuid('Notch'), 'b50ad385-829d-3141-a216-7e7d7539ba7f');
  assert.equal(offlineUuid('jeb_'), 'a762f560-4fce-3236-812a-b80efff0b62b');
});

test('LAN message parser', () => {
  assert.deepEqual(parseLanMessage('[MOTD]Hello[/MOTD][AD]25566[/AD]'), { motd: 'Hello', port: 25566 });
  assert.equal(parseLanMessage('nothing'), null);
  // 其他启动器/原版可能带颜色代码、空 MOTD、多余空白
  assert.deepEqual(parseLanMessage('[MOTD]§aSteve 的世界[/MOTD][AD]51234[/AD]'), { motd: 'Steve 的世界', port: 51234 });
  assert.deepEqual(parseLanMessage('[MOTD][/MOTD][AD] 25565 [/AD]'), { motd: 'Minecraft 局域网世界', port: 25565 });
  assert.equal(parseLanMessage('[MOTD]x[/MOTD][AD]0[/AD]'), null);
  assert.equal(parseLanMessage('[MOTD]x[/MOTD][AD]70000[/AD]'), null);
  // 只有端口没有 MOTD 也容忍（给个默认名）
  assert.deepEqual(parseLanMessage('[AD]25565[/AD]'), { motd: 'Minecraft 局域网世界', port: 25565 });
});

test('game log prettifier', () => {
  assert.equal(prettifyGameLine('  <log4j:Message><![CDATA[Hello world]]></log4j:Message>'), 'Hello world');
  assert.equal(prettifyGameLine('<log4j:Event logger="x" level="INFO">'), '');
  assert.equal(prettifyGameLine('normal line'), 'normal line');
});

test('crash analysis ignores Realms auth noise', () => {
  const log = 'RealmsServiceException: Realms authentication error with message ...';
  assert.doesNotMatch(analyzeCrash(log, 1, 30000) || '', /账号验证/);
  assert.match(analyzeCrash('java.lang.OutOfMemoryError: Java heap space', 1, 30000), /内存不足/);
});
