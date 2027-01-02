'use strict';

/**
 * Modrinth 整合包（.mrpack）导入。
 *
 * 做法：读出 modrinth.index.json 里的 minecraft / 加载器版本，先按老流程把
 * 对应版本装好（共享 libraries/assets/versions），再把整合包独有的 mods、
 * config、存档等放进 <数据根>/instances/<名字>，并把这个版本登记为「隔离实例」。
 * 这样多个整合包可以共用一套客户端文件，又不会互相覆盖 mods。
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { ensureDir, pathExists, readJson, rmrf } = require('../util/fs');
const { TaskPool } = require('../util/net');
const { slugify, instanceDir, setInstance, removeInstance, resolveGameDir } = require('./instances');
const { zipDirectory, unzipDirectory } = require('./archive');
const { isSafeVersionId } = require('../util/version-id');

const MAX_ENTRIES = 20000;
const MAX_UNCOMPRESSED = 4 * 1024 * 1024 * 1024;
const FULL_FORMAT = 'aurora-full/1';
const EXPORT_SKIP = new Set(['versions', 'libraries', 'assets', 'logs', 'crash-reports', 'downloads', 'pack']);

function hashFileWith(file, algo) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algo);
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// Modrinth 文件走 MCIM 文件镜像；镜像失败由 alternates 回退官方 CDN。
function modrinthMirrorUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === 'cdn.modrinth.com') {
      return `https://mod.mcimirror.top${parsed.pathname}${parsed.search}`;
    }
  } catch {
    /* ignore */
  }
  return '';
}

const GENERIC_PACK_LABELS = new Set(['modpack', 'pack', 'instance', 'minecraft', '整合包', '下载', 'download']);

/** 从整合包文件名/显示名得到版本标签（去掉扩展名和完整包平台后缀，作为新版本 id 的基础）。 */
function versionLabelFromFile(file, fallback = '') {
  let raw = file ? path.basename(String(file)) : '';
  raw = raw.replace(/\.(mrpack|zip)$/i, '');
  raw = raw
    .replace(/[-_ ](?:windows|win|linux)[-_ ]+完整整合包$/i, '')
    .replace(/[-_ ](?:pcl|完整)整合包$/i, '');
  if (!raw || GENERIC_PACK_LABELS.has(raw.toLowerCase())) raw = String(fallback || '').trim() || raw;
  return raw;
}

/** 把任意文本清理成合法版本 id（保留中文/空格/版本点号，只挡路径分隔符与非法文件名字符）。 */
function sanitizeVersionIdInput(value) {
  let id = String(value == null ? '' : value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\.{2,}/g, '.')
    .trim()
    .replace(/[. ]+$/, '');
  if (id.length > 100) id = id.slice(0, 100).trim().replace(/[. ]+$/, '');
  return isSafeVersionId(id) ? id : '';
}

async function uniqueVersionId(versionsDir, base) {
  let id = base;
  let n = 2;
  while (await pathExists(path.join(versionsDir, id))) {
    const suffix = `-${n}`;
    id = `${base.slice(0, 120 - suffix.length)}${suffix}`;
    n += 1;
  }
  return id;
}

/**
 * 为整合包实例复制一份自己的版本（版本目录、JSON、独立版 jar），
 * 这样每个整合包在版本列表里都有自己的条目，切换整合包只需选版本，不必来回点「使用」。
 * 只改副本：原基础版本仍然保留，供后续安装/导入其他整合包复用。
 */
async function forkVersionForInstance({ gameDir, sourceVersionId, label, logger = null }) {
  const versionsDir = path.join(gameDir, 'versions');
  const srcDir = path.join(versionsDir, sourceVersionId);
  const srcJson = path.join(srcDir, `${sourceVersionId}.json`);
  if (!(await pathExists(srcJson))) return sourceVersionId;
  const base =
    sanitizeVersionIdInput(label) || sanitizeVersionIdInput(sourceVersionId) || `modpack-${Date.now().toString(36)}`;
  const newId = await uniqueVersionId(versionsDir, base);
  const dstDir = path.join(versionsDir, newId);
  try {
    await fsp.cp(srcDir, dstDir, { recursive: true, force: false, errorOnExist: true });
    const data = JSON.parse(await fsp.readFile(srcJson, 'utf8'));
    data.id = newId;
    await fsp.writeFile(path.join(dstDir, `${newId}.json`), JSON.stringify(data, null, 2), 'utf8');
    await fsp.rm(path.join(dstDir, `${sourceVersionId}.json`), { force: true });
    const oldJar = path.join(dstDir, `${sourceVersionId}.jar`);
    if (await pathExists(oldJar)) await fsp.rename(oldJar, path.join(dstDir, `${newId}.jar`));
  } catch (e) {
    await rmrf(dstDir).catch(() => {});
    throw e;
  }
  logger?.info?.(`为整合包复制独立版本：${sourceVersionId} → ${newId}`);
  return newId;
}

/**
 * 从 .mrpack 所在目录递归找同名校验过的本地文件。
 * 用户把整合包和已经下好的 jar 放在一起时，可以跳过重复下载。
 */
async function findLocalFiles(packFile, files, { extraRoots = [], maxDepth = 6, maxFiles = 8000 } = {}) {
  const excluded = path.resolve(packFile);
  const roots = [path.dirname(excluded), ...extraRoots.map((p) => path.resolve(String(p)))]
    .filter((p, index, all) => p && all.indexOf(p) === index && fs.existsSync(p));
  const wanted = new Map();
  for (const item of files) {
    let rel;
    try {
      rel = normalizeRelPath(item.path);
    } catch {
      continue;
    }
    const base = path.basename(rel).toLowerCase();
    if (!wanted.has(base)) wanted.set(base, []);
    wanted.get(base).push(item);
  }
  const matches = new Map();
  const hashCache = new Map();
  let seen = 0;
  const visit = async (dir, depth) => {
    if (depth > maxDepth || seen >= maxFiles) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= maxFiles) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        await visit(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      seen += 1;
      if (path.resolve(full) === excluded) continue;
      const candidates = wanted.get(entry.name.toLowerCase());
      if (!candidates || !candidates.length) continue;
      let stat;
      try {
        stat = await fsp.stat(full);
      } catch {
        continue;
      }
      for (const item of candidates) {
        if (matches.has(item.path)) continue;
        const expectedSize = Number(item.fileSize);
        if (Number.isFinite(expectedSize) && expectedSize > 0 && expectedSize !== stat.size) continue;
        const algo = item.hashes?.sha1 ? 'sha1' : item.hashes?.sha512 ? 'sha512' : '';
        if (!algo) continue;
        const cacheKey = `${full}|${algo}`;
        let digest = hashCache.get(cacheKey);
        if (digest == null) {
          digest = await hashFileWith(full, algo).catch(() => '');
          hashCache.set(cacheKey, digest);
        }
        if (digest && digest.toLowerCase() === String(item.hashes[algo]).toLowerCase()) {
          matches.set(item.path, full);
          break;
        }
      }
    }
  };
  for (const root of roots) await visit(root, 0);
  return matches;
}

/** 合并复制：库/资源等默认同大小跳过；版本和 runtime 可强制覆盖，避免混装。 */
function normalizeRelPath(rel) {
  const s = String(rel || '').replace(/\\/g, '/');
  if (
    !s ||
    s.startsWith('/') ||
    /^[A-Za-z]:/.test(s) ||
    /[\u0000-\u001f\u007f]/.test(s) ||
    s
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[<>:"|?*]/.test(part) ||
          /[ .]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
      )
  ) {
    throw new Error(`整合包里有非法路径：${rel}`);
  }
  return s;
}

function safeHttpUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || /\s/.test(raw)) throw new Error(`整合包里有非法下载地址：${value}`);
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`整合包里有非法下载地址：${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`整合包里有非法下载地址：${value}`);
  }
  return parsed.href;
}

async function findFullRoot(dir) {
  if (await pathExists(path.join(dir, 'aurora-full.json'))) return dir;
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const candidate = path.join(dir, entry.name);
    if (await pathExists(path.join(candidate, 'aurora-full.json'))) return candidate;
  }
  return '';
}

function parseIndex(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('modrinth.index.json 不是有效 JSON');
  }
  if (!data || data.formatVersion !== 1) throw new Error('只支持 Modrinth 整合包格式 1（.mrpack）');
  const deps = data.dependencies || {};
  if (!deps.minecraft) throw new Error('整合包没有写 Minecraft 版本');
  const loader = deps['fabric-loader']
    ? 'fabric'
    : deps.forge
      ? 'forge'
      : deps.neoforge
        ? 'neoforge'
        : deps['quilt-loader']
          ? 'quilt'
          : 'vanilla';
  const loaderVersion =
    loader === 'fabric'
      ? String(deps['fabric-loader'])
      : loader === 'forge'
        ? String(deps.forge)
        : loader === 'neoforge'
          ? String(deps.neoforge)
          : loader === 'quilt'
            ? String(deps['quilt-loader'])
            : '';
  return {
    name: String(data.name || '未命名整合包').slice(0, 80),
    versionId: String(data.versionId || ''),
    minecraft: String(deps.minecraft),
    loader,
    loaderVersion,
    files: Array.isArray(data.files) ? data.files : [],
  };
}

function classify(zip, meta) {
  let overrides = 0;
  for (const entry of zip.getEntries()) {
    const name = entry.entryName.replace(/\\/g, '/');
    if (name.startsWith('overrides/') && !entry.isDirectory) overrides += 1;
  }
  return { ...meta, fileCount: meta.files.length, overrideCount: overrides };
}

class ModpackManager {
  constructor({ config, logger, shell, installer, dataRoot, instancesDir = '', dataDir = '' }) {
    this.config = config;
    this.logger = logger;
    this.shell = shell;
    this.installer = installer;
    this.dataRoot = dataRoot;
    this.instancesDir = instancesDir ? path.resolve(instancesDir) : path.join(dataRoot, 'instances');
    this.dataDir = dataDir ? path.resolve(dataDir) : path.join(dataRoot, 'data');
  }

  async inspect(file) {
    const zip = new AdmZip(file);
    const entry = zip.getEntry('modrinth.index.json');
    if (!entry) throw new Error('这不是 Modrinth 整合包（缺少 modrinth.index.json）');
    if (entry.header.size > 2 * 1024 * 1024) throw new Error('modrinth.index.json 太大，格式不对');
    const meta = parseIndex(entry.getData().toString('utf8'));
    if (meta.loader === 'quilt') throw new Error('暂不支持 Quilt 整合包，请换 Fabric / Forge / NeoForge 版本');
    return classify(zip, meta);
  }

  uniqueInstanceDir(name) {
    const base = instanceDir(this.instancesDir, name);
    if (!fs.existsSync(base)) return base;
    for (let i = 2; i < 50; i += 1) {
      const candidate = `${base}-${i}`;
      if (!fs.existsSync(candidate)) return candidate;
    }
    throw new Error('同名整合包太多了，先把旧的删掉');
  }

  /**
   * 把某个版本（或隔离实例）的游戏内容导出成 zip：mods / config / 资源包 / 光影 / 选项。
   * 不是 mrpack 标准格式，但换机、发给同学都能直接解压进 .minecraft。
   */
  async export(versionId, targetZip) {
    const gameDir = resolveGameDir(this.config, versionId);
    if (!(await pathExists(gameDir))) throw new Error('这个版本的游戏目录不存在');
    const zip = new AdmZip();
    let groups = 0;
    for (const name of ['mods', 'config', 'resourcepacks', 'shaderpacks']) {
      const dir = path.join(gameDir, name);
      if (!fs.existsSync(dir)) continue;
      zip.addLocalFolder(dir, name);
      groups += 1;
    }
    for (const name of ['options.txt', 'servers.dat']) {
      const file = path.join(gameDir, name);
      if (!fs.existsSync(file)) continue;
      zip.addLocalFile(file, '', name);
      groups += 1;
    }
    zip.addFile(
      '.aurora-export.json',
      Buffer.from(
        JSON.stringify(
          {
            versionId: String(versionId || ''),
            exportedAt: new Date().toISOString(),
            source: gameDir,
          },
          null,
          2
        ),
        'utf8'
      )
    );
    await ensureDir(path.dirname(path.resolve(targetZip)));
    const tmpZip = `${path.resolve(targetZip)}.${process.pid}.tmp`;
    zip.writeZip(tmpZip);
    await fsp.rename(tmpZip, targetZip);
    this.logger.info(`导出实例：${versionId} (${gameDir}) -> ${targetZip}`);
    return { targetZip, gameDir, groups };
  }

  async _versionInfo(versionId, gameDir, baseGameDir) {
    const id = String(versionId || '');
    const packMeta = await readJson(path.join(gameDir, '.aurora-pack.json'), null);
    const auroraMeta = await readJson(path.join(baseGameDir, 'versions', id, 'aurora.json'), null);
    let minecraft = (packMeta && packMeta.minecraft) || (auroraMeta && auroraMeta.mcVersion) || '';
    let loader = (packMeta && packMeta.loader) || (auroraMeta && auroraMeta.loader) || '';
    let loaderVersion = (packMeta && packMeta.loaderVersion) || (auroraMeta && auroraMeta.loaderVersion) || '';
    const dirName = path.basename(gameDir);
    const name =
      (packMeta && packMeta.name) ||
      (dirName && dirName !== '.minecraft' ? dirName : id);
    if (!minecraft) {
      const vjson = await readJson(path.join(baseGameDir, 'versions', id, `${id}.json`), null);
      if (vjson) {
        if (vjson.inheritsFrom) minecraft = String(vjson.inheritsFrom);
        else if (/^\d+(?:\.\d+)*/.test(id)) minecraft = id;
      }
    }
    if (!loader) {
      const lower = id.toLowerCase();
      if (lower.includes('neoforge')) loader = 'neoforge';
      else if (lower.includes('forge')) loader = 'forge';
      else if (lower.includes('fabric')) loader = 'fabric';
      else if (lower.includes('quilt')) loader = 'quilt';
      else loader = 'vanilla';
    }
    if (!loaderVersion && loader !== 'vanilla') {
      let match = null;
      if (loader === 'forge') match = /-forge-(.+)$/i.exec(id);
      else if (loader === 'neoforge') match = /-neoforge-(.+)$/i.exec(id);
      else if (loader === 'fabric') {
        match = /^fabric-loader-(.+?)-\d+(?:\.\d+)+$/.exec(id) || /^fabric-loader-(.+)$/.exec(id);
      } else if (loader === 'quilt') {
        match = /^quilt-loader-(.+?)-\d+(?:\.\d+)+$/.exec(id) || /^quilt-loader-(.+)$/.exec(id);
      }
      if (match) loaderVersion = match[1];
    }
    if (!minecraft) {
      throw new Error('无法确定这个版本的 Minecraft 版本');
    }
    return { name, versionId: id, minecraft, loader, loaderVersion };
  }

  async _versionChain(baseGameDir, versionId) {
    const chain = [];
    const seen = new Set();
    let current = String(versionId || '');
    while (current && !seen.has(current)) {
      const dir = path.join(baseGameDir, 'versions', current);
      if (!(await pathExists(dir))) throw new Error(`找不到游戏版本目录：${current}`);
      seen.add(current);
      chain.push(current);
      const json = await readJson(path.join(dir, `${current}.json`), null);
      current = json && json.inheritsFrom ? String(json.inheritsFrom) : '';
    }
    return chain;
  }

  /**
   * 导出完整环境（文件夹）：实例、版本、依赖库、资源、Java 运行时。
   * 导入时不再调用安装器下载任何文件。
   */
  async exportFull(versionId, targetParent, { onProgress = null } = {}) {
    const progress = (data) => {
      if (typeof onProgress === 'function') onProgress(data);
    };
    const id = String(versionId || '');
    if (!isSafeVersionId(id)) throw new Error('版本名不合法');
    const baseGameDir = path.resolve(this.config.get('gameDir'));
    const gameDir = resolveGameDir(this.config, id);
    if (!(await pathExists(gameDir))) throw new Error('这个版本的游戏目录不存在');
    if (!(await pathExists(baseGameDir))) throw new Error('游戏目录不存在');
    progress({ phase: 'full-export', percent: 2, label: '读取版本信息…' });
    const info = await this._versionInfo(id, gameDir, baseGameDir);
    const chain = await this._versionChain(baseGameDir, id);
    let javaMajor = null;
    for (const vid of chain) {
      const vjson = await readJson(path.join(baseGameDir, 'versions', vid, `${vid}.json`), null);
      if (vjson && vjson.javaVersion && Number(vjson.javaVersion.majorVersion)) {
        javaMajor = Number(vjson.javaVersion.majorVersion);
        break;
      }
    }
    const packMeta = await readJson(path.join(gameDir, '.aurora-pack.json'), null);
    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      '-',
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
    ].join('');
    const baseTarget = path.join(path.resolve(targetParent), `${slugify(info.name || id)}-完整环境-${stamp}`);
    let targetDir = baseTarget;
    for (let i = 2; await pathExists(targetDir); i += 1) targetDir = `${baseTarget}-${i}`;
    const resolvedTarget = path.resolve(targetDir);
    const resolvedGame = path.resolve(gameDir);
    const resolvedBase = path.resolve(baseGameDir);
    const resolvedRuntime = path.resolve(path.join(this.dataDir, 'runtime'));
    if (
      resolvedTarget.startsWith(resolvedGame + path.sep) ||
      resolvedTarget.startsWith(resolvedBase + path.sep) ||
      resolvedTarget.startsWith(resolvedRuntime + path.sep)
    ) {
      throw new Error('导出目录不能放在游戏目录或 Java 运行时目录里面');
    }
    await ensureDir(targetDir);

    progress({ phase: 'full-export', percent: 6, label: '复制实例文件…' });
    const instanceOut = path.join(targetDir, 'instance');
    await ensureDir(instanceOut);
    for (const entry of await fsp.readdir(gameDir, { withFileTypes: true })) {
      if (EXPORT_SKIP.has(entry.name)) continue;
      await fsp.cp(path.join(gameDir, entry.name), path.join(instanceOut, entry.name), {
        recursive: true,
        force: true,
      });
    }

    progress({ phase: 'full-export', percent: 20, label: '复制游戏版本、依赖库、资源…' });
    for (const vid of chain) {
      await fsp.cp(
        path.join(baseGameDir, 'versions', vid),
        path.join(targetDir, 'game', 'versions', vid),
        { recursive: true, force: true }
      );
    }
    for (const name of ['libraries', 'assets']) {
      const src = path.join(baseGameDir, name);
      if (await pathExists(src)) {
        await fsp.cp(src, path.join(targetDir, 'game', name), { recursive: true, force: true });
      }
    }

    progress({ phase: 'full-export', percent: 55, label: '复制 Java 运行时…' });
    const runtimeSrc = path.join(this.dataDir, 'runtime');
    const runtimeDirs = [];
    if (await pathExists(runtimeSrc)) {
      for (const entry of await fsp.readdir(runtimeSrc, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        runtimeDirs.push(entry.name);
        await fsp.cp(path.join(runtimeSrc, entry.name), path.join(targetDir, 'runtime', entry.name), {
          recursive: true,
          force: true,
        });
      }
    }

    const packOut = path.join(targetDir, 'pack');
    const instancePack = path.join(gameDir, 'pack');
    if (await pathExists(instancePack)) {
      await fsp.cp(instancePack, packOut, { recursive: true, force: true });
    }
    if (packMeta && packMeta.sourcePack && fs.existsSync(packMeta.sourcePack)) {
      const source = path.resolve(packMeta.sourcePack);
      const destination = path.join(packOut, path.basename(source));
      if (path.resolve(destination) !== source && !(await pathExists(destination))) {
        await ensureDir(packOut);
        await fsp.copyFile(source, destination);
      }
    }
    const packEntries = (await pathExists(packOut)) ? await fsp.readdir(packOut) : [];
    const javaIncluded = Boolean(javaMajor && runtimeDirs.includes(`jre-${javaMajor}`));
    if (javaMajor && !javaIncluded) {
      this.logger.warn(`完整环境导出：未找到 jre-${javaMajor}，导入后可能需要补全 Java`);
    }

    const dependencies = { minecraft: info.minecraft };
    if (info.loader === 'fabric' && info.loaderVersion) dependencies['fabric-loader'] = info.loaderVersion;
    if (info.loader === 'forge' && info.loaderVersion) dependencies.forge = info.loaderVersion;
    if (info.loader === 'neoforge' && info.loaderVersion) dependencies.neoforge = info.loaderVersion;
    if (info.loader === 'quilt' && info.loaderVersion) dependencies['quilt-loader'] = info.loaderVersion;
    const metadata = {
      format: FULL_FORMAT,
      name: info.name,
      versionId: id,
      minecraft: info.minecraft,
      loader: info.loader,
      loaderVersion: info.loaderVersion,
      dependencies,
      gameVersions: chain,
      runtime: runtimeDirs,
      javaMajor,
      javaIncluded,
      platform: process.platform,
      arch: process.arch,
      sourcePack: packEntries.length ? 'pack' : '',
      isolated: Boolean((this.config.get('instanceGameDirs') || {})[id]),
      exportedAt: new Date().toISOString(),
      launcher: 'Aurostrand 1.0.3',
    };
    await fsp.writeFile(path.join(targetDir, 'aurora-full.json'), JSON.stringify(metadata, null, 2), 'utf8');
    progress({ phase: 'done', percent: 100, label: '完整环境导出完成' });
    this.logger.info(`导出完整环境：${id} -> ${targetDir}`);
    return {
      targetDir,
      versionId: id,
      metadata,
      runtime: runtimeDirs,
      versions: chain,
      pack: packEntries.length > 0,
    };
  }

  /** 导出完整环境为单个 zip 压缩包（内部结构与 exportFull 相同）。 */
  async exportFullZip(versionId, targetZip, { onProgress = null } = {}) {
    const progress = (data) => {
      if (typeof onProgress === 'function') onProgress(data);
    };
    const target = path.resolve(String(targetZip || ''));
    const partZip = `${target}.part`;
    await ensureDir(path.dirname(target));
    let tempParent;
    try {
      tempParent = await fsp.mkdtemp(path.join(path.dirname(target), '.aurostrand-full-export-'));
    } catch {
      tempParent = await fsp.mkdtemp(path.join(os.tmpdir(), 'aurostrand-full-export-'));
    }
    try {
      const exported = await this.exportFull(versionId, tempParent, {
        onProgress: (p) =>
          progress({ ...p, percent: Math.min(80, Math.round((Number(p.percent) || 0) * 0.8)) }),
      });
      progress({ phase: 'full-export', percent: 85, label: '正在压缩完整整合包…' });
      await zipDirectory(exported.targetDir, partZip);
      // 不要先删旧 zip 再 rename：rename 失败时旧导出包会一起没。
      // 先把旧文件改名成备份，新 zip 替换成功后再删备份；失败则恢复旧文件。
      let backup = '';
      if (await pathExists(target)) {
        backup = `${target}.bak-${process.pid}-${Date.now()}`;
        await fsp.rename(target, backup);
      }
      try {
        await fsp.rename(partZip, target);
      } catch (e) {
        if (backup && (await pathExists(backup)) && !(await pathExists(target))) {
          await fsp.rename(backup, target).catch(() => {});
        }
        throw e;
      }
      if (backup) await fsp.rm(backup, { force: true }).catch(() => {});
      progress({ phase: 'done', percent: 100, label: '完整整合包压缩完成' });
      this.logger.info(`导出完整整合包 zip：${versionId} -> ${target}`);
      const { targetDir, ...rest } = exported;
      return { ...rest, targetZip: target };
    } catch (e) {
      await fsp.rm(partZip, { force: true }).catch(() => {});
      throw e;
    } finally {
      await rmrf(tempParent).catch(() => {});
    }
  }

  /**
   * 导入完整环境：把版本/libraries/assets/Java 运行时/实例一次性放回当前位置。
   * 不调用安装器，不下载任何游戏或 Java 文件。
   */
  async importFull(sourceDir, { onProgress = null, sourceLabel = '' } = {}) {
    const progress = (data) => {
      if (typeof onProgress === 'function') onProgress(data);
    };
    const resolvedInput = path.resolve(String(sourceDir || ''));
    let inputStat = null;
    try {
      inputStat = await fsp.stat(resolvedInput);
    } catch {
      inputStat = null;
    }
    if (inputStat && inputStat.isFile()) {
      return this.importFullZip(resolvedInput, { onProgress });
    }
    const source = resolvedInput;
    const meta = await readJson(path.join(source, 'aurora-full.json'), null);
    if (!meta || meta.format !== FULL_FORMAT) {
      throw new Error('不是完整环境导出目录（缺少 aurora-full.json）');
    }
    // 完整环境会直接覆盖当前 libraries/assets/runtime；跨系统导入会把 Windows 的 Java 运行时
    // 换成 Linux 的（反之亦然），之后游戏直接起不来。宁可明确拒绝，也不要“导入成功但坏了”。
    if (meta.platform && String(meta.platform) !== process.platform) {
      throw new Error(
        `完整环境来自 ${meta.platform}，当前系统是 ${process.platform}，不能直接导入（会覆盖本地运行库和 Java 运行时）；请改用对应系统的完整包，或导入 .mrpack 重新下载`
      );
    }
    if (meta.arch && String(meta.arch) !== process.arch) {
      throw new Error(`完整环境架构是 ${meta.arch}，当前启动器是 ${process.arch}，不能直接导入`);
    }
    const versionId = String(meta.versionId || '');
    if (!isSafeVersionId(versionId)) throw new Error('完整环境里的版本名不合法');
    const gameSrc = path.join(source, 'game');
    if (!(await pathExists(path.join(gameSrc, 'versions', versionId)))) {
      throw new Error('完整环境缺少所选版本文件');
    }
    for (const name of ['libraries', 'assets']) {
      if (!(await pathExists(path.join(gameSrc, name)))) {
        throw new Error(`完整环境缺少 ${name} 目录，不能保证离线启动`);
      }
    }
    const instanceSrc = path.join(source, 'instance');
    if (!(await pathExists(instanceSrc))) throw new Error('完整环境缺少实例文件');
    const baseGameDir = path.resolve(this.config.get('gameDir'));
    await ensureDir(baseGameDir);
    progress({ phase: 'full-import', percent: 3, label: '正在寻找并读取完整环境…' });

    // 共享目录（versions/libraries/assets/runtime）覆盖前先备份，中途失败就整体回滚；
    // 成功后再删备份。这样“同平台完整环境导入”不会把原有版本/运行库弄坏。
    const sharedBackupRoot = path.join(this.dataDir, 'import-backups', `full-${Date.now()}`);
    const sharedTargets = [];
    const rememberShared = async (to, rel) => {
      if (!(await pathExists(to))) return;
      const bk = path.join(sharedBackupRoot, rel);
      await ensureDir(path.dirname(bk));
      await fsp.cp(to, bk, { recursive: true, force: true });
      sharedTargets.push({ to, rel });
    };
    const restoreShared = async () => {
      for (const { to, rel } of sharedTargets) {
        try {
          await rmrf(to);
          await fsp.cp(path.join(sharedBackupRoot, rel), to, { recursive: true, force: true });
        } catch {
          /* 尽力恢复 */
        }
      }
    };
    const dropSharedBackup = async () => {
      if (sharedTargets.length) await rmrf(sharedBackupRoot).catch(() => {});
    };

    const runtimeFrom = path.join(source, 'runtime');
    const runtimeTo = path.join(this.dataDir, 'runtime');
    const runtimeDirs = [];
    try {
      await rememberShared(path.join(baseGameDir, 'versions'), 'game/versions');
      await rememberShared(path.join(baseGameDir, 'libraries'), 'game/libraries');
      await rememberShared(path.join(baseGameDir, 'assets'), 'game/assets');
      if (await pathExists(runtimeFrom)) await rememberShared(runtimeTo, 'runtime');

      for (const name of ['versions', 'libraries', 'assets']) {
        const from = path.join(gameSrc, name);
        if (!(await pathExists(from))) {
          if (name === 'versions') throw new Error('完整环境缺少 versions 目录');
          continue;
        }
        progress({
          phase: 'full-import',
          percent: { versions: 15, libraries: 30, assets: 45 }[name],
          label: `恢复 ${name}…`,
        });
        await fsp.cp(from, path.join(baseGameDir, name), { recursive: true, force: true });
      }

      progress({ phase: 'full-import', percent: 55, label: '恢复 Java 运行时…' });
      if (await pathExists(runtimeFrom)) {
        for (const entry of await fsp.readdir(runtimeFrom, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          runtimeDirs.push(entry.name);
          await fsp.cp(path.join(runtimeFrom, entry.name), path.join(runtimeTo, entry.name), {
            recursive: true,
            force: true,
          });
        }
      }
    } catch (e) {
      await restoreShared();
      throw e;
    }

    progress({ phase: 'full-import', percent: 70, label: '恢复实例文件…' });
    await ensureDir(this.instancesDir);
    const name = String(meta.name || versionId);
    const instanceDir = this.uniqueInstanceDir(name);
    let sourcePack = '';
    let instanceVersionId = versionId;
    try {
      await fsp.cp(instanceSrc, instanceDir, { recursive: true, force: true });
      const packFrom = path.join(source, 'pack');
      if (await pathExists(packFrom)) {
        await fsp.cp(packFrom, path.join(instanceDir, 'pack'), { recursive: true, force: true });
        const findPack = async (dir) => {
          let entries;
          try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
          } catch {
            return '';
          }
          for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (
              entry.isFile() &&
              (entry.name.toLowerCase().endsWith('.mrpack') || entry.name.toLowerCase().endsWith('.zip'))
            ) {
              return full;
            }
            if (entry.isDirectory()) {
              const found = await findPack(full);
              if (found) return found;
            }
          }
          return '';
        };
        sourcePack = await findPack(path.join(instanceDir, 'pack'));
      }

      // 每个整合包使用自己的版本条目：复制一份基础版本（含 JSON/独立版 jar），
      // 这样版本列表里一个版本就对应一个整合包，不用再共用版本并反复点「使用」。
      try {
        instanceVersionId = await forkVersionForInstance({
          gameDir: baseGameDir,
          sourceVersionId: versionId,
          label: versionLabelFromFile(sourceLabel || name, name),
          logger: this.logger,
        });
      } catch (e) {
        this.logger.warn(`自动复制独立版本失败，继续共用 ${versionId}：${e.message}`);
      }

      const metaFile = path.join(instanceDir, '.aurora-pack.json');
      const old = await readJson(metaFile, null);
      const packMeta = {
        ...(old || {}),
        name,
        minecraft: meta.minecraft || (old && old.minecraft) || '',
        loader: meta.loader || (old && old.loader) || '',
        loaderVersion: meta.loaderVersion || (old && old.loaderVersion) || '',
        versionId: instanceVersionId,
        importedAt: new Date().toISOString(),
        importedFromFull: true,
        sourcePack,
      };
      await fsp.writeFile(metaFile, JSON.stringify(packMeta, null, 2), 'utf8');
    } catch (e) {
      await rmrf(instanceDir).catch(() => {});
      await restoreShared();
      throw e;
    }
    setInstance(this.config, instanceVersionId, instanceDir);
    await dropSharedBackup();
    progress({ phase: 'done', percent: 100, label: '完整环境导入完成' });
    this.logger.info(`导入完整环境：${name} -> ${instanceDir}（${instanceVersionId}）`);
    return {
      name,
      versionId: instanceVersionId,
      instanceDir,
      minecraft: meta.minecraft || '',
      loader: meta.loader || '',
      runtime: runtimeDirs,
      sourcePack,
    };
  }

  /** 导入完整环境 zip 压缩包：解压到临时目录后走 importFull，结束清理临时目录。 */
  async importFullZip(zipFile, { onProgress = null } = {}) {
    const progress = (data) => {
      if (typeof onProgress === 'function') onProgress(data);
    };
    const archive = path.resolve(String(zipFile || ''));
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aurostrand-full-import-'));
    try {
      progress({ phase: 'full-import', percent: 1, label: '正在解压完整整合包，寻找环境文件…' });
      await unzipDirectory(archive, tempDir);
      const root = await findFullRoot(tempDir);
      if (!root) throw new Error('压缩包里缺少 aurora-full.json，不是完整整合包');
      const result = await this.importFull(root, {
        sourceLabel: path.basename(archive),
        onProgress: (p) =>
          progress({
            ...p,
            percent: Math.min(99, Math.round(2 + (Number(p.percent) || 0) * 0.97)),
          }),
      });
      progress({ phase: 'done', percent: 100, label: '完整整合包导入完成' });
      return result;
    } finally {
      await rmrf(tempDir).catch(() => {});
    }
  }

  async install(file, { onProgress = null, localSearchRoots = [] } = {}) {
    const progress = (data) => {
      if (typeof onProgress === 'function') onProgress(data);
    };
    const meta = await this.inspect(file);
    this.logger.info(`导入整合包：${meta.name}（Minecraft ${meta.minecraft} / ${meta.loader}）`);
    progress({ phase: 'meta', percent: 1, label: `整合包 ${meta.name}：Minecraft ${meta.minecraft} / ${meta.loader}` });

    // 1) 先确保基础版本与加载器装好（复用现有安装器，共享 libraries/assets）
    let versionId;
    if (meta.loader === 'fabric') {
      versionId = await this.installer.installFabric(meta.minecraft, { loaderVersion: meta.loaderVersion });
    } else if (meta.loader === 'forge') {
      versionId = await this.installer.installForge(meta.minecraft, { loaderVersion: meta.loaderVersion });
    } else if (meta.loader === 'neoforge') {
      versionId = await this.installer.installNeoForge(meta.minecraft, { loaderVersion: meta.loaderVersion });
    } else {
      versionId = await this.installer.installVanilla(meta.minecraft);
    }
    progress({ phase: 'instance', percent: 20, label: `版本 ${versionId} 就绪，准备实例目录…` });

    // 2) 实例目录 + 登记隔离
    const instanceDir = this.uniqueInstanceDir(meta.name);
    await ensureDir(instanceDir);

    try {
      // 3) 整合包文件：先复用 .mrpack 同目录里已经下好的同名文件（校验 sha1/sha512），
      //    剩下的缺文件再交给内置下载引擎（aria2 / 分片 + 镜像 + 重试）。
      const files = meta.files.filter((f) => f && f.path && Array.isArray(f.downloads) && f.downloads[0]);
      let failed = 0;
      let localReused = 0;
      let localDone = 0;
      const remaining = [];
      if (files.length) {
        progress({ phase: 'local', percent: 20, label: `正在寻找本机已有文件（${files.length} 个）…` });
        const localMatches = await findLocalFiles(file, files, { extraRoots: localSearchRoots });
        for (const item of files) {
          const rel = normalizeRelPath(item.path);
          const dest = path.join(instanceDir, ...rel.split('/'));
          if (!dest.startsWith(path.resolve(instanceDir) + path.sep)) throw new Error('整合包路径越界');
          const local = localMatches.get(item.path);
          if (!local) {
            remaining.push(item);
            continue;
          }
          try {
            await ensureDir(path.dirname(dest));
            await fsp.copyFile(local, dest);
            localDone += 1;
            localReused += 1;
            const percent = 20 + Math.round((localDone / files.length) * 65);
            progress({
              phase: 'files',
              percent: Math.min(85, percent),
              label: `复用本地文件 ${localDone}/${files.length}`,
            });
          } catch (e) {
            this.logger.warn(`复用本地文件失败，改为下载：${rel}：${e.message}`);
            remaining.push(item);
          }
        }
        if (remaining.length) {
          const configuredSource = this.config.get('downloadSource') || 'auto';
          const tasks = remaining.map((item) => {
            const rel = normalizeRelPath(item.path);
            const dest = path.join(instanceDir, ...rel.split('/'));
            if (!dest.startsWith(path.resolve(instanceDir) + path.sep)) throw new Error('整合包路径越界');
            const official = safeHttpUrl(item.downloads[0]);
            const mirror = modrinthMirrorUrl(official);
            const useMirror = Boolean(mirror) && configuredSource !== 'official';
            return {
              url: useMirror ? mirror : official,
              alternates: useMirror ? [official] : [],
              dest,
              sha1: item.hashes?.sha1 || null,
              size: Number(item.fileSize) || null,
              verifyExisting: true,
              // 上面已经是最终候选地址，不要让 net 再按 Mojang 源映射一次。
              source: 'official',
            };
          });
          let aria2 = null;
          try {
            aria2 = this.installer?.downloadEngine ? await this.installer.downloadEngine() : null;
          } catch {
            aria2 = null;
          }
          const concurrency = Math.max(1, Math.min(32, Number(this.config.get('downloadConcurrency')) || 16));
          const pool = new TaskPool(concurrency, { aria2 });
          try {
            await pool.run(tasks, {
          label: '正在寻找可用下载源并下载整合包文件…',
              onProgress: (p) => {
                const current = Math.min(files.length, localReused + (Number(p.done) || 0));
                const percent = Math.min(85, 20 + Math.round((current / files.length) * 65));
                progress({
                  phase: 'files',
                  percent,
                  label: `下载整合包文件 ${current}/${files.length}${
                    localReused ? `（本地复用 ${localReused}）` : ''
                  }`,
                });
              },
            });
          } catch (e) {
            throw new Error(`有文件下载失败，已回滚：${e.message}`);
          }
        } else {
          progress({
            phase: 'files',
            percent: 85,
            label: `整合包文件全部复用本地文件 ${files.length}/${files.length}`,
          });
        }
      }

      // 4) overrides / client-overrides 解压进实例目录
      const zip = new AdmZip(file);
      let entries = zip.getEntries();
      if (entries.length > MAX_ENTRIES) throw new Error('整合包里条目太多，不像正常整合包');
      let unpacked = 0;
      let totalBytes = 0;
      for (const entry of entries) {
        const name = entry.entryName.replace(/\\/g, '/');
        const rel = name.startsWith('overrides/')
          ? name.slice('overrides/'.length)
          : name.startsWith('client-overrides/')
            ? name.slice('client-overrides/'.length)
            : '';
        if (!rel) continue;
        const safeRel = normalizeRelPath(rel);
        const dest = path.join(instanceDir, ...safeRel.split('/'));
        if (!dest.startsWith(path.resolve(instanceDir) + path.sep)) throw new Error('整合包路径越界');
        if (entry.isDirectory) {
          await ensureDir(dest);
          continue;
        }
        totalBytes += Number(entry.header?.size || 0);
        if (totalBytes > MAX_UNCOMPRESSED) throw new Error('整合包展开后太大，超出上限');
        await ensureDir(path.dirname(dest));
        await fsp.writeFile(dest, entry.getData());
        unpacked += 1;
      }

      // 把原 .mrpack 也留在实例里，之后导出完整环境时能一起带走。
      let sourcePack = path.resolve(file);
      try {
        const packCopyDir = path.join(instanceDir, 'pack');
        await ensureDir(packCopyDir);
        const packCopy = path.join(packCopyDir, path.basename(file));
        if (path.resolve(packCopy) !== path.resolve(file)) {
          await fsp.copyFile(file, packCopy);
        }
        sourcePack = packCopy;
      } catch (e) {
        this.logger.warn(`复制原整合包文件失败：${e.message}`);
      }

      // 每个整合包复制自己的版本条目，切换整合包只需在版本列表选对应版本，不必再点「使用」。
      let instanceVersionId = versionId;
      try {
        instanceVersionId = await forkVersionForInstance({
          gameDir: path.join(this.config.get('gameDir')),
          sourceVersionId: versionId,
          label: versionLabelFromFile(file, meta.name),
          logger: this.logger,
        });
      } catch (e) {
        this.logger.warn(`自动复制独立版本失败，继续共用 ${versionId}：${e.message}`);
      }

      await fsp.writeFile(
        path.join(instanceDir, '.aurora-pack.json'),
        JSON.stringify(
          {
            name: meta.name,
            minecraft: meta.minecraft,
            loader: meta.loader,
            loaderVersion: meta.loaderVersion,
            versionId: instanceVersionId,
            files: files.length,
            localReused,
            failed,
            unpacked,
            sourcePack,
            installedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf8'
      );

      // 全部文件落盘成功后才切换隔离映射；失败时旧版本/旧实例的映射保持不变，
      // 不会出现“导入失败一次，原来能玩的实例入口也没了”。
      setInstance(this.config, instanceVersionId, instanceDir);
      progress({ phase: 'done', percent: 100, label: `整合包 ${meta.name} 导入完成` });
      this.logger.info(`整合包导入完成：${meta.name} -> ${instanceDir}（${instanceVersionId}）`);
      return {
        name: meta.name,
        versionId: instanceVersionId,
        instanceDir,
        files: files.length,
        localReused,
        failed,
        unpacked,
        sourcePack,
      };
    } catch (e) {
      // 只清掉本次新建的半成品实例；原有隔离映射不在这里动。
      await rmrf(instanceDir).catch(() => {});
      throw e;
    }
  }
}

module.exports = {
  ModpackManager,
  parseIndex,
  normalizeRelPath,
  slugify,
  versionLabelFromFile,
  sanitizeVersionIdInput,
  forkVersionForInstance,
};
