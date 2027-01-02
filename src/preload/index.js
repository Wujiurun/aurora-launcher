'use strict';
const { contextBridge, ipcRenderer } = require('electron');
async function call(channel, ...args) {
const res = await ipcRenderer.invoke(channel, ...args);
if (!res || res.ok !== true) {
throw new Error(res?.error || '操作失败');
}
return res.data;
}
function on(channel, cb) {
const listener = (_event, payload) => {
try {
cb(payload);
} catch (e) {
console.error(e);
}
};
ipcRenderer.on(channel, listener);
return () => ipcRenderer.removeListener(channel, listener);
}
contextBridge.exposeInMainWorld('aurostrand', {
app: {
info: () => call('app:info'),
paths: () => call('app:paths'),
chooseDataDir: () => call('app:choose-data-dir'),
applyDataDir: (dir, options) => call('app:apply-data-dir', dir, options),
restart: () => call('app:restart'),
instanceStatus: () => call('instance:status'),
chooseInstanceDir: (versionId) => call('instance:choose-dir', versionId),
removeInstance: (versionId) => call('instance:remove', versionId),
  instanceList: () => call('instance:list'),
  useInstance: (dir) => call('instance:use', dir),
openExternal: (url) => call('app:open-external', url),
openFolder: (kind) => call('app:open-folder', kind),
  showItem: (target) => call('app:show-item', target),
  openLogFile: () => call('system:open-log-file'),
  openGameLogFile: () => call('system:open-game-log-file'),
licenses: () => call('app:licenses'),
licenseText: (relPath) => call('app:license-text', relPath),
onLog: (cb) => on('app:log', cb),
},
config: {
get: () => call('config:get'),
update: (patch) => call('config:update', patch),
addAccount: (name) => call('config:add-account', name),
removeAccount: (id) => call('config:remove-account', id),
selectAccount: (id) => call('config:select-account', id),
},
versions: {
list: () => call('versions:list'),
latest: (force) => call('versions:latest', force),
manifest: (force) => call('versions:manifest', force),
install: (options) => call('versions:install', options),
cancelInstall: () => call('versions:cancel'),
remove: (id) => call('versions:remove', id),
repair: (id) => call('versions:repair', id),
openFolder: (id) => call('versions:open-folder', id),
meta: (id) => call('versions:meta', id),
onProgress: (cb) => on('install:progress', cb),
onStarted: (cb) => on('install:started', cb),
onDone: (cb) => on('install:done', cb),
onError: (cb) => on('install:error', cb),
onLog: (cb) => on('install:log', cb),
},
launch: {
start: (versionId, options) => call('launch:start', versionId, options),
stop: () => call('launch:stop'),
status: () => call('launch:status'),
tail: () => call('launch:tail'),
onLog: (cb) => on('launch:log', cb),
onState: (cb) => on('launch:state', cb),
onExit: (cb) => on('launch:exit', cb),
onProgress: (cb) => on('launch:progress', cb),
},
mods: {
list: (versionId) => call('mods:list', versionId),
add: (versionId) => call('mods:add', versionId),
addPaths: (files, versionId) => call('mods:add-paths', files, versionId),
setEnabled: (file, enabled, versionId) => call('mods:set-enabled', file, enabled, versionId),
remove: (file, versionId) => call('mods:remove', file, versionId),
openFolder: (versionId) => call('mods:open-folder', versionId),
search: (opts) => call('mods:search', opts),
install: (projectId, opts) => call('mods:install', projectId, opts),
checkUpdates: (opts) => call('mods:check-updates', opts),
update: (file, opts) => call('mods:update', file, opts),
},
assets: {
list: (versionId) => call('assets:list', versionId),
add: (kind, versionId) => call('assets:add', kind, versionId),
remove: (kind, file, versionId) => call('assets:remove', kind, file, versionId),
open: (kind, versionId) => call('assets:open', kind, versionId),
search: (kind, opts) => call('assets:search', kind, opts),
install: (kind, projectId, opts) => call('assets:install', kind, projectId, opts),
},
saves: {
list: (versionId) => call('saves:list', versionId),
import: (type, versionId) => call('saves:import', type, versionId),
export: (folder, versionId) => call('saves:export', folder, versionId),
remove: (folder, versionId) => call('saves:remove', folder, versionId),
open: (folder, versionId) => call('saves:open', folder, versionId),
},
modpacks: {
  inspect: (file) => call('modpacks:inspect', file),
  chooseAndImport: () => call('modpacks:choose-and-import'),
  chooseAndImportFull: () => call('modpacks:choose-and-import-full'),
  export: (versionId) => call('modpacks:export', versionId),
  exportFull: (versionId) => call('modpacks:export-full', versionId),
  onProgress: (cb) => on('modpacks:progress', cb),
},
importers: {
scan: () => call('importers:scan'),
run: (source, options) => call('importers:run', source, options),
},
download: {
  onStats: (cb) => on('download:stats', cb),
  measureSources: () => call('download:measure-sources'),
},
lan: {
start: () => call('lan:start'),
rescan: () => call('lan:rescan'),
stop: () => call('lan:stop'),
status: () => call('lan:status'),
announce: (payload) => call('lan:announce', payload),
stopAnnounce: () => call('lan:stop-announce'),
onUpdate: (cb) => on('lan:update', cb),
onSessions: (cb) => on('lan:sessions', cb),
onError: (cb) => on('lan:error', cb),
},
server: {
list: () => call('server:list'),
create: (options) => call('server:create', options),
start: (id) => call('server:start', id),
stop: (id) => call('server:stop', id),
remove: (id) => call('server:remove', id),
status: (id) => call('server:status', id),
send: (id, command) => call('server:send', id, command),
properties: (id) => call('server:properties', id),
writeProperties: (id, patch) => call('server:write-properties', id, patch),
openFolder: (id) => call('server:open-folder', id),
checkPort: (port) => call('server:check-port', port),
firewallStatus: (port) => call('server:firewall-status', port),
firewallOpen: (port) => call('server:firewall-open', port),
firewallClose: (port) => call('server:firewall-close', port),
onLog: (cb) => on('server:log', cb),
onState: (cb) => on('server:state', cb),
onProgress: (cb) => on('server:progress', cb),
},
net: {
diagnose: () => call('net:diagnose'),
probeTcp: (host, port, timeoutMs) => call('diag:probe-tcp', host, port, timeoutMs),
probeServer: (host, port, timeoutMs) => call('diag:probe-server', host, port, timeoutMs),
tunSelfTest: () => call('diag:tun-selftest'),
telemetry: () => call('diag:stats'),
probe: () => call('net:probe'),
discoveryStatus: () => call('net:discovery-status'),
openDiscovery: () => call('net:discovery-open'),
closeDiscovery: () => call('net:discovery-close'),
vpnStatus: () => call('net:vpn-status'),
vpnOpen: (tool) => call('net:vpn-open', tool),
},
aria2: {
status: () => call('aria2:status'),
},
updater: {
check: () => call('updater:check'),
download: (manifest) => call('updater:download', manifest),
apply: (filePath) => call('updater:apply', filePath),
onProgress: (cb) => on('updater:progress', cb),
},
bundled: {
info: () => call('bundled:info'),
install: (tool) => call('bundled:install', tool),
},
voice: {
open: (params) => call('voice:open', params),
start: (opts) => call('voice:start', opts),
stop: () => call('voice:stop'),
status: () => call('voice:status'),
setAlwaysOnTop: (value) => call('voice:set-always-on-top', value),
closeWindow: () => call('voice:close-window'),
onPeers: (cb) => on('voice:peers', cb),
onParams: (cb) => on('voice:params', cb),
onPttPress: (cb) => on('voice:ptt-press', cb),
onPttUnavailable: (cb) => on('voice:ptt-unavailable', cb),
},
system: {
java: () => call('system:java'),
copyText: (text) => call('system:clipboard-write', text),
chooseJava: () => call('system:choose-java'),
chooseGameDir: () => call('system:choose-game-dir'),
resetJava: () => call('system:reset-java'),
},
panels: {
open: (kind) => call('panel:open', kind),
list: () => call('panel:list'),
close: (kind) => call('panel:close', kind),
},
diagnostics: {
  stats: () => call('diag:stats'),
  logs: (lines) => call('diag:logs', lines),
  gameLog: (lines) => call('diag:gamelog', lines),
  appMetrics: () => call('diag:appmetrics'),
  app: () => call('diag:app'),
},
terracotta: {
  status: () => call('terracotta:status'),
  start: () => call('terracotta:start'),
  host: (options) => call('terracotta:host', options),
  join: (options) => call('terracotta:join', options),
  reset: () => call('terracotta:reset'),
  stop: () => call('terracotta:stop'),
},
easytier: {
status: () => call('easytier:status'),
detect: () => call('easytier:detect'),
start: (options) => call('easytier:start', options),
stop: () => call('easytier:stop'),
peers: () => call('easytier:peers'),
},
window: {
minimize: () => call('window:minimize'),
toggleMaximize: () => call('window:toggle-maximize'),
close: () => call('window:close'),
isMaximized: () => call('window:is-maximized'),
onMaximized: (cb) => on('window:maximized', cb),
},
});                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               
