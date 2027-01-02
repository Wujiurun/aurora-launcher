'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { ensureDir, pathExists, readJson, writeJsonAtomic, safeFileName, uniqueName, rmrf } = require('../util/fs');
const { fetchJson, downloadFile } = require('../util/net');
const { resolveGameDir } = require('./instances');
const { translateQuery } = require('./searchmap');

const MODRINTH = 'https://api.modrinth.com/v2';

/** 计算 jar 的 sha1，用于在 Modrinth 上反查来源（和 @electron 的缓存无关） */
function sha1File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function primaryFile(version) {
  if (!version || !Array.isArray(version.files)) return null;
  return version.files.find((f) => f.primary) || version.files[0] || null;
}

/** Modrinth 的版本列表按发布时间倒序，取第一个带下载文件的 */
function pickLatest(versions) {
  if (!Array.isArray(versions)) return null;
  for (const version of versions) {
    if (primaryFile(version)) return version;
  }
  return null;
}

function parseFabricMeta(text) {
  try {
    const json = JSON.parse(text);
    const authors = Array.isArray(json.authors)
      ? json.authors.map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean).join(', ')
      : '';
    return {
      id: json.id || '',
      name: json.name || json.id || '',
      version: String(json.version || ''),
      description: stripColors(json.description || ''),
      authors,
      loader: 'fabric',
    };
  } catch {
    return null;
  }
}

function parseForgeToml(text) {
  const block = text.split(/\[\[mods\]\]/i)[1]?.split(/\[\[/)[0] || text;
  const get = (key) => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, 'im').exec(block);
    return m ? m[1] : '';
  };
  const modId = get('modId');
  const name = get('displayName') || modId;
  if (!modId && !name) return null;
  return {
    id: modId,
    name,
    version: get('version'),
    description: stripColors(get('description')),
    authors: get('authors'),
    loader: /neoforge/i.test(text) ? 'neoforge' : 'forge',
  };
}

function parseMcmodInfo(text) {
  try {
    const arr = JSON.parse(text);
    const first = Array.isArray(arr) ? arr[0] : arr;
    if (!first) return null;
    return {
      id: first.modid || '',
      name: first.name || first.modid || '',
      version: String(first.version || ''),
      description: stripColors(first.description || ''),
      authors: String(first.authorList || first.author || ''),
      loader: 'forge',
    };
  } catch {
    return null;
  }
}

function stripColors(text) {
  return String(text || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function readJarMeta(file) {
  const zip = new AdmZip(file);
  const read = (name) => {
    const entry = zip.getEntry(name);
    if (!entry || entry.header.size > 512 * 1024) return null;
    return entry.getData().toString('utf8');
  };
  const fabric = read('fabric.mod.json');
  if (fabric) {
    const meta = parseFabricMeta(fabric);
    if (meta) return meta;
  }
  const neo = read('META-INF/neoforge.mods.toml');
  if (neo) {
    const meta = parseForgeToml(neo);
    if (meta) return { ...meta, loader: 'neoforge' };
  }
  const forge = read('META-INF/mods.toml');
  if (forge) {
    const meta = parseForgeToml(forge);
    if (meta) return meta;
  }
  const old = read('mcmod.info');
  if (old) {
    const meta = parseMcmodInfo(old);
    if (meta) return meta;
  }
  return null;
}

class ModManager {
  constructor({ config, logger, shell }) {
    this.config = config;
    this.logger = logger;
    this.shell = shell;
  }

  /** 当前版本对应的 mods 目录（隔离实例返回实例里的 mods） */
  dirs(versionId) {
    const gameDir = resolveGameDir(this.config, versionId);
    const modsDir = path.join(gameDir, 'mods');
    return { gameDir, modsDir, indexFile: path.join(modsDir, '.aurora-index.json') };
  }

  async ensure(versionId) {
    await ensureDir(this.dirs(versionId).modsDir);
  }

  async list(versionId) {
    const { modsDir, indexFile } = this.dirs(versionId);
    await this.ensure(versionId);
    const index = (await readJson(indexFile, { files: {} })) || { files: {} };
    let entries = [];
    try {
      entries = await fsp.readdir(modsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (!/\.jar(\.disabled)?$/i.test(name)) continue;
      const full = path.join(modsDir, name);
      let stat;
      try {
        stat = await fsp.stat(full);
      } catch {
        continue;
      }
      let meta = null;
      try {
        meta = readJarMeta(full);
      } catch (e) {
        meta = { error: e.message };
      }
      const modrinth = index.files?.[name] || null;
      out.push({
        file: name,
        enabled: !name.toLowerCase().endsWith('.disabled'),
        size: stat.size,
        name: meta?.name || name.replace(/\.jar(\.disabled)?$/i, ''),
        version: meta?.version || '',
        id: meta?.id || '',
        loader: meta?.loader || '',
        description: meta?.description || '',
        authors: meta?.authors || '',
        projectId: modrinth?.projectId || '',
        error: meta?.error || null,
      });
    }
    out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name, 'zh-CN'));
    return out;
  }

  async add(files, versionId) {
    const { modsDir } = this.dirs(versionId);
    await this.ensure(versionId);
    const added = [];
    for (const file of files) {
      if (!/\.jar$/i.test(file)) continue;
      const stat = await fsp.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      const base = safeFileName(path.basename(file), 'mod.jar');
      const name = uniqueName(modsDir, base.replace(/\.jar$/i, ''), '.jar');
      await fsp.copyFile(file, path.join(modsDir, name));
      added.push(name);
    }
    return added;
  }

  modPath(file, versionId) {
    const { modsDir } = this.dirs(versionId);
    const clean = String(file || '');
    if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
      throw new Error('Mod 文件名不合法');
    }
    const full = path.join(modsDir, clean);
    if (!full.startsWith(path.resolve(modsDir) + path.sep)) throw new Error('Mod 路径越界');
    return full;
  }

  async setEnabled(file, enabled, versionId) {
    const full = this.modPath(file, versionId);
    if (!(await pathExists(full))) throw new Error('Mod 不存在');
    if (enabled && file.toLowerCase().endsWith('.disabled')) {
      const target = full.slice(0, -'.disabled'.length);
      if (await pathExists(target)) {
        const aside = `${target}.conflict-${Date.now()}`;
        await fsp.rename(target, aside);
      }
      await fsp.rename(full, target);
      return path.basename(target);
    }
    if (!enabled && !file.toLowerCase().endsWith('.disabled')) {
      const target = `${full}.disabled`;
      if (await pathExists(target)) {
        const aside = `${target}.conflict-${Date.now()}`;
        await fsp.rename(target, aside);
      }
      await fsp.rename(full, target);
      return path.basename(target);
    }
    return file;
  }

  async remove(file, versionId) {
    const full = this.modPath(file, versionId);
    if (!(await pathExists(full))) throw new Error('Mod 不存在');
    if (this.shell?.trashItem) await this.shell.trashItem(full);
    else await fsp.rm(full, { force: true });
    return true;
  }

  async openFolder(versionId) {
    await this.ensure(versionId);
    return this.shell.openPath(this.dirs(versionId).modsDir);
  }

  async searchModrinth({ query = '', mcVersion = '', loader = 'fabric', limit = 20 } = {}) {
    const facets = [['project_type:mod']];
    if (mcVersion) facets.push([`versions:${mcVersion}`]);
    if (loader && loader !== 'vanilla') facets.push([`categories:${loader}`]);
    // Modrinth 只有英文索引：把「连锁挖矿」这类中文叫法换成英文关键词再搜
    const translated = translateQuery(query);
    const params = new URLSearchParams({
      query: translated.used,
      limit: String(Math.min(30, Math.max(1, Number(limit) || 20))),
      index: 'relevance',
      facets: JSON.stringify(facets),
    });
    const data = await fetchJson(`${MODRINTH}/search?${params}`, { source: 'official' });
    return (data.hits || []).map((h) => ({
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      icon: h.icon_url,
      downloads: h.downloads,
      author: h.author,
      categories: h.categories || [],
      versions: (h.versions || []).slice(-6),
    }));
  }

  async installModrinth(projectId, { mcVersion, loader = 'fabric', installed = new Set(), versionId } = {}) {
    if (!projectId || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('Modrinth 项目 ID 不合法');
    if (installed.has(projectId)) return [];
    installed.add(projectId);
    const { modsDir, indexFile } = this.dirs(versionId);
    const loaders = loader === 'vanilla' ? [] : [loader];
    const params = new URLSearchParams();
    if (loaders.length) params.set('loaders', JSON.stringify(loaders));
    if (mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
    const versions = await fetchJson(`${MODRINTH}/project/${projectId}/version?${params}`, { source: 'official' });
    if (!Array.isArray(versions) || !versions.length) {
      throw new Error(`这个 Mod 没有适配 ${mcVersion || '当前版本'} / ${loader} 的文件`);
    }
    const version = versions[0];
    const file = (version.files || []).find((f) => f.primary) || version.files?.[0];
    if (!file?.url) throw new Error('Mod 文件地址缺失');
    await this.ensure(versionId);
    const base = safeFileName(file.filename || `${projectId}.jar`, `${projectId}.jar`);
    let name = base.toLowerCase().endsWith('.jar') ? base : `${base}.jar`;
    // 同一项目旧版本直接替换
    const index = (await readJson(indexFile, { files: {} })) || { files: {} };
    const oldFiles = [];
    for (const [oldFile, meta] of Object.entries(index.files || {})) {
      if (meta.projectId === projectId) oldFiles.push(oldFile);
    }
    if (await pathExists(path.join(modsDir, name))) {
      name = uniqueName(modsDir, name.replace(/\.jar$/i, ''), '.jar');
    }
    const dest = path.join(modsDir, name);
    await downloadFile(file.url, dest, {
      sha1: file.hashes?.sha1 || null,
      size: file.size || null,
      source: 'official',
      verifyExisting: false,
    });
    index.files[name] = {
      projectId,
      versionId: version.id,
      title: version.name || projectId,
      installedAt: Date.now(),
    };
    // 新文件下载并校验成功后才删旧文件；下载失败时旧 Mod 还在。
    for (const oldFile of oldFiles) {
      if (oldFile !== name) delete index.files[oldFile];
    }
    await writeJsonAtomic(indexFile, index);
    for (const oldFile of oldFiles) {
      if (oldFile !== name) await fsp.rm(path.join(modsDir, oldFile), { force: true }).catch(() => {});
    }
    this.logger.info(`安装 Mod：${version.name || projectId} -> ${name}`);
    const installedFiles = [name];

    for (const dep of version.dependencies || []) {
      if (dep.dependency_type !== 'required') continue;
      try {
        if (dep.project_id) {
          installedFiles.push(
            ...(await this.installModrinth(dep.project_id, { mcVersion, loader, installed, versionId }))
          );
        } else if (dep.version_id) {
          const depVersion = await fetchJson(`${MODRINTH}/version/${dep.version_id}`, { source: 'official' });
          if (depVersion?.project_id) {
            installedFiles.push(
              ...(await this.installModrinth(depVersion.project_id, { mcVersion, loader, installed, versionId }))
            );
          }
        }
      } catch (e) {
        this.logger.warn(`安装前置 Mod 失败：${e.message}`);
      }
    }
    return installedFiles;
  }

  /** 当前版本 / 加载器下，某个 Modrinth 项目可用的版本列表 */
  async compatibleVersions(projectId, { mcVersion = '', loader = 'fabric' } = {}) {
    if (!projectId || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('Modrinth 项目 ID 不合法');
    const params = new URLSearchParams();
    if (loader && loader !== 'vanilla') params.set('loaders', JSON.stringify([loader]));
    if (mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
    const versions = await fetchJson(`${MODRINTH}/project/${projectId}/version?${params}`, { source: 'official' });
    return Array.isArray(versions) ? versions : [];
  }

  /**
   * 用 jar 的 sha1 在 Modrinth 反查项目与版本。
   * 本地手动放进来的 Mod 也能借此查到来源、参与更新检查。
   */
  async identifyProject(file, versionId) {
    const full = this.modPath(file, versionId);
    if (!(await pathExists(full))) return null;
    const hash = await sha1File(full);
    try {
      const data = await fetchJson(`${MODRINTH}/version_file/${hash}?algorithm=sha1`, { source: 'official' });
      if (data && data.project_id) {
        return { projectId: data.project_id, versionId: data.id || '', name: data.name || '' };
      }
    } catch (e) {
      // 404 = Modrinth 上没有这个文件，属于正常情况
      if (!/404/.test(e.message)) throw e;
    }
    return null;
  }

  /**
   * 检查已启用 Mod 的更新。只查 Modrinth 上有记录的；查不到的计入 unidentified。
   * 并发 4 个请求，避免一次打太多。
   */
  async checkUpdates({ mcVersion = '', loader = 'fabric', versionId } = {}) {
    const { indexFile } = this.dirs(versionId);
    const index = (await readJson(indexFile, { files: {} })) || { files: {} };
    const mods = (await this.list(versionId)).filter((m) => m.enabled);
    const result = { updates: [], checked: 0, unidentified: 0, errors: [] };
    const queue = [...mods];

    const worker = async () => {
      for (;;) {
        const mod = queue.shift();
        if (!mod) return;
        const meta = index.files?.[mod.file] || null;
        let projectId = meta?.projectId || mod.projectId || '';
        let currentVersionId = meta?.versionId || '';
        try {
          if (!projectId) {
            const identified = await this.identifyProject(mod.file, versionId);
            if (!identified) {
              result.unidentified += 1;
              continue;
            }
            projectId = identified.projectId;
            currentVersionId = identified.versionId;
          }
          const versions = await this.compatibleVersions(projectId, { mcVersion, loader });
          const latest = pickLatest(versions);
          result.checked += 1;
          if (!latest || latest.id === currentVersionId) continue;
          result.updates.push({
            file: mod.file,
            name: mod.name || mod.file,
            projectId,
            currentVersionId,
            latestVersionId: latest.id,
            latestVersionName: latest.name || latest.version_number || '',
          });
        } catch (e) {
          result.errors.push({ file: mod.file, message: e.message });
        }
      }
    };

    await Promise.all(Array.from({ length: 4 }, () => worker()));
    result.errors = result.errors.slice(0, 20);
    this.logger.info(`Mod 更新检查：${result.checked} 个已查，${result.updates.length} 个可更新`);
    return result;
  }

  /**
   * 把某个已装 Mod 更新到当前版本/加载器下的最新版。
   * 本地文件（索引里没有记录）会在新版下载成功后删掉，避免两份 jar。
   */
  async updateMod(file, { mcVersion = '', loader = 'fabric', versionId } = {}) {
    const { modsDir, indexFile } = this.dirs(versionId);
    const index = (await readJson(indexFile, { files: {} })) || { files: {} };
    const meta = index.files?.[file] || null;
    let projectId = meta?.projectId || '';
    if (!projectId) {
      const identified = await this.identifyProject(file, versionId);
      if (!identified) throw new Error('识别不出这个 Mod 的来源（Modrinth 上没有这个文件），只能手动替换');
      projectId = identified.projectId;
    }
    const latest = pickLatest(await this.compatibleVersions(projectId, { mcVersion, loader }));
    if (!latest) throw new Error('没有找到适配当前版本和加载器的更新');
    const installedFiles = await this.installModrinth(projectId, { mcVersion, loader, versionId });
    const oldPath = path.join(modsDir, file);
    if (!installedFiles.includes(file) && (await pathExists(oldPath))) {
      await fsp.rm(oldPath, { force: true });
    }
    return { file: installedFiles[0] || '', oldFile: file };
  }
}

module.exports = { ModManager, readJarMeta, pickLatest, primaryFile, sha1File };
