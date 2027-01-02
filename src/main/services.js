'use strict';

const { shell } = require('electron');
const logger = require('./logger');
const { ConfigStore } = require('./config');
const { VersionService } = require('./launcher/manifest');
const { JavaManager } = require('./launcher/java');
const { Installer } = require('./launcher/installer');
const { GameLauncher } = require('./launcher/launch');
const { ModManager } = require('./launcher/mods');
const { AssetManager } = require('./launcher/assets');
const { ModpackManager } = require('./launcher/modpacks');
const { BASE_DIR, INSTANCES_DIR, DATA_DIR } = require('./paths');
const { SaveManager } = require('./launcher/saves');
const { LanScanner } = require('./launcher/lan');
const { ServerManager } = require('./launcher/server');
const { VoiceServer } = require('./voice/server');
const net = require('./util/net');

/**
 * 把「自定义下载源」同步给下载层（新多镜像版的 API 是 net.setCustomMirror）。
 * 每次配置变更推一次，免得每个下载调用点自己去读配置。
 * 说明：ipc.js 构造时也会推一次；这里在 createServices 更早，保证 installer 一创建就拿到正确值。
 */
function applyCustomSource(config) {
  net.setCustomMirror(config.get('customDownloadSource') || '');
}

function createServices() {
  const config = new ConfigStore();
  applyCustomSource(config);
  config.on('change', () => applyCustomSource(config));
  const versions = new VersionService({ config, logger });
  const java = new JavaManager({ config, logger });
  const installer = new Installer({ config, logger, versions, java });
  const launcher = new GameLauncher({ config, logger, versions, installer, java });
  const mods = new ModManager({ config, logger, shell });
  const assets = new AssetManager({ config, logger, shell });
  const modpacks = new ModpackManager({ config, logger, shell, installer, dataRoot: BASE_DIR, instancesDir: INSTANCES_DIR, dataDir: DATA_DIR });
  const saves = new SaveManager({ config, logger, shell });
  const lan = new LanScanner({ logger });
  const servers = new ServerManager({ config, logger, versions, java });
  const voice = new VoiceServer({ logger });
  return { config, versions, java, installer, launcher, mods, assets, modpacks, saves, lan, servers, voice, shell, logger };
}

module.exports = { createServices };
