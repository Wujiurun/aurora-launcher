'use strict';

const fs = require('fs');
const path = require('path');
const { app, session, Menu, dialog } = require('electron');
const logger = require('./logger');
const {
  ensureBaseDirs,
  migrateLegacyConfig,
  RENDERER_DIR,
  DATA_MIGRATION,
  BRAND_MIGRATION,
  BASE_DIR,
} = require('./paths');
const { startStaticServer } = require('./static-server');
const { createServices } = require('./services');
const { WindowManager } = require('./windows');
const { IpcController } = require('./ipc');
const terracotta = require('./launcher/terracotta');

// 只有 Windows 用它做任务栏分组/通知归属；其它平台调用没有意义
if (process.platform === 'win32') app.setAppUserModelId('dev.aurostrand.launcher');

// 无 GPU / 显卡驱动有问题的机器（虚拟机、远程桌面、老显卡）：
// 让 Chromium 用软件渲染，避免「GPU process isn't usable」直接崩掉。
if (
  process.env.AUROSTRAND_DISABLE_GPU === '1' ||
  process.env.AURORA_DISABLE_GPU === '1' ||
  process.argv.includes('--disable-gpu')
) {
  app.disableHardwareAcceleration();
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// 多开/实验用：--user-data=目录 给这次运行单独的配置与缓存目录，
// 单实例锁也就互不影响（弱网语音实测要同时开两个实例）。
const userDataArg = process.argv.find((a) => a.startsWith('--user-data='));
if (userDataArg) {
  try {
    app.setPath('userData', path.resolve(userDataArg.slice('--user-data='.length)));
  } catch (e) {
    // 路径不合法就退回默认目录，别影响正常启动
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let staticServer = null;
  let services = null;
  let windows = null;
  let ipc = null;

  app.on('second-instance', () => {
    const win = windows?.getMainWindow();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    migrateLegacyConfig();
    ensureBaseDirs();
    if (DATA_MIGRATION?.moved?.length || DATA_MIGRATION?.copied?.length) {
      logger.info(
        `已把旧安装目录里的数据迁移到安全位置：${DATA_MIGRATION.from} → ${DATA_MIGRATION.to}（${[
          ...(DATA_MIGRATION.moved || []),
          ...(DATA_MIGRATION.copied || []),
        ].join(', ')}）`
      );
    } else if (DATA_MIGRATION?.fallback) {
      logger.warn(`旧安装目录数据迁移失败，本次继续使用旧目录：${DATA_MIGRATION.from}`);
    }
    if (BRAND_MIGRATION?.from) {
      logger.info(`已把旧品牌数据迁到新目录：${BRAND_MIGRATION.from} → ${BRAND_MIGRATION.to}`);
    }
    logger.info(`数据根：${BASE_DIR}`);
    Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(permission === 'media' || permission === 'audioCapture');
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission) => {
      return permission === 'media' || permission === 'audioCapture';
    });

    try {
      staticServer = await startStaticServer(RENDERER_DIR);
      services = createServices();
      windows = new WindowManager({ origin: staticServer, config: services.config, logger });
      ipc = new IpcController({ services, windows, staticServer });
      services.lan.start();
      const main = windows.createMainWindow();
      // 首次启动自动摆出「进程遥测」小窗（默认只做一次）；游戏日志等启动过一次游戏后再从侧栏打开。
      if (!services.config.get('panelsAutoOpened')) {
        main.webContents.once('did-finish-load', () => {
          setTimeout(() => {
            try {
              windows.createPanelWindow('tele');
              services.config.update((data) => {
                data.panelsAutoOpened = true;
              });
            } catch (e) {
              logger.warn(`首次自动开面板失败：${e.message}`);
            }
          }, 900);
        });
      }
      main.webContents.on('console-message', (event, level, message, line, sourceId) => {
        if (level >= 2) logger.warn(`[renderer] ${message} (${sourceId}:${line})`);
      });
      main.webContents.on('render-process-gone', (event, details) => {
        logger.error(`渲染进程异常：${details.reason} (${details.exitCode})`);
      });
      const originalCreateVoice = windows.createVoiceWindow.bind(windows);
      windows.createVoiceWindow = (params = {}) => {
        const win = originalCreateVoice(params);
        if (win && !win.__aurostrandVoiceHooked) {
          win.__aurostrandVoiceHooked = true;
          win.webContents.on('console-message', (event, level, message, line, sourceId) => {
            if (level >= 2) logger.warn(`[voice] ${message} (${sourceId}:${line})`);
          });
          win.on('closed', () => {
            services.voice.stop().catch(() => {});
          });
        }
        return win;
      };
      await maybeScreenshot(main, windows);
    } catch (e) {
      logger.error(`启动失败：${e.stack || e.message}`);
      dialog.showErrorBox('Aurostrand 启动失败', e.message);
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    try {
      services?.lan.stop();
      services?.voice.stop();
      services?.servers.stopAll().catch(() => {});
      terracotta.dispose();
    } catch {
      /* ignore */
    }
    logger.info('启动器退出');
    logger.close();
  });
}

async function maybeScreenshot(win, windows) {
  const arg = process.argv.find((a) => a.startsWith('--screenshot='));
  const voiceArg = process.argv.find((a) => a.startsWith('--voice-screenshot='));
  if (!arg && !voiceArg) return;
  await new Promise((resolve) => {
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', resolve);
    else resolve();
  });
  const route = process.argv.find((a) => a.startsWith('--route='));
  if (route) {
    const name = route.slice('--route='.length).replace(/[^a-z-]/g, '') || 'home';
    await win.webContents.executeJavaScript(`location.hash = '#/${name}'`);
  }
  await new Promise((r) => setTimeout(r, Number(process.argv.find((a) => a.startsWith('--wait-ms='))?.slice(10)) || 2600));
  // 截图时把某个区域滚进视野，例如 --scroll=#session-list，方便验证首屏以下的模块
  const scrollArg = process.argv.find((a) => a.startsWith('--scroll='));
  if (scrollArg) {
    const selector = scrollArg.slice('--scroll='.length);
    try {
      const ok = await win.webContents.executeJavaScript(
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'start' }); return true; })()`
      );
      if (!ok) logger.warn(`截图滚动目标不存在：${selector}`);
      await new Promise((r) => setTimeout(r, 600));
    } catch (e) {
      logger.warn(`截图滚动失败：${e.message}`);
    }
  }
  // 截图用：显示下载任务浮层（仅 --demo-download 时）
  if (process.argv.includes('--demo-download')) {
    try {
      await win.webContents.executeJavaScript('window.__aurostrandDemoDownload && window.__aurostrandDemoDownload()');
      await new Promise((r) => setTimeout(r, 500));
    } catch (e) {
      logger.warn(`下载浮层演示失败：${e.message}`);
    }
  }
  if (process.argv.includes('--debug-saves')) {
    try {
      const result = await win.webContents.executeJavaScript(
        `(async () => { try { return { ok: true, data: await window.aurostrand.saves.list() }; } catch (e) { return { ok: false, error: String(e && e.stack || e) }; } })()`
      );
      logger.info(`调试 saves.list：${JSON.stringify(result)}`);
    } catch (e) {
      logger.warn(`调试脚本失败：${e.message}`);
    }
  }
  if (arg) {
    const target = path.resolve(arg.slice('--screenshot='.length));
    const image = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, image.toPNG());
    logger.info(`截图已保存：${target}`);
  }
  if (voiceArg) {
    const target = path.resolve(voiceArg.slice('--voice-screenshot='.length));
    const voiceMode = process.argv.find((a) => a.startsWith('--voice-mode='));
    const voiceRoom = process.argv.find((a) => a.startsWith('--voice-room='));
    const params = {};
    if (voiceMode) params.mode = voiceMode.slice('--voice-mode='.length);
    if (voiceRoom) params.room = voiceRoom.slice('--voice-room='.length);
    const withArg = (name, key) => {
      const found = process.argv.find((a) => a.startsWith(`--${name}=`));
      if (found) params[key] = found.slice(name.length + 3);
    };
    withArg('voice-host', 'host');
    withArg('voice-port', 'port');
    withArg('voice-pass', 'pass');
    if (process.argv.some((a) => a.startsWith('--voice-name='))) withArg('voice-name', 'name');
    withArg('voice-codec', 'codec');
    const voice = windows.createVoiceWindow(params);
    await new Promise((resolve) => {
      if (voice.webContents.isLoading()) voice.webContents.once('did-finish-load', resolve);
      else resolve();
    });
    // 弱网实测要观察几十秒的语音链路，--voice-hold-ms 可以延长再截图
    const holdRaw = Number(process.argv.find((a) => a.startsWith('--voice-hold-ms='))?.slice(16));
    const hold = Number.isFinite(holdRaw) && holdRaw > 0 ? holdRaw : 3200;
    await new Promise((r) => setTimeout(r, hold));
    const image = await voice.webContents.capturePage();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, image.toPNG());
    logger.info(`语音截图已保存：${target}`);
  }
  setTimeout(() => app.quit(), 400);
}
