'use strict';

/**
 * 自动更新（OTA）。
 *
 * 设计原则：
 *   - 不做「后台偷偷替换文件」：检查 → 提示 → 用户确认 → 下载 → 校验 → 跑安装器。
 *   - 更新源可配置（updateUrl 指向一个 JSON 清单），不绑定某一家服务器；
 *     清单是死数据，没有可执行代码，SHA256 对不上就不让装。
 *   - 下载复用 util/net.js 的连接池与重试，失败不会把当前版本弄坏。
 *
 * 清单格式（UTF-8 JSON）：
 *   {
 *     "version": "1.0.1",
 *     "url": "https://example.com/Aurostrand-Setup-1.0.1.exe",
 *     "sha256": "64 位十六进制",
 *     "size": 120000000,
 *     "notes": "修了什么",
 *     "publishedAt": "2026-11-21T00:00:00Z",
 *     "mandatory": false
 *   }
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fetchJson, downloadFile, downloadFileSegmented, SEGMENT_MIN_FILE } = require('../util/net');

// 已通过启动器下载并校验过的更新包：绝对路径 → sha256（updater:apply 时再次核对）
const VERIFIED = new Map();

const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_NOTES = 4000;

/** 版本号比较：数字段按数值比，其它按字符串比；返回 -1 / 0 / 1 */
function compareVersions(a, b) {
  const norm = (v) =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .filter((s) => s !== '');
  const pa = norm(a);
  const pb = norm(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i];
    const y = pb[i];
    // 短的一边没有这一段：数字段算「更大」（1.0.0.1 > 1.0.0），
    // 字母段算「更小」（2.0.0-beta < 2.0.0，预发布版本不该被当成更新）。
    if (x === undefined) return /^\d+$/.test(y) && Number(y) > 0 ? -1 : 1;
    if (y === undefined) return /^\d+$/.test(x) && Number(x) > 0 ? 1 : -1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const dx = Number(x);
      const dy = Number(y);
      if (dx !== dy) return dx > dy ? 1 : -1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/** 校验并规范化清单；不合法直接抛错（宁可报错，也不装来路不明的东西） */
function normalizeManifest(raw, { currentVersion = '' } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('更新清单不是 JSON 对象');
  const version = String(raw.version || '').trim();
  if (!/^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`更新清单里的版本号不合法：${version || '(空)'}`);
  const url = String(raw.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('更新清单里的下载地址必须是 http(s) 链接');
  const sha256 = String(raw.sha256 || '').trim();
  if (!SHA256_RE.test(sha256)) throw new Error('更新清单里的 sha256 不合法（需要 64 位十六进制）');
  const size = Number(raw.size) || 0;
  if (size < 1024) throw new Error('更新清单里的 size 不合法');
  const notes = String(raw.notes || '').slice(0, MAX_NOTES);
  return {
    version,
    url,
    sha256: sha256.toLowerCase(),
    size,
    notes,
    publishedAt: String(raw.publishedAt || ''),
    mandatory: Boolean(raw.mandatory),
    // 版本比当前新才算可更新
    available: compareVersions(version, currentVersion) > 0,
    current: currentVersion,
  };
}

/** 检查更新：失败返回 { ok:false, error }，不抛异常（UI 好展示） */
async function check({ url, currentVersion, timeout = 20000, fetchJsonImpl = fetchJson } = {}) {
  const source = String(url || '').trim();
  if (!source) return { ok: false, error: '还没有设置更新源（设置 → 自动更新 → 更新源）', configured: false };
  try {
    const raw = await fetchJsonImpl(source, { timeout });
    const manifest = normalizeManifest(raw, { currentVersion });
    return { ok: true, ...manifest, source };
  } catch (e) {
    return { ok: false, error: e.message, source };
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * 下载更新包并校验 SHA256。
 * 校验失败会删掉文件并报错——绝不把坏包交给安装器。
 */
async function download({ manifest, destDir, timeout = 60000, onProgress = null, downloadImpl = null } = {}) {
  if (!manifest || !manifest.url) throw new Error('缺少更新清单');
  const dir = destDir || path.join(process.cwd(), 'updates');
  fs.mkdirSync(dir, { recursive: true });
  // 更新包后缀按下载地址判断：Windows 仍是 Aurostrand-Setup-x.exe；
  // Linux AppImage / deb 用对应后缀（AppImage 自更新要靠它认出 ELF 包）。
  let urlPath = '';
  try {
    urlPath = new URL(manifest.url).pathname;
  } catch {
    urlPath = '';
  }
  const ext = /\.appimage$/i.test(urlPath) ? '.AppImage' : /\.deb$/i.test(urlPath) ? '.deb' : '.exe';
  const safeName =
    ext === '.exe' ? `Aurostrand-Setup-${manifest.version}.exe` : `Aurostrand-${manifest.version}${ext}`;
  const dest = path.join(dir, safeName);
  // 更新包通常上百 MB：够大就走分片（多连接），小包仍用单连接，避免为小文件增加握手开销。
  // 以前固定单连接，弱网下单流几十 KB/s，一个安装包要等很久。
  const impl =
    downloadImpl || (Number(manifest.size) >= SEGMENT_MIN_FILE ? downloadFileSegmented : downloadFile);
  await impl(manifest.url, dest, {
    size: manifest.size || null,
    timeout,
    onProgress: onProgress || undefined,
  });
  const actual = await sha256File(dest);
  if (manifest.sha256 && actual !== manifest.sha256) {
    try {
      fs.rmSync(dest, { force: true });
    } catch {
      /* ignore */
    }
    throw new Error(`更新包校验失败：期望 ${manifest.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…（已删除下载文件）`);
  }
  const size = fs.statSync(dest).size;
  if (manifest.size && size !== manifest.size) {
    try {
      fs.rmSync(dest, { force: true });
    } catch {
      /* ignore */
    }
    throw new Error(`更新包大小不符：期望 ${manifest.size}，实际 ${size}`);
  }
  VERIFIED.set(path.resolve(dest), actual);
  return { path: dest, size, sha256: actual };
}

/**
 * Linux AppImage 自更新：把已校验的更新包原子替换到当前 AppImage 路径。
 * 只接受 ELF 文件（AppImage 是带运行时头的 ELF），防止把 deb/错误平台的包盖上去。
 * 调用方负责在成功后拉起重启并于稍后退出。
 */
function applyAppImageUpdate({ target, appImage }) {
  const dest = String(appImage || '').trim();
  if (!dest) return { ok: false, error: '没有当前 AppImage 路径' };
  try {
    const src = fs.statSync(target);
    if (!src.isFile() || src.size < 1024) return { ok: false, error: '更新包不是有效文件' };
    const fd = fs.openSync(target, 'r');
    let head;
    try {
      head = Buffer.alloc(4);
      fs.readSync(fd, head, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!(head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46)) {
      return { ok: false, error: '更新包不是 AppImage / ELF 文件，拒绝替换当前启动器' };
    }
    const dir = path.dirname(dest);
    const staged = path.join(dir, `.${path.basename(dest)}.${process.pid}.new`);
    fs.copyFileSync(target, staged);
    fs.chmodSync(staged, 0o755);
    try {
      fs.renameSync(staged, dest); // 同目录原子替换；正在运行的进程仍持有旧 inode
    } catch (e) {
      try {
        fs.rmSync(staged, { force: true });
      } catch {
        /* ignore */
      }
      throw e;
    }
    return { ok: true, path: dest };
  } catch (e) {
    return { ok: false, error: `替换 AppImage 失败：${e.message}` };
  }
}

async function verifyDownloaded(file) {
  const abs = path.resolve(String(file || ''));
  const expected = VERIFIED.get(abs);
  if (!expected) return { ok: false, error: '更新包没有经过启动器下载校验，请重新下载' };
  try {
    const actual = await sha256File(abs);
    if (actual !== expected) return { ok: false, error: '更新包内容已被改动，请重新下载' };
    return { ok: true, sha256: actual };
  } catch (e) {
    return { ok: false, error: `读取更新包失败：${e.message}` };
  }
}

module.exports = {
  compareVersions,
  normalizeManifest,
  check,
  download,
  sha256File,
  applyAppImageUpdate,
  verifyDownloaded,
  SHA256_RE,
};
