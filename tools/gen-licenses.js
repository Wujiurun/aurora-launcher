'use strict';

/**
 * 生成 LICENSES/ 目录：把所有第三方组件的协议原文和版权声明收拢起来，
 * 供安装包随包分发，也供「关于 → 开源许可」页面读取。
 *
 * 用法：node tools/gen-licenses.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'LICENSES');

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function pkgDir(name) {
  return path.join(ROOT, 'node_modules', ...name.split('/'));
}

/** 从 package.json 里取 SPDX 标识 */
function spdxOf(pkg) {
  const raw = pkg.license || pkg.licenses;
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const list = raw.map((l) => (typeof l === 'string' ? l : l?.type)).filter(Boolean);
    return list.join(' OR ') || 'UNKNOWN';
  }
  if (raw && typeof raw === 'object') return raw.type || 'UNKNOWN';
  return 'UNKNOWN';
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright)(\.(md|txt|markdown))?$/i;

/** 收集一个包目录里的协议文件（含 LICENSE-* 这类） */
function licenseFiles(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && (LICENSE_FILE.test(e.name) || /^(licen[cs]e|notice)/i.test(e.name)))
    .map((e) => path.join(dir, e.name));
}

/** 解析生产依赖闭包（只算真正会被打进 asar 的） */
function prodClosure(rootNames) {
  const seen = new Map();
  const queue = [...rootNames];
  while (queue.length) {
    const name = queue.shift();
    if (!name || seen.has(name)) continue;
    const dir = pkgDir(name);
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!pkg) continue;
    seen.set(name, { pkg, dir });
    const deps = { ...(pkg.dependencies || {}) };
    for (const dep of Object.keys(deps)) queue.push(dep);
  }
  return seen;
}

function safeDirName(name, version) {
  return `${name.replace(/[\\/:*?"<>|]/g, '_')}@${version}`;
}

function main() {
  const rootPkg = readJson(path.join(ROOT, 'package.json'));
  if (!rootPkg) throw new Error('读不到 package.json');
  const prodNames = Object.keys(rootPkg.dependencies || {});
  const devNames = Object.keys(rootPkg.devDependencies || {});

  const prod = prodClosure(prodNames);
  const components = [];

  for (const [name, { pkg, dir }] of [...prod.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const files = licenseFiles(dir);
    const extra = licenseFiles(path.join(dir, 'node_modules')); // 少见，兜底
    const targetDir = path.join(OUT, safeDirName(name, pkg.version || '0'));
    const copied = [];
    for (const file of [...new Set([...files, ...extra])]) {
      fs.mkdirSync(targetDir, { recursive: true });
      const dest = path.join(targetDir, path.basename(file));
      fs.copyFileSync(file, dest);
      copied.push(path.relative(ROOT, dest).replace(/\\/g, '/'));
    }
    components.push({
      name,
      version: pkg.version || '',
      license: spdxOf(pkg),
      shipped: true,
      scope: 'runtime',
      homepage: pkg.homepage || (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) || '',
      licenseFiles: copied,
    });
  }

  // 构建工具：不进安装包，但记录在案，方便复核
  for (const name of devNames) {
    const pkg = readJson(path.join(pkgDir(name), 'package.json'));
    if (!pkg) continue;
    components.push({
      name,
      version: pkg.version || '',
      license: spdxOf(pkg),
      shipped: false,
      scope: 'build',
      homepage: pkg.homepage || (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) || '',
      licenseFiles: [],
    });
  }

  // 随安装包一起分发的运行时（Electron / Chromium），协议文本 Electron 打包时已自带
  components.push({
    name: 'Electron',
    version: (readJson(path.join(pkgDir('electron'), 'package.json')) || {}).version || '',
    license: 'MIT',
    shipped: true,
    scope: 'runtime',
    homepage: 'https://www.electronjs.org/',
    licenseFiles: [],
    note: '安装包内的 LICENSE.electron.txt 与 LICENSES.chromium.html 由 electron-builder 自动附带',
  });

  // 随包分发的外部程序（aria2 / ZeroTier / Tailscale）：
  // 它们不是 npm 依赖，但确实随安装包分发，协议原文必须一起收进来。
  const external = readJson(path.join(__dirname, 'external-components.json'), []);
  for (const item of external) {
    const targetDir = path.join(OUT, safeDirName(item.name, item.version || '0'));
    const copied = [];
    for (const rel of item.licenseSource || []) {
      const file = path.join(ROOT, rel);
      if (!fs.existsSync(file)) continue;
      fs.mkdirSync(targetDir, { recursive: true });
      const dest = path.join(targetDir, path.basename(file));
      fs.copyFileSync(file, dest);
      copied.push(path.relative(ROOT, dest).replace(/\\/g, '/'));
    }
    components.push({
      name: item.name,
      version: item.version || '',
      license: item.license || 'UNKNOWN',
      shipped: item.shipped !== false,
      scope: item.scope || 'runtime',
      homepage: item.homepage || '',
      licenseFiles: copied,
      bundledPath: item.bundledPath || '',
      note: item.note || '',
    });
  }

  fs.mkdirSync(OUT, { recursive: true });
  const manifest = {
    generatedAt: new Date().toISOString(),
    project: { name: rootPkg.name, version: rootPkg.version, license: rootPkg.license || 'UNKNOWN' },
    components,
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  const rows = components.map((c) => {
    const scope =
      c.scope === 'runtime'
        ? '运行时（随包）'
        : c.scope === 'build'
          ? '构建工具（不随包）'
          : c.scope === 'optional'
            ? '可选外部程序（未随包）'
            : c.scope || '-';
    return `| ${c.name} | ${c.version || '-'} | ${c.license} | ${scope} |`;
  });
  const md = [
    '# 第三方组件与许可证',
    '',
    `本项目：${rootPkg.name} ${rootPkg.version}，自身协议 ${rootPkg.license || 'UNKNOWN'}。`,
    '',
    `生成时间：${manifest.generatedAt}`,
    '',
    '## 组件清单',
    '',
    '| 组件 | 版本 | 协议 | 说明 |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '## 分发说明',
    '',
    '- 「运行时（随包）」的组件会随安装包一起分发，其协议原文已收在本目录对应的子目录里。',
    '- 随包的外部程序（aria2 / ZeroTier One / Tailscale）是**未修改的官方文件**，由用户在启动器里手动触发安装或调用：',
    '  · aria2 1.37.0（GPL-2.0-or-later）：源码获取 https://github.com/aria2/aria2/tree/release-1.37.0 ，',
    '    本项目以独立进程调用，属聚合（aggregate），不改变本项目自身协议；',
    '  · ZeroTier One（BSL-1.1，source-available 非 OSI 开源）：随包为官方未修改安装包，不拆分、不修改；',
    '  · Tailscale（BSD-3-Clause）：随包为官方未修改安装包，保留版权声明与免责声明。',
    '- 「构建工具」只在本机打包时使用，不进安装包，列出仅为可追溯。',
    '- Minecraft 游戏本体、资源与 Mod 不随本启动器分发，版权归 Mojang / 各作者所有，',
    '  启动器只负责下载与启动，使用需遵守 Minecraft EULA。',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'THIRD-PARTY.md'), md, 'utf8');

  console.log(`已生成 ${path.relative(ROOT, OUT)}：${components.length} 个组件`);
  for (const c of components.filter((x) => x.shipped)) {
    console.log(`  - ${c.name}@${c.version}  ${c.license}`);
  }
}

main();
