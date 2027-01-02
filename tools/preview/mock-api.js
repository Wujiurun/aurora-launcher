/**
 * 预览/截图用的 window.aurostrand 假实现。
 * 只在 tools/preview 里用：把 deck.html 拷一份注入这个脚本，就能在没有 Electron 的机器上
 * 用 Chromium 截图看版式。真实运行永远不会加载它。
 */
(function () {
  const listeners = {};
  const noop = () => () => {};
  const on = (name) => (cb) => {
    listeners[name] = listeners[name] || [];
    if (typeof cb === 'function') listeners[name].push(cb);
    return () => {};
  };

  const versions = [
    { id: '1.21.4-fabric', mcVersion: '1.21.4', loader: 'fabric', installed: true, lastPlayed: Date.now() - 3600e3 },
    { id: '1.20.1-forge', mcVersion: '1.20.1', loader: 'forge', installed: true, lastPlayed: Date.now() - 86400e3 },
    { id: '1.21.4', mcVersion: '1.21.4', loader: 'vanilla', installed: true, lastPlayed: 0 },
  ];
  const config = {
    gameDir: '/TASK/12/.minecraft',
    memoryMB: 8192,
    jvmArgs: '',
    javaPath: '',
    downloadSource: 'auto',
    downloadConcurrency: 16,
    downloadEngine: 'auto',
    selectedVersionId: '1.21.4-fabric',
    accounts: [{ id: 'a1', name: 'Steve', type: 'offline' }],
    selectedAccountId: 'a1',
    uiVariant: 'deck',
    voice: {},
    easytier: { networkName: 'aurostrand-home', peers: [] },
  };
  const info = {
    version: '1.1.0-deck',
    electron: '44.10.2',
    chrome: '138.0.7204.0',
    node: '22.20.0',
    platform: 'win32',
    arch: 'x64',
    osVersion: 'Windows 11 26H2',
    dataDir: 'C:/Users/aurostrand/AppData/Roaming/Aurostrand',
    logDir: 'C:/Users/aurostrand/AppData/Roaming/Aurostrand/logs',
    runtimeDir: 'C:/Users/aurostrand/AppData/Roaming/Aurostrand/runtime',
    gameDir: config.gameDir,
    totalMemMB: 32768,
    freeMemMB: 19600,
    cpus: 8,
    hostname: 'AUROSTRAND-PC',
  };

  let t = 0;
  const tick = () => {
    t += 1;
    return {
      at: Date.now(),
      platform: 'win32',
      arch: 'x64',
      hostname: 'AUROSTRAND-PC',
      cores: 8,
      model: 'Intel(R) Core(TM) Ultra 7 355',
      load1: 2.4 + Math.sin(t / 4),
      loadPercent: 32,
      cpuPercent: 24 + Math.sin(t / 3) * 14 + (t % 7),
      memTotal: 34359738368,
      memFree: 20552089600,
      memUsedPercent: 40 + Math.sin(t / 6) * 4,
      proc: { pid: 8812, rss: 186 * 1048576, heapUsed: 96 * 1048576, heapTotal: 140 * 1048576, external: 12 * 1048576, uptimeSec: 5400 + t * 2 },
      disk: { total: 1024209543168, free: 486158073856 },
      net: { rxBps: 284000 + Math.sin(t / 2) * 90000, txBps: 42000, rxTotal: 8e9, txTotal: 3e9 },
      osUptimeSec: 86100,
    };
  };

  const logSeed = [
    '启动器启动 1.1.0-deck（win32 x64）',
    '版本清单已缓存：1.21.4 / 1.20.1 / 1.21.1',
    '联机广播已在 2 块网卡上加入组播组',
    'EasyTier 未安装：tools/easytier/easytier-core.exe 不存在',
    '语音窗口热键 F9 已注册',
    '下载源自动选择 BMCLAPI，回退 Mojang',
    '版本 1.21.4-fabric 校验完成：2,184 个文件，0 缺失',
    '内存上限 8192 MB，自动选择 Java 21',
    '面板注册表 21 项，搜索索引就绪',
    'DECK 界面已加载，遥测 1.8 秒 / 次',
  ];
  const logs = () => ({
    file: 'C:/Users/aurostrand/AppData/Roaming/Aurostrand/logs/launcher.log',
    size: 248196,
    mtime: Date.now(),
    truncated: false,
    lines: logSeed.map((text, i) => ({
      time: new Date(Date.now() - (logSeed.length - i) * 7000).toISOString(),
      level: i === 3 ? 'warn' : 'info',
      text,
    })),
  });

  const app = {
    info: () => Promise.resolve(info),
    paths: () => Promise.resolve({ ...info }),
    licenses: () => Promise.resolve([]),
    onLog: on('appLog'),
  };

  const stub = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') return undefined;
        return () => Promise.resolve(null);
      },
    }
  );

  window.aurostrand = {
    app,
    config: {
      get: () => Promise.resolve(config),
      update: () => Promise.resolve(config),
      set: () => Promise.resolve(config),
    },
    versions: {
      list: () => Promise.resolve(versions),
      onStarted: noop,
      onProgress: noop,
      onInstalled: noop,
      onDone: noop,
      onError: noop,
      cancelInstall: () => Promise.resolve({ cancelled: true }),
      status: () => Promise.resolve({}),
    },
    launch: { onState: noop, onLog: noop, onProgress: noop, onExit: noop, status: () => Promise.resolve({ running: false }), launch: () => Promise.resolve({}), stop: () => Promise.resolve(true) },
    lan: {
      status: () => Promise.resolve({ worlds: [], sessions: [], addresses: [{ name: '以太网', address: '192.168.1.20' }], announcing: { active: false } }),
      start: () => Promise.resolve({ worlds: [], addresses: [] }),
      rescan: () => Promise.resolve({ worlds: [], sessions: [], addresses: [], announcing: { active: false }, sent: 2 }),
      onUpdate: noop,
      onSessions: noop,
      onError: noop,
      stop: () => Promise.resolve(true),
    },
    voice: { status: () => Promise.resolve({ running: false }), onPeers: noop, open: () => Promise.resolve(true) },
    download: { onStats: noop },
    server: { onLog: noop, onState: noop, onProgress: noop, list: () => Promise.resolve([]) },
    window: { onMaximized: noop, minimize: () => {}, toggleMaximize: () => {}, close: () => {}, isMaximized: () => Promise.resolve(false) },
    updater: { check: () => Promise.resolve({ ok: true, available: false }), onProgress: noop },
    diagnostics: {
      stats: () => Promise.resolve(tick()),
      logs: () => Promise.resolve(logs()),
      app: () => Promise.resolve({ ...info, pid: 8812, uptimeSec: 5400, selectedVersionId: config.selectedVersionId, accounts: config.accounts, openPanels: ['status'] }),
    },
    panels: { open: () => Promise.resolve({}), list: () => Promise.resolve([]), close: () => Promise.resolve([]) },
    easytier: { status: () => Promise.resolve({ available: false, running: false, installHint: 'tools/easytier/' }), detect: () => Promise.resolve({ available: false }), start: () => Promise.reject(new Error('没找到 EasyTier 二进制')), stop: () => Promise.resolve({}), peers: () => Promise.resolve({ peers: [], raw: '' }) },
    net: { diagnose: () => Promise.resolve({}), probe: () => Promise.resolve({}), probeTcp: () => Promise.resolve({ ok: true, ms: 23 }), discoveryStatus: () => Promise.resolve({}), vpnStatus: () => Promise.resolve([]) },
    system: { java: () => Promise.resolve({}), copyText: () => Promise.resolve(true) },
  };

  // 未列出的命名空间统一给一个「怎么调都不炸」的桩
  for (const key of ['mods', 'assets', 'modpacks', 'saves', 'instances', 'java', 'aria2', 'bundled', 'importers', 'logs']) {
    if (!window.aurostrand[key]) window.aurostrand[key] = stub;
  }

  // 每个命名空间再包一层：漏写的成员按名字兜底（on* 当订阅、其它当空 Promise）
  for (const key of Object.keys(window.aurostrand)) {
    const ns = window.aurostrand[key];
    if (!ns || typeof ns !== 'object') continue;
    window.aurostrand[key] = new Proxy(ns, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === 'then') return undefined;
        if (typeof prop === 'string' && prop.startsWith('on')) return () => () => {};
        return () => Promise.resolve(null);
      },
    });
  }

  // 预览场景：?demo=search 打开搜索框并输入；?demo=settings 进设置页并定位
  const demo = new URLSearchParams(location.search).get('demo');
  if (demo === 'search') {
    setTimeout(() => {
      const input = document.getElementById('deck-search');
      if (!input) return;
      input.focus();
      input.value = 'nei cun';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, 1200);
  }
  if (demo === 'easytier') {
    const tryScroll = (n) => {
      const room = document.getElementById('et-room');
      if (room) {
        room.closest('.panel')?.scrollIntoView({ block: 'center' });
        return;
      }
      if (n > 0) setTimeout(() => tryScroll(n - 1), 250);
    };
    setTimeout(() => {
      location.hash = '#/multiplayer';
      setTimeout(() => tryScroll(20), 400);
    }, 500);
  }
  if (demo === 'settings' || demo === 'focus') {
    // 搜「nei cun」→ 回车 → 落在设置页的「最大内存」那一行（设置项直搜的演示）
    setTimeout(() => {
      const input = document.getElementById('deck-search');
      if (!input) return;
      input.value = 'nei cun';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }, 350);
    }, 900);
  }
})();
