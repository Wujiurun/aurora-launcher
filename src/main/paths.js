'use strict';

/**
 * 路径解析。
 *
 * 目标：程序和数据尽量待在用户选的盘（D/E/F…），C 盘只留一门小配置。
 *
 * 目录约定：
 *   <数据根>/.minecraft     游戏版本、Mod、存档（大头）
 *   <数据根>/data           缓存、日志、自动下载的 Java
 *   <数据根>/servers        本机开服实例
 *   <C 盘配置目录>/config.json    账号、内存、设置
 *   <C 盘配置目录>/bootstrap.json 记录用户选的数据根（很小）
 *
 * 顺序（越靠前优先级越高）：
 *   1. 环境变量 AURORA_DATA_DIR（测试/调试用）
 *   2. bootstrap.json 里用户选过的目录
 *   3. 老版本默认目录（升级用户，避免旧数据“消失”）
 *   4. 打包版：exe 所在目录可写 → 数据放 exe 旁边（程序装在 D 盘就全在 D 盘）
 *   5. 打包版：系统默认目录（LocalAppData）——程序装在 C 盘且不可写时的兜底
 *   6. 开发模式：工程根目录
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_DIR_NAME = 'AuroraLauncher';

// 平台差异（配置目录、数据目录、可执行名）统一收在 platform.js
const platform = require('./platform');

function devRoot() {
  return path.resolve(__dirname, '..', '..');
}

function detectPackaged() {
  if (!process.versions || !process.versions.electron) return false;
  try {
    return Boolean(require('electron').app && require('electron').app.isPackaged);
  } catch {
    return false;
  }
}

function exeDir() {
  if (process.versions && process.versions.electron) {
    try {
      return path.dirname(require('electron').app.getPath('exe'));
    } catch {
      /* 非 Electron 环境 */
    }
  }
  return process.execPath ? path.dirname(process.execPath) : devRoot();
}

/** 目录是否可写：真写一个临时文件再删，比 access 判断可靠 */
function isWritableDir(dir) {
  if (!dir) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.aurora-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function readBootstrap(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data.dataRoot === 'string' && path.isAbsolute(data.dataRoot)) return data;
  } catch {
    /* 没配过或配置坏了都按未配置处理 */
  }
  return {};
}

function writeBootstrap(file, dataRoot) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = { version: 1, dataRoot: path.resolve(dataRoot), updatedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

/**
 * 纯函数：按优先级选数据根。不碰文件系统，方便单测。
 * @returns {string}
 */
function chooseDataRoot({
  envDataDir = '',
  bootstrapRoot = '',
  legacyDataDir = '',
  isPackaged = false,
  packagedExeDir = '',
  packagedExeWritable = false,
  systemDefaultDir = '',
  projectRoot = '',
} = {}) {
  if (envDataDir) return path.resolve(envDataDir);
  if (bootstrapRoot) return path.resolve(bootstrapRoot);
  if (isPackaged && legacyDataDir) return path.resolve(legacyDataDir);
  if (isPackaged) {
    if (packagedExeDir && packagedExeWritable) return path.resolve(packagedExeDir);
    if (systemDefaultDir) return path.resolve(systemDefaultDir);
    return path.join(platform.dataHome(), 'data');
  }
  return path.resolve(projectRoot || devRoot());
}

const PACKAGED = detectPackaged();
const EXE_DIR = PACKAGED ? exeDir() : '';

// 配置目录：打包版固定在 C 盘（很小，只有 config.json 和 bootstrap.json）；
// 开发模式沿用工程里的 data/，不干扰现有开发数据。
const LOCAL_DIR = process.env.AURORA_LOCAL_DIR
  ? path.resolve(process.env.AURORA_LOCAL_DIR)
  : PACKAGED
    ? platform.configHome()
    : path.join(devRoot(), 'data');

const BOOTSTRAP_FILE = path.join(LOCAL_DIR, 'bootstrap.json');
const CONFIG_FILE = path.join(LOCAL_DIR, 'config.json');
// 老版本把 config.json 放在 <数据根>/data/ 里，升级时复制过来
const LEGACY_DATA_DIR = PACKAGED && platform.isWin ? path.join(platform.dataHome(), 'data') : '';

const BOOTSTRAP = readBootstrap(BOOTSTRAP_FILE);

const BASE_DIR = chooseDataRoot({
  envDataDir: process.env.AURORA_DATA_DIR || '',
  bootstrapRoot: BOOTSTRAP.dataRoot || '',
  legacyDataDir: LEGACY_DATA_DIR && fs.existsSync(LEGACY_DATA_DIR) ? LEGACY_DATA_DIR : '',
  isPackaged: PACKAGED,
  packagedExeDir: EXE_DIR,
  packagedExeWritable: EXE_DIR ? isWritableDir(EXE_DIR) : false,
  systemDefaultDir: PACKAGED ? path.join(platform.dataHome(), 'data') : '',
  projectRoot: devRoot(),
});

const DATA_DIR = path.join(BASE_DIR, 'data');
const DEFAULT_GAME_DIR = path.join(BASE_DIR, '.minecraft');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const RUNTIME_DIR = path.join(DATA_DIR, 'runtime');
const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
const PRELOAD_FILE = path.resolve(__dirname, '..', 'preload', 'index.js');
// LICENSES 在工程根目录，打包后位于 app.asar 根部
const LICENSES_DIR = path.resolve(__dirname, '..', '..', 'LICENSES');

function ensureBaseDirs() {
  for (const dir of [BASE_DIR, LOCAL_DIR, DATA_DIR, CACHE_DIR, LOG_DIR, RUNTIME_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * 老版本配置迁移：`<数据根>/data/config.json` → 配置目录。
 * 只在配置目录里还没有 config.json 时复制，绝不覆盖新配置。
 */
function migrateLegacyConfig() {
  if (!LEGACY_DATA_DIR) return false;
  const legacy = path.join(LEGACY_DATA_DIR, 'config.json');
  if (!fs.existsSync(legacy) || fs.existsSync(CONFIG_FILE)) return false;
  try {
    fs.mkdirSync(LOCAL_DIR, { recursive: true });
    fs.copyFileSync(legacy, CONFIG_FILE);
    return true;
  } catch {
    return false;
  }
}

/** 给 UI / 诊断用的路径快照 */
function getPaths() {
  return {
    packaged: PACKAGED,
    exeDir: EXE_DIR,
    dataRoot: BASE_DIR,
    localDir: LOCAL_DIR,
    dataDir: DATA_DIR,
    cacheDir: CACHE_DIR,
    logDir: LOG_DIR,
    runtimeDir: RUNTIME_DIR,
    configFile: CONFIG_FILE,
    bootstrapFile: BOOTSTRAP_FILE,
    defaultGameDir: DEFAULT_GAME_DIR,
  };
}

module.exports = {
  APP_DIR_NAME,
  PACKAGED,
  BASE_DIR,
  LOCAL_DIR,
  DATA_DIR,
  DEFAULT_GAME_DIR,
  CACHE_DIR,
  LOG_DIR,
  RUNTIME_DIR,
  CONFIG_FILE,
  BOOTSTRAP_FILE,
  LEGACY_DATA_DIR,
  RENDERER_DIR,
  PRELOAD_FILE,
  LICENSES_DIR,
  ensureBaseDirs,
  migrateLegacyConfig,
  chooseDataRoot,
  isWritableDir,
  readBootstrap,
  writeBootstrap,
  getPaths,
};
