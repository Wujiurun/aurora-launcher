'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');
const { CACHE_DIR, DATA_DIR } = require('../paths');
const { resolveGameDir } = require('./instances');
const { readNbt } = require('./nbt');
const { ensureDir, pathExists, uniqueName, rmrf, safeFileName, formatBytes } = require('../util/fs');

// 存档导入的上限：正常世界不会有几万条目，也不会展开到几个 GB
const MAX_ENTRIES = 20000;
const MAX_UNCOMPRESSED = 4 * 1024 * 1024 * 1024;

function toNumber(v) {
  if (typeof v === 'bigint') return Number(v);
  return Number(v) || 0;
}

function readLevelMeta(file) {
  const buf = fs.readFileSync(file);
  const root = readNbt(buf);
  const data = root?.Data || {};
  const version = data.Version?.Name || data.Version?.Id || '';
  return {
    name: String(data.LevelName || ''),
    lastPlayed: toNumber(data.LastPlayed),
    gameType: toNumber(data.GameType),
    difficulty: toNumber(data.Difficulty),
    hardcore: Boolean(data.hardcore),
    version: String(version),
    initialized: Boolean(data.initialized),
  };
}

function dirSize(dir) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += dirSize(full);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return total;
}

class SaveManager {
  constructor({ config, logger, shell }) {
    this.config = config;
    this.logger = logger;
    this.shell = shell;
  }

  /** 当前版本对应的存档目录（隔离实例返回实例里的 saves） */
  dirs(versionId) {
    const gameDir = resolveGameDir(this.config, versionId);
    return { gameDir, savesDir: path.join(gameDir, 'saves') };
  }

  async ensure(versionId) {
    await ensureDir(this.dirs(versionId).savesDir);
  }

  savePath(name, versionId) {
    const { savesDir } = this.dirs(versionId);
    const clean = String(name || '');
    if (!clean || clean.includes('/') || clean.includes('\\') || clean === '.' || clean === '..') {
      throw new Error('存档名不合法');
    }
    const full = path.join(savesDir, clean);
    if (!full.startsWith(path.resolve(savesDir) + path.sep)) throw new Error('存档路径越界');
    return full;
  }

  async list(versionId) {
    const { savesDir } = this.dirs(versionId);
    await this.ensure(versionId);
    const out = [];
    let entries = [];
    try {
      entries = await fsp.readdir(savesDir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(savesDir, entry.name);
      const levelDat = path.join(dir, 'level.dat');
      if (!(await pathExists(levelDat))) continue;
      let meta = {};
      try {
        meta = readLevelMeta(levelDat);
      } catch (e) {
        meta = { name: entry.name, error: 'level.dat 读取失败' };
      }
      let icon = null;
      const iconPath = path.join(dir, 'icon.png');
      try {
        const stat = await fsp.stat(iconPath);
        if (stat.size < 1024 * 1024) {
          icon = `data:image/png;base64,${(await fsp.readFile(iconPath)).toString('base64')}`;
        }
      } catch {
        icon = null;
      }
      let mtime = 0;
      try {
        mtime = (await fsp.stat(dir)).mtimeMs;
      } catch {
        /* ignore */
      }
      out.push({
        folder: entry.name,
        name: meta.name || entry.name,
        lastPlayed: meta.lastPlayed || 0,
        version: meta.version || '',
        gameType: meta.gameType ?? 0,
        difficulty: meta.difficulty ?? 2,
        hardcore: Boolean(meta.hardcore),
        icon,
        size: dirSize(dir),
        sizeText: formatBytes(dirSize(dir)),
        mtime,
        error: meta.error || null,
      });
    }
    out.sort((a, b) => (b.lastPlayed || b.mtime) - (a.lastPlayed || a.mtime));
    return out;
  }

  async importFrom(sourcePath, versionId) {
    const { savesDir } = this.dirs(versionId);
    await this.ensure(versionId);
    const stat = await fsp.stat(sourcePath);
    let root = sourcePath;
    let temp = null;
    if (stat.isFile()) {
      if (!/\.zip$/i.test(sourcePath)) throw new Error('只支持导入文件夹或 .zip 存档包');
      temp = path.join(CACHE_DIR, `import-${Date.now()}-${process.pid}`);
      await ensureDir(temp);
      const zip = new AdmZip(sourcePath);
      const entries = zip.getEntries();
      // 防 zip 炸弹：条目数和展开后的总字节都要有上限
      if (entries.length > MAX_ENTRIES) throw new Error(`压缩包里条目太多（${entries.length}），不像是一个世界存档`);
      let totalBytes = 0;
      for (const entry of entries) {
        const name = entry.entryName.replace(/\\/g, '/');
        if (name.startsWith('/') || name.includes('../') || /^[A-Za-z]:/.test(name)) {
          throw new Error('压缩包里有非法路径，已停止导入');
        }
        const dest = path.join(temp, ...name.split('/'));
        if (!dest.startsWith(path.resolve(temp) + path.sep)) throw new Error('压缩包路径越界');
        if (entry.isDirectory) {
          await ensureDir(dest);
        } else {
          totalBytes += Number(entry.header?.size || 0);
          if (totalBytes > MAX_UNCOMPRESSED) throw new Error('压缩包展开后太大，超出存档导入上限');
          await ensureDir(path.dirname(dest));
          await fsp.writeFile(dest, entry.getData());
        }
      }
      root = await findWorldRoot(temp);
      if (!root) throw new Error('压缩包里没有找到 level.dat（不是有效的世界存档）');
    } else {
      root = await findWorldRoot(sourcePath);
      if (!root) throw new Error('文件夹里没有找到 level.dat（不是有效的世界存档）');
    }

    let meta = {};
    try {
      meta = readLevelMeta(path.join(root, 'level.dat'));
    } catch {
      meta = {};
    }
    const baseName = safeFileName(meta.name || path.basename(root), '导入的世界');
    const folder = uniqueName(savesDir, baseName);
    const dest = path.join(savesDir, folder);
    await fsp.cp(root, dest, { recursive: true, errorOnExist: false });
    await rmrf(temp).catch(() => {});
    this.logger.info(`导入存档：${sourcePath} -> ${dest}`);
    return { folder, name: meta.name || folder, path: dest };
  }

  async exportTo(folder, targetZip, versionId) {
    const dir = this.savePath(folder, versionId);
    if (!(await pathExists(path.join(dir, 'level.dat')))) throw new Error('存档不存在或已损坏');
    const zip = new AdmZip();
    zip.addLocalFolder(dir);
    await ensureDir(path.dirname(targetZip));
    const tmpZip = `${targetZip}.${process.pid}.tmp`;
    zip.writeZip(tmpZip);
    await fsp.rename(tmpZip, targetZip);
    this.logger.info(`导出存档：${dir} -> ${targetZip}`);
    return targetZip;
  }

  async remove(folder, versionId) {
    const dir = this.savePath(folder, versionId);
    if (!(await pathExists(dir))) throw new Error('存档不存在');
    if (this.shell?.trashItem) await this.shell.trashItem(dir);
    else await rmrf(dir);
    return true;
  }

  async backupAll(versionId) {
    const target = path.join(DATA_DIR, 'backups', `saves-${new Date().toISOString().slice(0, 10)}.zip`);
    await ensureDir(path.dirname(target));
    const zip = new AdmZip();
    zip.addLocalFolder(this.dirs(versionId).savesDir);
    const tmp = `${target}.${process.pid}.tmp`;
    zip.writeZip(tmp);
    await fsp.rename(tmp, target);
    return target;
  }
}

async function findWorldRoot(root) {
  if (await pathExists(path.join(root, 'level.dat'))) return root;
  let entries = [];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = path.join(root, entry.name);
    if (await pathExists(path.join(child, 'level.dat'))) return child;
  }
  return null;
}

module.exports = { SaveManager, readLevelMeta, findWorldRoot, MAX_ENTRIES, MAX_UNCOMPRESSED };
