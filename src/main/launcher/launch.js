'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const platform = require('../platform');
const { EventEmitter } = require('events');
const { app } = require('electron');
const { ensureDir, pathExists, readJson, writeJsonAtomic, mavenToPath } = require('../util/fs');
const { evaluateRules, flattenArguments, substitute, splitLegacyArguments, parseUserArgs, OS_NAME, ARCH } = require('./rules');
const { javaMajorForMc } = require('./installer');
const { writeServersDat, readServersDat } = require('./nbt');
const { resolveGameDir } = require('./instances');
const { ensureGameLanguage, DEFAULT_LANG } = require('./options');
const { randomHex } = require('../util/fs');

function normalizeServerAddress(input) {
  let raw = String(input || '').trim();
  if (!raw) return null;
  raw = raw.replace(/^minecraft:\/\//i, '').replace(/\/.*$/, '');
  let host = raw;
  let port = 25565;
  if (raw.startsWith('[')) {
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(raw);
    if (m) {
      host = m[1];
      port = Number(m[2]) || 25565;
    }
  } else {
    const idx = raw.lastIndexOf(':');
    if (idx > 0 && raw.indexOf(':') === idx) {
      const maybePort = Number(raw.slice(idx + 1));
      if (Number.isInteger(maybePort) && maybePort > 0 && maybePort < 65536) {
        host = raw.slice(0, idx);
        port = maybePort;
      }
    }
  }
  if (!host) return null;
  const displayHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return { host, port, address: `${displayHost}:${port}` };
}

function versionAtLeast(id, major, minor) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(id || ''));
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a !== major) return a > major;
  return b >= minor;
}

function findArtifactPath(lib) {
  if (lib.downloads?.artifact?.path) return lib.downloads.artifact.path;
  // 只有 classifiers、没有主 jar 的库（如官方 1.8~1.12 的 jinput-platform）不进 classpath：
  // 拼出来的 jinput-platform-2.0.5.jar 在官方库上不存在，本地库解压走的是 natives 路径。
  if (lib.downloads?.classifiers && !lib.downloads?.artifact && !lib.url) return null;
  if (lib.name) return mavenToPath(lib.name);
  return null;
}

function usesFmlModuleLoader(resolved) {
  const jvmArgs = flattenArguments(resolved?.arguments?.jvm, {
    has_custom_resolution: true,
    has_quick_plays_support: true,
  });
  return jvmArgs.some(
    (arg) =>
      typeof arg === 'string' &&
      (arg.startsWith('-DlibraryDirectory=') || arg.startsWith('-DignoreList='))
  );
}

function buildClasspath(resolved, librariesDir, versionId = resolved.id) {
  const entries = [];
  const seen = new Set();
  // Forge/NeoForge（FML）自己用 -DlibraryDirectory 里的 client-srg / extra / patched client
  // 拼出 minecraft 模块。继承来的原版 1.20.1.jar 不应再放进 -cp，否则 BootstrapLauncher
  // 会同时得到 minecraft 和 _1._20._1 两个导出相同包的模块，启动直接报 ResolutionException。
  const skipInheritedJar =
    resolved.jar && usesFmlModuleLoader(resolved) && resolved.clientJarId && resolved.clientJarId !== versionId
      ? path.resolve(resolved.jar)
      : '';
  for (const lib of resolved.libraries || []) {
    if (!lib || !lib.name) continue;
    if (!evaluateRules(lib.rules, { has_custom_resolution: true, has_quick_plays_support: true })) continue;
    const rel = findArtifactPath(lib);
    if (!rel) continue;
    const full = path.join(librariesDir, rel);
    if (skipInheritedJar && path.resolve(full) === skipInheritedJar) continue;
    if (seen.has(full)) continue;
    seen.add(full);
    entries.push(full);
  }
  if (resolved.jar && path.resolve(resolved.jar) !== skipInheritedJar) entries.push(resolved.jar);
  return entries.join(path.delimiter);
}

/**
 * 生成启动参数（纯函数，便于测试）。
 */
function buildLaunchArgs({
  resolved,
  versionId,
  account,
  config,
  gameDir,
  librariesDir,
  assetsDir,
  nativesDir,
  classpath,
  logConfigPath,
  javaMajor,
  server = null,
  demo = false,
}) {
  const authToken = randomHex(16);
  const quickPlay = server && versionAtLeast(versionId, 1, 20);
  const legacyServer = server && !quickPlay;
  const width = config.gameWidth || 1280;
  const height = config.gameHeight || 720;

  const vars = {
    auth_player_name: account.name,
    version_name: versionId,
    game_directory: gameDir,
    assets_root: assetsDir,
    assets_index_name: resolved.assetIndex?.id || resolved.assets || 'legacy',
    auth_uuid: String(account.uuid || '').replace(/-/g, ''),
    auth_access_token: authToken,
    auth_session: authToken,
    clientid: '',
    auth_xuid: '',
    user_type: 'legacy',
    version_type: resolved.type || 'release',
    natives_directory: nativesDir,
    launcher_name: 'Aurostrand',
    launcher_version: app?.getVersion ? app.getVersion() : '1.0.3',
    classpath,
    classpath_separator: path.delimiter,
    library_directory: librariesDir,
    libraries_directory: librariesDir,
    resolution_width: width,
    resolution_height: height,
    user_properties: '{}',
    quickPlayPath: path.join(gameDir, 'quickPlay', 'quickPlay.log'),
    quickPlaySingleplayer: '',
    quickPlayMultiplayer: server ? server.address : '',
    quickPlayRealms: '',
  };

  const features = {
    is_demo_user: Boolean(demo),
    has_custom_resolution: true,
    has_quick_plays_support: Boolean(quickPlay),
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: Boolean(quickPlay),
    is_quick_play_realms: false,
  };

  const jvm = [
    `-Xmx${config.memoryMB}M`,
    `-Xms${Math.min(1024, Math.max(256, Math.floor(config.memoryMB / 2)))}M`,
    '-Dfile.encoding=UTF-8',
    '-Dstdout.encoding=UTF-8',
    '-Dstderr.encoding=UTF-8',
  ];
  if (javaMajor >= 9 && config.memoryMB >= 2048 && !String(config.jvmArgs || '').includes('UseG1GC')) {
    jvm.push('-XX:+UseG1GC');
  }

  const declaredJvm = flattenArguments(resolved.arguments?.jvm, features).map((v) => substitute(v, vars));
  let hasClasspath = false;
  for (const arg of declaredJvm) {
    if (arg === '-cp' || arg === '-classpath') hasClasspath = true;
    jvm.push(arg);
  }
  if (!declaredJvm.some((a) => a.startsWith('-Djava.library.path'))) {
    jvm.push(`-Djava.library.path=${nativesDir}`);
  }
  if (!jvm.some((a) => a.startsWith('-Dminecraft.launcher.brand'))) {
    jvm.push('-Dminecraft.launcher.brand=Aurostrand');
  }
  if (!jvm.some((a) => a.startsWith('-Dminecraft.launcher.version'))) {
    jvm.push(`-Dminecraft.launcher.version=${vars.launcher_version}`);
  }
  if (!hasClasspath) {
    jvm.push('-cp', classpath);
  }
  if (logConfigPath && !jvm.some((a) => a.includes('log4j.configurationFile'))) {
    jvm.push(`-Dlog4j.configurationFile=${logConfigPath}`);
  }
  for (const extra of parseUserArgs(config.jvmArgs || '')) jvm.push(extra);

  let game = [];
  if (Array.isArray(resolved.arguments?.game)) {
    game = flattenArguments(resolved.arguments.game, features).map((v) => substitute(v, vars));
  } else if (resolved.minecraftArguments) {
    game = splitLegacyArguments(resolved.minecraftArguments).map((v) => substitute(v, vars));
  } else {
    game = [
      '--username', vars.auth_player_name,
      '--session', vars.auth_access_token,
      '--version', vars.version_name,
      '--gameDir', vars.game_directory,
      '--assetsDir', vars.assets_root,
      '--assetIndex', vars.assets_index_name,
      '--uuid', vars.auth_uuid,
      '--userType', vars.user_type,
      '--versionType', vars.version_type,
    ];
  }

  if (demo && !game.includes('--demo')) game.push('--demo');
  if (!game.includes('--width') && !game.includes('--height')) {
    game.push('--width', String(width), '--height', String(height));
  }
  // version.json 已经会在 is_quick_play_multiplayer 为真时展开一次
  // --quickPlayMultiplayer ${quickPlayMultiplayer}；这里再 push 一次会让
  // Minecraft 26.3 报 MultipleArgumentsForOptionException 直接崩在参数解析。
  // 只在参数表里没有时才补，兼容不声明 quick play 的旧版清单。
  if (quickPlay && !game.includes('--quickPlayMultiplayer')) {
    game.push('--quickPlayMultiplayer', server.address);
  } else if (legacyServer) {
    game.push('--server', server.host, '--port', String(server.port));
  }

  return { jvm, game, vars, quickPlay, legacyServer };
}

class GameLauncher extends EventEmitter {
  constructor({ config, logger, versions, installer, java }) {
    super();
    this.config = config;
    this.logger = logger;
    this.versions = versions;
    this.installer = installer;
    this.java = java;
    this.child = null;
    this.state = { running: false, versionId: null, pid: null, startedAt: null };
    this._lines = [];
    this._logStream = null;
    this._stderrBuffer = '';
    this._stdoutBuffer = '';
    this._stopping = false;
  }

  get gameDir() {
    return resolveGameDir(this.config);
  }

  /** 当前版本实际使用的游戏目录（隔离版本返回它的独立目录） */
  instanceDir(versionId) {
    return resolveGameDir(this.config, versionId);
  }

  get librariesDir() {
    // libraries / assets 永远共享主游戏目录，隔离实例只隔离 mods/存档/配置
    return path.join(path.resolve(this.config.get('gameDir')), 'libraries');
  }

  get assetsDir() {
    return path.join(path.resolve(this.config.get('gameDir')), 'assets');
  }

  status() {
    return { ...this.state };
  }

  async launch(versionId, { server = null, demo = false } = {}) {
    if (this.child) throw new Error('游戏已经在运行了');
    const startedAt = Date.now();
    this._lines = [];
    this._stdoutBuffer = '';
    this._stderrBuffer = '';
    this._stopping = false;
    this.config.markLaunched(versionId);
    this.state = { running: true, versionId, pid: null, startedAt, phase: 'preparing' };
    this.emit('state', this.status());
    try {
      return await this._launchInner(versionId, { server, demo, startedAt });
    } catch (e) {
      this.state = { running: false, versionId: null, pid: null, startedAt: null, phase: 'idle' };
      this.emit('state', this.status());
      this.emit('log', { source: 'launcher', line: `启动失败：${e.message}` });
      this.logger.error(`启动失败：${e.message}`);
      throw e;
    }
  }

  async _launchInner(versionId, { server, demo, startedAt }) {
    const serverInfo = server ? normalizeServerAddress(server) : null;
    if (server && !serverInfo) throw new Error('服务器地址格式不对，示例：192.168.1.10:25565');
    // 隔离版本用独立游戏目录；libraries / assets 仍然走主目录
    const gameDir = resolveGameDir(this.config, versionId);

    this.emit('log', { source: 'launcher', line: `正在准备 ${versionId}…` });
    const resolved = await this.installer.ensureReady(versionId);

    const javaMajor = resolved.javaVersion?.majorVersion || javaMajorForMc(resolved.inheritsFrom || versionId);
    this.emit('log', { source: 'launcher', line: `正在准备 Java ${javaMajor}…` });
    const javaInfo = await this.java.ensure(javaMajor, {
      onProgress: (p) => this.emit('progress', p),
    });
    this.emit('log', { source: 'launcher', line: `使用 Java：${javaInfo.path}（${javaInfo.version}）` });

    await ensureDir(gameDir);
    // 全新实例默认是英文界面，这里把 options.txt 的 lang 落成中文（用户自己选过的语言不覆盖）
    const langState = await ensureGameLanguage(gameDir, this.config.get('gameLanguage') || DEFAULT_LANG);
    if (langState.changed) {
      this.emit('log', { source: 'launcher', line: `游戏语言已设为中文（options.txt lang:${langState.lang}）` });
    }
    const nativesDir = path.join(this.versions.versionDir(versionId), 'natives');
    await ensureDir(nativesDir);
    const classpath = buildClasspath(resolved, this.librariesDir);
    const account = this.config.getAccount();
    if (!account) throw new Error('没有可用账号，请先在设置里添加离线账号');

    let logConfigPath = null;
    if (resolved.logging?.client?.file) {
      const candidate = path.join(this.assetsDir, 'log_configs', resolved.logging.client.file.id);
      if (await pathExists(candidate)) logConfigPath = candidate;
    }

    if (serverInfo) {
      await this._addServer(serverInfo, gameDir);
    }

    const { jvm, game } = buildLaunchArgs({
      resolved,
      versionId,
      account,
      config: this.config.get(),
      gameDir,
      librariesDir: this.librariesDir,
      assetsDir: this.assetsDir,
      nativesDir,
      classpath,
      logConfigPath,
      javaMajor,
      server: serverInfo,
      demo,
    });

    const args = [...jvm, resolved.mainClass, ...game];
    this.logger.info(`启动 ${versionId}`, { java: javaInfo.path, args: args.join(' ') });
    this.emit('log', { source: 'launcher', line: `启动命令已生成，工作目录：${gameDir}` });

    const logDir = path.join(gameDir, 'logs');
    await ensureDir(logDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logPath = path.join(logDir, `aurostrand-${stamp}.log`);
    this._logStream = fs.createWriteStream(logPath, { flags: 'a' });
    this._logStream.write(`# Aurostrand launch log\n# version: ${versionId}\n# java: ${javaInfo.path}\n# args: ${args.join(' ')}\n\n`);

    const child = spawn(javaInfo.path, args, {
      cwd: gameDir,
      windowsHide: false,
      // 非 Windows：单独一个进程组，结束游戏时才能把 JVM 的子进程一起收掉
      detached: !platform.isWin,
      env: {
        ...process.env,
        JAVA_HOME: path.dirname(path.dirname(javaInfo.path)),
        PATH: `${path.dirname(javaInfo.path)}${path.delimiter}${process.env.PATH || ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    this.state = { running: true, versionId, pid: child.pid, startedAt, phase: 'running' };
    this.emit('state', this.status());

    child.stdout.on('data', (d) => this._onOutput(d, 'stdout'));
    child.stderr.on('data', (d) => this._onOutput(d, 'stderr'));
    child.on('error', (err) => {
      this.logger.error(`启动失败：${err.message}`);
      this.emit('log', { source: 'launcher', line: `启动失败：${err.message}` });
      this._finish(-1, startedAt, `无法启动 Java：${err.message}`);
    });
    child.on('close', (code) => {
      this._finish(code ?? 0, startedAt, null);
    });

    return { pid: child.pid, logPath };
  }

  async _addServer(server, gameDir) {
    const file = path.join(gameDir, 'servers.dat');
    let existing = [];
    try {
      const buf = await fsp.readFile(file);
      existing = readServersDat(buf);
      await fsp.writeFile(`${file}.aurostrand-bak`, buf).catch(() => {});
    } catch {
      existing = [];
    }
    const name = `Aurostrand · ${server.address}`;
    const filtered = existing.filter((s) => s.ip !== server.address);
    const servers = [{ name, ip: server.address }, ...filtered].slice(0, 50);
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, writeServersDat(servers));
    await fsp.rename(tmp, file);
  }

  _onOutput(chunk, source) {
    const text = chunk.toString('utf8');
    this._logStream?.write(text);
    const key = source === 'stdout' ? '_stdoutBuffer' : '_stderrBuffer';
    this[key] += text;
    const parts = this[key].split(/\r?\n/);
    this[key] = parts.pop() || '';
    for (const line of parts) {
      if (!line.trim()) continue;
      const clean = source === 'game' ? prettifyGameLine(line) : line;
      if (!clean.trim()) continue;
      this._lines.push(clean);
      if (this._lines.length > 400) this._lines.shift();
      this.emit('log', { source: 'game', line: clean });
    }
  }

  _finish(code, startedAt, error) {
    if (!this.state.running) return;
    const duration = Date.now() - startedAt;
    const forced = this._stopping;
    this._stopping = false;
    const tip = error || (forced ? null : analyzeCrash(this._lines.join('\n'), code, duration));
    this._logStream?.end();
    this._logStream = null;
    this.child = null;
    this.state = { running: false, versionId: this.state.versionId, pid: null, startedAt: null, phase: 'idle' };
    this.emit('state', this.status());
    this.emit('exit', {
      code,
      duration,
      tip,
      forced,
      lastLines: this._lines.slice(-30),
    });
    this.logger.info(`游戏退出，退出码 ${code}，运行 ${Math.round(duration / 1000)} 秒${forced ? '（手动结束）' : ''}`);
  }

  async stop() {
    if (!this.child) return false;
    const pid = this.child.pid;
    this._stopping = true;
    this.logger.info(`请求结束游戏进程 ${pid}`);
    try {
      platform.killTree(pid, { logger: this.logger });
    } catch (e) {
      this.logger.warn(`结束游戏失败：${e.message}`);
      this._stopping = false;
    }
    return true;
  }

  isRunning() {
    return Boolean(this.child);
  }
}

function prettifyGameLine(line) {
  let s = String(line);
  if (/<log4j:Event\b/.test(s) || /<\/log4j:Event>/.test(s)) return '';
  if (/<log4j:Message><!\[CDATA\[/.test(s)) {
    s = s.replace(/^.*?<log4j:Message><!\[CDATA\[/, '');
    s = s.replace(/\]\]><\/log4j:Message>.*$/, '');
  } else if (/<log4j:Throwable><!\[CDATA\[/.test(s)) {
    s = s.replace(/^.*?<log4j:Throwable><!\[CDATA\[/, '');
    s = s.replace(/\]\]><\/log4j:Throwable>.*$/, '');
  } else if (/^.*<log4j:[^>]*>/.test(s)) {
    s = s.replace(/<[^>]+>/g, '');
  }
  s = s.replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
  s = s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  return s;
}

function analyzeCrash(log, code, durationMs) {
  if (!code || code === 0) return null;
  const text = String(log || '');
  const withoutRealms = text
    .split(/\r?\n/)
    .filter((line) => !/realms/i.test(line))
    .join('\n');
  const rules = [
    [/UnsupportedClassVersionError|class file version/i, 'Java 版本太低。请在设置里换用更新的 Java，或让启动器自动下载。'],
    [/OutOfMemoryError|Could not reserve enough space|insufficient memory/i, '内存不足。请在设置里调低最大内存，或关闭其他程序后重试。'],
    [/Missing or unsupported mandatory dependencies|Incompatible mod set|ModResolutionException/i, 'Mod 依赖不匹配。请检查 Mod 的版本与游戏版本、加载器是否一致。'],
    [/GLFW error|Failed to create window|Pixel format|WGL/i, '显卡/OpenGL 初始化失败。请更新显卡驱动，或关闭光影/优化 Mod 后重试。'],
    [/Invalid session|Failed to verify username|AuthenticationException|401 Unauthorized/i, '账号验证失败。离线模式请使用离线账号；正版服务器需要正版登录。'],
    [/Could not find or load main class|NoClassDefFoundError|ClassNotFoundException/i, '游戏文件不完整。请在版本管理里点“修复/补全文件”。'],
    [/java\.lang\.NoSuchMethodError|java\.lang\.NoSuchFieldError/i, 'Mod 与游戏版本不兼容，常见于混装不同版本的 Mod。'],
    [/Address already in use/i, '端口被占用，请关闭占用端口的程序后重试。'],
  ];
  for (const [re, tip] of rules) {
    if (re.test(withoutRealms)) return tip;
  }
  if (durationMs < 15000) return '游戏启动后很快退出。请查看下方日志的最后几行，通常是 Java、Mod 或显卡问题。';
  return '游戏异常退出。请查看日志最后几行，或在“设置 → 打开日志文件夹”里找到完整日志。';
}

module.exports = {
  GameLauncher,
  buildLaunchArgs,
  buildClasspath,
  normalizeServerAddress,
  versionAtLeast,
  analyzeCrash,
  prettifyGameLine,
};
