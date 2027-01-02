import { api, toast, confirmDialog, fmtBytes, loaderName } from './core.js';
import { renderHome, mountHome } from './pages/home.js';
import { renderVersions, mountVersions } from './pages/versions.js';
import { renderDownload, mountDownload } from './pages/download.js';
import { renderMods, mountMods } from './pages/mods.js';
import { renderAssets, mountAssets } from './pages/assets.js';
import { renderSaves, mountSaves } from './pages/saves.js';
import { renderMultiplayer, mountMultiplayer } from './pages/multiplayer.js';
import { renderServer, mountServer } from './pages/server.js';
import { renderVoice, mountVoice } from './pages/voice.js';
import { renderSettings, mountSettings } from './pages/settings.js';
import { renderAbout, mountAbout } from './pages/about.js';
const PAGES = {
  home: { title: '首页', crumb: '欢迎回来', render: renderHome, mount: mountHome },
  versions: { title: '版本管理', crumb: '安装、修复、启动', render: renderVersions, mount: mountVersions },
  download: { title: '下载中心', crumb: 'Minecraft 与 Mod 加载器', render: renderDownload, mount: mountDownload },
  mods: { title: 'Mod 管理', crumb: '安装、启停、Modrinth', render: renderMods, mount: mountMods },
  assets: { title: '资源包 / 光影', crumb: 'zip 安装、删除、回收站', render: renderAssets, mount: mountAssets },
  saves: { title: '存档', crumb: '导入、导出、备份', render: renderSaves, mount: mountSaves },
  multiplayer: { title: '联机', crumb: '局域网 · 虚拟局域网', render: renderMultiplayer, mount: mountMultiplayer },
  server: { title: '开服', crumb: '本机开服务器 · 端口直连', render: renderServer, mount: mountServer },
  voice: { title: '语音', crumb: '独立窗口 · 边玩边聊', render: renderVoice, mount: mountVoice },
  settings: { title: '设置', crumb: '账号、Java、下载', render: renderSettings, mount: mountSettings },
  about: { title: '关于', crumb: '版本、开源许可', render: renderAbout, mount: mountAbout },
};
const state = {
  info: null,
  config: null,
  versions: [],
  latest: null,
  manifest: null,
  selectedVersionId: '',
  lan: [],
  addresses: [],
  launchState: { running: false },
  logs: [],
  install: null,
  voicePeers: [],
  voiceStatus: { running: false },
  route: 'home',
  modsVersionId: '',
};
let pageCleanup = null;
let lastRoute = null;
let renderQueued = false;
const ctx = {
  state,
  api,
  navigate,
  render: () => render(true),
  refresh,
  refreshConfig,
  refreshVersions,
  refreshLatest,
  selectVersion,
  launchVersion,
  stopGame,
  installVersion,
  openVoice,
  toast,
  confirmDialog,
  getSelected,
  getSelectedMeta,
  updateChrome,
  fmtBytes,
  loaderName,
};
function navigate(route, { replace = false } = {}) {
  if (!PAGES[route]) route = 'home';
  const hash = `#/${route}`;
  if (location.hash === hash) {
    state.route = route;
    render(true);
  } else if (replace) {
    history.replaceState(null, '', hash);
    state.route = route;
    render(true);
  } else {
    location.hash = hash;
  }
}
function getSelected() {
  return state.versions.find((v) => v.id === state.selectedVersionId) || null;
}
function getSelectedMeta() {
  const v = getSelected();
  if (!v) return null;
  return {
    id: v.id,
    loader: v.loader || 'vanilla',
    mcVersion: v.mcVersion || v.id,
    javaMajor: v.javaMajor,
  };
}
function routeFromHash() {
  const m = /^#\/([a-z-]+)/.exec(location.hash || '');
  return m && PAGES[m[1]] ? m[1] : 'home';
}
async function refreshConfig() {
  state.config = await api.config.get();
  if (state.selectedVersionId && !state.versions.some((v) => v.id === state.selectedVersionId)) {
    state.selectedVersionId = '';
  }
  if (!state.selectedVersionId) {
    if (state.config.selectedVersionId && state.versions.some((v) => v.id === state.config.selectedVersionId)) {
      state.selectedVersionId = state.config.selectedVersionId;
    } else {
      state.selectedVersionId = state.versions[0]?.id || '';
    }
  }
  updateChrome();
}
async function refreshVersions() {
  state.versions = await api.versions.list();
  if (!state.selectedVersionId || !state.versions.some((v) => v.id === state.selectedVersionId)) {
    state.selectedVersionId = state.versions[0]?.id || '';
  }
  updateChrome();
  render();
}
async function refreshLatest(force = false) {
  try {
    state.latest = await api.versions.latest(force);
  } catch (e) {
    if (force) toast(`获取最新版本失败：${e.message}`, 'error');
    state.latest = null;
  }
  updateChrome();
  if (state.route === 'home' || state.route === 'download') render();
}
function refresh() {
  return Promise.all([refreshConfig(), refreshVersions(), refreshLatest()]).catch((e) =>
    toast(e.message, 'error')
  );
}
async function selectVersion(id) {
  state.selectedVersionId = id;
  try {
    await api.config.update({ selectedVersionId: id });
    state.config.selectedVersionId = id;
  } catch (e) {
    toast(e.message, 'error');
  }
  updateChrome();
  render();
}
async function launchVersion(versionId = state.selectedVersionId, options = {}) {
  if (state.launchState.running) {
    toast('游戏已经在运行了', 'warn');
    return;
  }
  if (!versionId) {
    toast('先安装一个版本再启动', 'warn');
    navigate('download');
    return;
  }
  try {
    state.launchState = { running: true, versionId, phase: 'preparing' };
    updateChrome();
    render();
    await api.launch.start(versionId, options);
    toast('游戏启动中，窗口马上出现', 'success');
  } catch (e) {
    state.launchState = { running: false };
    updateChrome();
    render();
    toast(e.message, 'error', 7000);
  }
}
async function stopGame() {
  const ok = await confirmDialog('结束游戏', '强制结束游戏可能丢失未保存的进度，确定吗？', {
    confirmText: '结束游戏',
    danger: true,
  });
  if (!ok) return;
  await api.launch.stop();
}
async function installVersion(kind, mcVersion, loaderVersion = '') {
  if (state.install) {
    toast('已经有一个安装任务在进行了', 'warn');
    return;
  }
  try {
    const result = await api.versions.install({ kind, mcVersion, loaderVersion });
    await refreshVersions();
    await refreshLatest();
    if (result?.id) {
      state.selectedVersionId = result.id;
      await api.config.update({ selectedVersionId: result.id });
      state.config.selectedVersionId = result.id;
      toast(`安装完成：${result.id}`, 'success');
      render();
    }
  } catch (e) {
    state.install = null;
    updateChrome();
    updateDownloadPanel();
    toast(e.message, e.message === '已取消' ? 'info' : 'error', 8000);
    hideInstallDockSoon();
  }
}
async function openVoice(params = {}) {
  try {
    await api.voice.open(params);
    if (state.config) {
      state.config.voice = { ...state.config.voice, ...(params.room ? { lastRoom: params.room } : {}) };
    }
  } catch (e) {
    toast(e.message, 'error');
  }
}
function updateChrome() {
  const info = state.info;
  const config = state.config;
  if (!config) return;
  const selected = getSelected();
  document.getElementById('side-version').textContent = info?.version || '1.0.2';
  const user = document.getElementById('user-card');
  if (user) {
    const account = config.accounts?.find((a) => a.id === config.selectedAccountId) || config.accounts?.[0];
    user.innerHTML = `
      ${avatarMarkup(account?.name || '?')}
      <div class="user-card-info">
        <strong>${escapeHtml(account?.name || '未登录')}</strong>
        <span>离线账号 · 点击管理</span>
      </div>`;
    user.onclick = () => navigate('settings');
  }
  const statusVersion = document.getElementById('status-version');
  if (statusVersion) {
    statusVersion.textContent = selected ? `${selected.id} · ${loaderName(selected.loader)}` : '未选择版本';
  }
  const mem = document.getElementById('status-memory');
  if (mem) mem.textContent = `${(config.memoryMB / 1024).toFixed(config.memoryMB % 1024 ? 1 : 0)} GB 内存`;
  const java = document.getElementById('status-java');
  if (java) java.textContent = config.javaPath ? '自定义 Java' : 'Java 自动';
  const lanDot = document.getElementById('lan-dot');
  if (lanDot) lanDot.classList.toggle('on', state.lan.length > 0);
  const statusLan = document.getElementById('status-lan');
  if (statusLan) {
    statusLan.innerHTML = `<span class="dot" style="${state.lan.length ? '' : 'background:#627185;box-shadow:none'}"></span>局域网 · ${state.lan.length} 个世界`;
  }
  const peers = state.voicePeers.length;
  const badge = document.getElementById('voice-badge');
  if (badge) {
    badge.hidden = peers <= 0;
    badge.textContent = String(peers);
  }
  const statusVoice = document.getElementById('status-voice');
  if (statusVoice) {
    statusVoice.innerHTML = `<svg class="icon"><use href="#i-mic"></use></svg>${
      state.voiceStatus.running ? `语音房间 ${escapeHtml(state.voiceStatus.room || '')}` : '语音未开启'
    }`;
  }
  const net = document.getElementById('net-pill');
  if (net) {
    net.classList.toggle('busy', Boolean(state.launchState.running || state.install));
    updateNetPill();
  }
}
function updateNetPill() {
  const pill = document.getElementById('net-pill');
  const text = document.getElementById('net-text');
  if (!pill || !text) return;
  if (state.launchState.running) {
    text.textContent = '游戏运行中';
    return;
  }
  if (state.install) {
    const sp = Number(state.downloadStats?.speed) || 0;
    text.textContent = sp > 0 ? `${fmtBytes(sp)}/s` : '下载中';
    return;
  }
  const data = state.netProbe;
  if (!data) {
    pill.classList.remove('good', 'ok', 'bad');
    text.textContent = '检测中…';
    return;
  }
  const ok = (data?.results || []).filter((r) => r.ok && Number.isFinite(r.ms));
  const best = ok.length ? Math.min(...ok.map((r) => r.ms)) : null;
  pill.classList.toggle('good', best != null && best < 150);
  pill.classList.toggle('ok', best != null && best >= 150 && best < 400);
  pill.classList.toggle('bad', best == null || best >= 400);
  text.textContent = best != null ? `${best} ms` : '网络离线';
  if (data?.results?.length) {
    pill.title = data.results
      .map((r) => `${r.name}：${r.ok ? `${r.ms} ms` : '不可达'}`)
      .join('\n');
  }
}
async function probeNetwork() {
  try {
    state.netProbe = await api.net.probe();
    try {
      localStorage.setItem('aurostrand.netProbe', JSON.stringify(state.netProbe));
    } catch {
      /* ignore */
    }
  } catch {
    state.netProbe = { results: [] };
  }
  updateNetPill();
}
function avatarMarkup(name) {
  let hash = 0;
  for (const ch of String(name || '?')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `<div class="avatar" style="--avatar-hue:${hash % 360}"><span>${escapeHtml(
    String(name || '?').slice(0, 1).toUpperCase()
  )}</span></div>`;
}
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function render(force = false) {
  if (renderQueued && !force) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    doRender();
  });
}
function doRender() {
  const route = state.route;
  const page = PAGES[route] || PAGES.home;
  const container = document.getElementById('page');
  if (!container) return;
  const activeEl = document.activeElement;
  const savedFocus =
    activeEl &&
    container.contains(activeEl) &&
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) &&
    !activeEl.disabled
      ? {
          id: activeEl.id,
          tag: activeEl.tagName,
          value: activeEl.value,
          start: activeEl.selectionStart,
          end: activeEl.selectionEnd,
          scrollTop: activeEl.scrollTop,
        }
      : null;
  if (pageCleanup) {
    try {
      pageCleanup();
    } catch {
      /* ignore */
    }
    pageCleanup = null;
  }
  document.getElementById('page-title').textContent = page.title;
  document.getElementById('page-crumb').textContent = page.crumb;
  for (const item of document.querySelectorAll('.nav-item')) {
    item.classList.toggle('active', item.dataset.route === route);
  }
  const scroll = container.scrollTop;
  container.innerHTML = page.render(ctx);
  if (lastRoute !== route) container.scrollTop = 0;
  else container.scrollTop = scroll;
  lastRoute = route;
  try {
    pageCleanup = page.mount?.(container, ctx) || null;
  } catch (e) {
    console.error(e);
    toast(`页面渲染出错：${e.message}`, 'error');
  }
  if (savedFocus && savedFocus.id) {
    const el = document.getElementById(savedFocus.id);
    if (el && container.contains(el) && el.tagName === savedFocus.tag && !el.disabled) {
      el.value = savedFocus.value;
      try { el.focus({ preventScroll: true }); } catch { el.focus(); }
      try { if (savedFocus.start != null) el.setSelectionRange(savedFocus.start, savedFocus.end); } catch {}
      el.scrollTop = savedFocus.scrollTop;
    }
  }
  updateChrome();
}
let lastInstallLabel = '';
let dlDetailLines = [];
function appendInstallDetail(line) {
  const text = String(line || '').trim();
  if (!text) return;
  const el = document.getElementById('install-detail');
  if (!el) return;
  el.hidden = false;
  el.closest('.install-dock')?.classList.add('has-detail');
  el.textContent = `${el.textContent ? `${el.textContent}\n` : ''}[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${text}`.slice(-6000);
  el.scrollTop = el.scrollHeight;
}
function setDlDetail(lines) {
  dlDetailLines = (lines || []).slice(-80);
  const el = document.getElementById('dl-detail');
  if (!el) return;
  el.hidden = dlDetailLines.length === 0;
  el.textContent = dlDetailLines.join('\n');
  el.scrollTop = el.scrollHeight;
}
function appendDlDetail(line) {
  const text = String(line || '').trim();
  if (!text) return;
  setDlDetail([...dlDetailLines, `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${text}`]);
}
function showInstallDock(data) {
  const dock = document.getElementById('install-dock');
  if (!dock) return;
  dock.hidden = false;
  lastInstallLabel = '';
  const detail = document.getElementById('install-detail');
  if (detail) {
    detail.textContent = '';
    detail.hidden = true;
  }
  dock.classList.remove('has-detail');
  document.getElementById('install-title').textContent =
    data.kind === 'repair' ? `补全 ${data.mcVersion} 的文件` : `安装 ${data.mcVersion}${data.kind !== 'vanilla' ? ` · ${loaderName(data.kind)}` : ''}`;
  document.getElementById('install-percent').textContent = '0%';
  document.getElementById('install-fill').style.width = '0%';
  document.getElementById('install-sub').textContent = '准备中…';
  const cancel = document.getElementById('install-cancel');
  if (cancel) {
    cancel.hidden = !data || data.kind === 'java';
    cancel.disabled = false;
    cancel.textContent = '取消';
  }
}
function updateInstallDock(p) {
  const dock = document.getElementById('install-dock');
  if (!dock || dock.hidden) return;
  const percent = Math.max(0, Math.min(100, Number(p.percent) || 0));
  document.getElementById('install-percent').textContent = `${percent.toFixed(0)}%`;
  document.getElementById('install-fill').style.width = `${percent}%`;
  document.getElementById('install-sub').textContent = p.label || '';
  if (p.label && p.label !== lastInstallLabel) {
    lastInstallLabel = p.label;
    appendInstallDetail(p.label);
  }
}
function hideInstallDockSoon(delay = 900) {
  setTimeout(() => {
    const dock = document.getElementById('install-dock');
    if (dock) dock.hidden = true;
  }, delay);
}
const DL_COLS = 64;
const DL_ROWS = 12;
const DL_CELLS = DL_COLS * DL_ROWS;
let dlCells = null;
let dlLitCells = 0;
let dlLastReceived = 0;
let dlPctHigh = 0;
let dlPctLastReceived = 0;
let dlHideTimer = null;
let dlPinned = false;
const DL_SPARK_POINTS = 90;
let dlSpeedHistory = [];

function resetDownloadGauges() {
  dlPctHigh = 0;
  dlPctLastReceived = 0;
  dlLastReceived = 0;
  dlLitCells = 0;
  dlSpeedHistory = [];
}
function pushSpeedSample(speed) {
  dlSpeedHistory.push(Math.max(0, Number(speed) || 0));
  if (dlSpeedHistory.length > DL_SPARK_POINTS) dlSpeedHistory.splice(0, dlSpeedHistory.length - DL_SPARK_POINTS);
}
function renderSpark() {
  const line = document.getElementById('dl-spark-line');
  const area = document.getElementById('dl-spark-area');
  const peakEl = document.getElementById('dl-spark-peak');
  if (!line || !area) return;
  const hist = dlSpeedHistory;
  if (hist.length < 2) {
    line.setAttribute('d', '');
    area.setAttribute('d', '');
    document.getElementById('dl-spark-dot')?.setAttribute('r', '0');
    if (peakEl) peakEl.textContent = '等待数据';
    return;
  }
  const w = 320;
  const h = 40;
  const peak = Math.max(...hist, 1);
  const step = w / (DL_SPARK_POINTS - 1);
  const offset = w - (hist.length - 1) * step;
  const pts = hist.map((v, i) => [offset + i * step, h - (v / peak) * (h - 6) - 3]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  line.setAttribute('d', d);
  area.setAttribute('d', `${d} L${pts[pts.length - 1][0].toFixed(1)} ${h} L${pts[0][0].toFixed(1)} ${h} Z`);
  const dot = document.getElementById('dl-spark-dot');
  if (dot) {
    dot.setAttribute('cx', pts[pts.length - 1][0].toFixed(1));
    dot.setAttribute('cy', pts[pts.length - 1][1].toFixed(1));
    dot.setAttribute('r', '2.6');
  }
  if (peakEl) peakEl.textContent = `峰值 ${fmtBytes(peak)}/s`;
}
function seededRanks(n) {
  let seed = 20261114;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const order = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const ranks = new Array(n);
  order.forEach((pos, rank) => {
    ranks[pos] = rank;
  });
  return ranks;
}
function initDownloadPanel() {
  const grid = document.getElementById('dl-grid');
  if (!grid || grid.dataset.ready) return;
  const ranks = seededRanks(DL_CELLS);
  grid.innerHTML = ranks.map((rank) => `<i class="dl-cell" data-rank="${rank}"></i>`).join('');
  dlCells = [...grid.children];
  grid.dataset.ready = '1';
  document.getElementById('dl-toggle')?.addEventListener('click', () => {
    const panel = document.getElementById('dl-panel');
    if (!panel) return;
    dlPinned = panel.hidden;
    panel.hidden = !dlPinned;
    if (!dlPinned) dlHideTimer = null;
  });
  document.getElementById('dl-close')?.addEventListener('click', () => {
    dlPinned = false;
    const panel = document.getElementById('dl-panel');
    if (panel) panel.hidden = true;
  });
}
function showDlPanel(name) {
  const panel = document.getElementById('dl-panel');
  if (!panel) return;
  panel.hidden = false;
  if (name) document.getElementById('dl-name').textContent = name;
}
function hideDlPanelSoon(delay = 2600) {
  clearTimeout(dlHideTimer);
  dlHideTimer = setTimeout(() => {
    if (dlPinned) return;
    const panel = document.getElementById('dl-panel');
    if (panel) panel.hidden = true;
  }, delay);
}
/**
 * 分块矩阵：整批下载打包成一条从左到右的进度带。
 *
 * 早期版本按「每条连接一段」逐段填充，但连接数一变（有文件下完、有新文件开始）
 * 段边界就要重算，几百个格子同时改色，看起来就是闪一下。现在改成按全批已下载
 * 字节填充：格子只会从左往右点亮、永不熄灭，并发数怎么变都不会重排。
 * 每批文件的边界仍用一道暗缝标出来（seg-start），只是不再影响谁亮谁灭。
 */
function paintDownloadGrid(stats, pct) {
  if (!dlCells) return;
  const files = (stats?.files || []).filter((f) => Number(f.total) > 0);
  const total = Number(stats?.total) || 0;
  const received = Number(stats?.received) || 0;
  const ratio =
    total > 0 ? received / total : Math.max(0, Math.min(1, (Number(pct) || 0) / 100));
  const clamped = Math.max(0, Math.min(1, ratio));
  if (received + 1024 < dlLastReceived) dlLitCells = 0;
  dlLastReceived = received;
  const target = Math.floor(clamped * DL_CELLS);
  if (target > dlLitCells) dlLitCells = target;
  const done = Math.max(0, Math.min(DL_CELLS, dlLitCells));
  const starts = new Set();
  if (files.length && total > 0) {
    let acc = 0;
    for (const f of files) {
      const at = Math.round((acc / total) * DL_CELLS);
      if (at > 0 && at < DL_CELLS) starts.add(at);
      acc += Number(f.total) || 0;
    }
  }
  for (let i = 0; i < DL_CELLS; i += 1) {
    let cls = 'dl-cell';
    if (i < done) cls += ' on';
    else if (i === done && clamped > 0 && clamped < 1) cls += ' on edge';
    if (starts.has(i)) cls += ' seg-start';
    dlCells[i].className = cls;
  }
}
function updateDownloadPanel() {
  initDownloadPanel();
  const stats = state.downloadStats || { active: 0, received: 0, total: 0, speed: 0 };
  const fallback = Number(state.install?.percent ?? state.dlPercent ?? 0);
  const rawPct =
    stats.total > 0
      ? Math.min(100, (stats.received / stats.total) * 100)
      : Math.max(0, Math.min(100, fallback));
  if ((stats.received || 0) + 1024 < dlPctLastReceived) {
    dlPctHigh = 0;
    dlSpeedHistory = [];
  }
  dlPctLastReceived = stats.received || 0;
  if (rawPct > dlPctHigh) dlPctHigh = rawPct;
  const pct = Math.min(100, dlPctHigh);
  paintDownloadGrid(stats, pct);
  const nameEl = document.getElementById('dl-name');
  if (nameEl && state.dlTaskName) nameEl.textContent = state.dlTaskName;
  document.getElementById('dl-percent').textContent = `${pct.toFixed(2)}%`;
  document.getElementById('dl-bar-fill').style.width = `${pct}%`;
  const total = stats.total || 0;
  document.getElementById('dl-size').textContent = `${fmtBytes(stats.received || 0)} / ${total ? fmtBytes(total) : '—'}`;
  const speed = stats.speed || 0;
  pushSpeedSample(speed);
  renderSpark();
  let eta = '剩余 --';
  if (speed > 1 && total > stats.received) {
    const sec = Math.max(0, Math.round((total - stats.received) / speed));
    eta = `剩余 ${sec >= 60 ? `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, '0')}秒` : `${sec}秒`}`;
  } else if (pct >= 100) {
    eta = '已完成';
  }
  document.getElementById('dl-eta').textContent = eta;
  document.getElementById('dl-conn').textContent = `并发 ${stats.active || 0}`;
  document.getElementById('dl-speed').textContent = `${fmtBytes(speed)}/s`;
}
window.__aurostrandDemoDownload = () => {
  const G = 1024 ** 3;
  const demoFiles = [
    ['client-1.20.1.jar', 1.4, 0.55],
    ['1.20.1.json', 0.9, 1],
    ['lwjgl-3.3.1.jar', 0.7, 0.45],
    ['assets-index-17.json', 0.55, 0.35],
    ['sodium-0.5.8.jar', 0.5, 0.25],
    ['iris-1.7.0.jar', 0.42, 0.2],
    ['fabric-api-0.92.jar', 0.38, 0.15],
    ['modmenu-7.2.2.jar', 0.3, 0.12],
    ['jei-15.2.0.jar', 0.28, 0.08],
    ['cloth-config-11.1.jar', 0.26, 0.06],
    ['appleskin-2.5.jar', 0.24, 0.04],
    ['xray-1.0.jar', 0.3, 0.02],
  ].map(([name, gb, frac]) => ({ name, total: gb * G, received: gb * G * frac }));
  const demoTotal = demoFiles.reduce((a, f) => a + f.total, 0);
  const demoReceived = demoFiles.reduce((a, f) => a + f.received, 0);
  state.install = { kind: 'vanilla', mcVersion: '1.20.1', percent: (demoReceived / demoTotal) * 100 };
  state.dlTaskName = '安装 1.20.1 · 分块下载演示';
  state.dlPercent = (demoReceived / demoTotal) * 100;
  state.downloadStats = {
    active: demoFiles.length,
    received: demoReceived,
    total: demoTotal,
    speed: 77.6 * 1024 * 1024,
    files: demoFiles,
  };
  state.netProbe = {
    results: [
      { name: 'Mojang', ok: true, ms: 42 },
      { name: 'Modrinth', ok: true, ms: 88 },
      { name: 'BMCLAPI', ok: true, ms: 18 },
    ],
  };
  dlSpeedHistory = Array.from({ length: DL_SPARK_POINTS }, (_, i) => {
    const wave = 68 + Math.sin(i / 5.2) * 9 + Math.sin(i / 2.1) * 3.5 + Math.sin(i / 1.1) * 1.5;
    return Math.max(4, wave) * 1024 * 1024;
  });
  showDlPanel();
  updateDownloadPanel();
  updateNetPill();
};
function appendLog(entry) {
  state.logs.push(entry);
  if (state.logs.length > 240) state.logs.shift();
  const box = document.querySelector('.recent-log');
  if (!box) return;
  const line = document.createElement('div');
  line.className = `log-line ${entry.source === 'launcher' ? 'sys' : ''}`;
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  line.innerHTML = `<span class="t">${time}</span>${escapeHtml(entry.line)}`;
  box.appendChild(line);
  while (box.children.length > 120) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}
function bindGlobalUi() {
  document.addEventListener('click', (e) => {
    const routeEl = e.target.closest('[data-route]');
    if (routeEl && !routeEl.closest('#nav')) {
      e.preventDefault();
      navigate(routeEl.dataset.route);
    }
  });
  document.getElementById('nav').addEventListener('click', (e) => {
    const item = e.target.closest('.nav-item');
    if (item) navigate(item.dataset.route);
  });
  document.getElementById('win-min').addEventListener('click', () => api.window.minimize());
  document.getElementById('win-max').addEventListener('click', async () => {
    await api.window.toggleMaximize();
  });
  document.getElementById('win-close').addEventListener('click', () => api.window.close());
  document.getElementById('titlebar').addEventListener('dblclick', (e) => {
    if (e.target.closest('.window-controls')) return;
    api.window.toggleMaximize();
  });
  document.getElementById('status-voice').addEventListener('click', () => navigate('voice'));
  api.window.onMaximized((max) => {
    const use = document.querySelector('#win-max use');
    if (use) use.setAttribute('href', max ? '#i-restore' : '#i-maximize');
  });
  window.addEventListener('hashchange', () => {
    state.route = routeFromHash();
    render(true);
  });
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && !e.altKey && !e.metaKey) {
      const idx = Number(e.key);
      if (idx >= 1 && idx <= 8) {
        const routes = ['home', 'versions', 'download', 'mods', 'assets', 'saves', 'multiplayer', 'server', 'settings'];
        e.preventDefault();
        navigate(routes[idx - 1]);
      }
    }
  });
}
function bindEvents() {
  document.getElementById('install-cancel')?.addEventListener('click', async () => {
    const btn = document.getElementById('install-cancel');
    if (!state.install || !btn) return;
    btn.disabled = true;
    btn.textContent = '取消中…';
    try {
      const res = await api.versions.cancelInstall?.();
      if (!res || !res.cancelled) {
        btn.disabled = false;
        btn.textContent = '取消';
      }
    } catch (e) {
      btn.disabled = false;
      btn.textContent = '取消';
      toast(e.message, 'error');
    }
  });
  api.download.onStats((stats) => {
    state.downloadStats = stats;
    if (stats.active > 0) showDlPanel();
    else if (!state.install) hideDlPanelSoon();
    updateDownloadPanel();
    const pill = document.getElementById('net-pill');
    if (pill) pill.classList.toggle('busy', Boolean(stats.active > 0 || state.install));
    updateNetPill();
  });
  api.modpacks?.onProgress?.((p) => {
    state.dlTaskName = `整合包 · ${p.label || '导入中'}`;
    state.dlPercent = Number(p.percent) || state.dlPercent || 0;
    showDlPanel();
    if ((Number(p.percent) || 0) <= 2) {
      setDlDetail([]);
      resetDownloadGauges();
    }
    if (p.label) appendDlDetail(`${Math.round(Number(p.percent) || 0)}% ${p.label}`);
    updateDownloadPanel();
    if (p.phase === 'done') hideDlPanelSoon(4500);
  });
  api.versions.onStarted((data) => {
    state.install = data;
    state.dlTaskName = data.kind === 'repair' ? `补全 ${data.mcVersion}` : `安装 ${data.mcVersion}`;
    state.dlPercent = 0;
    state.downloadStats = { active: 0, received: 0, total: 0, speed: 0 };
    resetDownloadGauges();
    dlSpeedHistory = [];
    showDlPanel();
    updateDownloadPanel();
    showInstallDock(data);
    updateChrome();
  });
  api.versions.onProgress((p) => {
    state.install = { ...(state.install || {}), ...p };
    state.dlPercent = Number(p.percent) || state.dlPercent || 0;
    updateInstallDock(p);
    updateDownloadPanel();
  });
  api.versions.onLog((entry) => {
    if (entry?.line) {
      console.log('[install]', entry.line);
      appendInstallDetail(entry.line);
    }
  });
  api.versions.onDone(async (data) => {
    state.install = null;
    state.dlPercent = 100;
    const cancelBtn = document.getElementById('install-cancel');
    if (cancelBtn) {
      cancelBtn.hidden = true;
      cancelBtn.disabled = false;
      cancelBtn.textContent = '取消';
    }
    updateInstallDock({ percent: 100, label: '安装完成' });
    updateDownloadPanel();
    hideInstallDockSoon(4500);
    hideDlPanelSoon(4500);
    await refreshVersions();
    await refreshLatest();
    if (data?.id) {
      state.selectedVersionId = data.id;
      try {
        await api.config.update({ selectedVersionId: data.id });
      } catch {
        /* ignore */
      }
    }
    updateChrome();
    render();
  });
  // 安装/修复失败或被取消：主进程会发 install:error。之前没有这个事件，
  // 失败后渲染层的 state.install 永远不清，顶栏会一直卡在「下载中」。
  api.versions.onError?.((data) => {
    state.install = null;
    state.dlPercent = 0;
    const cancelBtn = document.getElementById('install-cancel');
    if (cancelBtn) {
      cancelBtn.hidden = true;
      cancelBtn.disabled = false;
      cancelBtn.textContent = '取消';
    }
    updateInstallDock({ percent: 0, label: data?.cancelled ? '已取消' : '任务失败' });
    updateChrome();
    updateDownloadPanel();
    hideInstallDockSoon(data?.cancelled ? 1400 : 2200);
    hideDlPanelSoon(1600);
  });
  api.launch.onState((s) => {
    state.launchState = s;
    if (s.running && state.install?.kind === 'java') {
      state.install = null;
      hideInstallDockSoon(300);
    }
    updateChrome();
    if (state.route === 'home' || state.route === 'versions') render();
  });
  api.launch.onLog((entry) => {
    appendLog(entry);
  });
  api.launch.onExit((result) => {
    state.launchState = { running: false };
    state.logs.push({ source: 'launcher', line: `游戏退出，退出码 ${result.code}` });
    updateChrome();
    if (result.tip) toast(result.tip, result.code === 0 ? 'info' : 'error', 8000);
    if (state.route === 'home' || state.route === 'versions') render();
  });
  api.launch.onProgress((p) => {
    if (!state.install) {
      state.install = { kind: 'java', mcVersion: 'Java' };
      showInstallDock({ kind: 'java', mcVersion: 'Java 运行时' });
    }
    updateInstallDock(p);
  });
  api.lan.onUpdate((list) => {
    state.lan = list;
    updateChrome();
    if (state.route === 'multiplayer') {
      const active = document.activeElement;
      if (!active || !['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) render();
    }
  });
  api.lan.onError((message) => {
    state.lanError = message;
    toast(`局域网发现不可用：${message}`, 'warn', 6000);
  });
  api.voice.onPeers((peers) => {
    state.voicePeers = Array.isArray(peers) ? peers : [];
    updateChrome();
    if (state.route === 'voice') {
      const active = document.activeElement;
      if (!active || !['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) render();
    }
  });
  api.app.onLog((entry) => {
    if (entry?.level === 'error') console.warn('[app]', entry.message);
  });
}
async function boot() {
  bindGlobalUi();
  initDownloadPanel();
  bindEvents();
  document.getElementById('net-pill')?.addEventListener('click', () => probeNetwork());
  try {
    const cached = localStorage.getItem('aurostrand.netProbe');
    if (cached) state.netProbe = JSON.parse(cached);
  } catch {
    /* ignore */
  }
  probeNetwork();
  setInterval(probeNetwork, 30000);
  state.route = routeFromHash();
  const loading = document.getElementById('page');
  loading.innerHTML = `<div class="page" style="display:grid;place-items:center;min-height:60vh"><div style="text-align:center"><div class="spinner" style="width:28px;height:28px;border-width:3px;margin:0 auto 14px"></div><div style="color:var(--muted);font-size:12px">正在加载 Aurostrand…</div></div></div>`;
  try {
    const [info, config, versions] = await Promise.all([api.app.info(), api.config.get(), api.versions.list()]);
    state.info = info;
    state.config = config;
    state.versions = versions;
    state.selectedVersionId =
      (config.selectedVersionId && versions.some((v) => v.id === config.selectedVersionId)
        ? config.selectedVersionId
        : versions[0]?.id) || '';
    updateChrome();
    render(true);
    refreshLatest().catch(() => {});
    // 启动时按设置检查一次更新：只提示，不自动安装
    if (config.autoCheckUpdate !== false && config.updateUrl && api.updater?.check) {
      api.updater
        .check()
        .then((r) => {
          if (r?.ok && r.available) {
            toast(`发现新版本 ${r.version}（当前 ${r.currentVersion}），到「设置 → 自动更新」下载安装`, 'info', 7000);
          }
        })
        .catch(() => {});
    }
    const lan = await api.lan.status().catch(() => null);
    if (lan) {
      state.lan = lan.worlds || [];
      state.addresses = lan.addresses || [];
      updateChrome();
    }
    api.voice.status().then((s) => {
      state.voiceStatus = s || { running: false };
      updateChrome();
    }).catch(() => {});
  } catch (e) {
    loading.innerHTML = `<div class="page"><div class="empty-state"><div class="empty-icon">!</div><h3>启动器加载失败</h3><p>${escapeHtml(
      e.message
    )}</p><button class="btn btn-primary" onclick="location.reload()">重新加载</button></div></div>`;
  }
}
boot();                                                                                                                                                                                                                                                                                                                                                                                                                                                   
