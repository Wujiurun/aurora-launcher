'use strict';

/**
 * 资源包 / 光影管理。
 *
 * 位置：<游戏目录>/resourcepacks、<游戏目录>/shaderpacks。
 * 启动器只负责把 zip 放对地方、列出来、删掉；真正启用要在游戏里
 * 「选项 → 资源包」里选，光影则需要 Iris / OptiFine。
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ensureDir, pathExists, safeFileName, uniqueName } = require('../util/fs');
const { fetchJson, downloadFile } = require('../util/net');
const { resolveGameDir } = require('./instances');

const MODRINTH = 'https://api.modrinth.com/v2';

const KINDS = {
  resourcepacks: { label: '资源包', dir: 'resourcepacks', ext: '.zip', projectType: 'resourcepack' },
  shaderpacks: { label: '光影', dir: 'shaderpacks', ext: '.zip', projectType: 'shader' },
};

function kindInfo(kind) {
  const info = KINDS[kind];
  if (!info) throw new Error('未知的资源类型');
  return info;
}

function projectTypeFor(kind) {
  return kindInfo(kind).projectType;
}

/** 从 Modrinth 版本列表里挑第一个带下载文件的（接口按发布时间倒序） */
function pickVersionFile(versions) {
  for (const version of Array.isArray(versions) ? versions : []) {
    const file = (version.files || []).find((f) => f.primary) || version.files?.[0];
    if (file && file.url) return { version, file };
  }
  return null;
}

function cleanFileName(file) {
  const name = String(file || '').trim();
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('文件名不合法');
  }
  return name;
}

class AssetManager {
  constructor({ config, logger, shell }) {
    this.config = config;
    this.logger = logger;
    this.shell = shell;
  }

  dir(kind, versionId) {
    return path.join(resolveGameDir(this.config, versionId), kindInfo(kind).dir);
  }

  filePath(kind, file, versionId) {
    const clean = cleanFileName(file);
    const base = path.resolve(this.dir(kind, versionId));
    const full = path.resolve(base, clean);
    if (full !== path.join(base, clean)) throw new Error('路径不合法');
    return full;
  }

  async ensure(kind, versionId) {
    await ensureDir(this.dir(kind, versionId));
  }

  async list(kind, versionId) {
    const info = kindInfo(kind);
    await this.ensure(kind, versionId);
    let entries = [];
    try {
      entries = await fsp.readdir(this.dir(kind, versionId), { withFileTypes: true });
    } catch {
      return [];
    }
    const out = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (path.extname(entry.name).toLowerCase() !== info.ext) continue;
      let stat;
      try {
        stat = await fsp.stat(path.join(this.dir(kind, versionId), entry.name));
      } catch {
        continue;
      }
      out.push({
        file: entry.name,
        name: entry.name.replace(/\.zip$/i, ''),
        size: stat.size,
        modifiedAt: stat.mtimeMs,
      });
    }
    out.sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name, 'zh-CN'));
    return out;
  }

  async add(kind, files, versionId) {
    kindInfo(kind);
    await this.ensure(kind, versionId);
    const added = [];
    for (const file of files || []) {
      if (!/\.zip$/i.test(file)) continue;
      const stat = await fsp.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      const base = safeFileName(path.basename(file), `${kind}.zip`);
      const name = uniqueName(this.dir(kind, versionId), base.replace(/\.zip$/i, ''), '.zip');
      await fsp.copyFile(file, path.join(this.dir(kind, versionId), name));
      added.push(name);
    }
    return added;
  }

  async remove(kind, file, versionId) {
    const full = this.filePath(kind, file, versionId);
    if (!(await pathExists(full))) throw new Error('文件不存在');
    if (this.shell?.trashItem) await this.shell.trashItem(full);
    else await fsp.rm(full, { force: true });
    return true;
  }

  async open(kind, versionId) {
    await this.ensure(kind, versionId);
    return this.shell.openPath(this.dir(kind, versionId));
  }

  /** 在 Modrinth 搜索资源包 / 光影 */
  async searchModrinth(kind, { query = '', mcVersion = '', limit = 12 } = {}) {
    const facets = [[`project_type:${projectTypeFor(kind)}`]];
    if (mcVersion) facets.push([`versions:${mcVersion}`]);
    const params = new URLSearchParams({
      query: query || '',
      limit: String(Math.min(20, Math.max(1, Number(limit) || 12))),
      index: 'relevance',
      facets: JSON.stringify(facets),
    });
    const data = await fetchJson(`${MODRINTH}/search?${params}`, { source: 'official' });
    return (data.hits || []).map((h) => ({
      projectId: h.project_id,
      title: h.title,
      description: h.description,
      icon: h.icon_url,
      downloads: h.downloads,
      author: h.author,
    }));
  }

  /** 安装 Modrinth 上的资源包 / 光影（下载 zip 到对应目录） */
  async installModrinth(kind, projectId, { mcVersion = '', versionId } = {}) {
    const info = kindInfo(kind);
    if (!projectId || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('Modrinth 项目 ID 不合法');
    const params = new URLSearchParams();
    if (mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
    const versions = await fetchJson(`${MODRINTH}/project/${projectId}/version?${params}`, { source: 'official' });
    const picked = pickVersionFile(versions);
    if (!picked) throw new Error(`这个项目没有适配 ${mcVersion || '当前版本'} 的文件`);
    await this.ensure(kind, versionId);
    const base = safeFileName(picked.file.filename || `${projectId}.zip`, `${projectId}.zip`);
    const name = uniqueName(this.dir(kind, versionId), base.replace(/\.zip$/i, ''), info.ext);
    await downloadFile(picked.file.url, path.join(this.dir(kind, versionId), name), {
      sha1: picked.file.hashes?.sha1 || null,
      size: picked.file.size || null,
      source: 'official',
      verifyExisting: false,
    });
    return { file: name, title: picked.version.name || '', version: picked.version.version_number || '' };
  }
}

module.exports = { AssetManager, KINDS, kindInfo, projectTypeFor, pickVersionFile, cleanFileName };
