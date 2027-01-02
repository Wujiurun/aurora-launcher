/**
 * DECK 外壳脚本。
 *
 * app.js 仍然是「页面引擎」：路由、数据拉取、页面渲染都在那边；
 * 这里只做新界面特有的四件事：
 *   1）把左边栏重组成可折叠的「功能区」树（分组、编号、当前项高亮）；
 *   2）顶栏搜索栏：中文 / 全拼 / 空格分词拼音 / 首字母 / 英文，命中后跳页或开独立面板；
 *   3）进程遥测 / 游戏日志各开独立小窗（panel 的 kind=tele / kind=trace）——用户要求「一个小窗归一个管」，
 *      主窗只留功能区 + 主区，2026-12-06 拆的；
 *   4）背景数据流画布：把真实日志画在窗口背后。
 */

import { GROUPS, ITEMS, itemsOfGroup } from './ui/registry.js';
import { searchItems } from './ui/pinyin.js';
import { DataStream } from './ui/stream.js';

const api = window.aurostrand;
const $ = (sel) => document.querySelector(sel);
const byId = (id) => document.getElementById(id);

const COLLAPSE_KEY = 'aurostrand.deck.collapsed';

/* ───────────────────────── 功能区 ───────────────────────── */

const railNav = byId('nav');
let collapsed = new Set();
try {
  collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]'));
} catch {
  collapsed = new Set();
}

function iconSvg(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name || 'box'}"></use></svg>`;
}

function persistCollapsed() {
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* 隐私模式下写不进去，忽略 */
  }
}

function buildRail() {
  if (!railNav) return;
  railNav.innerHTML = '';
  GROUPS.forEach((group, gi) => {
    const groupEl = document.createElement('div');
    groupEl.className = `rail-group${collapsed.has(group.id) ? ' collapsed' : ''}`;
    groupEl.dataset.group = group.id;

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'rail-group-head';
    head.title = group.hint;
    head.innerHTML = `<span class="idx">${String(gi + 1).padStart(2, '0')}</span><span class="label">${
      group.label
    } · ${group.en}</span><svg class="chev icon"><use href="#i-chevron"></use></svg>`;
    head.addEventListener('click', () => {
      const isCollapsed = groupEl.classList.toggle('collapsed');
      if (isCollapsed) collapsed.add(group.id);
      else collapsed.delete(group.id);
      persistCollapsed();
    });

    const body = document.createElement('div');
    body.className = 'rail-group-body';

    // 设置子项只进搜索索引（focus 项），不占功能区版面，否则功能区会变成一长串设置项
    for (const item of itemsOfGroup(group.id).filter((it) => !it.focus)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.id = item.id;
      btn.innerHTML = `<span class="rail-ico">${iconSvg(item.icon)}</span><span class="rail-label">${item.label}</span><span class="rail-item-tag">${
        item.panel ? 'PANEL' : ''
      }</span>`;
      if (item.panel) {
        // 注意：不能加 .nav-item —— app.js 的委托点击会拿 dataset.route 去 navigate
        btn.className = 'rail-btn';
        btn.dataset.panel = item.panel;
        btn.title = `${item.desc}（独立窗口）`;
        btn.addEventListener('click', () => {
          markActive(item.id);
          openPanel(item.panel, item.label);
        });
      } else {
        btn.className = 'nav-item';
        btn.dataset.route = item.route;
        btn.title = item.desc;
      }
      body.appendChild(btn);
    }

    groupEl.append(head, body);
    railNav.appendChild(groupEl);
  });
  syncActive();
}

function markActive(id) {
  railNav?.querySelectorAll('.nav-item, .rail-btn').forEach((el) => {
    el.classList.toggle('active', el.dataset.id === id);
  });
}

function currentRoute() {
  const hash = location.hash.replace(/^#\/?/, '');
  return hash || 'home';
}

function syncActive() {
  const route = currentRoute();
  const item = ITEMS.find((it) => it.route === route);
  markActive(item?.id || '');
  const group = GROUPS.find((g) => g.id === item?.group);
  const tag = byId('stage-tag');
  if (tag) tag.textContent = group ? group.en.toUpperCase() : 'MAIN';
}

/* ───────────────────────── 搜索栏 ───────────────────────── */

const searchInput = byId('deck-search');
const resultsBox = byId('deck-results');
let hits = [];
let cursor = 0;

function groupLabel(id) {
  return GROUPS.find((g) => g.id === id)?.label || '';
}

function highlight(text, query) {
  const q = String(query || '').trim();
  if (!q) return escapeHtml(text);
  const lower = String(text).toLowerCase();
  const idx = lower.indexOf(q.toLowerCase());
  if (idx < 0) return escapeHtml(text);
  return `${escapeHtml(text.slice(0, idx))}<b>${escapeHtml(text.slice(idx, idx + q.length))}</b>${escapeHtml(
    text.slice(idx + q.length)
  )}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderResults(query) {
  if (!resultsBox) return;
  if (!query.trim()) {
    resultsBox.hidden = true;
    resultsBox.innerHTML = '';
    hits = [];
    return;
  }
  hits = searchItems(query, ITEMS).slice(0, 24);
  if (!hits.length) {
    resultsBox.hidden = false;
    resultsBox.innerHTML = `<div class="res-empty">没有匹配「${escapeHtml(
      query
    )}」。试试：拼音连写 qidong、拼音分词 qi dong、首字母 qd、英文 memory。</div>`;
    return;
  }
  let html = '';
  let lastGroup = '';
  hits.forEach((hit, index) => {
    const item = hit.item;
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      html += `<div class="res-group">${groupLabel(item.group)}</div>`;
    }
    html += `<div class="res-item${index === cursor ? ' active' : ''}" data-index="${index}">
      ${iconSvg(item.icon)}
      <div class="res-main">
        <div class="res-label">${highlight(item.label, query)}</div>
        <div class="res-sub">${escapeHtml(item.desc || '')}</div>
      </div>
      <span class="res-tag">${item.panel ? '面板' : item.focus ? '设置项' : '页面'}</span>
    </div>`;
  });
  html += `<div class="res-hint">↑↓ 选择 · Enter 打开 · Esc 关闭 · 拼音每个字之间加空格（qi dong）</div>`;
  resultsBox.hidden = false;
  resultsBox.innerHTML = html;
  resultsBox.querySelectorAll('.res-item').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      cursor = Number(el.dataset.index) || 0;
      activateCurrent();
    });
  });
}

function activateCurrent() {
  const hit = hits[cursor];
  if (!hit) return;
  const item = hit.item;
  const query = searchInput?.value || '';
  logOp('搜索', `${query} → ${item.label}`);
  if (searchInput) searchInput.value = '';
  if (resultsBox) {
    resultsBox.hidden = true;
    resultsBox.innerHTML = '';
  }
  hits = [];
  cursor = 0;
  if (item.panel) {
    markActive(item.id);
    openPanel(item.panel, item.label);
    return;
  }
  // 走 app.js 的路由：点对应功能区的按钮，保持它自己的状态机不变
  const navBtn = railNav?.querySelector(`[data-route="${item.route}"]`);
  if (navBtn) navBtn.click();
  else location.hash = `#/${item.route}`;
  markActive(item.id);
  if (item.focus) focusInPage(item.focus);
}

/** 进设置页后滚动到某一行并闪一下——让「搜索设置」真的落到那一行。 */
function focusInPage(text) {
  const needle = String(text || '').trim();
  if (!needle) return;
  let tries = 0;
  const tick = () => {
    const page = byId('page');
    if (!page) return;
    const candidates = [...page.querySelectorAll('.setting-label strong, .section-title h2, .panel h2, h3, .card-title')];
    let target = candidates.find((el) => el.textContent.includes(needle));
    if (!target) target = [...page.querySelectorAll('.setting-row')].find((row) => row.textContent.includes(needle));
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const box = target.closest('.setting-row') || target;
      box.classList.remove('deck-flash');
      void box.offsetWidth;
      box.classList.add('deck-flash');
      setTimeout(() => box.classList.remove('deck-flash'), 1700);
      return;
    }
    tries += 1;
    if (tries < 24) setTimeout(tick, 60);
  };
  tick();
}

searchInput?.addEventListener('input', (e) => {
  cursor = 0;
  renderResults(e.target.value);
});

searchInput?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    cursor = Math.min(hits.length - 1, cursor + 1);
    renderResults(searchInput.value);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    cursor = Math.max(0, cursor - 1);
    renderResults(searchInput.value);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    activateCurrent();
  } else if (e.key === 'Escape') {
    searchInput.value = '';
    renderResults('');
    searchInput.blur();
  }
});

searchInput?.addEventListener('blur', () => {
  setTimeout(() => {
    if (resultsBox && !resultsBox.contains(document.activeElement)) {
      resultsBox.hidden = true;
    }
  }, 120);
});

document.addEventListener('keydown', (e) => {
  const isSearchKey = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
  const isSlash = e.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName || '');
  if (isSearchKey || isSlash) {
    e.preventDefault();
    searchInput?.focus();
    searchInput?.select();
  }
  if (e.key === 'Escape' && document.activeElement === searchInput) {
    searchInput.blur();
  }
});

/* ───────────────────────── 独立面板 ───────────────────────── */

const PANEL_LABEL = { status: '系统状态', logs: '软件日志', app: '软件状态', tele: '进程遥测', trace: '游戏日志' };

async function openPanel(kind, label) {
  const name = label || PANEL_LABEL[kind] || kind;
  logOp('面板', `打开 ${name}`);
  try {
    if (api?.panels?.open) {
      await api.panels.open(kind);
      return;
    }
  } catch (e) {
    logOp('面板', `${name} 打开失败：${e.message}`);
  }
  // 没有主进程（例如纯浏览器预览 / 截图环境）就在窗口里开一个内联面板
  showInlinePanel(kind, name);
}

async function showInlinePanel(kind, name) {
  document.querySelector('.deck-modal')?.remove();
  const modal = document.createElement('div');
  modal.className = 'deck-modal';
  modal.innerHTML = `<div class="deck-modal-card">
    <div class="deck-modal-head"><span>${escapeHtml(name)} · INLINE</span><button class="win-btn" data-close><svg class="icon"><use href="#i-close"></use></svg></button></div>
    <div class="deck-modal-body" id="deck-modal-body">读取中…</div>
  </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('[data-close]')) modal.remove();
  });
  const body = modal.querySelector('#deck-modal-body');
  try {
    if (kind === 'logs' || kind === 'trace') {
      const data = await api?.diagnostics?.logs?.(40);
      body.innerHTML = renderLogLines(data?.lines || []);
    } else if (kind === 'app') {
      const info = await api?.diagnostics?.app?.();
      body.innerHTML = renderKv(info || {});
    } else {
      const s = await api?.diagnostics?.stats?.();
      body.innerHTML = renderKv(s ? flattenStats(s) : { 提示: '当前环境没有诊断接口' });
    }
  } catch (e) {
    body.textContent = `读取失败：${e.message}`;
  }
}

function flattenStats(s) {
  const pct = (v) => `${v == null ? '—' : `${Math.round(v)}%`}`;
  const netKnown = s.net && typeof s.net.rxBps === 'number' && typeof s.net.txBps === 'number';
  return {
    CPU: pct(s.cpuPercent),
    内存: `${pct(s.memUsedPercent)}（${(s.memTotal / 1073741824).toFixed(1)} GiB 总）`,
    负载: `${s.load1?.toFixed?.(2) ?? '—'} / ${s.cores} 核`,
    磁盘剩余: s.disk ? `${s.disk.mount ? `${s.disk.mount} ` : ''}${(s.disk.free / 1073741824).toFixed(1)} GiB` : '—',
    网络: netKnown ? `↓${(s.net.rxBps / 1024).toFixed(0)} KiB/s ↑${(s.net.txBps / 1024).toFixed(0)} KiB/s` : '—',
    进程: `pid ${s.proc?.pid} · RSS ${(s.proc?.rss / 1048576).toFixed(0)} MiB`,
    主机: `${s.hostname} · ${s.platform}/${s.arch}`,
  };
}

function renderKv(obj) {
  return `<div class="kv">${Object.entries(obj)
    .map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b>${escapeHtml(String(v ?? '—'))}</b></div>`)
    .join('')}</div>`;
}

function renderLogLines(lines) {
  return `<div class="inline-logs">${lines
    .map(
      (l) =>
        `<div class="il ${escapeHtml(l.level || 'raw')}"><span>${escapeHtml(l.time || '')}</span><em>${escapeHtml(
          (l.level || '').toUpperCase()
        )}</em><b>${escapeHtml(l.text || '')}</b></div>`
    )
    .join('')}</div>`;
}

/* ───────────────── 操作记录 + 背景数据流 ─────────────────
 * 2026-12-06：用户要求「一个小窗归一个管」——原先钉在右栏的遥测条和钉在底栏的日志流
 * 都已拆成独立窗口；现在 tele 管启动器进程，trace 管游戏日志（launcher.log 仍在软件日志）。
 * 这里只留一条后台数据流给背景画布用，并把操作写进控制台方便排查。
 */

const streamCanvas = byId('deck-stream');
const stream = streamCanvas ? new DataStream(streamCanvas) : null;

function logOp(kind, text) {
  console.debug(`[op] ${kind} · ${text}`);
  stream?.pushLine(`${kind} ${text}`);
}

/** 背景数据流只用来画「有东西在跑」，取最近几行日志喂它，不再承担显示文字。 */
async function seedStream() {
  try {
    const data = await api?.diagnostics?.logs?.(12);
    (data?.lines || []).slice(-8).forEach((l) => stream?.pushLine(l.text || ''));
  } catch {
    /* 没有日志文件就是空流 */
  }
}

function watchBusy() {
  const pill = byId('net-pill');
  const pulse = byId('pulse-dot');
  const text = byId('pulse-text');
  if (!pill) return;
  const sync = () => {
    const busy = pill.classList.contains('busy');
    pulse?.classList.toggle('busy', busy);
    if (text) text.textContent = busy ? '任务进行中' : '链路待机';
  };
  new MutationObserver(sync).observe(pill, { attributes: true, attributeFilter: ['class'] });
  sync();
}

function wirePanels() {
  document.querySelectorAll('[data-panel]').forEach((el) => {
    el.addEventListener('click', () => {
      const kind = el.dataset.panel;
      openPanel(kind, PANEL_LABEL[kind]);
    });
  });
}

function boot() {
  buildRail();
  // 起始的几条「操作状态」，别让面板一开始空着
  logOp('界面', 'DECK 外壳已加载：功能区 + 主区（进程遥测 / 游戏日志已在独立窗口）');
  logOp('索引', `${ITEMS.length} 个条目可搜索（中文 / 拼音 / 英文）`);
  watchBusy();
  wirePanels();
  stream?.start();
  seedStream();
  window.addEventListener('hashchange', () => {
    syncActive();
    const route = currentRoute();
    const item = ITEMS.find((it) => it.route === route);
    if (item) logOp('切换', item.label);
  });
  byId('page')?.addEventListener('click', (e) => {
    const routeEl = e.target.closest('[data-route]');
    if (routeEl && routeEl.dataset.route) markActive(ITEMS.find((i) => i.route === routeEl.dataset.route)?.id || '');
  });
  // 首次进来自动把搜索框提示做个脉冲，告诉用户这里能搜
  searchInput?.addEventListener('focus', () => {
    if (!searchInput.value) renderResults('');
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
