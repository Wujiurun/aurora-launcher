'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { CACHE_DIR } = require('../paths');
const { ensureDir, readJson, writeJsonAtomic, pathExists } = require('../util/fs');
const { fetchJsonCached, toOfficialUrl } = require('../util/net');
const { isSafeVersionId } = require('../util/version-id');

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

function libraryKey(name) {
  const base = String(name || '').split('@')[0];
  const parts = base.split(':');
  if (parts.length < 3) return base;
  const [group, artifact, , classifier] = parts;
  return `${group}:${artifact}${classifier ? ':' + classifier : ''}`;
}

function mergeVersion(parent, child) {
  const out = { ...parent, ...child };
  out.id = child.id;
  out.libraries = [];
  const seen = new Set();
  for (const lib of [...(child.libraries || []), ...(parent.libraries || [])]) {
    const key = libraryKey(lib.name) + (lib.natives ? ':native' : '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.libraries.push(lib);
  }
  const pArgs = parent.arguments || {};
  const cArgs = child.arguments || {};
  if (parent.arguments || child.arguments) {
    out.arguments = {
      game: [...(pArgs.game || []), ...(cArgs.game || [])],
      jvm: [...(pArgs.jvm || []), ...(cArgs.jvm || [])],
    };
  } else {
    delete out.arguments;
  }
  out.minecraftArguments = child.minecraftArguments || parent.minecraftArguments;
  out.assetIndex = child.assetIndex || parent.assetIndex;
  out.assets = child.assets || parent.assets;
  out.downloads = child.downloads || parent.downloads;
  out.logging = child.logging || parent.logging;
  out.javaVersion = child.javaVersion || parent.javaVersion;
  return out;
}

class VersionService {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this._manifest = null;
  }

  get gameDir() {
    return this.config.get('gameDir');
  }

  get versionsDir() {
    return path.join(this.gameDir, 'versions');
  }

  versionDir(id) {
    if (!isSafeVersionId(id)) throw new Error(`版本名不合法：${id}`);
    return path.join(this.versionsDir, id);
  }

  profilePath(id) {
    return path.join(this.versionDir(id), `${id}.json`);
  }

  metaPath(id) {
    return path.join(this.versionDir(id), 'aurora.json');
  }

  async manifest(force = false) {
    const cache = path.join(CACHE_DIR, 'meta', 'version_manifest_v2.json');
    const data = await fetchJsonCached(MANIFEST_URL, cache, {
      ttlMs: 10 * 60 * 1000,
      force,
      source: this.config.get('downloadSource'),
    });
    if (!data || !Array.isArray(data.versions)) throw new Error('版本清单格式异常');
    this._manifest = data;
    return data;
  }

  async latest(force = false) {
    const m = await this.manifest(force);
    const release = m.versions.find((v) => v.id === m.latest.release);
    const snapshot = m.versions.find((v) => v.id === m.latest.snapshot);
    return { release, snapshot, latest: m.latest, versions: m.versions };
  }

  async entry(id) {
    const m = await this.manifest();
    const found = m.versions.find((v) => v.id === id);
    if (!found) throw new Error(`找不到版本「${id}」，可能已被 Mojang 移除`);
    // 镜像清单里的版本 URL 可能被改写成镜像域名（缺快照时 404 不回退）——还原成官方 URL 再换源
    const official = found.url ? toOfficialUrl(found.url) : '';
    return official ? { ...found, url: official } : found;
  }

  async getRemoteJson(id) {
    const cache = path.join(CACHE_DIR, 'meta', 'versions', `${id}.json`);
    const entry = await this.entry(id);
    const data = await fetchJsonCached(entry.url, cache, {
      ttlMs: 24 * 60 * 60 * 1000,
      source: this.config.get('downloadSource'),
      race: true,
      timeout: 20000,
    });
    if (!data || !data.id) throw new Error(`版本 JSON 异常：${id}`);
    return data;
  }

  async readInstalledJson(id) {
    const file = this.profilePath(id);
    const data = await readJson(file, null);
    if (data && data.id) return data;
    // 有些启动器会把 JSON 命名成别的，兜底扫一遍目录
    try {
      const entries = await fsp.readdir(this.versionDir(id));
      for (const name of entries) {
        if (!name.endsWith('.json')) continue;
        const alt = await readJson(path.join(this.versionDir(id), name), null);
        if (alt && alt.id) return alt;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  isInstalledSync(id) {
    try {
      return fs.existsSync(this.profilePath(id));
    } catch {
      return false;
    }
  }

  async isInstalled(id) {
    return pathExists(this.profilePath(id));
  }

  /**
   * 合并 inheritsFrom 链，得到可以启动的完整版本对象。
   */
  async resolve(id, { remote = true } = {}) {
    const chain = [];
    const seen = new Set();
    let current = id;
    while (current) {
      if (seen.has(current)) throw new Error(`版本继承出现环：${current}`);
      seen.add(current);
      let json = await this.readInstalledJson(current);
      if (!json && remote) json = await this.getRemoteJson(current);
      if (!json) throw new Error(`版本「${current}」尚未安装`);
      chain.push({ id: current, json });
      current = json.inheritsFrom;
    }

    let merged = { ...chain[chain.length - 1].json };
    for (let i = chain.length - 2; i >= 0; i -= 1) {
      merged = mergeVersion(merged, chain[i].json);
    }
    merged.id = id;

    const jarSource = chain.find((c) => c.json.downloads && c.json.downloads.client);
    merged.clientJarId = jarSource ? jarSource.id : null;
    merged.jar = merged.clientJarId ? path.join(this.versionsDir, merged.clientJarId, `${merged.clientJarId}.jar`) : null;
    merged.inheritsChain = chain.map((c) => c.id);
    return merged;
  }

  async listInstalled() {
    const out = [];
    let entries = [];
    try {
      entries = await fsp.readdir(this.versionsDir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const id = entry.name;
      const profile = await this.readInstalledJson(id);
      if (!profile) continue;
      const meta = await readJson(this.metaPath(id), {});
      let stat = null;
      try {
        stat = await fsp.stat(this.profilePath(id));
      } catch {
        /* ignore */
      }
      const lower = `${id} ${profile.mainClass || ''}`.toLowerCase();
      let loader = meta.loader || 'vanilla';
      if (!meta.loader) {
        if (lower.includes('neoforge')) loader = 'neoforge';
        else if (lower.includes('fabric')) loader = 'fabric';
        else if (lower.includes('quilt')) loader = 'quilt';
        else if (lower.includes('forge')) loader = 'forge';
      }
      out.push({
        id,
        type: profile.type || 'release',
        loader,
        mcVersion: meta.mcVersion || profile.inheritsFrom || id,
        loaderVersion: meta.loaderVersion || '',
        mainClass: profile.mainClass || '',
        inheritsFrom: profile.inheritsFrom || '',
        installedAt: meta.installedAt || (stat ? stat.mtimeMs : 0),
        javaMajor: profile.javaVersion?.majorVersion || null,
      });
    }
    out.sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
    return out;
  }

  async installInfo(id) {
    const meta = await readJson(this.metaPath(id), {});
    return meta;
  }

  async writeMeta(id, meta) {
    const old = await readJson(this.metaPath(id), {});
    await writeJsonAtomic(this.metaPath(id), { ...old, ...meta, updatedAt: Date.now() });
    return { ...old, ...meta };
  }

  async ensureDirFor(id) {
    return ensureDir(this.versionDir(id));
  }
}

module.exports = { VersionService, mergeVersion, MANIFEST_URL, libraryKey };
