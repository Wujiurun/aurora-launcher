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
 *   1. 环境变量 AUROSTRAND_DATA_DIR（测试/调试用；旧名 AURORA_DATA_DIR 仍兼容）
 *   2. bootstrap.json 里用户选过的目录
 *   3. 老版本默认目录（升级用户，避免旧数据“消失”）
 *   4. 打包版：exe 所在目录可写 → 数据放 exe 旁边（程序装在 D 盘就全在 D 盘）
 *   5. 打包版：系统默认目录（LocalAppData）——程序装在 C 盘且不可写时的兜底
 *   6. 开发模式：工程根目录
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_DIR_NAME = 'Aurostrand';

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

// 旧版本曾把数据放在 exe 旁边；NSIS 升级会清空安装目录，导致版本/实例/日志一起消失。
// 这些目录一旦在安装目录里发现，就迁移到安装目录之外的专用数据根。
const USER_DATA_DIRS = ['data', '.minecraft', 'instances', 'servers', 'backups'];

function samePath(a, b) {
  if (!a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isInsideOrEqual(child, parent) {
  if (!child || !parent) return false;
  const c = path.resolve(child);
  const p = path.resolve(parent);
  if (samePath(c, p)) return true;
  const rel = path.relative(p, c);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function portableDir() {
  const raw = process.env.PORTABLE_EXECUTABLE_DIR;
  if (raw && path.isAbsolute(raw)) return path.resolve(raw);
  // Linux AppImage：app.getPath('exe') 指向 /tmp/.mount_* 里的临时可执行文件，
  // 不能拿它当数据根父目录（重启/清临时目录就没了）。用 AppImage 文件所在目录。
  const appImage = process.env.APPIMAGE;
  if (appImage && path.isAbsolute(appImage)) return path.dirname(path.resolve(appImage));
  return '';
}

/**
 * 安装目录之外的安全数据根：
 *  - 安装版：安装目录的同级 `AurostrandData`（如 E:\mine\aurostrand → E:\mine\AurostrandData）
 *  - 便携版：便携 exe 所在目录下的 `AurostrandData`（换掉便携 exe 也不会动数据）
 * 这样升级/重装覆盖程序目录时，不会碰到版本、实例、存档和日志。
 */
function safeDataDirFor({ packagedExeDir = '', portableExeDir = '' } = {}) {
  if (portableExeDir) return path.join(portableExeDir, 'AurostrandData');
  if (packagedExeDir) {
    const parent = path.dirname(packagedExeDir);
    const candidate = path.join(parent, 'AurostrandData');
    return samePath(candidate, packagedExeDir) ? path.join(parent, 'AurostrandUserData') : candidate;
  }
  return '';
}

function hasUserData(dir) {
  if (!dir) return false;
  for (const name of USER_DATA_DIRS) {
    const full = path.join(dir, name);
    try {
      if (fs.statSync(full).isDirectory() && fs.readdirSync(full).length > 0) return true;
    } catch {
      /* 没有就算了 */
    }
  }
  return false;
}

/**
 * 把旧安装目录里的用户数据迁移到安全数据根。
 * 优先同盘 rename（E:\mine\aurostrand → E:\mine\AurostrandData，秒完成且不占双份空间）；
 * rename 失败（跨盘/权限）才复制，并且保留原目录作为兜底。
 */
function migrateUserData(fromRoot, toRoot) {
  const result = { moved: [], copied: [], failed: [] };
  if (!fromRoot || !toRoot || samePath(fromRoot, toRoot)) return result;
  for (const name of USER_DATA_DIRS) {
    const src = path.join(fromRoot, name);
    let stat;
    try {
      stat = fs.statSync(src);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const dest = path.join(toRoot, name);
    if (fs.existsSync(dest)) continue;
    try {
      fs.mkdirSync(toRoot, { recursive: true });
      fs.renameSync(src, dest);
      result.moved.push(name);
    } catch {
      try {
        fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: false });
        result.copied.push(name);
      } catch {
        result.failed.push(name);
      }
    }
  }
  return result;
}

/** 目录是否可写：真写一个临时文件再删，比 access 判断可靠 */
function isWritableDir(dir) {
  if (!dir) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.aurostrand-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function readBootstrapFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data.dataRoot === 'string' && path.isAbsolute(data.dataRoot)) return data;
  } catch {
    /* 没配过或配置坏了都按未配置处理 */
  }
  return {};
}

function readBootstrap(file) {
  const primary = readBootstrapFile(file);
  if (primary.dataRoot) return primary;
  // 半个 JSON（断电/被杀进程）时还能从上次的 .bak 找回数据根，避免“数据还在但找不到”。
  const backup = readBootstrapFile(`${file}.bak`);
  if (backup.dataRoot) return backup;
  return {};
}

function normalizeBootstrapPaths(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of ['game', 'instances', 'data', 'servers']) {
    const value = raw[key];
    if (typeof value === 'string' && path.isAbsolute(value)) out[key] = path.resolve(value);
  }
  return out;
}

function writeBootstrap(file, dataRoot) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = { version: 1, dataRoot: path.resolve(dataRoot), updatedAt: new Date().toISOString() };
  const text = JSON.stringify(payload, null, 2);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    // 先把当前有效文件留一份 .bak，再临时文件 + rename 原子替换。
    try {
      const old = fs.readFileSync(file, 'utf8');
      if (JSON.parse(old)?.dataRoot) fs.writeFileSync(`${file}.bak`, old, 'utf8');
    } catch {
      /* 原文件不存在/已坏：不阻断写入 */
    }
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // rename 被占用等情况：退化为直接写，最后清掉临时文件。
    try {
      fs.writeFileSync(file, text, 'utf8');
    } finally {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
    }
  }
  return payload;
}

/** 递归把 JSON 里指向旧目录的绝对路径改成新目录（配置里的 gameDir / instanceGameDirs / javaPath 等）。 */
function remapJsonValue(value, from, to) {
  if (typeof value === 'string') {
    if (!path.isAbsolute(value)) return value;
    if (!samePath(value, from) && !isInsideOrEqual(value, from)) return value;
    const rel = path.relative(from, path.resolve(value));
    return rel ? path.join(to, rel) : to;
  }
  if (Array.isArray(value)) return value.map((v) => remapJsonValue(v, from, to));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = remapJsonValue(value[key], from, to);
    return out;
  }
  return value;
}

/** 改一个 JSON 文件里的旧目录路径；写失败就保持原文件，不能因为改名把配置弄坏。 */
function remapJsonFile(file, from, to) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const text = JSON.stringify(remapJsonValue(raw, from, to), null, 2);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* 文件不存在或坏了：不阻断启动 */
  }
}

/**
 * 品牌改名（极光启动器 → Aurostrand）的一次性迁移。
 *
 * 1) 配置目录：<旧配置目录> → <新配置目录>（config.json / bootstrap.json / firewall-state.json 一起）
 * 2) 数据根：旧默认数据根 → 新默认数据根；旧安全数据根 AuroraLauncherData → AurostrandData
 * 3) 改完后把 config.json / bootstrap.json 里指向旧目录的绝对路径一起改掉
 *
 * 任何一步搬不动就保持旧路径（bootstrap 里仍是旧路径），数据不会丢。
 * 只在打包版且用户没显式指定配置目录时做。
 */
function migrateLegacyBranding() {
  if (!PACKAGED || ENV_LOCAL_DIR) return { from: '', to: '' };
  const oldConfig = platform.legacyConfigHome();
  const newConfig = LOCAL_DIR;
  if (!fs.existsSync(newConfig) && fs.existsSync(oldConfig)) {
    try {
      fs.mkdirSync(path.dirname(newConfig), { recursive: true });
      fs.renameSync(oldConfig, newConfig);
    } catch {
      try {
        fs.mkdirSync(newConfig, { recursive: true });
        for (const name of ['config.json', 'bootstrap.json', 'firewall-state.json']) {
          const src = path.join(oldConfig, name);
          if (fs.existsSync(src) && !fs.existsSync(path.join(newConfig, name))) {
            fs.copyFileSync(src, path.join(newConfig, name));
          }
        }
      } catch {
        /* 旧配置目录还在，下面不搬数据，用户不会丢配置 */
        return { from: '', to: '' };
      }
    }
  } else if (fs.existsSync(oldConfig)) {
    // 新目录已经在（例如安装器先写了），把缺的旧配置补过去
    for (const name of ['config.json', 'bootstrap.json']) {
      const src = path.join(oldConfig, name);
      const dst = path.join(newConfig, name);
      try {
        if (fs.existsSync(src) && !fs.existsSync(dst)) fs.copyFileSync(src, dst);
      } catch {
        /* ignore */
      }
    }
  }

  const oldHome = path.resolve(platform.legacyDataHome());
  const newHome = path.resolve(platform.dataHome());
  const boot = readBootstrap(BOOTSTRAP_FILE);
  const bootRoot = boot.dataRoot ? path.resolve(boot.dataRoot) : '';
  const candidates = [];
  if (!bootRoot || samePath(bootRoot, oldHome)) candidates.push([oldHome, newHome, true]);
  if (bootRoot && !samePath(bootRoot, oldHome)) {
    const base = path.basename(bootRoot);
    if (base === 'AuroraLauncherData') {
      candidates.push([bootRoot, path.join(path.dirname(bootRoot), 'AurostrandData'), false]);
    }
    if (base === 'AuroraLauncherUserData') {
      candidates.push([bootRoot, path.join(path.dirname(bootRoot), 'AurostrandUserData'), false]);
    }
  }
  for (const [from, to, legacyBase] of candidates) {
    if (samePath(from, to) || fs.existsSync(to) || !fs.existsSync(from)) continue;
    const hadLegacyBase = legacyBase && fs.existsSync(path.join(from, 'data'));
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
    } catch {
      continue; // 搬不动就继续用旧目录（bootstrap 里还是旧路径）
    }
    remapJsonFile(BOOTSTRAP_FILE, from, to);
    remapJsonFile(CONFIG_FILE, from, to);
    if (!bootRoot) {
      try {
        // 老版本在没有 bootstrap 时，默认数据根其实是 <dataHome>/data；保持原有布局
        writeBootstrap(BOOTSTRAP_FILE, hadLegacyBase ? path.join(to, 'data') : to);
      } catch {
        /* ignore */
      }
    }
    return { from, to };
  }
  return { from: '', to: '' };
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
  safeDataDir = '',
  safeDataWritable = false,
  systemDefaultDir = '',
  projectRoot = '',
} = {}) {
  if (envDataDir) return path.resolve(envDataDir);
  if (bootstrapRoot) return path.resolve(bootstrapRoot);
  if (isPackaged && legacyDataDir) return path.resolve(legacyDataDir);
  if (isPackaged) {
    // 注意：不再默认把数据放在 exe 旁边（安装目录）。否则 NSIS 升级会清空整个安装目录。
    if (safeDataDir && safeDataWritable) return path.resolve(safeDataDir);
    if (systemDefaultDir) return path.resolve(systemDefaultDir);
    return path.resolve(platform.dataHome());
  }
  return path.resolve(projectRoot || devRoot());
}

const PACKAGED = detectPackaged();
const EXE_DIR = PACKAGED ? exeDir() : '';
const PORTABLE_DIR = PACKAGED ? portableDir() : '';
const SAFE_DATA_DIR = PACKAGED
  ? safeDataDirFor({ packagedExeDir: EXE_DIR, portableExeDir: PORTABLE_DIR })
  : '';
const SAFE_DATA_WRITABLE = SAFE_DATA_DIR ? isWritableDir(SAFE_DATA_DIR) : false;

// 配置目录：打包版固定在 C 盘（很小，只有 config.json 和 bootstrap.json）；
// 开发模式沿用工程里的 data/，不干扰现有开发数据。
const ENV_LOCAL_DIR = process.env.AUROSTRAND_LOCAL_DIR || process.env.AURORA_LOCAL_DIR || '';
const ENV_DATA_DIR = process.env.AUROSTRAND_DATA_DIR || process.env.AURORA_DATA_DIR || '';
const LOCAL_DIR = ENV_LOCAL_DIR
  ? path.resolve(ENV_LOCAL_DIR)
  : PACKAGED
    ? platform.configHome()
    : path.join(devRoot(), 'data');

const BOOTSTRAP_FILE = path.join(LOCAL_DIR, 'bootstrap.json');
const CONFIG_FILE = path.join(LOCAL_DIR, 'config.json');
// 老版本把 config.json 放在 <数据根>/data/ 里，升级时复制过来
// 老版本数据根：程序目录不可写时的默认兜底（Windows/Linux/macOS 都可能是旧用户的真实数据位置）。
const LEGACY_DATA_DIR = PACKAGED ? path.join(platform.dataHome(), 'data') : '';

// 首次以 Aurostrand 启动：把旧品牌目录迁到新名字，并改掉配置里的旧绝对路径。
const BRAND_MIGRATION = migrateLegacyBranding();

const BOOTSTRAP = readBootstrap(BOOTSTRAP_FILE);
// 安装器可以分别指定四个目录（游戏版本/实例/日志缓存Java/服务器）；
// 旧的 bootstrap 只有 dataRoot，没有 paths，按 BASE_DIR 下的默认子目录兼容。
const BOOTSTRAP_PATHS = normalizeBootstrapPaths(BOOTSTRAP.paths);
const HAS_BOOTSTRAP_PATHS = Object.keys(BOOTSTRAP_PATHS).length > 0;

// 旧版数据在安装目录里（exe 旁边）。新版本第一次启动时把它们搬到安装目录外的数据根，
// 这样以后 NSIS 升级/重装覆盖安装目录，也不会再把版本、实例、存档和日志清掉。
const OLD_INSTALL_ROOTS = PACKAGED
  ? [EXE_DIR, PORTABLE_DIR].filter((p, i, arr) => p && arr.findIndex((x) => samePath(x, p)) === i)
  : [];
// 以前在设置里把数据目录选成安装目录（或安装目录内的子目录）的用户，bootstrap 指着的也是危险位置，
// 这种情况下要无视它并按迁移流程搬到安全目录，不能因为“用户选过”就继续留在会被更新清掉的地方。
const UNSAFE_BOOTSTRAP = Boolean(
  PACKAGED && BOOTSTRAP.dataRoot && OLD_INSTALL_ROOTS.some((root) => isInsideOrEqual(BOOTSTRAP.dataRoot, root))
);
const EFFECTIVE_BOOTSTRAP_ROOT = UNSAFE_BOOTSTRAP ? '' : BOOTSTRAP.dataRoot || '';
const MIGRATION_SOURCES = [];
if (PACKAGED) {
  if (UNSAFE_BOOTSTRAP) MIGRATION_SOURCES.push(path.resolve(BOOTSTRAP.dataRoot));
  for (const root of OLD_INSTALL_ROOTS) {
    if (!MIGRATION_SOURCES.some((p) => samePath(p, root))) MIGRATION_SOURCES.push(root);
  }
}

const LEGACY_CDIR_ACTIVE = Boolean(LEGACY_DATA_DIR && fs.existsSync(LEGACY_DATA_DIR));
const EXPLICIT_DATA_ROOT = Boolean(ENV_DATA_DIR || EFFECTIVE_BOOTSTRAP_ROOT);
const MIGRATION_ALLOWED =
  PACKAGED &&
  !ENV_DATA_DIR &&
  !HAS_BOOTSTRAP_PATHS &&
  !LEGACY_CDIR_ACTIVE &&
  (!BOOTSTRAP.dataRoot || UNSAFE_BOOTSTRAP);

let BASE_DIR = chooseDataRoot({
  envDataDir: ENV_DATA_DIR,
  bootstrapRoot: EFFECTIVE_BOOTSTRAP_ROOT,
  legacyDataDir: LEGACY_CDIR_ACTIVE ? LEGACY_DATA_DIR : '',
  isPackaged: PACKAGED,
  safeDataDir: SAFE_DATA_DIR,
  safeDataWritable: SAFE_DATA_WRITABLE,
  // 程序目录不可写时的兜底（旧版这里多拼了一层 /data，LEGACY_DATA_DIR 兼容旧位置）。
  systemDefaultDir: PACKAGED ? platform.dataHome() : '',
  projectRoot: devRoot(),
});

const DATA_MIGRATION = { from: '', to: '', moved: [], copied: [], failed: [], fallback: false };
if (MIGRATION_ALLOWED) {
  for (const from of MIGRATION_SOURCES) {
    if (samePath(from, BASE_DIR)) continue;
    const res = migrateUserData(from, BASE_DIR);
    if (res.moved.length || res.copied.length) {
      Object.assign(DATA_MIGRATION, { from, to: BASE_DIR, ...res });
      try {
        writeBootstrap(BOOTSTRAP_FILE, BASE_DIR);
      } catch {
        /* 写不了 bootstrap 不影响本次使用，下次仍会按同级安全目录找 */
      }
      break;
    }
    if (res.failed.length) {
      // 迁移失败时宁可继续用旧目录，也不能让用户看起来像“数据没了”。
      BASE_DIR = from;
      Object.assign(DATA_MIGRATION, { from, to: from, ...res, fallback: true });
      break;
    }
  }
  // 没有旧数据可搬时，把自动选出的安全数据根记下来，避免以后换安装目录又选定另一个空目录。
  if (
    !BASE_DIR ||
    (!PORTABLE_DIR &&
      SAFE_DATA_DIR &&
      samePath(BASE_DIR, SAFE_DATA_DIR) &&
      (!BOOTSTRAP.dataRoot || UNSAFE_BOOTSTRAP))
  ) {
    try {
      writeBootstrap(BOOTSTRAP_FILE, BASE_DIR);
    } catch {
      /* ignore */
    }
  }
}

const DATA_DIR = BOOTSTRAP_PATHS.data || path.join(BASE_DIR, 'data');
const DEFAULT_GAME_DIR = BOOTSTRAP_PATHS.game || path.join(BASE_DIR, '.minecraft');
const INSTANCES_DIR = BOOTSTRAP_PATHS.instances || path.join(BASE_DIR, 'instances');
const SERVERS_DIR = BOOTSTRAP_PATHS.servers || path.join(BASE_DIR, 'servers');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const RUNTIME_DIR = path.join(DATA_DIR, 'runtime');
const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
const PRELOAD_FILE = path.resolve(__dirname, '..', 'preload', 'index.js');
// LICENSES 在工程根目录，打包后位于 app.asar 根部
const LICENSES_DIR = path.resolve(__dirname, '..', '..', 'LICENSES');

function ensureBaseDirs() {
  for (const dir of [
    BASE_DIR,
    LOCAL_DIR,
    DEFAULT_GAME_DIR,
    INSTANCES_DIR,
    SERVERS_DIR,
    DATA_DIR,
    CACHE_DIR,
    LOG_DIR,
    RUNTIME_DIR,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * 老版本配置迁移：`<数据根>/data/config.json` → 配置目录。
 * 只在配置目录里还没有 config.json 时复制，绝不覆盖新配置。
 */
function migrateLegacyConfig() {
  if (fs.existsSync(CONFIG_FILE)) return false;
  const candidates = [];
  if (LEGACY_DATA_DIR) candidates.push(path.join(LEGACY_DATA_DIR, 'config.json'));
  // 旧版把 config.json 放在 <数据根>/data/ 下；迁移后数据根可能已经换到安全目录。
  candidates.push(path.join(BASE_DIR, 'data', 'config.json'));
  for (const from of OLD_INSTALL_ROOTS) candidates.push(path.join(from, 'data', 'config.json'));
  for (const legacy of candidates) {
    if (!legacy || !fs.existsSync(legacy)) continue;
    try {
      fs.mkdirSync(LOCAL_DIR, { recursive: true });
      fs.copyFileSync(legacy, CONFIG_FILE);
      return true;
    } catch {
      /* 试下一个 */
    }
  }
  return false;
}

/** 给 UI / 诊断用的路径快照 */
function getPaths() {
  return {
    packaged: PACKAGED,
    exeDir: EXE_DIR,
    portableDir: PORTABLE_DIR,
    installDir: PORTABLE_DIR || EXE_DIR,
    safeDataDir: SAFE_DATA_DIR,
    dataRoot: BASE_DIR,
    gameDir: DEFAULT_GAME_DIR,
    instancesDir: INSTANCES_DIR,
    serversDir: SERVERS_DIR,
    paths: {
      game: DEFAULT_GAME_DIR,
      instances: INSTANCES_DIR,
      data: DATA_DIR,
      servers: SERVERS_DIR,
    },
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
  PORTABLE_DIR,
  SAFE_DATA_DIR,
  OLD_INSTALL_ROOTS,
  MIGRATION_SOURCES,
  DATA_MIGRATION,
  BRAND_MIGRATION,
  USER_DATA_DIRS,
  BASE_DIR,
  INSTANCES_DIR,
  SERVERS_DIR,
  BOOTSTRAP_PATHS,
  HAS_BOOTSTRAP_PATHS,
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
  migrateUserData,
  hasUserData,
  safeDataDirFor,
  samePath,
  chooseDataRoot,
  isWritableDir,
  readBootstrap,
  writeBootstrap,
  getPaths,
};
