/**
 * 独立面板窗口脚本。
 * URL 里带 ?kind=status|logs|app，三种面板共用这一个文件：
 *   status 系统状态：CPU / 内存 / 磁盘 / 网络 + 折线
 *   logs   软件日志：日志尾部的实时流，带级别过滤
 *   app    软件状态：进程、版本、路径、账号、打开的面板
 */

import { Sparkline } from './ui/stream.js';

const api = window.aurostrand;
const params = new URLSearchParams(location.search);
const kind = params.get('kind') || 'status';
const byId = (id) => document.getElementById(id);

const TITLES = { status: '系统状态', logs: '软件日志', app: '软件状态', tele: '进程遥测', trace: '游戏日志' };
const KINDS = { status: 'TELEMETRY', logs: 'LOG STREAM', app: 'RUNTIME', tele: 'PROCESSES', trace: 'GAME LOG' };

const main = byId('pnl-main');
const statusLine = byId('pnl-status');
const metaLine = byId('pnl-meta');
const extraBtn = byId('pnl-extra');

let timer = null;
let spark = null;
let logLevel = 'all';
let follow = true;
let lastLines = [];

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function fmtDuration(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
}

function setStatus(text) {
  if (statusLine) statusLine.textContent = text;
}

/* ───────────── 系统状态 ───────────── */

function renderStatusShell() {
  main.innerHTML = `
    <div class="stat-hero">
      <div class="stat-tile"><div class="k">CPU</div><div class="v" id="s-cpu">—</div><div class="sub" id="s-load">负载 —</div></div>
      <div class="stat-tile"><div class="k">MEMORY</div><div class="v" id="s-mem">—</div><div class="sub" id="s-mem-sub">—</div></div>
      <div class="stat-tile"><div class="k">DISK</div><div class="v" id="s-disk">—</div><div class="sub" id="s-disk-sub">—</div></div>
      <div class="stat-tile"><div class="k">NETWORK</div><div class="v" id="s-net">—</div><div class="sub" id="s-net-sub">—</div></div>
    </div>
    <div class="spark-wrap"><canvas id="pnl-spark"></canvas></div>
    <div class="rows" id="s-rows"></div>`;
  spark = new Sparkline(byId('pnl-spark'), { capacity: 80 });
}

function paintStatus(s) {
  if (!s) return;
  const cpu = s.cpuPercent ?? s.loadPercent ?? 0;
  const mem = s.memUsedPercent ?? 0;
  const diskFree = s.disk ? s.disk.free : null;
  const diskPct = s.disk ? 100 - (s.disk.free / s.disk.total) * 100 : null;
  const netRate = (s.net?.rxBps || 0) + (s.net?.txBps || 0);
  const netKnown = s.net && typeof s.net.rxBps === 'number' && typeof s.net.txBps === 'number';

  const set = (id, v) => {
    const el = byId(id);
    if (el) el.innerHTML = v;
  };
  set('s-cpu', `${cpu.toFixed(0)}<small>%</small>`);
  set('s-load', `负载 ${s.load1 == null ? '—' : Number(s.load1).toFixed(2)} · ${s.cores} 核`);
  set('s-mem', `${mem.toFixed(0)}<small>%</small>`);
  set('s-mem-sub', `${fmtBytes(s.memTotal - s.memFree)} / ${fmtBytes(s.memTotal)}`);
  set('s-disk', diskPct == null ? '—' : `${diskPct.toFixed(0)}<small>%</small>`);
  set('s-disk-sub', diskFree == null ? '未取到' : `${s.disk?.mount ? `${esc(s.disk.mount)} · ` : ''}剩余 ${fmtBytes(diskFree)}`);
  set('s-net', netKnown ? `${fmtBytes(netRate)}<small>/s</small>` : '—');
  set(
    's-net-sub',
    netKnown ? `↓ ${fmtBytes(s.net.rxBps)}/s · ↑ ${fmtBytes(s.net.txBps)}/s` : '未取到（当前系统不支持）'
  );

  const rows = byId('s-rows');
  if (rows) {
    rows.innerHTML = [
      ['主机', `${s.hostname || '—'} · ${s.platform}/${s.arch}`],
      ['处理器', s.model || '—'],
      ['进程', s.proc ? `pid ${s.proc.pid}${typeof s.proc.cpuPercent === 'number' ? ` · CPU ${s.proc.cpuPercent.toFixed(1)}%` : ''} · RSS ${fmtBytes(s.proc.rss)} · 堆 ${fmtBytes(s.proc.heapUsed)}` : '—'],
      ['启动器已运行', s.proc ? fmtDuration(s.proc.uptimeSec) : '—'],
      ['系统已运行', fmtDuration(s.osUptimeSec)],
      ['采样时刻', new Date(s.at).toLocaleTimeString('zh-CN', { hour12: false })],
    ]
      .map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`)
      .join('');
  }
  spark?.push(cpu, mem);
  setStatus(`采样 ${new Date(s.at).toLocaleTimeString('zh-CN', { hour12: false })} · 每 1.2 秒`);
}

function demoStatus() {
  const t = Date.now() / 1000;
  return {
    at: Date.now(),
    cpuPercent: 28 + Math.sin(t / 3) * 12,
    memUsedPercent: 41 + Math.sin(t / 7) * 3,
    memTotal: 33111314432,
    memFree: 33111314432 * 0.58,
    load1: 1.6,
    cores: 8,
    hostname: 'aurostrand-deck',
    platform: 'linux',
    arch: 'x64',
    model: 'Intel Core Ultra 7 355',
    disk: { total: 210241560576, free: 70835572736 },
    net: { rxBps: 38000, txBps: 7000 },
    proc: { pid: 4242, rss: 172 * 1048576, heapUsed: 90 * 1048576, uptimeSec: 5400 },
    osUptimeSec: 15100,
  };
}

async function tickStatus() {
  let s = null;
  try {
    s = await api?.diagnostics?.stats?.();
  } catch {
    s = null;
  }
  paintStatus(s || demoStatus());
}

/* ───────────── 软件日志 ───────────── */

function renderLogsShell() {
  main.innerHTML = `
    <div class="log-tools">
      <button class="chip on" data-level="all">全部</button>
      <button class="chip" data-level="info">INFO</button>
      <button class="chip" data-level="warn">WARN</button>
      <button class="chip" data-level="error">ERROR</button>
      <button class="chip on" data-follow="1">跟随最新</button>
      <span class="chip" id="log-count">0 行</span>
    </div>
    <div class="log-view" id="log-view"></div>`;
  main.querySelectorAll('[data-level]').forEach((btn) => {
    btn.addEventListener('click', () => {
      logLevel = btn.dataset.level;
      main.querySelectorAll('[data-level]').forEach((b) => b.classList.toggle('on', b === btn));
      paintLogs();
    });
  });
  const followBtn = main.querySelector('[data-follow]');
  followBtn?.addEventListener('click', () => {
    follow = !follow;
    followBtn.classList.toggle('on', follow);
    if (follow) paintLogs();
  });
}

function logTimeText(t) {
  if (!t) return '';
  const d = new Date(t);
  if (!Number.isNaN(d.getTime())) return d.toLocaleTimeString('zh-CN', { hour12: false });
  return String(t);
}

function paintLogs() {
  const view = byId('log-view');
  if (!view) return;
  const rows = lastLines.filter((l) => logLevel === 'all' || (l.level || 'info') === logLevel);
  view.innerHTML = rows
    .map((l) => {
      const time = logTimeText(l.time);
      return `<div class="log-line ${esc(l.level || 'info')}"><span class="t">${esc(time)}</span><span class="lv">${esc(
        (l.level || 'info').toUpperCase()
      )}</span><span class="m">${esc(l.text || '')}</span></div>`;
    })
    .join('');
  const count = byId('log-count');
  if (count) count.textContent = `${rows.length} / ${lastLines.length} 行`;
  if (follow) view.scrollTop = view.scrollHeight;
}

async function tickLogs() {
  try {
    const data = await api?.diagnostics?.logs?.(400);
    lastLines = data?.lines || [];
    paintLogs();
    setStatus(`${data?.file || 'launcher.log'} · ${fmtBytes(data?.size || 0)} · 2 秒刷新`);
    if (metaLine) metaLine.textContent = data?.mtime ? new Date(data.mtime).toLocaleString('zh-CN') : '';
  } catch (e) {
    setStatus(`读日志失败：${e.message}`);
  }
}

/* ───────────── 进程遥测（独立窗口） ─────────────
 * 只管启动器自己的 Electron 进程和游戏运行状态；整机 CPU / 内存 / 磁盘 / 网络在「系统状态」。
 * 数据源：app.getAppMetrics() + launch:status + diagnostics.stats()（只取整机内存作占比分母）。
 */

function renderTeleShell() {
  main.innerHTML = `
    <div class="telx-spark"><canvas id="telx-canvas"></canvas>
      <div class="telx-spark-meta"><span id="telx-cpu-line">启动器 CPU —</span><span id="telx-mem-line">内存 —</span></div>
    </div>
    <div class="telx-bars">
      ${['cpu', 'mem', 'state']
        .map(
          (k) => `<div class="telx-bar">
            <div class="telx-bar-top"><span>${k === 'cpu' ? '启动器 CPU' : k === 'mem' ? '启动器内存' : '游戏进程'}</span><b id="telx-${k}-val">—</b></div>
            <div class="telx-track"><i id="telx-${k}"></i></div>
          </div>`
        )
        .join('')}
    </div>
    <div class="telx-facts" id="telx-game"></div>
    <div class="telx-facts" id="telx-procs" style="margin-top:8px"></div>`;
  spark = new Sparkline(byId('telx-canvas'), { capacity: 80 });
}

const PROC_TYPE = {
  Browser: '主进程',
  Tab: '渲染进程',
  GPU: 'GPU 进程',
  Utility: '工具进程',
  Zygote: '辅助进程',
};

function paintTele(data) {
  if (!data) return;
  const metrics = Array.isArray(data.metrics) ? data.metrics : [];
  const game = data.game || {};
  const stats = data.stats || {};
  const totalCpu = metrics.reduce((sum, p) => sum + (Number(p.cpu?.percentCPUUsage) || 0), 0);
  const totalMem = metrics.reduce((sum, p) => sum + (Number(p.memory?.workingSetSize) || 0), 0) * 1024;
  const memShare = stats.memTotal > 0 ? (totalMem / stats.memTotal) * 100 : 0;
  const gameRunning = Boolean(game.running);
  const bar = (id, pct, text) => {
    const el = byId(`telx-${id}`);
    const val = byId(`telx-${id}-val`);
    if (el) el.style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
    if (val) val.textContent = text;
  };
  bar('cpu', totalCpu, `${totalCpu.toFixed(1)}%`);
  bar('mem', memShare, `${fmtBytes(totalMem)} · ${memShare.toFixed(1)}%`);
  bar('state', gameRunning ? 100 : 0, gameRunning ? '运行中' : '未运行');

  // 注意：进度条的填充元素也叫 telx-cpu / telx-mem，这里的文字行必须用 -line 后缀，
  // 否则 getElementById 会抓到重复 id 里的第一个（曾把宽度写成 0% 导致进度条不涨）。
  const cpuLine = byId('telx-cpu-line');
  if (cpuLine) cpuLine.textContent = `启动器 CPU ${totalCpu.toFixed(1)}%`;
  const memLine = byId('telx-mem-line');
  if (memLine) memLine.textContent = `内存 ${fmtBytes(totalMem)} · ${memShare.toFixed(1)}%`;

  const setHtml = (id, html) => {
    const el = byId(id);
    if (el) el.innerHTML = html;
  };
  const row = ([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
  setHtml(
    'telx-game',
    [
      ['游戏', gameRunning ? `运行中 · ${game.versionId || '—'}` : '未运行'],
      ['游戏 PID', game.pid ? String(game.pid) : '—'],
      ['已运行', gameRunning && game.startedAt ? fmtDuration(Math.floor((Date.now() - game.startedAt) / 1000)) : '—'],
      ['启动器进程', `${metrics.length} 个`],
    ]
      .map(row)
      .join('')
  );
  const order = { Browser: 0, Tab: 1, GPU: 2, Utility: 3 };
  const procs = [...metrics].sort((a, b) => {
    const d = (order[a.type] ?? 9) - (order[b.type] ?? 9);
    return d || (Number(b.cpu?.percentCPUUsage) || 0) - (Number(a.cpu?.percentCPUUsage) || 0);
  });
  setHtml(
    'telx-procs',
    procs.length
      ? procs
          .map((p) => {
            const type = PROC_TYPE[p.type] || p.type || '进程';
            const name = p.name || p.serviceName ? ` · ${p.name || p.serviceName}` : '';
            return row([
              `${type}${name} · pid ${p.pid}`,
              `CPU ${(Number(p.cpu?.percentCPUUsage) || 0).toFixed(1)}% · ${fmtBytes((Number(p.memory?.workingSetSize) || 0) * 1024)}`,
            ]);
          })
          .join('')
      : row(['启动器进程', '未取到'])
  );
  spark?.push(totalCpu, memShare);
  setStatus(`启动器 ${metrics.length} 个进程 · 每 1.2 秒刷新`);
}

async function readTelemetry() {
  const [metrics, game, stats] = await Promise.allSettled([
    api?.diagnostics?.appMetrics?.(),
    api?.launch?.status?.(),
    api?.diagnostics?.stats?.(),
  ]);
  return {
    metrics: metrics.status === 'fulfilled' ? metrics.value || [] : [],
    game: game.status === 'fulfilled' ? game.value || null : null,
    stats: stats.status === 'fulfilled' ? stats.value || null : null,
  };
}

async function tickTele() {
  let data = null;
  try {
    data = await readTelemetry();
  } catch {
    data = null;
  }
  paintTele(data || {});
}

/* ───────────── 游戏日志（独立窗口） ─────────────
 * 显示最近一次 Minecraft 运行的输出（实例 logs 下的 aurostrand-*.log / latest.log）。
 * 启动器自己的 launcher.log 在「软件日志」。
 */

const traceLines = [];
const TRACE_LIMIT = 300;

function renderTraceShell() {
  main.innerHTML = `
    <div class="trx-tools">
      <span class="chip on" id="trx-count">0 行</span>
      <button class="chip on" id="trx-follow" data-follow="1">跟随最新</button>
      <button class="chip" id="trx-clear">清空显示</button>
    </div>
    <div class="trx-view" id="trx-view"></div>`;
  main.querySelector('[data-follow]')?.addEventListener('click', (e) => {
    follow = !follow;
    e.currentTarget.classList.toggle('on', follow);
    if (follow) paintTrace();
  });
  byId('trx-clear')?.addEventListener('click', () => {
    traceLines.length = 0;
    paintTrace();
  });
}

function paintTrace() {
  const view = byId('trx-view');
  if (!view) return;
  if (!traceLines.length) {
    const count = byId('trx-count');
    if (count) count.textContent = '0 行';
    view.innerHTML =
      '<div class="log-line raw"><span class="m">还没有游戏日志。启动一次游戏后，这里会实时显示最近输出。</span></div>';
    return;
  }
  view.innerHTML = traceLines
    .map((l) => {
      const time = logTimeText(l.time);
      return `<div class="log-line ${esc(l.level || 'info')}"><span class="t">${esc(time)}</span><span class="lv">${esc(
        (l.level || 'info').toUpperCase()
      )}</span><span class="m">${esc(l.text || '')}</span></div>`;
    })
    .join('');
  const count = byId('trx-count');
  if (count) count.textContent = `${traceLines.length} 行`;
  if (follow) view.scrollTop = view.scrollHeight;
}

async function tickTrace() {
  try {
    const data = await api?.diagnostics?.gameLog?.(TRACE_LIMIT);
    traceLines.length = 0;
    (data?.lines || []).forEach((l) => traceLines.push(l));
    paintTrace();
    if (data?.error) {
      setStatus(data.error);
    } else {
      setStatus(`${data?.file || '游戏日志'} · ${fmtBytes(data?.size || 0)} · 1.5 秒刷新`);
    }
    if (metaLine) metaLine.textContent = data?.mtime ? new Date(data.mtime).toLocaleString('zh-CN') : '';
  } catch (e) {
    setStatus(`读日志失败：${e.message}`);
  }
}



async function renderApp() {
  let info = null;
  try {
    info = await api?.diagnostics?.app?.();
  } catch {
    info = null;
  }
  info = info || {
    version: '1.0.2',
    electron: '—',
    chrome: '—',
    node: '—',
    platform: 'linux',
    arch: 'x64',
    提示: '当前环境没有主进程接口（预览模式）',
  };
  const sections = [
    ['版本', { 启动器: info.version, Electron: info.electron, Chromium: info.chrome, Node: info.node }],
    ['运行时', { 平台: `${info.platform}/${info.arch}`, 进程: `pid ${info.pid}`, 已运行: fmtDuration(info.uptimeSec) }],
    ['路径', { 数据目录: info.dataDir, 日志目录: info.logDir, 游戏目录: info.gameDir, 运行时: info.runtimeDir }],
    [
      '当前配置',
      {
        选中版本: info.selectedVersionId || '未选择',
        账号: (info.accounts || []).map((a) => a.name).join('、') || '未登录',
        内存: info.memoryMB ? `${(info.memoryMB / 1024).toFixed(1)} GB` : '—',
        下载源: info.downloadSourceLabel || info.downloadSource,
        下载引擎: info.downloadEngine,
        界面: info.uiVariant,
      },
    ],
    ['连接', { 局域网世界: info.lanWorlds, 语音: info.voice?.running ? `房间 ${info.voice.room || ''}` : '未开启', 打开的面板: (info.openPanels || []).join('、') || '无' }],
  ];
  main.innerHTML = sections
    .map(
      ([title, obj]) => `<div class="sect"><div class="sect-title">${esc(title)}</div><div class="rows">${Object.entries(obj)
        .map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v ?? '—')}</b></div>`)
        .join('')}</div></div>`
    )
    .join('');
  setStatus(`读取于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`);
}

/* ───────────── 公共 ───────────── */

function wireWindowControls() {
  byId('pnl-close')?.addEventListener('click', () => {
    if (api?.window?.close) api.window.close();
    else window.close();
  });
  byId('pnl-min')?.addEventListener('click', () => {
    if (api?.window?.minimize) api.window.minimize();
  });
  byId('pnl-refresh')?.addEventListener('click', () => {
    if (kind === 'status') tickStatus();
    else if (kind === 'logs') tickLogs();
    else if (kind === 'tele') tickTele();
    else if (kind === 'trace') tickTrace();
    else renderApp();
  });
  byId('pnl-head')?.addEventListener('dblclick', () => api?.window?.toggleMaximize?.());
}

function boot() {
  byId('pnl-title').textContent = TITLES[kind] || '面板';
  byId('pnl-kind').textContent = KINDS[kind] || 'PANEL';
  document.title = `${TITLES[kind] || '面板'} · Aurostrand`;
  wireWindowControls();

  if (kind === 'status') {
    if (extraBtn) {
      extraBtn.hidden = false;
      extraBtn.classList.add('wide');
      extraBtn.textContent = '复制快照';
      extraBtn.addEventListener('click', async () => {
        const s = await api?.diagnostics?.stats?.();
        const text = JSON.stringify(s || demoStatus(), null, 2);
        await api?.system?.copyText?.(text);
        setStatus('快照已复制到剪贴板');
      });
    }
    renderStatusShell();
    tickStatus();
    timer = setInterval(tickStatus, 1200);
  } else if (kind === 'logs') {
    if (extraBtn) {
      extraBtn.hidden = false;
      extraBtn.classList.add('wide');
      extraBtn.textContent = '打开日志文件';
      extraBtn.addEventListener('click', () => api?.app?.openLogFile?.());
    }
    renderLogsShell();
    tickLogs();
    timer = setInterval(tickLogs, 2000);
  } else if (kind === 'tele') {
    if (extraBtn) {
      extraBtn.hidden = false;
      extraBtn.classList.add('wide');
      extraBtn.textContent = '复制快照';
      extraBtn.addEventListener('click', async () => {
        const data = await readTelemetry();
        await api?.system?.copyText?.(JSON.stringify(data, null, 2));
        setStatus('快照已复制到剪贴板');
      });
    }
    renderTeleShell();
    tickTele();
    timer = setInterval(tickTele, 1200);
  } else if (kind === 'trace') {
    if (extraBtn) {
      extraBtn.hidden = false;
      extraBtn.classList.add('wide');
      extraBtn.textContent = '打开日志文件';
      extraBtn.addEventListener('click', async () => {
        try {
          await api?.app?.openGameLogFile?.();
        } catch (e) {
          setStatus(e.message || '还没有游戏日志');
        }
      });
    }
    renderTraceShell();
    tickTrace();
    timer = setInterval(tickTrace, 1500);
  } else {
    if (extraBtn) {
      extraBtn.hidden = false;
      extraBtn.classList.add('wide');
      extraBtn.textContent = '复制摘要';
      extraBtn.addEventListener('click', async () => {
        const info = await api?.diagnostics?.app?.();
        await api?.system?.copyText?.(JSON.stringify(info || {}, null, 2));
        setStatus('摘要已复制');
      });
    }
    renderApp();
    timer = setInterval(renderApp, 5000);
  }
}

window.addEventListener('beforeunload', () => clearInterval(timer));
boot();
