#!/usr/bin/env node
/**
 * 无界面导入 Modrinth 整合包（.mrpack）。
 *
 * 为什么要有它：整合包导入原本只有 GUI 一条路（拖进窗口）。用户在别的机器/终端上
 * 想直接导，或者我们要在无显示器环境里验收，都需要一条可复现的命令行通道。
 * 这里**复用运行时的同一批模块**（ConfigStore / Installer / ModpackManager），
 * 不是另写一套安装逻辑，所以 GUI 与 CLI 的行为不会漂移。
 *
 * 用法（必须用**目标用户自己的** HOME 与数据根，否则会写进别人的配置里）：
 *   HOME=/home/wujiurun XDG_CONFIG_HOME=/home/wujiurun/.config \
 *   AUROSTRAND_LOCAL_DIR=/home/wujiurun/.config/aurostrand \
 *   AUROSTRAND_DATA_DIR=/home/wujiurun/.local/share/aurostrand/data \
 *   node tools/import-modpack.mjs "/path/to/pack.mrpack"
 * （AUROSTRAND_DATA_DIR 是打包版的数据根；不设 AUROSTRAND_LOCAL_DIR 时，若用户打包版
 *  配置已在 ~/.config/aurostrand/config.json，会自动对齐它，避免写进工程 data/。）
 *
 * 退出码：0 成功；1 失败；2 用法错。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// 本脚本用普通 node 跑，paths.js 会认为自己是「开发模式」：配置目录默认取工程 data/，
// gameDir 因此会变成工程里的 .minecraft，而不是打包版用的用户配置目录。
// 目标用户的打包版配置存在且没显式给 AUROSTRAND_LOCAL_DIR 时，默认对齐打包版的配置目录。
if (!process.env.AUROSTRAND_LOCAL_DIR) {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || os.homedir(), '.config');
  const userLocalDir = path.join(configHome, 'aurostrand');
  if (fs.existsSync(path.join(userLocalDir, 'config.json'))) {
    process.env.AUROSTRAND_LOCAL_DIR = userLocalDir;
  }
}

const require = createRequire(import.meta.url);
const { ConfigStore } = require('../src/main/config');
const { VersionService } = require('../src/main/launcher/manifest');
const { JavaManager } = require('../src/main/launcher/java');
const { Installer } = require('../src/main/launcher/installer');
const { ModpackManager } = require('../src/main/launcher/modpacks');
const { BASE_DIR } = require('../src/main/paths');

const logger = {
  info: (m) => console.log(`[info] ${m}`),
  warn: (m) => console.log(`[warn] ${m}`),
  error: (m) => console.log(`[error] ${m}`),
};

const file = process.argv[2];
if (!file) {
  console.error('用法: node tools/import-modpack.mjs <pack.mrpack>');
  process.exit(2);
}

const config = new ConfigStore();
const versions = new VersionService({ config, logger });
const java = new JavaManager({ config, logger });
const installer = new Installer({ config, logger, versions, java });
const modpacks = new ModpackManager({
  config,
  logger,
  shell: { openPath: async () => '' },
  installer,
  dataRoot: BASE_DIR,
});

let lastPhase = '';
let lastAt = 0;
const onProgress = (p) => {
  const now = Date.now();
  // 进度很密：同一条同相位 3 秒内只打一次，日志才读得下去
  if (p.phase === lastPhase && now - lastAt < 3000) return;
  lastPhase = p.phase;
  lastAt = now;
  console.log(`[${p.phase}] ${p.percent ?? '?'}% ${p.label || ''}`);
};

// 完整整合包（.zip 或解开的目录，含 game / instance / runtime）：走 importFull，不再下载
const isFullPack =
  /\.zip$/i.test(file) || (fs.existsSync(file) && fs.statSync(file).isDirectory());
if (isFullPack) {
  console.log(`完整整合包导入：${file}`);
  const started = Date.now();
  try {
    const result = await modpacks.importFull(file, { onProgress });
    console.log('');
    console.log('==== 完整整合包导入完成 ====');
    console.log(JSON.stringify(result, null, 2));
    console.log(`耗时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
    process.exit(0);
  } catch (e) {
    console.error(`[x] 导入失败：${e.message}`);
    process.exit(1);
  }
}

const meta = await modpacks.inspect(file).catch((e) => {
  console.error(`[x] 读整合包失败：${e.message}`);
  process.exit(1);
});
console.log(`整合包：${meta.name} · Minecraft ${meta.minecraft} · ${meta.loader} ${meta.loaderVersion || ''}`);
console.log(`待下载文件：${meta.files.length} 个 · 数据根 ${BASE_DIR}`);

const started = Date.now();
try {
  const result = await modpacks.install(file, { onProgress });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log('');
  console.log('==== 导入完成 ====');
  console.log(JSON.stringify(result, null, 2));
  console.log(`耗时 ${secs} 秒`);
  process.exit(0);
} catch (e) {
  console.error(`[x] 导入失败：${e.message}`);
  process.exit(1);
}
