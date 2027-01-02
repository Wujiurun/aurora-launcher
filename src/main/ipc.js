'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { ipcMain, dialog, shell, BrowserWindow, Notification, app, clipboard } = require('electron');
const { pathExists, ensureDir, rmrf, isInside, readJson } = require('./util/fs');
const { inspectJava } = require('./launcher/java');
const firewall = require('./launcher/firewall');
const netdiag = require('./launcher/netdiag');
const easytier = require('./launcher/easytier');
const terracotta = require('./launcher/terracotta');
const diagnostics = require('./diagnostics');
const platform = require('./platform');
const importers = require('./launcher/importers');
const { resolveGameDir, setInstance, removeInstance } = require('./launcher/instances');
const { detect: detectAria2, clearProbeCache: clearAria2Cache } = require('./launcher/aria2');
const updater = require('./launcher/updater');
const bundled = require('./launcher/bundled');
const net = require('./util/net');
const { isSafeVersionId } = require('./util/version-id');
const { spawn } = require('child_process');
const {
  DATA_DIR,
  INSTANCES_DIR,
  SERVERS_DIR,
  LOG_DIR,
  RUNTIME_DIR,
  LICENSES_DIR,
  BASE_DIR,
  BOOTSTRAP_FILE,
  getPaths,
  writeBootstrap,
  isWritableDir,
} = require('./paths');
function wrapError(e) {
  const code = e && e.code ? `（${e.code}）` : '';
  let msg = e?.message || String(e) || '未知错误';
  if (/ENOENT/.test(msg)) msg = `文件或目录不存在：${msg}`;
  else if (/EACCES|EPERM/.test(msg)) msg = `没有权限访问：${msg}`;
  else if (/ECONNREFUSED/.test(msg)) msg = `连接被拒绝，对方可能没开房间或端口不对：${msg}`;
  else if (/ETIMEDOUT|timeout/i.test(msg)) msg = `连接超时，请检查网络或换一个下载源：${msg}`;
  return `${msg}${code}`;
}

function remapPathUnderRoot(value, fromRoot, toRoot) {
  if (typeof value !== 'string' || !value || !path.isAbsolute(value)) return value;
  const from = path.resolve(fromRoot);
  const to = path.resolve(toRoot);
  if (from === to) return value;
  const resolved = path.resolve(value);
  const rel = path.relative(from, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return value;
  return path.join(to, rel);
}

/** 找到最近一次游戏运行日志：优先 aurostrand-*.log（含 stdout/stderr），兼容旧 aurora-*.log，没有则用 latest.log。 */
function findLatestGameLog(services) {
  const { config, launcher } = services;
  let status = null;
  try {
    status = launcher?.status?.() || null;
  } catch {
    status = null;
  }
  const versionId = status?.versionId || config.get('selectedVersionId') || '';
  const dirs = [];
  if (versionId) dirs.push(path.join(resolveGameDir(config, versionId), 'logs'));
  const mainLogs = path.join(resolveGameDir(config), 'logs');
  if (!dirs.some((d) => path.resolve(d) === path.resolve(mainLogs))) dirs.push(mainLogs);

  const candidates = [];
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const kind =
        entry.name === 'latest.log' ? 'latest' : /^(?:aurostrand|aurora)-.*\.log$/i.test(entry.name) ? 'launch' : '';
      if (!kind) continue;
      const file = path.join(dir, entry.name);
      let stat = null;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      candidates.push({ file, kind, mtime: stat.mtimeMs, size: stat.size });
    }
  }
  if (!candidates.length) return null;
  const launches = candidates.filter((c) => c.kind === 'launch').sort((a, b) => b.mtime - a.mtime);
  const latest = candidates.filter((c) => c.kind === 'latest').sort((a, b) => b.mtime - a.mtime)[0];
  // 运行中优先本次启动的 aurostrand 日志（含 stderr）；不在运行时显示最近一次真正写过的游戏日志
  // （例如手动启动/其它启动器跑过游戏时，latest.log 可能比旧的 aurostrand 日志更新）。
  const chosen = status?.running ? launches[0] || latest : [...candidates].sort((a, b) => b.mtime - a.mtime)[0];
  if (!chosen) return null;
  return { ...chosen, versionId };
}

function latestGameLogData(services, lines = 300) {
  const info = findLatestGameLog(services);
  if (!info) {
    return { file: '', kind: '', size: 0, mtime: 0, truncated: false, lines: [], error: '还没有游戏日志' };
  }
  const data = diagnostics.tailLog(Math.max(1, Math.min(2000, Number(lines) || 300)), info.file);
  if (info.kind === 'launch') {
    // 去掉 aurostrand 日志头部的启动参数行，避免几万字符的 args 刷屏。
    data.lines = data.lines.filter(
      (l) => !/^# (Aurostrand launch log|Aurora Launcher launch log|version:|java:|args:)/.test(l.text)
    );
  }
  return { ...data, kind: info.kind, versionId: info.versionId };
}

class IpcController {
  constructor({ services, windows, staticServer }) {
    this.services = services;
    this.windows = windows;
    this.staticServer = staticServer;
    this.installTask = null;
    // 当前安装/修复任务的取消开关（AbortController）；与 installTask 同生命周期。
    this.installAbort = null;
    this._sourceMeasure = null;
    this._modpackBusy = false;
    this._announcedServer = null;
    this._register();
    this._wireEvents();
  }
  /**
   * 有人开了联机就把状态广播出去，让同一个局域网里的其他启动器能扫到。
   * 语音房优先，其次本机正在跑的服务端；都没有就停播。
   */
  _syncAnnounce() {
    const { lan, voice } = this.services;
    const voiceStatus = voice.status();
    if (voiceStatus.running) {
      lan.startAnnounce({
        kind: 'voice',
        port: voiceStatus.port,
        room: voiceStatus.room || '',
        name: '语音房间',
      });
      return lan.announceStatus();
    }
    if (this._announcedServer) {
      lan.startAnnounce({
        kind: 'server',
        port: this._announcedServer.port,
        name: this._announcedServer.id,
      });
      return lan.announceStatus();
    }
    lan.stopAnnounce();
    return lan.announceStatus();
  }
  /**
   * 切换数据目录时，把大头数据复制到新目录。
   * 搬已知的数据子目录（data / .minecraft / instances / servers / backups）以及配置里指向当前数据根的自定义
   * gameDir / 实例目录，避免把工程或 node_modules 也拷过去。
   */
  async _copyDataRoot(target) {
    const current = path.resolve(BASE_DIR);
    const sources = [];
    const add = (src, rel) => {
      if (!src || !fs.existsSync(src)) return;
      const resolved = path.resolve(src);
      if (sources.some((x) => x.src === resolved)) return;
      sources.push({ src: resolved, rel });
    };
    // 当前实际生效的四个目录（可能来自安装器写入的 bootstrap.paths，也可能来自默认子目录）。
    add(DATA_DIR, 'data');
    add(INSTANCES_DIR, 'instances');
    add(SERVERS_DIR, 'servers');
    add(path.join(current, 'backups'), 'backups');
    const config = this.services?.config;
    if (config) {
      add(config.get('gameDir'), '.minecraft');
    }
    // 数据根内的自定义顶层目录（旧版顶层目录复制逻辑的兼容）：
    // 如果实例目录/游戏目录不在标准位置，仍把它们作为顶层目录带到新根。
    const addTopLevel = (value) => {
      if (typeof value !== 'string' || !path.isAbsolute(value)) return;
      const rel = path.relative(current, path.resolve(value));
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
      const top = rel.split(path.sep)[0];
      add(path.join(current, top), top);
    };
    if (config) {
      for (const dir of Object.values(config.get('instanceGameDirs') || {})) addTopLevel(dir);
    }
    for (const { src, rel } of sources) {
      const dest = path.join(target, rel);
      await fsp.cp(src, dest, { recursive: true, force: false, errorOnExist: false });
    }
  }
  _wireEvents() {
    const { installer, launcher, lan, voice, servers, logger } = this.services;
    installer.on('progress', (p) => {
      if (!this.installTask) return;
      this.windows.sendToMain('install:progress', { ...p, ...this.installTask });
    });
    installer.on('log', (entry) => {
      this.windows.sendToMain('install:log', entry);
    });
    launcher.on('log', (entry) => {
      this.windows.sendToMain('launch:log', entry);
    });
    launcher.on('state', (state) => {
      this.windows.sendToMain('launch:state', state);
    });
    launcher.on('progress', (p) => {
      this.windows.sendToMain('launch:progress', p);
    });
    launcher.on('exit', (result) => {
      this.windows.sendToMain('launch:exit', result);
      if (Notification.isSupported()) {
        const title = result.code === 0 ? '游戏已退出' : '游戏异常退出';
        const body = result.tip || `退出码 ${result.code}`;
        try {
          new Notification({ title, body, silent: false }).show();
        } catch {
          /* ignore */
        }
      }
      this.windows.getMainWindow()?.flashFrame(true);
    });
    net.onTransferStats((stats) => this.windows.sendToMain('download:stats', stats));
    lan.on('update', (list) => this.windows.sendToMain('lan:update', list));    lan.on('sessions', (list) => this.windows.sendToMain('lan:sessions', list));
    lan.on('error', (message) => this.windows.sendToMain('lan:error', message));
    servers.on('log', (payload) => this.windows.sendToMain('server:log', payload));
    servers.on('state', (payload) => {
      if (this._announcedServer && payload.id === this._announcedServer.id && !payload.running) {
        this._announcedServer = null;
        this._syncAnnounce();
      }
      this.windows.sendToMain('server:state', payload);
    });
    servers.on('progress', (payload) => this.windows.sendToMain('server:progress', payload));
    voice.on('peers', (peers) => this.windows.broadcast('voice:peers', peers));
    logger.on('line', (entry) => {
      if (entry.level === 'error') this.windows.sendToMain('app:log', entry);
    });
  }
  _handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        const data = await fn(event, ...args);
        return { ok: true, data };
      } catch (e) {
        this.services.logger.error(`IPC ${channel} 失败：${e.message}`);
        return { ok: false, error: wrapError(e) };
      }
    });
  }
  _register() {
    const { config, versions, installer, launcher, mods, assets, modpacks, saves, lan, servers, voice, java, logger } =
      this.services;
    // 下载源配置在启动时先灌进网络层：自动模式依赖它排序，自定义镜像也靠它生成候选地址。
    net.setCustomMirror(config.get('customDownloadSource') || '');
    net.setSourceRanking(config.get('sourceRanking') || null);
    const runModpackTask = async (fn) => {
      if (this._modpackBusy) throw new Error('已有整合包导入/导出任务在进行，请稍候');
      if (this.installTask) throw new Error('已有版本安装任务在进行，请稍候再导入/导出整合包');
      if (launcher.isRunning()) throw new Error('游戏正在运行，先关掉游戏再导入/导出整合包');
      this._modpackBusy = true;
      try {
        return await fn();
      } finally {
        this._modpackBusy = false;
      }
    };
    this._handle('app:info', async () => ({
      version: require('../../package.json').version,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      osVersion: `${os.type()} ${os.release()}`,
      dataDir: DATA_DIR,
      logDir: LOG_DIR,
      runtimeDir: RUNTIME_DIR,
      gameDir: config.get('gameDir'),
      totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
      freeMemMB: Math.round(os.freemem() / 1024 / 1024),
      cpus: os.cpus().length,
      hostname: os.hostname(),
      downloadSources: net.getDownloadSources({ customUrl: config.get('customDownloadSource') || '' }),
    }));
    this._handle('app:open-external', async (event, url) => {
      if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('只允许打开 http/https 链接');
      await shell.openExternal(url);
      return true;
    });
    this._handle('app:paths', async () => ({ ...getPaths(), gameDir: config.get('gameDir') }));
    this._handle('app:choose-data-dir', async () => {
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: '选择数据目录（游戏本体、版本、Java、缓存都放这里）',
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: path.parse(BASE_DIR).root,
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const dir = path.resolve(result.filePaths[0]);
      const current = path.resolve(BASE_DIR);
      const same = dir.toLowerCase() === current.toLowerCase();
      const writable = isWritableDir(dir);
      let empty = true;
      try {
        empty = !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;
      } catch {
        empty = false;
      }
      return { path: dir, same, writable, empty };
    });
    this._handle('app:apply-data-dir', async (event, target, options = {}) => {
      const dir = path.resolve(String(target || ''));
      const current = path.resolve(BASE_DIR);
      if (!path.isAbsolute(dir)) throw new Error('数据目录必须是绝对路径');
      if (dir.toLowerCase() === current.toLowerCase()) throw new Error('和当前数据目录一样，不用切换');
      if (isInside(dir, current) || isInside(current, dir)) throw new Error('新旧数据目录不能互相包含，换一个独立目录');
      const currentPaths = getPaths();
      if (!currentPaths.portableDir && currentPaths.installDir && isInside(currentPaths.installDir, dir)) {
        throw new Error('数据目录不能放在安装目录里：覆盖更新安装包时会把它清掉；请选安装目录外的独立目录');
      }
      if (!isWritableDir(dir)) throw new Error('这个目录不可写，换一个盘或目录');
      const migrate = Boolean(options && options.migrate);
      let empty = true;
      try {
        empty = !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;
      } catch {
        empty = false;
      }
      if (!empty && !migrate) throw new Error('目标目录不是空的：换一个空目录，或者勾选「把现有数据复制过去」');
      fs.mkdirSync(dir, { recursive: true });
      if (migrate) {
        const oldGame = path.resolve(config.get('gameDir'));
        const oldInstances = path.resolve(INSTANCES_DIR);
        await this._copyDataRoot(dir);
        config.update((data) => {
          if (typeof data.gameDir === 'string' && path.resolve(data.gameDir) === oldGame) {
            data.gameDir = path.join(dir, '.minecraft');
          }
          if (data.instanceGameDirs && typeof data.instanceGameDirs === 'object') {
            for (const [versionId, instanceDir] of Object.entries(data.instanceGameDirs)) {
              if (isInside(oldInstances, instanceDir)) {
                data.instanceGameDirs[versionId] = path.join(
                  dir,
                  'instances',
                  path.relative(oldInstances, path.resolve(instanceDir))
                );
              } else {
                data.instanceGameDirs[versionId] = remapPathUnderRoot(instanceDir, current, dir);
              }
            }
          }
        });
      }
      const oldDefaultGame = path.join(current, '.minecraft');
      if (!migrate && path.resolve(config.get('gameDir')).toLowerCase() === oldDefaultGame.toLowerCase()) {
        config.update((data) => {
          data.gameDir = path.join(dir, '.minecraft');
        });
      }
      writeBootstrap(BOOTSTRAP_FILE, dir);
      return { ok: true, dataRoot: dir, migrated: migrate };
    });
    this._handle('app:restart', async () => {
      app.relaunch();
      app.exit(0);
      return true;
    });
    this._handle('instance:status', async () => ({
      gameDir: path.resolve(config.get('gameDir')),
      instanceGameDirs: config.get('instanceGameDirs') || {},
    }));

    this._handle('instance:list', async () => {
      const list = [];
      const seen = new Set();
      const add = async (dir, mappedFor) => {
        if (!dir) return;
        const abs = path.resolve(String(dir));
        if (seen.has(abs)) return;
        if (!fs.existsSync(abs)) return;
        seen.add(abs);
        let meta = {};
        try {
          meta = JSON.parse(await fsp.readFile(path.join(abs, '.aurora-pack.json'), 'utf8'));
        } catch {
          meta = {};
        }
        let label = meta.name || path.basename(abs);
        try {
          const packs = (await fsp.readdir(path.join(abs, 'pack')))
            .filter((n) => /\.mrpack$/i.test(n))
            .sort();
          if (packs.length) label = packs[packs.length - 1].replace(/\.mrpack$/i, '');
        } catch {
          /* 没 pack 目录就退回名字 */
        }
        list.push({
          dir: abs,
          label,
          name: meta.name || path.basename(abs),
          versionId: String(meta.versionId || mappedFor || ''),
          packVersion: meta.packVersion || '',
          mapped: mappedFor || '',
          current: Boolean(mappedFor) ? Boolean((config.get('selectedVersionId') || '') === mappedFor) : false,
        });
      };
      try {
        for (const d of await fsp.readdir(INSTANCES_DIR, { withFileTypes: true })) {
          if (d.isDirectory()) await add(path.join(INSTANCES_DIR, d.name));
        }
      } catch {
        /* instances 目录不存在 */
      }
      const map = config.get('instanceGameDirs') || {};
      for (const [vid, dir] of Object.entries(map)) await add(dir, vid);
      return { selectedVersionId: config.get('selectedVersionId') || '', list };
    });
    this._handle('instance:use', async (event, dir) => {
      const abs = path.resolve(String(dir || ''));
      if (!abs || !fs.existsSync(abs)) throw new Error('实例目录不存在');
      let meta = {};
      try {
        meta = JSON.parse(await fsp.readFile(path.join(abs, '.aurora-pack.json'), 'utf8'));
      } catch {
        meta = {};
      }
      const versionId = String(meta.versionId || '');
      if (!versionId) throw new Error('这个目录不是整合包实例（缺少 .aurora-pack.json 的版本信息）');
      setInstance(config, versionId, abs);
      config.update((data) => {
        data.selectedVersionId = versionId;
      });
      return { versionId, dir: abs };
    });
    this._handle('instance:choose-dir', async (event, versionId) => {
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: '选择这个版本的独立游戏目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const dir = path.resolve(result.filePaths[0]);
      if (!isWritableDir(dir)) throw new Error('这个目录不可写，换一个');
      setInstance(config, String(versionId || ''), dir);
      return dir;
    });
    this._handle('instance:remove', async (event, versionId) => {
      removeInstance(config, String(versionId || ''));
      return true;
    });
    this._handle('app:licenses', async () => {
      const file = path.join(LICENSES_DIR, 'manifest.json');
      const data = await readJson(file, null);
      if (!data) {
        return { project: { name: 'Aurostrand' }, components: [], missing: true };
      }
      return data;
    });
    this._handle('app:license-text', async (event, relPath) => {
      const target = path.resolve(LICENSES_DIR, String(relPath || ''));
      if (!target.startsWith(path.resolve(LICENSES_DIR) + path.sep)) throw new Error('路径不合法');
      return fsp.readFile(target, 'utf8');
    });
    this._handle('app:open-folder', async (event, kind) => {
      const map = {
        game: resolveGameDir(config),
        data: DATA_DIR,
        logs: LOG_DIR,
        runtime: RUNTIME_DIR,
        versions: path.join(config.get('gameDir'), 'versions'),
        mods: path.join(resolveGameDir(config), 'mods'),
        saves: path.join(resolveGameDir(config), 'saves'),
        licenses: LICENSES_DIR,
      };
      const target = map[kind];
      if (!target) throw new Error('未知的目录');
      await ensureDir(target);
      return shell.openPath(target);
    });
    this._handle('app:show-item', async (event, target) => {
      if (typeof target !== 'string') throw new Error('路径不合法');
      shell.showItemInFolder(target);
      return true;
    });
    this._handle('config:get', async () => config.get());
    this._handle('config:update', async (event, patch) => {
      if (!patch || typeof patch !== 'object') throw new Error('参数不合法');
      const allowed = [
        'memoryMB',
        'jvmArgs',
        'downloadSource',
        'customDownloadSource',
        'javaPath',
        'closeAfterLaunch',
        'showGameLog',
        'gameWidth',
        'gameHeight',
        'downloadConcurrency',
        'downloadEngine',
        'aria2Path',
        'updateUrl',
        'autoCheckUpdate',
        'selectedVersionId',
        'gameDir',
      ];
      const clean = {};
      for (const key of allowed) {
        if (patch[key] !== undefined) clean[key] = patch[key];
      }
      if (clean.gameDir !== undefined) {
        if (typeof clean.gameDir !== 'string' || !clean.gameDir.trim()) throw new Error('游戏目录不能为空');
        clean.gameDir = path.resolve(clean.gameDir.trim());
        await ensureDir(clean.gameDir);
        await fsp.access(clean.gameDir, fs.constants.W_OK);
      }
      if (clean.downloadSource !== undefined && !net.isKnownSource(clean.downloadSource)) {
        throw new Error('下载源不合法');
      }
      if (clean.downloadSource !== undefined) clean.downloadSource = net.normalizeSourceId(clean.downloadSource);
      if (clean.customDownloadSource !== undefined) {
        const raw = String(clean.customDownloadSource || '').trim();
        if (raw) {
          const normalized = net.normalizeMirrorBase(raw);
          if (!normalized) throw new Error('自定义下载源地址不合法，需要以 http:// 或 https:// 开头');
          clean.customDownloadSource = normalized;
        } else {
          clean.customDownloadSource = '';
        }
      }
      const nextSource =
        clean.downloadSource !== undefined ? clean.downloadSource : config.get('downloadSource') || 'auto';
      const nextCustom =
        clean.customDownloadSource !== undefined ? clean.customDownloadSource : config.get('customDownloadSource') || '';
      if (nextSource === 'custom' && !nextCustom) {
        if (
          clean.customDownloadSource !== undefined &&
          clean.customDownloadSource === '' &&
          clean.downloadSource === undefined
        ) {
          // 只清空自定义地址时与 config._normalize 的行为保持一致：自动退回 auto。
          clean.downloadSource = 'auto';
        } else {
          throw new Error('选择自定义下载源前，请先填写镜像地址');
        }
      }
      if (clean.downloadEngine && !['auto', 'builtin', 'aria2'].includes(clean.downloadEngine)) {
        throw new Error('下载引擎不合法');
      }
      if (clean.aria2Path !== undefined) {
        clean.aria2Path = String(clean.aria2Path || '').slice(0, 1000);
        clearAria2Cache();
        installer._aria2Promise = null;
      }
      if (clean.downloadEngine !== undefined) installer._aria2Promise = null;
      if (clean.updateUrl !== undefined) {
        clean.updateUrl = String(clean.updateUrl || '').trim().slice(0, 1000);
        if (clean.updateUrl && !/^https?:\/\//i.test(clean.updateUrl)) throw new Error('更新源必须是 http(s) 链接');
      }
      if (clean.autoCheckUpdate !== undefined) clean.autoCheckUpdate = Boolean(clean.autoCheckUpdate);
      if (clean.javaPath) {
        const info = await inspectJava(clean.javaPath);
        if (!info) throw new Error('这个路径不是可用的 Java');
        clean.javaPath = info.path;
      }
      if (clean.javaPath !== undefined) java.invalidate();
      if (patch.voice && typeof patch.voice === 'object') {
        config.update((data) => {
          data.voice = { ...data.voice, ...patch.voice };
        });
      }
      config.update((data) => Object.assign(data, clean));
      if (clean.customDownloadSource !== undefined) net.setCustomMirror(clean.customDownloadSource);
      return config.get();
    });
    this._handle('download:measure-sources', async () => {
      const customUrl = config.get('customDownloadSource') || '';
      // 同一地址重复点击/快速双击只跑一轮测速。
      const running = this._sourceMeasure;
      if (running && running.key === customUrl) return running.promise;
      const promise = (async () => {
        const ranking = await net.measureSources({ customUrl });
        // 测速期间如果自定义地址被改掉，不要把旧地址的排名写回配置。
        if ((config.get('customDownloadSource') || '') === customUrl) {
          config.update((data) => {
            data.sourceRanking = ranking;
          });
          net.setSourceRanking(ranking);
        }
        return ranking;
      })();
      this._sourceMeasure = { key: customUrl, promise };
      promise
        .finally(() => {
          if (this._sourceMeasure && this._sourceMeasure.promise === promise) this._sourceMeasure = null;
        })
        .catch(() => {});
      return promise;
    });
    this._handle('aria2:status', async () => {
      const mode = config.get('downloadEngine');
      const gameDir = config.get('gameDir') || '';
      const found = await detectAria2({
        configPath: config.get('aria2Path') || '',
        dataRoot: gameDir ? path.dirname(gameDir) : '',
        installDir: process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath || ''),
        resourcesPath: process.resourcesPath || '',
      }).catch(() => null);
      return {
        engine: mode,
        found: Boolean(found),
        path: found?.path || '',
        version: found?.version || '',
      };
    });
    this._handle('config:add-account', async (event, name) => config.addOfflineAccount(name));
    this._handle('config:remove-account', async (event, id) => config.removeAccount(id));
    this._handle('config:select-account', async (event, id) => config.selectAccount(id));

    // ---- 自动更新（OTA） ----
    this._handle('updater:check', async () => {
      const currentVersion = app.getVersion();
      const url = config.get('updateUrl') || '';
      const result = await updater.check({ url, currentVersion });
      return { ...result, currentVersion };
    });
    this._handle('updater:download', async (event, manifest) => {
      if (!manifest || typeof manifest !== 'object') throw new Error('缺少更新清单');
      const dir = path.join(app.getPath('userData'), 'updates');
      const saved = await updater.download({
        manifest,
        destDir: dir,
        onProgress: (p) => this.windows.sendToMain('updater:progress', p),
      });
      return saved;
    });
    this._handle('updater:apply', async (event, filePath) => {
      const target = String(filePath || '');
      if (!target || !fs.existsSync(target)) throw new Error('更新包不存在，请重新下载');
      const targetAbs = path.resolve(target);
      const updatesDir = path.join(app.getPath('userData'), 'updates');
      if (!isInside(updatesDir, targetAbs)) {
        throw new Error('更新包不在启动器下载目录内，拒绝安装；请在设置里重新检查并下载更新');
      }
      const st = await fsp.stat(targetAbs).catch(() => null);
      if (!st || !st.isFile()) throw new Error('更新包不是有效文件，请重新下载');
      const verified = await updater.verifyDownloaded(targetAbs);
      if (!verified.ok) throw new Error(verified.error || '更新包校验失败，请重新下载');
      // 先把正在跑的本地服务器停掉，避免更新时文件/世界被占用
      try {
        const svc = this.services || {};
        if (svc.servers && svc.servers.running && typeof svc.servers.stop === 'function') {
          for (const id of [...svc.servers.running.keys()]) {
            await svc.servers.stop(id).catch(() => {});
          }
        }
      } catch {
        /* 停服失败不阻塞更新提示 */
      }
      const currentPaths = getPaths();
      if (
        !currentPaths.portableDir &&
        currentPaths.installDir &&
        currentPaths.dataRoot &&
        isInside(currentPaths.installDir, currentPaths.dataRoot)
      ) {
        throw new Error(
          '数据目录还在安装目录内，继续静默更新会清空版本和记录。请先在「设置 → 存储位置」把数据目录迁到安装目录外，再更新'
        );
      }
      // Linux AppImage：和 Windows 的 /S 静默安装对齐 —— 原子替换当前 AppImage 再重启自己。
      if (platform.isLinux && process.env.APPIMAGE) {
        const staged = updater.applyAppImageUpdate({ target, appImage: process.env.APPIMAGE });
        if (staged.ok) {
          const child = spawn(process.env.APPIMAGE, [], { detached: true, stdio: 'ignore' });
          child.unref();
          setTimeout(() => app.quit(), 1500);
          return { started: true, path: process.env.APPIMAGE, restarting: true };
        }
        // 替换失败（只读目录、权限不够、目标不是 AppImage）→ 退回手动，把原因说清楚
        const info = platform.updaterSupport();
        await shell.showItemInFolder(target);
        return { started: false, manual: true, path: target, message: staged.error || info.hint };
      }
      // 其它平台不假装能自更新：把安装包交给系统（打开所在目录），让用户自己装。
      if (!platform.isWin) {
        const info = platform.updaterSupport();
        await shell.showItemInFolder(target);
        return { started: false, manual: true, path: target, message: info.hint };
      }
      // NSIS 安装器支持 /S 静默安装；先把自己退出，避免「文件正在使用」。
      const child = spawn(target, ['/S'], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      setTimeout(() => app.quit(), 1500);
      return { started: true, path: target };
    });
    // ---- 随包的外部程序（aria2 / ZeroTier / Tailscale） ----
    this._handle('bundled:info', async () => bundled.info());
    this._handle('bundled:install', async (event, tool) => bundled.install(String(tool || '')));
    this._handle('versions:list', async () => versions.listInstalled());
    this._handle('versions:latest', async (event, force = false) => versions.latest(Boolean(force)));
    this._handle('versions:manifest', async (event, force = false) => {
      const m = await versions.manifest(Boolean(force));
      return {
        latest: m.latest,
        versions: m.versions.map((v) => ({
          id: v.id,
          type: v.type,
          releaseTime: v.releaseTime,
        })),
      };
    });
    this._handle('versions:install', async (event, options) => {
      if (this.installTask) throw new Error('已经有一个安装任务在进行了，请等它完成');
      if (this._modpackBusy) throw new Error('整合包导入/导出正在进行，请稍后再安装版本');
      if (launcher.isRunning()) throw new Error('游戏正在运行，先关掉游戏再安装或修复版本');
      const { kind = 'vanilla', mcVersion, loaderVersion = '' } = options || {};
      if (!isSafeVersionId(mcVersion)) throw new Error('版本名不合法');
      this.installTask = { kind, mcVersion };
      this.windows.sendToMain('install:started', this.installTask);
      const controller = new AbortController();
      this.installAbort = controller;
      try {
        let id;
        const signal = controller.signal;
        if (kind === 'vanilla') id = await installer.installVanilla(mcVersion, { signal });
        else if (kind === 'fabric') id = await installer.installFabric(mcVersion, { loaderVersion, signal });
        else if (kind === 'forge') id = await installer.installForge(mcVersion, { loaderVersion, signal });
        else throw new Error('未知的安装类型');
        this.installTask.id = id;
        this.windows.sendToMain('install:done', { ...this.installTask, id });
        return { id };
      } catch (e) {
        const cancelled = controller.signal.aborted;
        this.windows.sendToMain('install:error', {
          ...this.installTask,
          id: this.installTask?.id || '',
          error: cancelled ? '已取消' : e.message,
          cancelled,
        });
        throw cancelled ? new Error('已取消') : e;
      } finally {
        this.installTask = null;
        this.installAbort = null;
      }
    });
    this._handle('versions:cancel', async () => {
      if (!this.installTask || !this.installAbort) return { cancelled: false };
      this.installAbort.abort();
      return { cancelled: true };
    });
    this._handle('versions:remove', async (event, id) => {
      if (this.installTask) throw new Error('安装进行中，不能删除版本');
      if (launcher.isRunning() && launcher.status().versionId === id) throw new Error('这个版本正在运行');
      const dir = versions.versionDir(id);
      if (!isInside(versions.versionsDir, dir)) throw new Error('路径不合法');
      // 与界面承诺一致：版本文件进回收站；失败（例如回收站不可用）才退回直接删除。
      let trashed = false;
      if (shell?.trashItem) {
        try {
          await shell.trashItem(dir);
          trashed = true;
        } catch {
          /* 退回 rmrf */
        }
      }
      if (!trashed) await rmrf(dir);
      // 隔离实例目录通常独立于版本目录：保留映射，重装同版本后存档/Mod 仍能接回来；
      // 只有映射已经失效（目录不存在，或本来就在被删的版本目录里）才清掉。
      const instanceDir = (config.get('instanceGameDirs') || {})[id];
      if (instanceDir && (!fs.existsSync(instanceDir) || isInside(dir, instanceDir))) {
        removeInstance(config, id);
      }
      if (config.get('selectedVersionId') === id) {
        config.update((data) => {
          data.selectedVersionId = '';
        });
      }
      return true;
    });
    this._handle('versions:repair', async (event, id) => {
      if (this.installTask) throw new Error('安装进行中');
      if (this._modpackBusy) throw new Error('整合包导入/导出进行中，稍后再修复');
      if (launcher.isRunning()) throw new Error('游戏正在运行，先关掉游戏再修复版本');
      this.installTask = { kind: 'repair', mcVersion: id };
      this.windows.sendToMain('install:started', this.installTask);
      const controller = new AbortController();
      this.installAbort = controller;
      try {
        // 修复时强制按 sha1 复核已存在文件（不只看“文件在不在”）
        await installer.ensureReady(id, { force: true, signal: controller.signal });
        this.windows.sendToMain('install:done', { ...this.installTask, id });
        return true;
      } catch (e) {
        const cancelled = controller.signal.aborted;
        this.windows.sendToMain('install:error', {
          ...this.installTask,
          error: cancelled ? '已取消' : e.message,
          cancelled,
        });
        throw cancelled ? new Error('已取消') : e;
      } finally {
        this.installTask = null;
        this.installAbort = null;
      }
    });
    this._handle('versions:open-folder', async (event, id) => {
      const dir = versions.versionDir(id);
      await ensureDir(dir);
      return shell.openPath(dir);
    });
    this._handle('versions:meta', async (event, id) => versions.installInfo(id));
    this._handle('launch:start', async (event, versionId, options = {}) => {
      if (!isSafeVersionId(versionId)) throw new Error('版本名不合法');
      if (this.installTask) throw new Error('正在安装/修复版本，等完成后再启动游戏');
      if (this._modpackBusy) throw new Error('正在导入/导出整合包，稍后再启动游戏');
      const result = await launcher.launch(versionId, {
        server: options.server || null,
        demo: Boolean(options.demo),
      });
      if (config.get('closeAfterLaunch')) {
        setTimeout(() => {
          const win = this.windows.getMainWindow();
          if (win && !win.isDestroyed()) win.close();
        }, 1500);
      }
      return result;
    });
    this._handle('launch:stop', async () => launcher.stop());
    this._handle('launch:status', async () => launcher.status());
    this._handle('launch:tail', async () => logger.tail(200));
    this._handle('mods:list', async (event, versionId) => mods.list(versionId));
    this._handle('assets:list', async (event, versionId) => ({
      resourcepacks: await assets.list('resourcepacks', versionId),
      shaderpacks: await assets.list('shaderpacks', versionId),
    }));
    this._handle('assets:add', async (event, kind, versionId) => {
      const shader = kind === 'shaderpacks';
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: shader ? '选择光影包（.zip）' : '选择资源包（.zip）',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: shader ? '光影包' : '资源包', extensions: ['zip'] }],
      });
      if (result.canceled) return [];
      return assets.add(shader ? 'shaderpacks' : 'resourcepacks', result.filePaths, versionId);
    });
    this._handle('assets:remove', async (event, kind, file, versionId) =>
      assets.remove(String(kind), String(file), versionId)
    );
    this._handle('assets:open', async (event, kind, versionId) => assets.open(String(kind), versionId));
    this._handle('assets:search', async (event, kind, opts = {}) =>
      assets.searchModrinth(String(kind), {
        query: String(opts.query || ''),
        mcVersion: String(opts.mcVersion || ''),
        limit: opts.limit,
      })
    );
    this._handle('assets:install', async (event, kind, projectId, opts = {}) =>
      assets.installModrinth(String(kind), String(projectId), {
        mcVersion: String(opts.mcVersion || ''),
        versionId: opts.versionId,
      })
    );
    this._handle('mods:add', async (event, versionId) => {
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: '选择 Mod 文件',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Minecraft Mod', extensions: ['jar'] }],
      });
      if (result.canceled) return [];
      return mods.add(result.filePaths, versionId);
    });
    this._handle('mods:add-paths', async (event, files, versionId) => {
      if (!Array.isArray(files)) throw new Error('参数不合法');
      return mods.add(files, versionId);
    });
    this._handle('mods:set-enabled', async (event, file, enabled, versionId) =>
      mods.setEnabled(file, Boolean(enabled), versionId)
    );
    this._handle('mods:remove', async (event, file, versionId) => mods.remove(file, versionId));
    this._handle('mods:open-folder', async (event, versionId) => mods.openFolder(versionId));
    this._handle('mods:search', async (event, opts) => mods.searchModrinth(opts || {}));
    this._handle('mods:install', async (event, projectId, opts = {}) => {
      const mcVersion = String(opts.mcVersion || '');
      const loader = String(opts.loader || 'fabric');
      if (!['fabric', 'forge', 'neoforge', 'quilt', 'vanilla'].includes(loader)) throw new Error('加载器不合法');
      const files = await mods.installModrinth(projectId, {
        mcVersion,
        loader,
        installed: new Set(opts.installed || []),
        versionId: opts.versionId,
      });
      return files;
    });
    this._handle('mods:check-updates', async (event, opts = {}) => {
      const mcVersion = String(opts.mcVersion || '');
      const loader = String(opts.loader || 'fabric');
      if (!['fabric', 'forge', 'neoforge', 'quilt', 'vanilla'].includes(loader)) throw new Error('加载器不合法');
      return mods.checkUpdates({ mcVersion, loader, versionId: opts.versionId });
    });
    this._handle('mods:update', async (event, file, opts = {}) => {
      const mcVersion = String(opts.mcVersion || '');
      const loader = String(opts.loader || 'fabric');
      if (!['fabric', 'forge', 'neoforge', 'quilt', 'vanilla'].includes(loader)) throw new Error('加载器不合法');
      return mods.updateMod(String(file), { mcVersion, loader, versionId: opts.versionId });
    });
    this._handle('saves:list', async (event, versionId) => saves.list(versionId));
    this._handle('saves:import', async (event, type = 'zip', versionId) => {
      const win = this.windows.getMainWindow();
      const result = await dialog.showOpenDialog(win, {
        title: type === 'folder' ? '选择存档文件夹' : '选择存档压缩包',
        properties: [type === 'folder' ? 'openDirectory' : 'openFile'],
        filters: type === 'folder' ? [] : [{ name: 'ZIP 存档', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      return saves.importFrom(result.filePaths[0], versionId);
    });
    this._handle('saves:export', async (event, folder, versionId) => {
      const win = this.windows.getMainWindow();
      const result = await dialog.showSaveDialog(win, {
        title: '导出存档',
        defaultPath: `${folder}.zip`,
        filters: [{ name: 'ZIP 存档', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePath) return null;
      return saves.exportTo(folder, result.filePath, versionId);
    });
    this._handle('saves:remove', async (event, folder, versionId) => saves.remove(folder, versionId));
    this._handle('saves:open', async (event, folder, versionId) => {
      const dir = saves.savePath(folder, versionId);
      return shell.openPath(dir);
    });
    this._handle('modpacks:inspect', async (event, file) => modpacks.inspect(String(file || '')));
    this._handle('modpacks:choose-and-import', async () =>
      runModpackTask(async () => {
        const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
          title: '选择 Modrinth 整合包（.mrpack）',
          properties: ['openFile'],
          filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack', 'zip'] }],
        });
        if (result.canceled || !result.filePaths[0]) return null;
        const file = result.filePaths[0];
        return modpacks.install(file, {
          onProgress: (p) => this.windows.sendToMain('modpacks:progress', p),
        });
      })
    );
    this._handle('modpacks:choose-and-import-full', async () =>
      runModpackTask(async () => {
        const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
          title: '选择完整整合包压缩包（.zip）',
          properties: ['openFile'],
          filters: [{ name: '完整整合包', extensions: ['zip'] }],
        });
        if (result.canceled || !result.filePaths[0]) return null;
        return modpacks.importFullZip(result.filePaths[0], {
          onProgress: (p) => this.windows.sendToMain('modpacks:progress', p),
        });
      })
    );
    this._handle('modpacks:export', async (event, versionId) =>
      runModpackTask(async () => {
        const result = await dialog.showSaveDialog(this.windows.getMainWindow(), {
          title: '导出这个实例（mods / config / 资源包 / 光影）',
          defaultPath: `${String(versionId || 'instance')}-mods.zip`,
          filters: [{ name: 'ZIP', extensions: ['zip'] }],
        });
        if (result.canceled || !result.filePath) return null;
        return modpacks.export(String(versionId || ''), result.filePath);
      })
    );
    this._handle('modpacks:export-full', async (event, versionId) =>
      runModpackTask(async () => {
        const result = await dialog.showSaveDialog(this.windows.getMainWindow(), {
          title: '导出完整整合包压缩包',
          defaultPath: `${String(versionId || 'instance')}-完整整合包.zip`,
          filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
        });
        if (result.canceled || !result.filePath) return null;
        const targetZip = `${result.filePath.replace(/\.zip$/i, '')}.zip`;
        return modpacks.exportFullZip(String(versionId || ''), targetZip, {
          onProgress: (p) => this.windows.sendToMain('modpacks:progress', p),
        });
      })
    );
    this._handle('importers:scan', async () => {
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: '选择另一个启动器的 .minecraft 目录',
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      return importers.scan(result.filePaths[0]);
    });
    this._handle('importers:run', async (event, source, options = {}) => {
      const gameDir = resolveGameDir(config, options.versionId);
      return importers.importFrom(String(source || ''), gameDir, {
        includeSaves: Boolean(options.includeSaves),
      });
    });
    this._handle('lan:start', async () => {
      lan.start();
      return { worlds: lan.list(), addresses: lan.localAddresses(), error: lan.error };
    });
    this._handle('lan:stop', async () => {
      lan.stop();
      return true;
    });
    this._handle('lan:status', async () => ({
      worlds: lan.list(),
      addresses: lan.localAddresses(),
      sessions: lan.listSessions(),
      announcing: lan.announceStatus(),
      info: lan.discoveryInfo(),
      error: lan.error,
    }));
    this._handle('lan:announce', async (event, payload = {}) => {
      const res = lan.startAnnounce(payload || {});
      return { ...res, announcing: lan.announceStatus() };
    });
    this._handle('lan:stop-announce', async () => {
      lan.stopAnnounce();
      return lan.announceStatus();
    });
    this._handle('net:diagnose', async () => netdiag.diagnose());
    this._handle('net:probe', async () => {
      const targets = [
        { name: 'Mojang', url: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json' },
        { name: 'Modrinth', url: 'https://api.modrinth.com/v2/search?limit=1' },
        { name: 'BMCLAPI', url: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json' },
      ];
      const results = await Promise.all(
        targets.map(async (t) => ({ name: t.name, ...(await net.probeLatency(t.url)) }))
      );
      return { at: Date.now(), results };
    });
    this._handle('lan:rescan', async () => {
      const info = lan.rescan ? lan.rescan() : { worlds: lan.list() };
      return {
        worlds: lan.list(),
        sessions: lan.listSessions(),
        addresses: lan.localAddresses(),
        announcing: lan.announceStatus(),
        info,
      };
    });
    this._handle('diag:stats', async () => diagnostics.sample({ dataDir: BASE_DIR }));
    this._handle('diag:appmetrics', async () => app.getAppMetrics());
    this._handle('diag:gamelog', async (event, lines) => latestGameLogData(this.services, lines));
    this._handle('diag:logs', async (event, lines) => diagnostics.tailLog(lines));
    this._handle('diag:probe-server', async (event, host, port, timeoutMs) => {
      const cleanHost = String(host || '').trim();
      const cleanPort = Number(port);
      if (!cleanHost || !cleanPort || cleanPort < 1 || cleanPort > 65535) {
        throw new Error('地址或端口不合法');
      }
      return diagnostics.probeServer(cleanHost, cleanPort, { timeoutMs: Number(timeoutMs) || 3000 });
    });
    this._handle('diag:tun-selftest', async () => diagnostics.tunSelfTestCached());
    this._handle('diag:probe-tcp', async (event, host, port, timeoutMs) => {
      const cleanHost = String(host || '').trim();
      const cleanPort = Number(port);
      if (!cleanHost || !cleanPort || cleanPort < 1 || cleanPort > 65535) {
        throw new Error('地址或端口不合法');
      }
      return diagnostics.tcpProbe(cleanHost, cleanPort, Number(timeoutMs) || 3000);
    });
    this._handle('diag:app', async () => {
      const info = {
        version: require('../../package.json').version,
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        uptimeSec: Math.round(process.uptime()),
        dataDir: DATA_DIR,
        logDir: LOG_DIR,
        runtimeDir: RUNTIME_DIR,
        gameDir: config.get('gameDir'),
        selectedVersionId: config.get('selectedVersionId') || '',
        accounts: (config.get('accounts') || []).map((a) => ({ id: a.id, name: a.name, type: a.type || 'offline' })),
        selectedAccountId: config.get('selectedAccountId') || '',
        memoryMB: config.get('memoryMB') || 0,
        downloadSource: config.get('downloadSource') || 'auto',
        downloadSourceLabel: net.sourceLabel(config.get('downloadSource') || 'auto', config.get('customDownloadSource') || ''),
        customDownloadSource: config.get('customDownloadSource') || '',
        downloadEngine: config.get('downloadEngine') || 'auto',
        uiVariant: config.get('uiVariant') || 'deck',
        lanPort: config.get('lanPort') || null,
        voice: this.services.voice?.status?.() || null,
        lanWorlds: lan.list().length,
        openPanels: this.windows.listPanels(),
      };
      return info;
    });
    this._handle('panel:open', async (event, kind) => {
      const win = this.windows.createPanelWindow(String(kind || ''));
      return { kind, id: win.id, open: this.windows.listPanels() };
    });
    this._handle('panel:list', async () => this.windows.listPanels());
    this._handle('panel:close', async (event, kind) => {
      this.windows.closePanel(String(kind || ''));
      return this.windows.listPanels();
    });
    this._handle('easytier:detect', async () => easytier.detect(true));
    this._handle('easytier:status', async () => ({ ...(await easytier.detect()), ...easytier.status() }));
    this._handle('easytier:start', async (event, options = {}) => {
      const res = await easytier.start(options || {}, { logger });
      config.update((data) => {
        data.easytier = {
          ...(data.easytier || {}),
          networkName: options.networkName || '',
          peers: options.peers || [],
          ipv4: options.ipv4 || '',
        };
      });
      return res;
    });
    this._handle('easytier:stop', async () => easytier.stop());
    this._handle('easytier:peers', async () => easytier.peers());
    // ---- 陶瓦联机（Terracotta，官方 HTTP API 集成） ----
    this._handle('terracotta:status', async () => terracotta.status());
    this._handle('terracotta:start', async () => terracotta.start());
    this._handle('terracotta:host', async (event, options = {}) => terracotta.host(options || {}));
    this._handle('terracotta:join', async (event, options = {}) => terracotta.join(options || {}));
    this._handle('terracotta:reset', async () => terracotta.reset());
    this._handle('terracotta:stop', async () => terracotta.stop());
    this._handle('net:discovery-status', async () => firewall.discoveryStatus());
    this._handle('net:discovery-open', async () => firewall.openDiscovery());
    this._handle('net:discovery-close', async () => firewall.closeDiscovery());
    this._handle('net:vpn-status', async () => netdiag.vpnClients());
    this._handle('net:vpn-open', async (event, tool) => {
      // 组网客户端装完没有桌面快捷方式是常态，这里直接按已知路径把窗口拉起来
      const client = netdiag.vpnClients().find((c) => c.tool === String(tool || ''));
      if (!client) return { ok: false, error: '不认识的组网客户端' };
      if (!client.ui) return { ok: false, error: `没找到 ${client.label} 的窗口程序` };
      const err = await shell.openPath(client.ui);
      return err ? { ok: false, error: err } : { ok: true, path: client.ui };
    });
    this._handle('server:list', async () => servers.list());
    this._handle('server:create', async (event, options = {}) => servers.create(options || {}));
    this._handle('server:start', async (event, id) => {
      const res = await servers.start(String(id));
      this._announcedServer = { id: String(id), port: res.port };
      this._syncAnnounce();
      return res;
    });
    this._handle('server:stop', async (event, id) => {
      const res = await servers.stop(String(id));
      if (this._announcedServer && this._announcedServer.id === String(id)) this._announcedServer = null;
      this._syncAnnounce();
      return res;
    });
    this._handle('server:remove', async (event, id) => servers.remove(String(id)));
    this._handle('server:status', async (event, id) => {
      const status = servers.status(String(id));
      return { id, ...status, addresses: lan.localAddresses(), lines: servers.lines(String(id), 200) };
    });
    this._handle('server:send', async (event, id, command) => servers.send(String(id), command));
    this._handle('server:properties', async (event, id) => servers.readProperties(String(id)));
    this._handle('server:write-properties', async (event, id, patch) =>
      servers.writeProperties(String(id), patch || {})
    );
    this._handle('server:open-folder', async (event, id) => {
      const dir = servers.dir(String(id));
      await ensureDir(dir);
      return shell.openPath(dir);
    });
    this._handle('server:check-port', async (event, port) => {
      const value = Number(port);
      if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('端口必须是 1–65535 的整数');
      return { port: value, ...(await checkPortFree(value)) };
    });
    this._handle('server:firewall-status', async (event, port) => {
      const value = Number(port);
      if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('端口必须是 1–65535 的整数');
      const rule = await firewall.queryRule(value);
      return {
        port: value,
        allowed: rule.exists,
        ports: rule.ports,
        elevated: await firewall.isElevated(),
        supported: platform.firewallSupport().supported,
        backend: rule.backend || '',
      };
    });
    this._handle('server:firewall-open', async (event, port) => firewall.openPort(port));
    this._handle('server:firewall-close', async (event, port) => firewall.closePort(port));
    this._handle('voice:open', async (event, params = {}) => {
      this.windows.createVoiceWindow(params || {});
      return true;
    });
    this._handle('voice:start', async (event, opts = {}) => {
      const status = await voice.start({
        port: opts.port || config.get('voice').port,
        room: opts.room,
        password: opts.password || '',
      });
      config.update((data) => {
        data.voice.port = status.port;
        data.voice.lastRoom = status.room;
      });
      this._syncAnnounce();
      return status;
    });
    this._handle('voice:stop', async () => {
      await voice.stop();
      this._syncAnnounce();
      return true;
    });
    this._handle('voice:status', async () => voice.status());
    this._handle('voice:set-always-on-top', async (event, value) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win && !win.isDestroyed()) win.setAlwaysOnTop(Boolean(value));
      return Boolean(value);
    });
    this._handle('voice:close-window', async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win && !win.isDestroyed()) win.close();
      return true;
    });
    this._handle('system:clipboard-write', async (event, text) => { clipboard.writeText(String(text || '')); return true; });
    this._handle('system:java', async () => java.detectAll());
    this._handle('system:choose-java', async () => {
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: '选择 java.exe',
        properties: ['openFile'],
        filters: [{ name: 'Java', extensions: ['exe'] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const info = await inspectJava(result.filePaths[0]);
      if (!info) throw new Error('这个文件不是可用的 Java');
      config.update((data) => {
        data.javaPath = info.path;
      });
      java.invalidate();
      return info;
    });
    this._handle('system:choose-game-dir', async () => {
      const result = await dialog.showOpenDialog(this.windows.getMainWindow(), {
        title: '选择 Minecraft 游戏目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const dir = path.resolve(result.filePaths[0]);
      await ensureDir(dir);
      await fsp.access(dir, fs.constants.W_OK);
      config.update((data) => {
        data.gameDir = dir;
      });
      return dir;
    });
    this._handle('system:reset-java', async () => {
      config.update((data) => {
        data.javaPath = '';
      });
      java.invalidate();
      return true;
    });
    this._handle('system:open-log-file', async () => {
      const file = path.join(LOG_DIR, 'launcher.log');
      await ensureDir(LOG_DIR);
      return shell.openPath(file);
    });
    this._handle('system:open-game-log-file', async () => {
      const info = findLatestGameLog(this.services);
      if (!info) throw new Error('还没有游戏日志，请先启动一次游戏');
      return shell.openPath(info.file);
    });
    this._handle('window:minimize', async (event) => {
      BrowserWindow.fromWebContents(event.sender)?.minimize();
      return true;
    });
    this._handle('window:toggle-maximize', async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) return false;
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return win.isMaximized();
    });
    this._handle('window:close', async (event) => {
      BrowserWindow.fromWebContents(event.sender)?.close();
      return true;
    });
    this._handle('window:is-maximized', async (event) => {
      return Boolean(BrowserWindow.fromWebContents(event.sender)?.isMaximized());
    });
  }
}
module.exports = { IpcController, wrapError };                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              
