'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const { RUNTIME_DIR, DATA_DIR } = require('../paths');
const platform = require('../platform');
const { ensureDir, pathExists, rmrf, formatBytes } = require('../util/fs');
const { downloadFile } = require('../util/net');

const ADOPTIUM_API = 'https://api.adoptium.net/v3/assets/latest';

function parseJavaVersion(text) {
  let version = null;
  const quoted = /version\s+"([^"]+)"/i.exec(text);
  if (quoted) version = quoted[1];
  if (!version) {
    const openjdk = /openjdk\s+([0-9][^\s]*)/i.exec(text);
    if (openjdk) version = openjdk[1];
  }
  if (!version) return null;
  const parts = version.split(/[._+\-]/);
  let major;
  if (parts[0] === '1' && parts.length > 1) {
    // 1.8.0_392 -> 8
    major = Number(parts[1]);
  } else {
    major = Number(parts[0]);
  }
  if (!Number.isFinite(major)) return null;
  return {
    major,
    minor: Number(parts[2]) || 0,
    version,
    raw: text.trim(),
  };
}

function runCapture(exe, args, timeout = 8000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ ok: false, error: e.message });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }, timeout);
    child.stdout.on('data', (d) => {
      out += d.toString();
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, out, err, text: `${out}\n${err}` });
    });
  });
}

async function inspectJava(exe) {
  if (!exe) return null;
  let file = String(exe).replace(/^"|"$/g, '');
  try {
    if (!fs.statSync(file).isFile()) {
      file = path.join(file, 'bin', platform.JAVA_BIN);
    }
  } catch {
    return null;
  }
  if (!fs.existsSync(file)) return null;
  const res = await runCapture(file, ['-version']);
  if (!res.ok && !res.text) return null;
  const parsed = parseJavaVersion(res.text);
  if (!parsed) return null;
  return {
    path: file,
    major: parsed.major,
    version: parsed.raw.split(/\r?\n/)[0],
    arch: /64-Bit/i.test(res.text) ? 'x64' : /32-Bit/i.test(res.text) ? 'x86' : 'unknown',
  };
}

function candidatePaths() {
  const list = [];
  const envPath = process.env.JAVA_HOME;
  if (envPath) list.push(envPath);
  const onPath = platform.findOnPath(platform.JAVA_BIN);
  if (onPath) list.push(path.dirname(path.dirname(onPath))); // <jdk>/bin/java → <jdk>
  for (const root of platform.javaRoots()) {
    if (!root || !fs.existsSync(root)) continue;
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) list.push(path.join(root, entry.name));
      }
    } catch {
      /* ignore */
    }
  }
  return list;
}


class JavaManager {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this._cache = new Map();
    this._detected = null;
    this._detectedAt = 0;
  }

  runtimeDir(major) {
    return path.join(RUNTIME_DIR, `jre-${major}`);
  }

  runtimeJava(major) {
    return path.join(this.runtimeDir(major), 'bin', platform.JAVA_BIN);
  }

  invalidate() {
    this._detected = null;
    this._detectedAt = 0;
  }

  async detectAll() {
    if (this._detected && Date.now() - this._detectedAt < 60 * 1000) return this._detected;
    const candidates = [];
    const seen = new Set();
    const addCandidate = (p) => {
      if (!p) return;
      const key = String(p).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push(p);
    };
    addCandidate(this.config.get('javaPath'));
    for (const p of candidatePaths()) addCandidate(p);
    for (const major of [8, 17, 21, 25]) {
      if (fs.existsSync(this.runtimeJava(major))) addCandidate(this.runtimeJava(major));
    }
    const out = [];
    // 限制并发，避免一次拉起十几个 JVM
    for (let i = 0; i < candidates.length; i += 4) {
      const chunk = await Promise.all(candidates.slice(i, i + 4).map((p) => inspectJava(p)));
      for (const info of chunk) if (info) out.push(info);
    }
    this._detected = out;
    this._detectedAt = Date.now();
    return out;
  }

  async pickFor(major) {
    const configured = this.config.get('javaPath');
    if (configured) {
      const info = await inspectJava(configured);
      if (info && this._compatible(info.major, major)) return info;
      if (info) this.logger.warn(`配置的 Java ${info.major} 与所需 Java ${major} 不兼容，将自动选择`);
    }
    const runtime = this.runtimeJava(major);
    if (fs.existsSync(runtime)) {
      const info = await inspectJava(runtime);
      if (info) return info;
    }
    // 优先找最接近的版本
    const all = await this.detectAll();
    const compatible = all
      .filter((j) => this._compatible(j.major, major))
      .sort((a, b) => Math.abs(a.major - major) - Math.abs(b.major - major));
    if (compatible.length) return compatible[0];
    return null;
  }

  _compatible(actual, required) {
    if (required <= 8) return actual === 8 || actual === 1.8;
    if (actual < required) return false;
    // 太新的 Java 对老 Forge 不一定友好，允许到 required + 8
    return actual <= required + 8;
  }

  async ensure(major, { onProgress } = {}) {
    const found = await this.pickFor(major);
    if (found) return found;
    this.logger.info(`未找到合适的 Java ${major}，开始自动下载 Temurin JRE`);
    if (onProgress) onProgress({ phase: 'java', percent: 0, label: `正在准备 Java ${major}…` });
    const info = await this.downloadRuntime(major, onProgress);
    this._cache.set(major, info);
    return info;
  }

  async downloadRuntime(major, onProgress) {
    // Adoptium 的 os/arch 取值：Windows → windows/x64，Linux → linux/x64（arm64 → aarch64）
    const adoptiumOs = platform.isWin ? 'windows' : platform.isMac ? 'mac' : 'linux';
    const adoptiumArch = process.arch === 'arm64' ? 'aarch64' : 'x64';
    const api = `${ADOPTIUM_API}/${major}/hotspot?architecture=${adoptiumArch}&image_type=jre&os=${adoptiumOs}&vendor=eclipse`;
    let assets = null;
    try {
      assets = await fetchJson(api);
    } catch (e) {
      throw new Error(`获取 Java ${major} 下载信息失败：${e.message}`);
    }
    if (!Array.isArray(assets) || !assets.length) {
      // 某些版本没有 JRE，退回 JDK
      const jdkApi = `${ADOPTIUM_API}/${major}/hotspot?architecture=${adoptiumArch}&image_type=jdk&os=${adoptiumOs}&vendor=eclipse`;
      assets = await fetchJson(jdkApi);
    }
    const asset = Array.isArray(assets) ? assets[0] : null;
    const pkg = asset?.binary?.package;
    if (!pkg?.link) throw new Error(`Adoptium 没有提供 Java ${major} 的 ${adoptiumOs}/${adoptiumArch} 包`);
    const isTar = /\.tar\.gz$|\.tgz$/i.test(String(pkg.name || '')) || adoptiumOs !== 'windows';
    const zipPath = path.join(DATA_DIR, 'cache', 'java', pkg.name || `jre-${major}.${isTar ? 'tar.gz' : 'zip'}`);
    await ensureDir(path.dirname(zipPath));
    this.logger.info(`下载 Java ${major}：${pkg.link}（${formatBytes(pkg.size)}）`);
    const started = Date.now();
    // 注意：包名以 "OpenJDK" 开头，不能直接匹配 /jdk/i，否则 JRE 也会被当成 JDK
    const kind = /jdk/i.test(String(pkg.name || '').replace(/^OpenJDK/i, '')) ? 'jdk' : 'jre';
    const mirrorArch = adoptiumArch === 'aarch64' ? 'aarch64' : 'x64';
    const packageName = encodeURIComponent(pkg.name || '');
    // 南大 NJU、南阳理工 NYIST、清华 TUNA 都镜像 Adoptium；
    // 2026-12-16 本机关代理实测 4MB Range：NJU 5.8MB/s、NYIST 2.5MB/s、TUNA 1.0MB/s，
    // 所以按这个顺序尝试，全部失败再回退 GitHub 官方。
    const mirrorUrls = [];
    if (/^OpenJDK/i.test(pkg.name || '')) {
      mirrorUrls.push(
        `https://mirrors.nju.edu.cn/adoptium/${major}/${kind}/${mirrorArch}/${adoptiumOs}/${packageName}`
      );
      mirrorUrls.push(
        `https://mirrors.nyist.edu.cn/Adoptium/${major}/${kind}/${mirrorArch}/${adoptiumOs}/${packageName}`
      );
      mirrorUrls.push(
        `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${major}/${kind}/${mirrorArch}/${adoptiumOs}/${packageName}`
      );
    }
    mirrorUrls.push(pkg.link);
    const primaryUrl = mirrorUrls[0];
    await downloadFile(primaryUrl, zipPath, {
      sha1: null,
      size: pkg.size || null,
      source: 'official',
      alternates: mirrorUrls.slice(1),
      verifyExisting: false,
      onProgress: (p) => {
        if (!onProgress) return;
        const percent = p.total ? Math.min(80, (p.received / p.total) * 80) : 10;
        const speed = p.received / Math.max(0.3, (Date.now() - started) / 1000);
        onProgress({
          phase: 'java',
          percent,
          label: `下载 Java ${major} · ${formatBytes(p.received)}${p.total ? '/' + formatBytes(p.total) : ''} · ${formatBytes(speed)}/s`,
        });
      },
    });
    // Adoptium 接口给的是 SHA256，downloadFile 只做 SHA1，这里单独校验
    if (pkg.checksum) {
      const crypto = require('crypto');
      const actual = await new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        const s = fs.createReadStream(zipPath);
        s.on('data', (d) => h.update(d));
        s.on('error', reject);
        s.on('end', () => resolve(h.digest('hex')));
      });
      if (actual.toLowerCase() !== String(pkg.checksum).toLowerCase()) {
        await rmrf(zipPath);
        throw new Error('Java 安装包 SHA256 校验失败，已删除，请重试');
      }
    }

    if (onProgress) onProgress({ phase: 'java', percent: 84, label: `正在解压 Java ${major}…` });
    const extractDir = path.join(DATA_DIR, 'cache', 'java', `extract-${major}-${process.pid}`);
    await rmrf(extractDir);
    await ensureDir(extractDir);
    if (isTar) {
      // Linux/macOS 的 Temurin 是 tar.gz：用系统 tar 解，避免再引一个解压库
      await new Promise((resolve, reject) => {
        const child = spawn('tar', ['-xzf', zipPath, '-C', extractDir], { stdio: 'ignore' });
        child.once('error', reject);
        child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`解压失败（tar 退出码 ${code}）`))));
      });
    } else {
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(extractDir, true);
    }
    const javaExe = await findFile(extractDir, platform.JAVA_BIN, 5);
    if (!javaExe) throw new Error('解压后找不到 java 可执行文件');
    // 找到 bin 的上一级，作为 JRE 根目录
    let root = path.dirname(path.dirname(javaExe));
    const target = this.runtimeDir(major);
    const prev = `${target}.old-${process.pid}`;
    await rmrf(prev).catch(() => {});
    let hadPrev = false;
    try {
      if (await pathExists(target)) {
        await fsp.rename(target, prev);
        hadPrev = true;
      }
    } catch {
      hadPrev = false;
    }
    await ensureDir(path.dirname(target));
    try {
      try {
        await fsp.rename(root, target);
      } catch {
        await fsp.cp(root, target, { recursive: true });
      }
    } catch (e) {
      if (hadPrev) {
        await rmrf(target).catch(() => {});
        await fsp.rename(prev, target).catch(() => {});
      }
      throw e;
    }
    if (hadPrev) await rmrf(prev).catch(() => {});
    await rmrf(extractDir);
    await rmrf(zipPath);
    if (onProgress) onProgress({ phase: 'java', percent: 100, label: `Java ${major} 准备完成` });
    const info = await inspectJava(path.join(target, 'bin', platform.JAVA_BIN));
    if (!info) throw new Error('Java 安装后无法运行');
    this.logger.info(`Java ${major} 就绪：${info.path}（${info.version}）`);
    return info;
  }
}

async function findFile(root, name, maxDepth = 5) {
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    if (depth > maxDepth) continue;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return full;
      if (entry.isDirectory()) stack.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}

const { fetchJson } = require('../util/net');

module.exports = { JavaManager, inspectJava, parseJavaVersion, findFile };
