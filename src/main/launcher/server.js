'use strict';

/**
 * 本机开服：下载官方服务端 jar，生成 eula/server.properties，起一个 java 进程。
 *
 * 目录：<BASE_DIR>/servers/<名字>/
 *   server.jar        官方服务端
 *   eula.txt          eula=true
 *   server.properties 端口、正版验证、人数、MOTD…
 *   aurora.json       启动器记的元信息（版本、端口、内存、创建时间）
 *   world/            世界（服务端自己生成）
 *   logs/             控制台输出
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const net = require('net');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { SERVERS_DIR } = require('../paths');
const { ensureDir, rmrf, readJson, writeJsonAtomic, pathExists } = require('../util/fs');
const { downloadFile } = require('../util/net');
const { formatBytes } = require('../util/fs');

const PROPERTY_DEFAULTS = {
  'server-port': 25565,
  'online-mode': false,
  'max-players': 10,
  motd: 'Aurostrand · Server',
  gamemode: 'survival',
  difficulty: 'normal',
  'level-name': 'world',
  'view-distance': 10,
  'simulation-distance': 10,
  pvp: true,
  'allow-flight': false,
  'white-list': false,
  'enable-command-block': false,
  'spawn-protection': 16,
  'level-seed': '',
};

const SAFE_NAME = /^[A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5 ._-]{0,39}$/;

function slugifyName(name) {
  const raw = String(name || '').trim();
  if (!SAFE_NAME.test(raw)) throw new Error('服务器名字只能用中英文、数字、空格和 ._-，1–40 个字符');
  if (/^[. ]+$/.test(raw)) throw new Error('服务器名字不能只有点和空格');
  return raw.replace(/[. ]+$/, '');
}

function normalizePort(value, fallback = 25565) {
  if (value === '' || value == null) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 的整数');
  if (port < 1024) throw new Error('1024 以下的端口需要管理员权限，换一个吧（推荐 25565）');
  return port;
}

/** 把值压成单行：属性文件里换行会被当成「多写了一条配置」 */
function cleanPropertyValue(value) {
  return String(value).replace(/[\r\n\u0000]/g, ' ').trim();
}

/** 键只允许字母数字和 . _ -，避免写出奇怪的行 */
function assertPropertyKey(key) {
  if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error(`server.properties 键名不合法：${key}`);
  return key;
}

/** 生成 server.properties 文本（保留未知键，覆盖已知键） */
function buildPropertiesText(options = {}, existingText = '') {
  const values = {};
  for (const line of String(existingText || '').split(/\r?\n/)) {
    const m = /^([^#!=\s][^=]*)=(.*)$/.exec(line);
    if (m) values[m[1].trim()] = cleanPropertyValue(m[2]);
  }
  for (const [k, v] of Object.entries(PROPERTY_DEFAULTS)) {
    values[assertPropertyKey(k)] = cleanPropertyValue(v);
  }
  for (const [rawKey, value] of Object.entries(options)) {
    if (value === undefined || value === null) continue;
    const key = assertPropertyKey(String(rawKey));
    values[key] = typeof value === 'boolean' ? String(value) : cleanPropertyValue(value);
  }
  return (
    Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n'
  );
}

/** 从版本 JSON 里取服务端下载信息；没有就说明这版本不能开服 */
function serverDownloadFromJson(json) {
  const server = json && json.downloads && json.downloads.server;
  if (!server || !server.url) return null;
  return { url: server.url, sha1: server.sha1 || null, size: server.size || null, id: server.id || '' };
}

function isPortFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', (err) => {
      resolve({ free: false, error: err.code === 'EADDRINUSE' ? '端口已被占用' : err.message });
    });
    tester.once('listening', () => {
      tester.close(() => resolve({ free: true }));
    });
    try {
      tester.listen(port, host);
    } catch (e) {
      resolve({ free: false, error: e.message });
    }
  });
}

class ServerManager extends EventEmitter {
  constructor({ config, logger, versions, java }) {
    super();
    this.config = config;
    this.logger = logger;
    this.versions = versions;
    this.java = java;
    this.serversDir = SERVERS_DIR;
    this.running = new Map();
    this.buffers = new Map();
  }

  dir(id) {
    if (!id || !SAFE_NAME.test(id) || id.includes('..')) throw new Error('服务器 id 不合法');
    return path.join(this.serversDir, id);
  }

  metaPath(id) {
    return path.join(this.dir(id), 'aurora.json');
  }

  async list() {
    let entries = [];
    try {
      entries = await fsp.readdir(this.serversDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const meta = await readJson(path.join(this.serversDir, entry.name, 'aurora.json'), null);
      if (!meta) continue;
      out.push({ ...meta, id: entry.name, ...this.status(entry.name) });
    }
    out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return out;
  }

  status(id) {
    const state = this.running.get(id);
    if (!state) return { running: false, pid: null, startedAt: null, players: 0, ready: false };
    return {
      running: true,
      pid: state.child?.pid || null,
      startedAt: state.startedAt,
      players: state.players.size,
      ready: state.ready,
    };
  }

  async create(options = {}) {
    const name = slugifyName(options.name || '我的服务器');
    const port = normalizePort(options.port);
    const id = name;
    const dir = this.dir(id);
    if (await pathExists(path.join(dir, 'aurora.json'))) throw new Error(`已经有叫「${name}」的服务器了，换个名字`);

    const versionId = String(options.versionId || '').trim();
    if (!versionId) throw new Error('先选择一个游戏版本');

    const json = await this.versions.getRemoteJson(versionId);
    const download = serverDownloadFromJson(json);
    if (!download) throw new Error(`Minecraft ${versionId} 没有官方服务端，换一个正式版（release）再试`);

    await ensureDir(path.join(dir, 'logs'));

    const jarPath = path.join(dir, 'server.jar');
    this.logger.info(`准备服务端 ${versionId} → ${jarPath}`);
    await downloadFile(download.url, jarPath, {
      sha1: download.sha1,
      size: download.size,
      source: this.config.get('downloadSource'),
      verifyExisting: true,
      onProgress: (p) => {
        this.emit('progress', {
          id,
          phase: 'jar',
          percent: p.total ? Math.round((p.received / p.total) * 100) : 0,
          label: `下载服务端 · ${formatBytes(p.received)}${p.total ? '/' + formatBytes(p.total) : ''}`,
        });
      },
    });

    await fsp.writeFile(
      path.join(dir, 'eula.txt'),
      `# 由 Aurostrand 生成。继续运行本服务端即表示你同意 Minecraft EULA：https://aka.ms/MinecraftEULA\neula=true\n`,
      'utf8'
    );
    const props = buildPropertiesText({
      'server-port': port,
      'online-mode': false,
      'max-players': Number(options.maxPlayers) || 10,
      motd: String(options.motd || `Aurostrand · ${name}`).slice(0, 100),
      gamemode: options.gamemode || 'survival',
      difficulty: options.difficulty || 'normal',
    });
    await fsp.writeFile(path.join(dir, 'server.properties'), props, 'utf8');

    const meta = {
      name,
      versionId,
      port,
      memoryMB: Number(options.memoryMB) || 2048,
      maxPlayers: Number(options.maxPlayers) || 10,
      onlineMode: false,
      allowCommands: options.allowCommands !== false,
      autoLaunch: options.autoLaunch !== false,
      javaMajor: json.javaVersion?.majorVersion || null,
      createdAt: Date.now(),
      jarSha1: download.sha1 || null,
    };
    await writeJsonAtomic(this.metaPath(id), meta);
    this.logger.info(`服务器「${name}」已创建（${versionId} · 端口 ${port}）`);
    return { ...meta, id };
  }

  async ensureJar(id) {
    const meta = await readJson(this.metaPath(id), null);
    if (!meta) throw new Error('服务器不存在');
    const jarPath = path.join(this.dir(id), 'server.jar');
    if (await pathExists(jarPath)) return { meta, jarPath };
    const json = await this.versions.getRemoteJson(meta.versionId);
    const download = serverDownloadFromJson(json);
    if (!download) throw new Error(`Minecraft ${meta.versionId} 没有官方服务端`);
    await downloadFile(download.url, jarPath, {
      sha1: download.sha1,
      size: download.size,
      source: this.config.get('downloadSource'),
      onProgress: (p) => {
        this.emit('progress', {
          id,
          phase: 'jar',
          percent: p.total ? Math.round((p.received / p.total) * 100) : 0,
          label: `重新下载服务端 · ${formatBytes(p.received)}`,
        });
      },
    });
    return { meta, jarPath };
  }

  async start(id) {
    if (this.running.has(id)) throw new Error('这个服务器已经在跑了');
    const { meta, jarPath } = await this.ensureJar(id);
    const dir = this.dir(id);
    const port = meta.port || 25565;

    const free = await isPortFree(port);
    if (!free.free) throw new Error(`端口 ${port} 用不了：${free.error}。改 server.properties 换个端口，或先关掉占用它的程序`);

    const major = meta.javaMajor || 21;
    const javaInfo = await this.java.ensure(major, {
      onProgress: (p) => this.emit('progress', { id, ...p }),
    });

    const memory = Math.max(1024, Number(meta.memoryMB) || 2048);
    const args = [
      `-Xmx${memory}M`,
      `-Xms${Math.min(1024, Math.floor(memory / 2))}M`,
      '-Dfile.encoding=UTF-8',
      '-Dstdout.encoding=UTF-8',
      '-Dstderr.encoding=UTF-8',
      '-jar',
      jarPath,
      'nogui',
    ];

    await ensureDir(path.join(dir, 'logs'));
    const logPath = path.join(dir, 'logs', `server-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    const logStream = fs.createWriteStream(logPath, { flags: 'a' });

    this.logger.info(`启动服务端「${id}」：${javaInfo.path} ${args.join(' ')}`);
    const child = spawn(javaInfo.path, args, {
      cwd: dir,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const state = {
      child,
      startedAt: Date.now(),
      ready: false,
      players: new Set(),
      logPath,
      buffer: [],
      stopping: false,
    };
    this.running.set(id, state);
    this._push(id, `[启动器] 正在启动 Minecraft ${meta.versionId} 服务端，端口 ${port}…`);
    this.emit('state', { id, ...this.status(id) });

    const onData = (chunk, source) => {
      const text = chunk.toString('utf8');
      logStream.write(text);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this._push(id, line);
        this._trackLine(id, state, line);
        if (source === 'stderr') this.emit('log', { id, line, level: 'error' });
      }
    };
    child.stdout.on('data', (c) => onData(c, 'stdout'));
    child.stderr.on('data', (c) => onData(c, 'stderr'));

    child.on('error', (err) => {
      this._push(id, `[启动器] 启动失败：${err.message}`);
      this.logger.error(`服务端「${id}」启动失败：${err.message}`);
    });

    child.on('close', (code) => {
      logStream.end();
      this.running.delete(id);
      this._push(id, `[启动器] 服务端已退出（退出码 ${code ?? 0}）`);
      this.emit('state', { id, ...this.status(id), exitCode: code ?? 0 });
      this.logger.info(`服务端「${id}」退出，退出码 ${code ?? 0}`);
    });

    return { id, pid: child.pid, port, logPath };
  }

  _trackLine(id, state, line) {
    if (/Done \([\d.,]+s\)! For help, type/.test(line)) {
      state.ready = true;
      this.emit('state', { id, ...this.status(id) });
    }
    const joined = /(?:^|\]:\s*)(?:System chat:\s*)?([A-Za-z0-9_]{1,16}) joined the game\s*$/.exec(line);
    if (joined) {
      state.players.add(joined[1]);
      this.emit('state', { id, ...this.status(id) });
    }
    const left = /(?:^|\]:\s*)(?:System chat:\s*)?([A-Za-z0-9_]{1,16}) left the game\s*$/.exec(line);
    if (left) {
      state.players.delete(left[1]);
      this.emit('state', { id, ...this.status(id) });
    }
  }

  _push(id, line) {
    const list = this.buffers.get(id) || [];
    list.push({ at: Date.now(), line });
    while (list.length > 400) list.shift();
    this.buffers.set(id, list);
    this.emit('log', { id, line });
  }

  lines(id, limit = 200) {
    return (this.buffers.get(id) || []).slice(-limit);
  }

  send(id, command) {
    const state = this.running.get(id);
    if (!state) throw new Error('服务器没在运行');
    const cmd = String(command || '').replace(/[\r\n]+/g, ' ').trim();
    if (!cmd) return false;
    state.child.stdin.write(`${cmd}\n`);
    this._push(id, `> ${cmd}`);
    return true;
  }

  async stop(id, { timeout = 25000 } = {}) {
    const state = this.running.get(id);
    if (!state) return { stopped: true, alreadyStopped: true };
    this._push(id, '[启动器] 正在停止（发送 stop）…');
    try {
      state.child.stdin.write('stop\n');
    } catch {
      /* 管道可能已经断了 */
    }
    const exited = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeout);
      state.child.once('close', () => {
        clearTimeout(timer);
        resolve(true);
      });
      state.child.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    if (!exited) {
      this._push(id, '[启动器] 25 秒没退，强制结束进程');
      try {
        state.child.kill();
      } catch {
        /* ignore */
      }
    }
    return { stopped: true, graceful: exited };
  }

  async remove(id) {
    if (this.running.has(id)) await this.stop(id);
    const dir = this.dir(id);
    let trashed = false;
    try {
      const { shell } = require('electron');
      if (shell && typeof shell.trashItem === 'function') {
        await shell.trashItem(dir);
        trashed = true;
      }
    } catch {
      trashed = false;
    }
    if (!trashed) await rmrf(dir);
    this.buffers.delete(id);
    this.logger.info(`服务器「${id}」已删除`);
    return true;
  }

  async readProperties(id) {
    const file = path.join(this.dir(id), 'server.properties');
    try {
      return await fsp.readFile(file, 'utf8');
    } catch {
      return '';
    }
  }

  async writeProperties(id, patch) {
    const file = path.join(this.dir(id), 'server.properties');
    const existing = await this.readProperties(id);
    await fsp.writeFile(file, buildPropertiesText(patch, existing), 'utf8');
    return this.readProperties(id);
  }

  async stopAll() {
    const ids = [...this.running.keys()];
    await Promise.all(ids.map((id) => this.stop(id).catch(() => {})));
  }
}

module.exports = {
  ServerManager,
  SERVERS_DIR,
  PROPERTY_DEFAULTS,
  buildPropertiesText,
  cleanPropertyValue,
  assertPropertyKey,
  serverDownloadFromJson,
  normalizePort,
  slugifyName,
  isPortFree,
};
