'use strict';

/**
 * 从别的启动器导入现有实例。
 *
 * 用户选一个别的启动器用的 .minecraft（HMCL / PCL2 / 官方 / MultiMC 都行），
 * 这里只搬「版本、Mod、资源包、光影、存档」，不碰 libraries / assets，
 * 因为那些本启动器会按版本自己补齐。
 * 同名版本/Mod 不覆盖，直接跳过并在结果里报数量。
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ensureDir, pathExists, safeFileName, uniqueName } = require('../util/fs');
const { isSafeVersionId } = require('../util/version-id');

const AREAS = [
  { key: 'versions', label: '版本' },
  { key: 'mods', label: 'Mod' },
  { key: 'resourcepacks', label: '资源包' },
  { key: 'shaderpacks', label: '光影' },
  { key: 'saves', label: '存档' },
];

function areaLabel(key) {
  return AREAS.find((a) => a.key === key)?.label || key;
}

async function countVersionDirs(dir) {
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let n = 0;
  for (const entry of entries) {
    if (entry.isDirectory() && isSafeVersionId(entry.name)) n += 1;
  }
  return n;
}

async function countFiles(dir, re) {
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  return entries.filter((e) => e.isFile() && re.test(e.name)).length;
}

async function countSubdirs(dir) {
  let entries = [];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  return entries.filter((e) => e.isDirectory()).length;
}

async function scan(dir) {
  const root = path.resolve(String(dir || ''));
  if (!(await pathExists(root))) throw new Error('目录不存在');
  const counts = {
    versions: await countVersionDirs(path.join(root, 'versions')),
    mods: await countFiles(path.join(root, 'mods'), /\.jar(\.disabled)?$/i),
    resourcepacks: await countFiles(path.join(root, 'resourcepacks'), /\.zip$/i),
    shaderpacks: await countFiles(path.join(root, 'shaderpacks'), /\.zip$/i),
    saves: await countSubdirs(path.join(root, 'saves')),
  };
  const areas = AREAS.map((a) => ({ ...a, count: counts[a.key] })).filter((a) => a.count > 0);
  if (!areas.length) throw new Error('这个目录里没有找到 versions / mods / resourcepacks / shaderpacks / saves');
  return { dir: root, areas, total: areas.reduce((s, a) => s + a.count, 0) };
}

async function copyVersions(sourceDir, targetGameDir) {
  const src = path.join(sourceDir, 'versions');
  const destDir = path.join(targetGameDir, 'versions');
  await ensureDir(destDir);
  let copied = 0;
  let skipped = 0;
  let entries = [];
  try {
    entries = await fsp.readdir(src, { withFileTypes: true });
  } catch {
    return { copied, skipped };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeVersionId(entry.name)) continue;
    if (await pathExists(path.join(destDir, entry.name))) {
      skipped += 1;
      continue;
    }
    await fsp.cp(path.join(src, entry.name), path.join(destDir, entry.name), {
      recursive: true,
      force: false,
      errorOnExist: false,
    });
    copied += 1;
  }
  return { copied, skipped };
}

async function copyFiles(sourceDir, targetGameDir, area, re) {
  const src = path.join(sourceDir, area);
  const destDir = path.join(targetGameDir, area);
  await ensureDir(destDir);
  let copied = 0;
  let skipped = 0;
  let entries = [];
  try {
    entries = await fsp.readdir(src, { withFileTypes: true });
  } catch {
    return { copied, skipped };
  }
  for (const entry of entries) {
    if (!entry.isFile() || !re.test(entry.name)) continue;
    const base = safeFileName(entry.name, `${area}.bin`);
    const exists = await pathExists(path.join(destDir, base));
    const name = exists ? uniqueName(destDir, path.parse(base).name, path.extname(base)) : base;
    await fsp.copyFile(path.join(src, entry.name), path.join(destDir, name));
    if (exists) skipped += 1;
    else copied += 1;
  }
  return { copied, skipped };
}

async function copySaves(sourceDir, targetGameDir) {
  const src = path.join(sourceDir, 'saves');
  const destDir = path.join(targetGameDir, 'saves');
  await ensureDir(destDir);
  let copied = 0;
  let skipped = 0;
  let entries = [];
  try {
    entries = await fsp.readdir(src, { withFileTypes: true });
  } catch {
    return { copied, skipped };
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const target = path.join(destDir, entry.name);
    if (await pathExists(target)) {
      skipped += 1;
      continue;
    }
    await fsp.cp(path.join(src, entry.name), target, { recursive: true, force: false, errorOnExist: false });
    copied += 1;
  }
  return { copied, skipped };
}

/**
 * 导入：默认搬 versions / mods / resourcepacks / shaderpacks，存档需要显式勾选。
 * @returns {{copied:object, skipped:object, failed:object}}
 */
async function importFrom(sourceDir, targetGameDir, { includeSaves = false } = {}) {
  const root = path.resolve(String(sourceDir || ''));
  const target = path.resolve(String(targetGameDir || ''));
  if (!(await pathExists(root))) throw new Error('源目录不存在');
  await ensureDir(target);

  const copied = {};
  const skipped = {};
  const failed = {};

  const versions = await copyVersions(root, target);
  copied.versions = versions.copied;
  skipped.versions = versions.skipped;

  const mods = await copyFiles(root, target, 'mods', /\.jar(\.disabled)?$/i);
  copied.mods = mods.copied;
  skipped.mods = mods.skipped;

  const packs = await copyFiles(root, target, 'resourcepacks', /\.zip$/i);
  copied.resourcepacks = packs.copied;
  skipped.resourcepacks = packs.skipped;

  const shaders = await copyFiles(root, target, 'shaderpacks', /\.zip$/i);
  copied.shaderpacks = shaders.copied;
  skipped.shaderpacks = shaders.skipped;

  if (includeSaves) {
    const saves = await copySaves(root, target);
    copied.saves = saves.copied;
    skipped.saves = saves.skipped;
  }

  const totalCopied = Object.values(copied).reduce((s, n) => s + n, 0);
  if (!totalCopied && !Object.values(skipped).some(Boolean)) {
    throw new Error('没有可导入的内容');
  }
  return { copied, skipped, failed, source: root, target, includeSaves };
}

module.exports = { AREAS, areaLabel, scan, importFrom };
