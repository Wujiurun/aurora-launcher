'use strict';

/**
 * 通用文件工具。所有跨目录写入都应先经过 assertInside。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

function ensureDirSync(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

function pathExistsSync(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file, fallback = null) {
  try {
    const text = await fsp.readFile(file, 'utf8');
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function readJsonSync(file, fallback = null) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(file, data) {
  await ensureDir(path.dirname(file));
  const text = JSON.stringify(data, null, 2);
  // 内容一模一样就不写：省掉「每次启动都换一次 inode/mtime」的噪音
  // （缓存文件、versions/<id>/aurostrand.json 这类每轮都写的，以前会把 mtime 一直刷新，
  //  连带备份/杀软/构建每次都要重扫它们）。
  try {
    const old = await fsp.readFile(file, 'utf8');
    if (old === text) return data;
  } catch {
    /* 文件不存在或读不了，正常写 */
  }
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
  return data;
}

function writeJsonAtomicSync(file, data) {
  ensureDirSync(path.dirname(file));
  const text = JSON.stringify(data, null, 2);
  // 与异步版同语义：内容一样就不写（省掉无意义的 inode/mtime 变化）
  try {
    if (fs.readFileSync(file, 'utf8') === text) return data;
  } catch {
    /* 文件不存在，正常写 */
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  return data;
}

/** 判断 child 是否在 parent 内（含自身），用于防目录穿越。 */
function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function assertInside(parent, child, label = 'path') {
  if (!isInside(parent, child)) {
    const err = new Error(`${label} 越界：${child}`);
    err.code = 'EOUTSIDE';
    throw err;
  }
  return child;
}

function mavenToPath(name) {
  // group:artifact:version[:classifier][@ext]
  const at = name.indexOf('@');
  const ext = at >= 0 ? name.slice(at + 1) : 'jar';
  const base = at >= 0 ? name.slice(0, at) : name;
  const parts = base.split(':');
  if (parts.length < 3) return name.replace(/[:@]/g, '_');
  const [group, artifact, version, classifier] = parts;
  const file = `${artifact}-${version}${classifier ? '-' + classifier : ''}.${ext}`;
  return path.join(...group.split('.'), artifact, version, file);
}

function safeFileName(name, fallback = 'file') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  return cleaned.slice(0, 120) || fallback;
}

function uniqueName(dir, base, ext = '') {
  let name = `${base}${ext}`;
  let i = 2;
  while (fs.existsSync(path.join(dir, name))) {
    name = `${base} (${i})${ext}`;
    i += 1;
  }
  return name;
}

async function copyDir(src, dest, { filter } = {}) {
  await ensureDir(dest);
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (filter && !filter(from, entry)) continue;
    if (entry.isDirectory()) {
      await copyDir(from, to, { filter });
    } else if (entry.isSymbolicLink()) {
      // 不跟随符号链接，避免把外部目录带进来
      continue;
    } else if (entry.isFile()) {
      await fsp.copyFile(from, to);
    }
  }
}

async function sha1File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function sha1Text(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function randomHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function rmrf(target) {
  return fsp.rm(target, { recursive: true, force: true, maxRetries: 3 });
}



function writeFileAtomicSync(file, data) {
  ensureDirSync(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
  return data;
}

module.exports = {
  ensureDir,
  ensureDirSync,
  pathExists,
  pathExistsSync,
  readJson,
  readJsonSync,
  writeJsonAtomic,
  writeJsonAtomicSync,
  writeFileAtomicSync,
  isInside,
  assertInside,
  mavenToPath,
  safeFileName,
  uniqueName,
  copyDir,
  sha1File,
  sha1Text,
  randomHex,
  formatBytes,
  rmrf,
};
