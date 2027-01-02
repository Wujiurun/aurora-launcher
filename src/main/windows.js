'use strict';

const path = require('path');
const { BrowserWindow, screen, shell, globalShortcut } = require('electron');
const { PRELOAD_FILE } = require('./paths');

function clampBounds(bounds, config) {
  const width = Math.max(1040, Math.min(3840, Number(bounds?.width) || 1280));
  const height = Math.max(680, Math.min(2160, Number(bounds?.height) || 820));
  let x = Number.isFinite(bounds?.x) ? bounds.x : null;
  let y = Number.isFinite(bounds?.y) ? bounds.y : null;
  if (x != null && y != null) {
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const a = d.workArea;
      return x + 80 > a.x && y + 80 > a.y && x < a.x + a.width - 80 && y < a.y + a.height - 80;
    });
    if (!visible) {
      x = null;
      y = null;
    }
  }
  return { width, height, x, y };
}

class WindowManager {
  constructor({ origin, config, logger }) {
    this.origin = origin;
    this.config = config;
    this.logger = logger;
    this.mainWindow = null;
    this.voiceWindow = null;
    this.panels = new Map();
    this._voiceHotkey = null;
    this._saveTimer = null;
  }

  getMainWindow() {
    return this.mainWindow;
  }

  getVoiceWindow() {
    return this.voiceWindow;
  }

  createMainWindow() {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.focus();
      return this.mainWindow;
    }
    const data = this.config.get('window') || {};
    const bounds = clampBounds(data, this.config);
    const icon = path.resolve(__dirname, '..', '..', 'build', 'icon.png');
    const win = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x ?? undefined,
      y: bounds.y ?? undefined,
      minWidth: 1040,
      minHeight: 680,
      frame: false,
      show: false,
      backgroundColor: '#0b0f14',
      title: 'Aurostrand',
      icon,
      titleBarStyle: 'hidden',
      roundedCorners: true,
      webPreferences: {
        preload: PRELOAD_FILE,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
        webgl: true,
      },
    });
    this.mainWindow = win;
    if (data.maximized) win.maximize();
    win.once('ready-to-show', () => {
      if (data.maximized) win.maximize();
      win.show();
      win.focus();
    });
    // 新界面「数据流 Deck」：功能区树 + 搜索栏 + 主面板 + 遥测栏；旧的 index.html 留作经典界面。
    const variant = this.config.get('uiVariant') === 'classic' ? '/index.html' : '/deck.html';
    win.loadURL(this.origin.url(variant));
    this._wireWindow(win, 'main');
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(this.origin.origin)) {
        event.preventDefault();
        if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      }
    });
    win.on('closed', () => {
      this.mainWindow = null;
      if (this.voiceWindow && !this.voiceWindow.isDestroyed()) this.voiceWindow.close();
    });
    if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
    return win;
  }

  /**
   * 独立面板窗口：系统状态 / 软件日志 / 软件状态。
   * 「分离的面板」是新界面刻意做的结构——这几块不占主窗口的版面，
   * 想盯 CPU 或日志就单独拉一个窗口放到副屏，主窗口继续干活。
   */
  createPanelWindow(kind) {
    const presets = {
      status: { width: 460, height: 620, minWidth: 360, minHeight: 420, title: '系统状态' },
      logs: { width: 720, height: 560, minWidth: 420, minHeight: 320, title: '软件日志' },
      app: { width: 520, height: 600, minWidth: 380, minHeight: 400, title: '软件状态' },
      // 四个监控窗口现在各管一个方向：整机状态 / 启动器进程 / 启动器日志 / 游戏日志。
      tele: { width: 420, height: 620, minWidth: 360, minHeight: 320, title: '进程遥测' },
      trace: { width: 820, height: 420, minWidth: 460, minHeight: 220, title: '游戏日志' },
    };
    const preset = presets[kind];
    if (!preset) throw new Error(`未知面板：${kind}`);
    const existing = this.panels.get(kind);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return existing;
    }
    const saved = this.config.get('panelWindows')?.[kind] || {};
    // 面板有自己的尺寸下限，不能套主窗口的 clampBounds（那会把小面板强行拉到 1040×680）
    const width = Math.max(preset.minWidth, Math.min(1600, Number(saved.width) || preset.width));
    const height = Math.max(preset.minHeight, Math.min(1200, Number(saved.height) || preset.height));
    let px = Number.isFinite(saved.x) ? saved.x : null;
    let py = Number.isFinite(saved.y) ? saved.y : null;
    if (px != null && py != null) {
      const visible = screen.getAllDisplays().some((d) => {
        const a = d.workArea;
        return px + 80 > a.x && py + 80 > a.y && px < a.x + a.width - 80 && py < a.y + a.height - 80;
      });
      if (!visible) {
        px = null;
        py = null;
      }
    }
    const bounds = { width, height, x: px, y: py };
    if (px == null || py == null) {
      // 第一次开这类面板：用「层叠」把新窗错开，别几个小窗全叠在同一点上（用户要的是一窗一管，
      // 叠在一起等于又变成一坨）。基准点取主窗左下方向，按已开面板数递增偏移，越界再回卷。
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const open = [...this.panels.values()].filter((w) => w && !w.isDestroyed()).length;
      const step = 36;
      const slot = open % 6;
      let cx = area.x + Math.round(area.width * 0.52) + slot * step;
      let cy = area.y + Math.round(area.height * 0.18) + slot * step;
      cx = Math.min(cx, area.x + area.width - Math.min(width, area.width) - 12);
      cy = Math.min(cy, area.y + area.height - Math.min(height, area.height) - 12);
      bounds.x = Math.max(area.x, cx);
      bounds.y = Math.max(area.y, cy);
    }
    const icon = path.resolve(__dirname, '..', '..', 'build', 'icon.png');
    const win = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x ?? undefined,
      y: bounds.y ?? undefined,
      minWidth: preset.minWidth,
      minHeight: preset.minHeight,
      frame: false,
      show: false,
      resizable: true,
      backgroundColor: '#050809',
      title: `${preset.title} · Aurostrand`,
      icon,
      titleBarStyle: 'hidden',
      webPreferences: {
        preload: PRELOAD_FILE,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.panels.set(kind, win);
    win.loadURL(this.origin.url(`/panel.html?kind=${encodeURIComponent(kind)}`));
    win.once('ready-to-show', () => {
      win.show();
      win.focus();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.on('resize', () => this._savePanelBounds(kind, win));
    win.on('move', () => this._savePanelBounds(kind, win));
    win.on('closed', () => {
      this.panels.delete(kind);
    });
    if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
    return win;
  }

  _savePanelBounds(kind, win) {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    const b = win.getBounds();
    this.config.update((data) => {
      data.panelWindows = { ...(data.panelWindows || {}), [kind]: { width: b.width, height: b.height, x: b.x, y: b.y } };
    });
  }

  listPanels() {
    return [...this.panels.entries()]
      .filter(([, win]) => win && !win.isDestroyed())
      .map(([kind]) => kind);
  }

  closePanel(kind) {
    const win = this.panels.get(kind);
    if (win && !win.isDestroyed()) win.close();
  }

  createVoiceWindow(params = {}) {
    if (this.voiceWindow && !this.voiceWindow.isDestroyed()) {
      this.voiceWindow.show();
      this.voiceWindow.focus();
      if (params.mode) {
        this.voiceWindow.webContents.send('voice:params', params);
      }
      return this.voiceWindow;
    }
    const main = this.mainWindow;
    let x;
    let y;
    if (main && !main.isDestroyed()) {
      const b = main.getBounds();
      x = b.x + b.width - 430;
      y = b.y + 80;
    }
    const icon = path.resolve(__dirname, '..', '..', 'build', 'icon.png');
    const win = new BrowserWindow({
      width: 408,
      height: 700,
      minWidth: 360,
      minHeight: 560,
      x,
      y,
      frame: false,
      show: false,
      resizable: true,
      backgroundColor: '#0b0f14',
      title: 'Aurostrand 语音',
      icon,
      titleBarStyle: 'hidden',
      alwaysOnTop: Boolean(params.alwaysOnTop),
      webPreferences: {
        preload: PRELOAD_FILE,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.voiceWindow = win;
    const query = new URLSearchParams();
    for (const key of ['mode', 'host', 'port', 'room', 'name', 'pass', 'codec']) {
      if (params[key] != null && params[key] !== '') query.set(key, String(params[key]));
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    win.loadURL(this.origin.url(`/voice.html${suffix}`));
    win.once('ready-to-show', () => {
      win.show();
      win.focus();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.on('closed', () => {
      this.voiceWindow = null;
      this.unregisterVoiceHotkey();
    });
    this.registerVoiceHotkey(win);
    if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
    return win;
  }

  /**
   * 游戏里鼠标被锁住，只能靠全局热键开麦。
   * F9 的选择依据：Minecraft 默认只占 F1/F2/F3/F5/F11（另有 F3 组合键），
   * Windows 全局快捷键表里 F7/F8/F9 都没有系统动作；打字聊天也不会撞上 F9。
   * Electron 的 globalShortcut 只有按下事件、拿不到松开，所以做成「按一下开、再按一下关」。
   */
  registerVoiceHotkey(win) {
    if (this._voiceHotkey) return;
    const key = 'F9';
    let ok = false;
    try {
      ok = globalShortcut.register(key, () => {
        const voice = this.voiceWindow;
        if (voice && !voice.isDestroyed()) voice.webContents.send('voice:ptt-press');
      });
    } catch (e) {
      this.logger.warn(`语音对讲热键注册失败：${e.message}`);
    }
    if (ok) {
      this._voiceHotkey = key;
      this.logger.info(`语音对讲热键已注册：${key}（游戏内按一下开麦，再按一下关麦）`);
      return;
    }
    this.logger.warn(`语音对讲热键 ${key} 被其它程序占用，游戏内无法按键说话`);
    win.webContents.once('did-finish-load', () => {
      if (!win.isDestroyed()) win.webContents.send('voice:ptt-unavailable', key);
    });
  }

  unregisterVoiceHotkey() {
    if (!this._voiceHotkey) return;
    try {
      globalShortcut.unregister(this._voiceHotkey);
    } catch {
      /* ignore */
    }
    this.logger.info('语音对讲热键已释放');
    this._voiceHotkey = null;
  }

  _wireWindow(win, kind) {
    const save = () => {
      if (kind !== 'main') return;
      if (!win || win.isDestroyed() || win.isMinimized()) return;
      const isMax = win.isMaximized();
      const b = win.getNormalBounds();
      this.config.update((data) => {
        data.window = {
          ...data.window,
          width: b.width,
          height: b.height,
          x: b.x,
          y: b.y,
          maximized: isMax,
        };
      });
    };
    const debounced = () => {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(save, 500);
    };
    win.on('resize', debounced);
    win.on('move', debounced);
    win.on('maximize', () => {
      debounced();
      this.sendToMain('window:maximized', true);
    });
    win.on('unmaximize', () => {
      debounced();
      this.sendToMain('window:maximized', false);
    });
    win.on('close', save);
  }

  broadcast(channel, payload) {
    const extra = [...this.panels.values()];
    for (const win of [this.mainWindow, this.voiceWindow, ...extra]) {
      if (win && !win.isDestroyed()) {
        try {
          win.webContents.send(channel, payload);
        } catch {
          /* ignore */
        }
      }
    }
  }

  sendToMain(channel, payload) {
    const win = this.mainWindow;
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send(channel, payload);
      } catch {
        /* ignore */
      }
    }
  }

  sendToVoice(channel, payload) {
    const win = this.voiceWindow;
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send(channel, payload);
      } catch {
        /* ignore */
      }
    }
  }

  closeVoice() {
    if (this.voiceWindow && !this.voiceWindow.isDestroyed()) this.voiceWindow.close();
  }
}

module.exports = { WindowManager, clampBounds };
