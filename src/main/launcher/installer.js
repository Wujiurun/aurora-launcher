'use strict';

const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const path = require('path');
const { EventEmitter } = require('events');
const AdmZip = require('adm-zip');
const { CACHE_DIR } = require('../paths');
const {
  ensureDir,
  pathExists,
  readJson,
  writeJsonAtomic,
  mavenToPath,
  assertInside,
  rmrf,
  formatBytes,
} = require('../util/fs');
const { fetchJson, downloadFile, TaskPool } = require('../util/net');
const { detect: detectAria2, createEngine: createAria2Engine } = require('./aria2');
const { evaluateRules, OS_NAME, ARCH } = require('./rules');
const { isSafeVersionId } = require('../util/version-id');

const FABRIC_META = 'https://meta.fabricmc.net/v2';
const FORGE_PROMOS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const NEOFORGE_VERSIONS = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';

/** 可取消的安装任务：每一段耗时操作前后都检查一次，并把它传给下载器。 */
function throwIfAborted(signal) {
  if (signal?.aborted) throw new Error('已取消');
}

function javaMajorForMc(mcVersion) {
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(mcVersion || '');
  if (!m) return 21;
  const minor = Number(m[1]);
  const patch = Number(m[2] || 0);
  if (minor >= 21) return 21;
  if (minor === 20 && patch >= 5) return 21;
  if (minor >= 18) return 17;
  if (minor === 17) return 17;
  return 8;
}

function nativeClassifier(lib) {
  if (!lib.natives) return null;
  // 官方 1.12 及更早的版本清单里键名是 `windows` / `linux` / `osx`；
  // 有些第三方清单则写成 `natives-windows` 这种带前缀的，两种都认。
  let value = lib.natives[OS_NAME] || lib.natives[`natives-${OS_NAME}`];
  if (!value) return null;
  const bits = ARCH === 'x86_64' ? '64' : ARCH === 'arm64' ? 'arm64' : '32';
  value = value.replace('${arch}', bits);
  return value;
}


/** 目录指纹：文件数 + 总字节。用于判断 natives 输出目录有没有被清空/删文件（杀软、手工清理）。 */
async function dirSignature(dir) {
  let files = 0;
  let bytes = 0;
  const walk = async (d) => {
    let entries = [];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.extracted.json' || e.name.startsWith('.extracted.json.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        files += 1;
        try {
          bytes += (await fsp.stat(p)).size;
        } catch {
          /* 统计失败就当 0，最多导致多解压一次 */
        }
      }
    }
  };
  await walk(dir);
  return { files, bytes };
}

class Installer extends EventEmitter {
  constructor({ config, logger, versions, java }) {
    super();
    this.config = config;
    this.logger = logger;
    this.versions = versions;
    this.java = java;
    this._lastEmit = 0;
    this.running = false;
    this._aria2Promise = null;
  }

  /**
   * 可选的外部下载引擎（aria2）。
   * auto：检测到就用，失败由 TaskPool 回退内置；builtin：从不使用。
   */
  async downloadEngine() {
    const mode = this.config.get('downloadEngine') || 'auto';
    if (mode === 'builtin') return null;
    if (!this._aria2Promise) {
      this._aria2Promise = (async () => {
        const gameDir = this.gameDir || '';
        const found = await detectAria2({
          configPath: this.config.get('aria2Path') || '',
          dataRoot: gameDir ? path.dirname(gameDir) : '',
          installDir: process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath || ''),
          resourcesPath: process.resourcesPath || '',
        }).catch(() => null);
        if (!found) {
          if (mode === 'aria2') this.logger.warn('设置里指定了 aria2，但没有找到可用的 aria2c');
          return null;
        }
        this.logger.info(`下载引擎：aria2 ${found.version}（${found.path}）`);
        return createAria2Engine({ exePath: found.path, version: found.version, logger: this.logger });
      })();
    }
    return this._aria2Promise;
  }

  get gameDir() {
    return this.config.get('gameDir');
  }

  get librariesDir() {
    return path.join(this.gameDir, 'libraries');
  }

  get assetsDir() {
    return path.join(this.gameDir, 'assets');
  }

  progress(data) {
    const now = Date.now();
    const force = data.percent >= 100 || data.percent === 0;
    if (!force && now - this._lastEmit < 80) return;
    this._lastEmit = now;
    this.emit('progress', data);
  }

  async installVanilla(id, { force = false, signal = null } = {}) {
    if (!isSafeVersionId(id)) throw new Error('版本名不合法');
    throwIfAborted(signal);
    this.progress({ phase: 'meta', percent: 0, label: `正在获取 ${id} 的版本信息…` });
    const json = await this.versions.getRemoteJson(id);
    if (!json.downloads?.client) throw new Error(`版本 ${id} 没有客户端下载信息`);

    const dir = this.versions.versionDir(id);
    await ensureDir(dir);
    const existing = await this.versions.readInstalledJson(id);
    if (existing && !force) {
      this.logger.info(`版本 ${id} 已存在，检查文件完整性`);
    } else {
      await writeJsonAtomic(path.join(dir, `${id}.json`), json);
      await this.versions.writeMeta(id, {
        loader: 'vanilla',
        mcVersion: id,
        installedAt: Date.now(),
      });
    }

    const client = json.downloads.client;
    const clientPath = path.join(dir, `${id}.jar`);
    const source = this.config.get('downloadSource');
    this.progress({ phase: 'client', percent: 3, label: '正在下载客户端主文件…' });
    await downloadFile(client.url, clientPath, {
      sha1: client.sha1,
      size: client.size,
      source,
      signal,
      verifyExisting: true,
      onProgress: (p) => {
        const percent = p.total ? 3 + (p.received / p.total) * 7 : 5;
        this.progress({
          phase: 'client',
          percent,
          label: `下载客户端 · ${formatBytes(p.received)}${p.total ? '/' + formatBytes(p.total) : ''}`,
        });
      },
    });

    throwIfAborted(signal);
    await this.ensureReady(id, { signal });
    return id;
  }

  async installFabric(mcId, { loaderVersion = '', force = false, signal = null } = {}) {
    throwIfAborted(signal);
    this.progress({ phase: 'meta', percent: 0, label: `正在查询 Fabric Loader（${mcId}）…` });
    let loader = loaderVersion;
    if (!loader) {
      const list = await fetchJson(`${FABRIC_META}/versions/loader/${encodeURIComponent(mcId)}`, {
        source: this.config.get('downloadSource'),
      });
      if (!Array.isArray(list) || !list.length) throw new Error(`Fabric 不支持 Minecraft ${mcId}`);
      const stable = list.find((x) => x.loader && x.loader.stable);
      loader = (stable || list[0]).loader.version;
    }
    const profile = await fetchJson(
      `${FABRIC_META}/versions/loader/${encodeURIComponent(mcId)}/${encodeURIComponent(loader)}/profile/json`,
      { source: this.config.get('downloadSource') }
    );
    if (!profile || !profile.id) throw new Error('Fabric 安装配置获取失败');
    const id = profile.id;

    if (!(await this.versions.isInstalled(mcId))) {
      this.logger.info(`安装 Fabric 前先安装原版 ${mcId}`);
      await this.installVanilla(mcId, { signal });
    } else {
      await this.ensureReady(mcId, { signal }).catch((e) => {
        if (signal?.aborted) throw e;
        this.logger.warn(`原版 ${mcId} 检查失败：${e.message}`);
      });
    }
    throwIfAborted(signal);

    const dir = this.versions.versionDir(id);
    await ensureDir(dir);
    await writeJsonAtomic(path.join(dir, `${id}.json`), profile);
    await this.versions.writeMeta(id, {
      loader: 'fabric',
      loaderVersion: loader,
      mcVersion: mcId,
      installedAt: Date.now(),
    });

    await this.ensureReady(id, { signal });
    this.progress({ phase: 'done', percent: 100, label: `Fabric ${loader} 安装完成` });
    return id;
  }

  async installForge(mcId, { loaderVersion = '', force = false, signal = null } = {}) {
    throwIfAborted(signal);
    this.progress({ phase: 'meta', percent: 0, label: `正在查询 Forge（${mcId}）…` });
    let forgeVersion = loaderVersion;
    if (!forgeVersion) {
      const promos = await fetchJson(FORGE_PROMOS, { source: this.config.get('downloadSource') });
      const promosMap = promos.promos || {};
      forgeVersion = promosMap[`${mcId}-recommended`] || promosMap[`${mcId}-latest`];
      if (!forgeVersion) throw new Error(`Minecraft ${mcId} 没有可用的 Forge 版本`);
    }

    if (!(await this.versions.isInstalled(mcId))) {
      await this.installVanilla(mcId, { signal });
    }
    throwIfAborted(signal);
    const vanilla = await this.versions.resolve(mcId);
    const javaInfo = await this.java.ensure(vanilla.javaVersion?.majorVersion || javaMajorForMc(mcId), {
      onProgress: (p) => this.progress(p),
    });

    const installerName = `forge-${mcId}-${forgeVersion}-installer.jar`;
    const installerPath = path.join(CACHE_DIR, 'forge', installerName);
    const urls = [
      `https://maven.minecraftforge.net/net/minecraftforge/forge/${mcId}-${forgeVersion}/${installerName}`,
      `https://files.minecraftforge.net/maven/net/minecraftforge/forge/${mcId}-${forgeVersion}/${installerName}`,
    ];
    this.progress({ phase: 'forge', percent: 4, label: `正在下载 Forge ${forgeVersion} 安装器…` });
    let downloaded = false;
    let lastErr = null;
    for (const url of urls) {
      try {
        await downloadFile(url, installerPath, {
          source: this.config.get('downloadSource'),
          signal,
          onProgress: (p) => {
            const percent = p.total ? 4 + (p.received / p.total) * 16 : 10;
            this.progress({ phase: 'forge', percent, label: `下载 Forge 安装器 · ${formatBytes(p.received)}` });
          },
        });
        downloaded = true;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!downloaded) throw new Error(`Forge 安装器下载失败：${lastErr?.message || '未知错误'}`);

    throwIfAborted(signal);
    this.progress({ phase: 'forge', percent: 22, label: '正在运行 Forge 安装器（可能需要几分钟）…' });
    await ensureDir(this.librariesDir);
    await this._ensureLauncherProfiles();
    const code = await this._runForgeInstaller(javaInfo.path, installerPath, mcId, signal);
    throwIfAborted(signal);
    if (code !== 0) throw new Error(`Forge 安装器退出码 ${code}，请查看日志`);

    // 找到安装器写出来的版本目录
    const installed = await this.versions.listInstalled();
    const candidates = installed
      .filter((v) => v.inheritsFrom === mcId && /forge/i.test(v.id))
      .sort((a, b) => b.installedAt - a.installedAt);
    if (!candidates.length) {
      // 安装器刚写完的 JSON 可能还没有 mtime 元数据，直接扫目录
      const dirs = await fsp.readdir(this.versions.versionsDir).catch(() => []);
      for (const name of dirs) {
        if (!/forge/i.test(name)) continue;
        const json = await readJson(path.join(this.versions.versionsDir, name, `${name}.json`), null);
        if (json && json.inheritsFrom === mcId) candidates.push({ id: name });
      }
    }
    if (!candidates.length) throw new Error('Forge 安装器没有生成版本，请查看日志');
    const id = candidates[0].id;
    await this.versions.writeMeta(id, {
      loader: 'forge',
      loaderVersion: forgeVersion,
      mcVersion: mcId,
      installedAt: Date.now(),
    });
    await this.ensureReady(id, { signal });
    this.progress({ phase: 'done', percent: 100, label: `Forge ${forgeVersion} 安装完成` });
    return id;
  }

  async _ensureLauncherProfiles() {
    const file = path.join(this.gameDir, 'launcher_profiles.json');
    if (await pathExists(file)) return;
    await ensureDir(this.gameDir);
    await writeJsonAtomic(file, {
      profiles: {},
      settings: {
        enableSnapshots: false,
        enableAdvanced: false,
        keepLauncherOpen: false,
        showGameLog: false,
        showMenu: false,
        soundOn: false,
      },
      version: 3,
    });
  }

  _runForgeInstaller(javaExe, installer, mcId, signal = null) {
    const { spawn } = require('child_process');
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('已取消'));
        return;
      }
      const args = ['-jar', installer, '--installClient', this.gameDir];
      this.logger.info(`运行 Forge 安装器：${javaExe} ${args.join(' ')}`);
      const child = spawn(javaExe, args, {
        cwd: this.gameDir,
        windowsHide: true,
        env: { ...process.env, JAVA_HOME: path.dirname(path.dirname(javaExe)) },
      });
      let buffer = '';
      const onData = (d) => {
        buffer += d.toString();
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          this.logger.info(`[Forge] ${line}`);
          this.emit('log', { source: 'forge', line });
          const m = /(\d{1,3})%/.exec(line);
          if (m) {
            this.progress({
              phase: 'forge',
              percent: Math.min(94, 22 + Number(m[1]) * 0.72),
              label: `Forge 安装中 · ${line.slice(0, 80)}`,
            });
          }
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', reject);
      const onAbort = () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) reject(new Error('已取消'));
        else resolve(code ?? 1);
      });
    });
  }

  /**
   * 补全一个已安装版本所需的全部文件（client jar / libraries / assets / natives / log config）。
   */
  async ensureReady(id, { force = false, signal = null } = {}) {
    throwIfAborted(signal);
    const resolved = await this.versions.resolve(id);
    await ensureDir(this.versions.versionDir(id));
    await ensureDir(this.librariesDir);
    await ensureDir(this.assetsDir);

    // 1. 客户端 jar
    if (resolved.downloads?.client && resolved.clientJarId) {
      const jarPath = path.join(
        this.versions.versionsDir,
        resolved.clientJarId,
        `${resolved.clientJarId}.jar`
      );
    this.progress({ phase: 'client', percent: 2, label: '正在寻找本机客户端主文件…' });
      await downloadFile(resolved.downloads.client.url, jarPath, {
        sha1: resolved.downloads.client.sha1,
        size: resolved.downloads.client.size,
        source: this.config.get('downloadSource'),
        signal,
        verifyExisting: force,
        onProgress: (p) => {
          const percent = p.total ? 2 + (p.received / p.total) * 6 : 4;
          this.progress({ phase: 'client', percent, label: `下载客户端 · ${formatBytes(p.received)}` });
        },
      });
    } else if (!resolved.jar) {
      throw new Error(`版本 ${id} 找不到客户端 jar 来源`);
    }

    // 2. 库文件 + natives
    const downloadSource = this.config.get('downloadSource') || 'auto';
    const { jobs, natives } = this._collectLibraries(resolved, downloadSource, signal);
    throwIfAborted(signal);
    this.progress({ phase: 'libraries', percent: 10, label: `正在寻找本机 ${jobs.length} 个库文件…` });
    const pool = new TaskPool(this.config.get('downloadConcurrency'), {
      aria2: await this.downloadEngine(),
    });
    if (jobs.length) {
      await pool.run(jobs, {
        label: '下载依赖库',
        onProgress: (p) => {
          this.progress({
            phase: 'libraries',
            percent: 10 + (p.percent / 100) * 42,
            label: `下载依赖库 ${p.done}/${p.total}`,
            detail: p,
          });
        },
      });
    }
    throwIfAborted(signal);
    if (natives.length) {
      this.progress({ phase: 'natives', percent: 54, label: '解压本地库…' });
      await this._extractNatives(id, natives);
    }

    // 3. 资源文件
    await this._ensureAssets(resolved, downloadSource, signal);
    throwIfAborted(signal);

    // 4. 日志配置
    if (resolved.logging?.client?.file) {
      const logFile = path.join(this.assetsDir, 'log_configs', resolved.logging.client.file.id);
      await ensureDir(path.dirname(logFile));
      await downloadFile(resolved.logging.client.file.url, logFile, {
        sha1: resolved.logging.client.file.sha1,
        size: resolved.logging.client.file.size,
        source: this.config.get('downloadSource'),
        signal,
      }).catch((e) => {
        if (signal?.aborted) throw e;
        this.logger.warn(`日志配置下载失败：${e.message}`);
      });
    }

    await this.versions.writeMeta(id, { lastReadyAt: Date.now() });
    this.progress({ phase: 'done', percent: 100, label: '游戏文件检查完成' });
    return resolved;
  }

  _collectLibraries(resolved, source = this.config.get('downloadSource') || 'auto', signal = null) {
    const jobs = [];
    const natives = [];
    const features = { has_custom_resolution: true, has_quick_plays_support: true };
    const seen = new Set();
    for (const lib of resolved.libraries || []) {
      if (!lib || !lib.name) continue;
      if (!evaluateRules(lib.rules, features)) continue;
      const classifier = nativeClassifier(lib);
      let artifact = lib.downloads?.artifact;
      let relPath = artifact?.path || mavenToPath(lib.name);
      let url = artifact?.url;
      if (!url) {
        const base = lib.url || 'https://libraries.minecraft.net/';
        url = base.replace(/\/?$/, '/') + relPath.replace(/\\/g, '/');
      }
      // 有些官方库只有 natives classifiers、没有主 jar（例如 1.8~1.12 的
      // net.java.jinput:jinput-platform:2.0.5）。这时不能按 Maven 坐标去拼
      // jinput-platform-2.0.5.jar —— 官方源上根本没有这个文件（404 BlobNotFound）。
      const classifierOnly = !artifact && Boolean(lib.downloads?.classifiers) && !lib.url;
      if (!classifierOnly && !seen.has(relPath)) {
        seen.add(relPath);
        jobs.push({
          url,
          dest: assertInside(this.librariesDir, path.join(this.librariesDir, relPath), '依赖库'),
          sha1: artifact?.sha1 || null,
          size: artifact?.size || null,
          source,
          signal,
        });
      }
      if (classifier) {
        const nativeArtifact = lib.downloads?.classifiers?.[classifier];
        const nativePath = nativeArtifact?.path || mavenToPath(`${lib.name}:${classifier}`);
        const nativeUrl =
          nativeArtifact?.url ||
          (lib.url || 'https://libraries.minecraft.net/').replace(/\/?$/, '/') +
            nativePath.replace(/\\/g, '/');
        if (!seen.has(nativePath)) {
          seen.add(nativePath);
          jobs.push({
            url: nativeUrl,
            dest: assertInside(this.librariesDir, path.join(this.librariesDir, nativePath), '本地库'),
            sha1: nativeArtifact?.sha1 || null,
            size: nativeArtifact?.size || null,
            source,
            signal,
          });
        }
        natives.push({ path: nativePath, extract: lib.extract || {} });
      }
    }
    return { jobs, natives };
  }

  async _extractNatives(id, natives) {
    const target = path.join(this.versions.versionDir(id), 'natives');
    // 原来每次启动都 rmrf + 全量解压（同类问题：重复干活）。用「输入库指纹 + 输出目录指纹」判要不要重解压。
    const stampFile = path.join(target, '.extracted.json');
    const parts = [];
    for (const native of natives) {
      const jar = path.join(this.librariesDir, native.path);
      let st = null;
      try {
        st = await fsp.stat(jar);
      } catch {
        /* 缺失也进指纹：补上后要重解压 */
      }
      const excludes = (native.extract?.exclude || ['META-INF/']).join(',');
      parts.push(st ? `${native.path}|${st.size}|${Math.trunc(st.mtimeMs)}|${excludes}` : `${native.path}|missing|${excludes}`);
    }
    const stamp = crypto.createHash('sha1').update(`${id}\n${parts.join('\n')}`).digest('hex');
    const prev = await readJson(stampFile, null);
    const outSig = await dirSignature(target);
    if (prev?.stamp === stamp && prev.files === outSig.files && prev.bytes === outSig.bytes && outSig.files > 0) {
      this.logger.info(`natives 未变化，跳过解压：${id}（${natives.length} 个本地库，${outSig.files} 个文件）`);
      return;
    }
    await rmrf(target);
    await ensureDir(target);
    for (const native of natives) {
      const jar = path.join(this.librariesDir, native.path);
      if (!(await pathExists(jar))) continue;
      let zip;
      try {
        zip = new AdmZip(jar);
      } catch (e) {
        this.logger.warn(`无法读取本地库 ${native.path}：${e.message}`);
        continue;
      }
      const excludes = native.extract?.exclude || ['META-INF/'];
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const name = entry.entryName.replace(/\\/g, '/');
        if (excludes.some((ex) => name.startsWith(ex))) continue;
        const dest = path.join(target, name);
        if (!dest.startsWith(path.resolve(target) + path.sep)) continue;
        await ensureDir(path.dirname(dest));
        await fsp.writeFile(dest, entry.getData());
      }
    }
    const written = await dirSignature(target);
    await writeJsonAtomic(stampFile, { stamp, at: Date.now(), libraries: natives.length, files: written.files, bytes: written.bytes });
  }

  async _ensureAssets(resolved, source = this.config.get('downloadSource') || 'auto', signal = null) {
    throwIfAborted(signal);
    const indexInfo = resolved.assetIndex;
    if (!indexInfo?.id || !indexInfo?.url) return;
    const indexDir = path.join(this.assetsDir, 'indexes');
    const indexFile = path.join(indexDir, `${indexInfo.id}.json`);
    await ensureDir(indexDir);
    this.progress({ phase: 'assets', percent: 56, label: '下载资源索引…' });
    await downloadFile(indexInfo.url, indexFile, {
      sha1: indexInfo.sha1,
      size: indexInfo.size,
      source,
      signal,
    });
    const index = await readJson(indexFile, null);
    if (!index || !index.objects) throw new Error('资源索引损坏');
    const objects = Object.entries(index.objects);
    const jobs = [];
    let totalBytes = 0;
    for (const [name, obj] of objects) {
      if (!obj || !obj.hash) continue;
      const rel = path.join(obj.hash.slice(0, 2), obj.hash);
      totalBytes += Number(obj.size) || 0;
      jobs.push({
        url: `https://resources.download.minecraft.net/${obj.hash.slice(0, 2)}/${obj.hash}`,
        dest: path.join(this.assetsDir, 'objects', rel),
        sha1: obj.hash,
        size: obj.size,
        source,
        signal,
        _name: name,
      });
    }
    this.progress({
      phase: 'assets',
      percent: 58,
        label: `正在寻找本机 ${jobs.length} 个游戏资源（${formatBytes(totalBytes)}）…`,
    });
    const pool = new TaskPool(this.config.get('downloadConcurrency'), {
      aria2: await this.downloadEngine(),
    });
    if (jobs.length) {
      await pool.run(jobs, {
        label: '下载游戏资源',
        onProgress: (p) => {
          this.progress({
            phase: 'assets',
            percent: 58 + (p.percent / 100) * 37,
            label: `下载游戏资源 ${p.done}/${p.total} · ${formatBytes(p.bytes)}`,
            detail: p,
          });
        },
      });
    }
    throwIfAborted(signal);

    // 老版本需要把资源平铺到 virtual/ 或 resources/
    if (index.virtual || index.map_to_resources) {
      const base = index.virtual
        ? path.join(this.assetsDir, 'virtual', indexInfo.id)
        : path.join(this.gameDir, 'resources');
      this.progress({ phase: 'assets', percent: 96, label: '整理旧版资源目录…' });
      await ensureDir(base);
      for (const [name, obj] of objects) {
        const src = path.join(this.assetsDir, 'objects', obj.hash.slice(0, 2), obj.hash);
        const dest = path.join(base, ...name.split('/'));
        if (!dest.startsWith(path.resolve(base) + path.sep)) continue;
        await ensureDir(path.dirname(dest));
        if (!(await pathExists(dest))) {
          await fsp.copyFile(src, dest).catch(() => {});
        }
      }
    }
  }

  async installNeoForge(mcId, { loaderVersion = '' } = {}) {
    this.progress({ phase: 'meta', percent: 0, label: `正在查询 NeoForge（${mcId}）…` });
    let version = loaderVersion;
    if (!version) {
      const data = await fetchJson(NEOFORGE_VERSIONS, { source: this.config.get('downloadSource') });
      const versions = (data.versions || []).filter((v) => v.startsWith(`${mcId.split('.').slice(1).join('.')}.`));
      if (!versions.length) throw new Error(`Minecraft ${mcId} 没有可用的 NeoForge 版本`);
      version = versions[versions.length - 1];
    }
    throw new Error(`NeoForge 安装暂未启用（${version}），请先用 Fabric 或 Forge`);
  }
}

module.exports = { Installer, javaMajorForMc, nativeClassifier };
