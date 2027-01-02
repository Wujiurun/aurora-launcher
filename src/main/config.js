'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const {
  CONFIG_FILE,
  DEFAULT_GAME_DIR,
  BASE_DIR,
  OLD_INSTALL_ROOTS,
  MIGRATION_SOURCES,
  DATA_MIGRATION,
} = require('./paths');
const { readJsonSync, writeJsonAtomicSync } = require('./util/fs');
const { isSafeVersionId } = require('./util/version-id');
const platform = require('./platform');
const {
  normalizeSourceId,
  normalizeMirrorBase,
  isKnownSource,
  sanitizeSourceRanking,
} = require('./util/net');

function offlineUuid(name) {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  const hex = md5.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 跨平台迁移：Windows 时代的配置里全是 `D:\我的世界`、`E:\jdk\...` 这种路径。
 * 原样搬到 Linux 上会被当成相对路径解析，长出 `/TASK/12/D:\我的世界` 这种鬼东西，
 * 所以载入时统一体检一遍：不像本机路径的，回落到默认值（并让用户重新选）。
 */
const WINDOWS_PATH_RE = /^[a-zA-Z]:[\\/]/;

function looksForeign(value) {
  const text = String(value || '');
  if (!text) return false;
  if (platform.isWin) return false;
  if (text.includes('\\')) return true; // 带反斜杠的一律当 Windows 路径
  if (WINDOWS_PATH_RE.test(text)) return true;
  if (/\/[a-zA-Z]:[\\/]/.test(text)) return true; // 之前已经被错解析过的
  return false;
}

function migratePaths(data) {
  // 旧版的数据根在安装目录（exe 旁边）；升级后数据被迁移到安装目录外，
  // 配置里的 gameDir / instanceGameDirs 也要跟着改，否则会指向已经被搬空/清空的旧路径。
  if (typeof data.gameDir === 'string') data.gameDir = remapOldInstallPath(data.gameDir);
  if (data.instanceGameDirs && typeof data.instanceGameDirs === 'object' && !Array.isArray(data.instanceGameDirs)) {
    for (const [key, value] of Object.entries(data.instanceGameDirs)) {
      if (typeof value === 'string') data.instanceGameDirs[key] = remapOldInstallPath(value);
    }
  }
  if (platform.isWin) return;
  if (looksForeign(data.gameDir)) data.gameDir = DEFAULT_GAME_DIR;
  if (looksForeign(data.javaPath)) data.javaPath = '';
  if (looksForeign(data.aria2Path)) data.aria2Path = '';
  if (data.instanceGameDirs && typeof data.instanceGameDirs === 'object') {
    for (const [key, value] of Object.entries(data.instanceGameDirs)) {
      if (looksForeign(value)) delete data.instanceGameDirs[key];
    }
  }
}

function remapOldInstallPath(value) {
  const roots = [
    ...(Array.isArray(OLD_INSTALL_ROOTS) ? OLD_INSTALL_ROOTS : []),
    ...(Array.isArray(MIGRATION_SOURCES) ? MIGRATION_SOURCES : []),
    ...(DATA_MIGRATION?.from ? [DATA_MIGRATION.from] : []),
  ]
    .map((dir) => path.resolve(dir))
    .filter((dir, index, arr) => arr.indexOf(dir) === index)
    // 安装目录内子目录（例如自定义 bootstrap）必须比父目录先匹配，否则会改写出错误路径。
    .sort((a, b) => b.length - a.length);
  if (!value || !path.isAbsolute(value) || !roots.length) {
    return value;
  }
  const resolved = path.resolve(value);
  for (const oldRoot of roots) {
    const oldBase = path.resolve(oldRoot);
    if (oldBase === path.resolve(BASE_DIR)) continue;
    const rel = path.relative(oldBase, resolved);
    if (rel === '') {
      const rootPath = path.resolve(BASE_DIR);
      try {
        if (fs.existsSync(rootPath) || !fs.existsSync(resolved)) return rootPath;
      } catch {
        return rootPath;
      }
      continue;
    }
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const next = path.resolve(BASE_DIR, rel);
    // 新位置存在（已迁移/已恢复）或旧位置已经不存在，都指向新位置；旧位置还在则先不动。
    try {
      if (fs.existsSync(next) || !fs.existsSync(resolved)) return next;
    } catch {
      return next;
    }
  }
  return value;
}

function defaultConfig() {
  const name = 'Steve';
  return {
    version: 1,
    gameDir: DEFAULT_GAME_DIR,
    javaPath: '',
    memoryMB: 4096,
    jvmArgs: '',
    downloadSource: 'auto',
    // 自定义镜像根地址（BMCLAPI 布局或高校 BMCLAPI 文件镜像均可），输入后自动保存
    customDownloadSource: '',
    // 最近一次镜像测速结果；自动模式按它选最快的源
    sourceRanking: null,
    downloadConcurrency: 16,
    // 下载引擎：auto = 检测到 aria2 就用（失败自动回退内置）；builtin = 只用内置；aria2 = 强制优先 aria2
    downloadEngine: 'auto',
    aria2Path: '',
    // 自动更新：更新源是 JSON 清单地址，见 src/main/launcher/updater.js
    updateUrl: '',
    autoCheckUpdate: true,
    closeAfterLaunch: false,
    showGameLog: false,
    gameWidth: 1280,
    gameHeight: 720,
    // 游戏语言：全新实例的 options.txt 会被写成这个值（用户自己改过就尊重游戏里的选择）
    gameLanguage: 'zh_cn',
    accounts: [
      {
        id: crypto.randomUUID(),
        type: 'offline',
        name,
        uuid: offlineUuid(name),
        createdAt: Date.now(),
      },
    ],
    selectedAccountId: '',
    selectedVersionId: '',
    voice: {
      name,
      port: 25919,
      lastRoom: '',
    },
    window: {
      width: 1280,
      height: 820,
      x: null,
      y: null,
      maximized: false,
    },
    recentVersions: [],
    lastLaunch: null,
    // 界面：deck = 新「数据流 Deck」，classic = 老的 index.html
    uiVariant: 'deck',
    // 独立面板窗口上次的位置（系统状态 / 软件日志 / 软件状态）
    panelWindows: {},
    // EasyTier 组网：只记房间名与节点，不记密码
    easytier: { networkName: '', peers: [], ipv4: '' },
    // 版本隔离：{ [versionId]: 独立游戏目录 }，没有条目就用全局 gameDir
    instanceGameDirs: {},
  };
}

class ConfigStore extends EventEmitter {
  constructor(file = CONFIG_FILE) {
    super();
    this.file = file;
    this.data = this._load();
  }

  _load() {
    const base = defaultConfig();
    const existed = fs.existsSync(this.file);
    let recovered = false;
    let loaded = null;
    if (existed) {
      try {
        const text = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
        loaded = JSON.parse(text);
      } catch {
        // 配置损坏：先把坏文件留一份，再尝试上一份可用的 .bak；没有就回退默认值
        recovered = true;
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch {
          /* 留不了备份也不影响启动 */
        }
        try {
          const bak = JSON.parse(fs.readFileSync(`${this.file}.bak`, 'utf8').replace(/^\uFEFF/, ''));
          if (bak && typeof bak === 'object') loaded = bak;
        } catch {
          /* 没有可用的 .bak */
        }
      }
    }
    if (!loaded || typeof loaded !== 'object') {
      loaded = base;
    }
    const merged = {
      ...base,
      ...loaded,
      voice: { ...base.voice, ...(loaded.voice || {}) },
      window: { ...base.window, ...(loaded.window || {}) },
      accounts: Array.isArray(loaded.accounts) && loaded.accounts.length ? loaded.accounts : base.accounts,
    };
    const beforePaths = JSON.stringify({ gameDir: merged.gameDir, instanceGameDirs: merged.instanceGameDirs || {} });
    this._normalize(merged);
    migratePaths(merged);
    const afterPaths = JSON.stringify({ gameDir: merged.gameDir, instanceGameDirs: merged.instanceGameDirs || {} });
    if (!existed || recovered || beforePaths !== afterPaths) {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        writeJsonAtomicSync(this.file, merged);
      } catch {
        /* 只读环境也不影响启动 */
      }
    }
    return merged;
  }

  _normalize(data) {
    // 先修跨平台路径，再做下面那些「非绝对路径就 resolve」的判断
    migratePaths(data);
    if (!data.selectedAccountId || !data.accounts.some((a) => a.id === data.selectedAccountId)) {
      data.selectedAccountId = data.accounts[0]?.id || '';
    }
    for (const account of data.accounts) {
      if (!account.id) account.id = crypto.randomUUID();
      if (account.type !== 'offline') account.type = 'offline';
      account.name = normalizePlayerName(account.name);
      if (!account.uuid) account.uuid = offlineUuid(account.name);
    }
    if (!Number.isFinite(data.memoryMB)) data.memoryMB = 4096;
    data.memoryMB = Math.max(512, Math.min(65536, Math.round(data.memoryMB)));
    if (!isKnownSource(data.downloadSource)) data.downloadSource = 'auto';
    data.downloadSource = normalizeSourceId(data.downloadSource);
    data.customDownloadSource = normalizeMirrorBase(data.customDownloadSource);
    if (data.downloadSource === 'custom' && !data.customDownloadSource) data.downloadSource = 'auto';
    data.sourceRanking = sanitizeSourceRanking(data.sourceRanking);
    if (!['auto', 'builtin', 'aria2'].includes(data.downloadEngine)) data.downloadEngine = 'auto';
    data.aria2Path = String(data.aria2Path || '').slice(0, 1000);
    data.downloadConcurrency = Math.max(1, Math.min(32, Number(data.downloadConcurrency) || 16));
    if (typeof data.gameDir !== 'string' || !data.gameDir.trim()) data.gameDir = DEFAULT_GAME_DIR;
    if (!path.isAbsolute(data.gameDir)) data.gameDir = path.resolve(BASE_DIR, data.gameDir);
    data.jvmArgs = String(data.jvmArgs || '').slice(0, 4000);
    data.javaPath = String(data.javaPath || '');
    data.gameWidth = Math.max(640, Math.min(7680, Number(data.gameWidth) || 1280));
    data.gameHeight = Math.max(480, Math.min(4320, Number(data.gameHeight) || 720));
    data.recentVersions = Array.isArray(data.recentVersions) ? data.recentVersions.slice(0, 12) : [];
    // 版本隔离目录：只保留「版本名合法 + 绝对路径」的条目
    const dirs = {};
    if (data.instanceGameDirs && typeof data.instanceGameDirs === 'object' && !Array.isArray(data.instanceGameDirs)) {
      for (const [id, dir] of Object.entries(data.instanceGameDirs)) {
        if (!isSafeVersionId(id)) continue;
        if (typeof dir !== 'string' || !dir.trim() || !path.isAbsolute(dir)) continue;
        dirs[id] = path.resolve(dir);
      }
    }
    data.instanceGameDirs = dirs;
  }

  get(key) {
    return key ? this.data[key] : this.data;
  }

  set(patch) {
    Object.assign(this.data, patch);
    this._normalize(this.data);
    this.save();
    this.emit('change', this.data);
    return this.data;
  }

  update(fn) {
    fn(this.data);
    this._normalize(this.data);
    this.save();
    this.emit('change', this.data);
    return this.data;
  }

  save() {
    try {
      writeJsonAtomicSync(this.file, this.data);
      try {
        fs.copyFileSync(this.file, `${this.file}.bak`);
      } catch {
        /* 备份失败不影响保存 */
      }
    } catch (e) {
      throw new Error(`保存设置失败：${e.message}`);
    }
  }

  getAccount() {
    return this.data.accounts.find((a) => a.id === this.data.selectedAccountId) || this.data.accounts[0];
  }

  addOfflineAccount(name) {
    const clean = normalizePlayerName(name);
    if (this.data.accounts.some((a) => a.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error(`已经有一个叫「${clean}」的离线账号了`);
    }
    const account = {
      id: crypto.randomUUID(),
      type: 'offline',
      name: clean,
      uuid: offlineUuid(clean),
      createdAt: Date.now(),
    };
    this.data.accounts.push(account);
    this.data.selectedAccountId = account.id;
    this.save();
    this.emit('change', this.data);
    return account;
  }

  removeAccount(id) {
    if (this.data.accounts.length <= 1) throw new Error('至少要保留一个账号');
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    if (this.data.selectedAccountId === id) this.data.selectedAccountId = this.data.accounts[0].id;
    this.save();
    this.emit('change', this.data);
    return this.data;
  }

  selectAccount(id) {
    if (!this.data.accounts.some((a) => a.id === id)) throw new Error('账号不存在');
    this.data.selectedAccountId = id;
    this.save();
    this.emit('change', this.data);
    return this.data;
  }

  markLaunched(versionId) {
    this.data.lastLaunch = { versionId, at: Date.now() };
    this.data.recentVersions = [versionId, ...this.data.recentVersions.filter((v) => v !== versionId)].slice(0, 12);
    this.save();
    this.emit('change', this.data);
  }
}

function normalizePlayerName(name) {
  let n = String(name || '').trim().replace(/\s+/g, '_');
  if (!n) n = 'Steve';
  n = n.slice(0, 16);
  // 只保留 Minecraft 允许的字符，避免写进参数后各种诡异问题
  n = n.replace(/[^A-Za-z0-9_\u4e00-\u9fa5]/g, '_');
  return n || 'Steve';
}

module.exports = { ConfigStore, defaultConfig, offlineUuid, normalizePlayerName };
