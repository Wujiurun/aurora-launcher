'use strict';

/**
 * 打包产物核对：确认 asar 里是这一轮改过的代码。
 * 用法：node tools/verify-asar.js
 */

const path = require('path');
const fs = require('fs');
const asar = require('@electron/asar');

const archive = path.resolve(__dirname, '..', 'release', 'win-unpacked', 'resources', 'app.asar');
if (!fs.existsSync(archive)) {
  console.error('找不到 asar：' + archive);
  process.exit(1);
}

function read(rel) {
  const entry = rel.split('/').join('\\');
  return asar.extractFile(archive, entry).toString('utf8');
}

const lan = read('src/main/launcher/lan.js');
const ipc = read('src/main/ipc.js');
const server = read('src/renderer/js/pages/server.js');
const voice = read('src/renderer/js/pages/voice.js');
const fw = read('src/main/launcher/firewall.js');
const preload = read('src/preload/index.js');
const mp = read('src/renderer/js/pages/multiplayer.js');
const paths = read('src/main/paths.js');
const settings = read('src/renderer/js/pages/settings.js');
const assets = read('src/main/launcher/assets.js');
const assetsPage = read('src/renderer/js/pages/assets.js');
const modsPage = read('src/renderer/js/pages/mods.js');
const modpacks = read('src/main/launcher/modpacks.js');
const instances = read('src/main/launcher/instances.js');
const importers = read('src/main/launcher/importers.js');
const versionsPage = read('src/renderer/js/pages/versions.js');
const downloadPage = read('src/renderer/js/pages/download.js');
const netJs = read('src/main/util/net.js');
const appJs = read('src/renderer/js/app.js');
const indexHtml = read('src/renderer/index.html');
const appCss = read('src/renderer/css/app.css');
const voiceWin = read('src/renderer/js/voice-window.js');
const voiceLink = read('src/renderer/js/voice/jitter.js');
const voiceServer = read('src/main/voice/server.js');
const voiceHtml = read('src/renderer/voice.html');
const voiceCss = read('src/renderer/css/voice.css');
const winJs = read('src/main/windows.js');

const checks = [
  ['lan.js 双通道常量', lan.includes("255.255.255.255") && lan.includes('BEACON_TARGETS')],
  ['lan.js 广播开关', lan.includes('setBroadcast(true)')],
  ['服务器/语音退出停止广播', ipc.includes('_syncAnnounce') && ipc.includes('lan.stopAnnounce()')],
  ['lan.js 按网卡定向广播', lan.includes('announceTargets') && lan.includes('directedBroadcast')],
  ['联机页广播自检', mp.includes('本机广播') && ipc.includes('discoveryInfo')],
  ['组网卡片自动重测', mp.includes('vpn-refresh') && mp.includes('refreshVpnStatus')],
  ['组网客户端可拉起', ipc.includes('net:vpn-open') && preload.includes('vpnOpen')],
  ['开服页只有 ZeroTier/Tailscale', server.includes('ZeroTier / Tailscale') && !/radmin/i.test(server)],
  ['语音页只有 ZeroTier/Tailscale', voice.includes('ZeroTier 或 Tailscale') && !/radmin/i.test(voice)],
  ['UDP 4445 发现放行（主进程）', fw.includes('DISCOVERY_RULE_PREFIX') && /protocol:\s*'UDP'/.test(fw)],
  ['发现放行 IPC', ipc.includes('net:discovery-open') && ipc.includes('net:discovery-close')],
  ['发现放行 preload', preload.includes('openDiscovery') && preload.includes('discoveryStatus')],
  ['联机页放行按钮', mp.includes('fw-discovery') && mp.includes('UDP 4445')],
  ['数据根可配置（paths）', paths.includes('chooseDataRoot') && paths.includes('BOOTSTRAP_FILE')],
  ['数据目录 IPC', ipc.includes('app:apply-data-dir') && ipc.includes('_copyDataRoot')],
  ['数据目录 preload', preload.includes('chooseDataDir') && preload.includes('applyDataDir')],
  ['设置页存储卡片', settings.includes('storage-card') && settings.includes('choose-data-dir')],
  ['资源包/光影模块', assets.includes('shaderpacks') && assets.includes('resourcepacks')],
  ['资源包/光影 IPC', ipc.includes('assets:list') && ipc.includes('assets:add')],
  ['资源包/光影页面', assetsPage.includes('renderAssets') && assetsPage.includes('安装资源包')],
  ['资源包/光影在线搜索', assets.includes('searchModrinth') && ipc.includes('assets:search') && assetsPage.includes('data-search')],
  ['Mod 更新检查', ipc.includes('mods:check-updates') && preload.includes('checkUpdates')],
  ['Mod 更新按钮', modsPage.includes('check-updates') && modsPage.includes('update-all')],
  ['版本隔离模块', instances.includes('resolveGameDir') && ipc.includes('instance:choose-dir')],
  ['整合包导入模块', modpacks.includes('ModpackManager') && ipc.includes('modpacks:choose-and-import')],
  ['整合包导入入口', downloadPage.includes('import-modpack') && preload.includes('chooseAndImport')],
  ['版本页隔离操作', versionsPage.includes('isolate') && versionsPage.includes('instanceGameDirs')],
  ['其他启动器导入', importers.includes('importFrom') && ipc.includes('importers:scan') && versionsPage.includes('import-instance')],
  ['整合包导出', modpacks.includes('async export') && ipc.includes('modpacks:export') && modsPage.includes('export-modpack')],
  ['下载传输统计', netJs.includes('onTransferStats') && ipc.includes('download:stats')],
  ['延迟探测', ipc.includes('net:probe') && preload.includes('probe: () => call(\'net:probe\')')],
  ['下载分块浮层', appJs.includes('dl-grid') && indexHtml.includes('dl-panel')],
  ['网络信号条', indexHtml.includes('net-bars') && appJs.includes('updateNetPill')],
  ['实时吞吐波形', appJs.includes('dl-spark-line') && indexHtml.includes('dl-spark')],
  ['分块按连接切段', appJs.includes('paintDownloadGrid') && appCss.includes('seg-start')],
  ['局域网扫描雷达', mp.includes('lan-radar') && appCss.includes('lan-radar-sweep')],
  ['联机页跨网直连引导', mp.includes('focus-direct') && mp.includes('lan-direct-hint') && appCss.includes('lan-direct-hint')],
  ['语音 Opus 编解码', voiceWin.includes('AudioEncoder') && voiceWin.includes('EncodedAudioChunk')],
  ['语音自适应抖动缓冲', voiceLink.includes('VoiceJitter') && voiceWin.includes('noteUnderrun')],
  ['语音码率自适应', voiceLink.includes('adaptBitrate') && voiceWin.includes('applyBitrate')],
  ['语音能力协商与统计中继', voiceServer.includes('peer-codec') && voiceServer.includes('voice-stats')],
  ['语音链路状态行', voiceHtml.includes('voice-link') && voiceCss.includes('.room-link')],
  ['游戏内对讲热键', winJs.includes('globalShortcut') && winJs.includes("'F9'") && winJs.includes('voice:ptt-press')],
  ['热键通道到渲染层', preload.includes('onPttPress') && voiceWin.includes('toggleGameMic')],
];

let bad = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) bad += 1;
}

// 整个包里逐文件搜 Radmin
const hits = [];
for (const entry of asar.listPackage(archive)) {
  if (!/\.(js|html|css|json|md)$/.test(entry)) continue;
  try {
    if (/radmin/i.test(asar.extractFile(archive, entry).toString('utf8'))) hits.push(entry);
  } catch {
    /* 二进制/读不了就跳过 */
  }
}
console.log(`${hits.length ? 'FAIL' : 'PASS'}  整个 asar 不含 Radmin${hits.length ? '：' + hits.join(', ') : ''}`);

process.exit(bad === 0 && hits.length === 0 ? 0 : 1);
