export const api = window.aurostrand;

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function icon(name, cls = '') {
  return `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

export function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function fmtDate(ts, withTime = false) {
  if (!ts) return '—';
  const value = typeof ts === 'string' && /^\d+$/.test(ts) ? Number(ts) : ts;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${withTime ? ` ${p(d.getHours())}:${p(d.getMinutes())}` : ''}`;
}

export function relTime(ts) {
  if (!ts) return '—';
  const value = typeof ts === 'string' && /^\d+$/.test(ts) ? Number(ts) : ts;
  const diff = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(diff) || diff < 0) return fmtDate(ts);
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return fmtDate(ts);
}

export function loaderName(loader) {
  return (
    {
      vanilla: '原版',
      fabric: 'Fabric',
      forge: 'Forge',
      neoforge: 'NeoForge',
      quilt: 'Quilt',
      repair: '修复',
    }[loader] || loader || '原版'
  );
}

export function loaderClass(loader) {
  return `badge-${loader || 'vanilla'}`;
}

export function avatar(name, cls = '') {
  const text = String(name || '?').slice(0, 1).toUpperCase();
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = hash % 360;
  return `<div class="avatar ${cls}" style="--avatar-hue:${hue}"><span>${esc(text)}</span></div>`;
}

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function toast(message, type = 'info', timeout = 3600) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  const icons = { info: 'info', success: 'check', error: 'warning', warn: 'warning' };
  el.innerHTML = `<span class="toast-icon">${icon(icons[type] || 'info')}</span><div class="toast-body">${esc(message)}</div><button class="toast-close" aria-label="关闭">${icon('close')}</button>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const close = () => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  };
  el.querySelector('.toast-close').addEventListener('click', close);
  setTimeout(close, timeout);
}

export function confirmDialog(title, message, { confirmText = '确定', danger = false } = {}) {
  return modal({
    title,
    body: `<p class="modal-text">${esc(message)}</p>`,
    actions: [
      { label: '取消', value: false, kind: 'ghost' },
      { label: confirmText, value: true, kind: danger ? 'danger' : 'primary' },
    ],
    width: 420,
  }).then((v) => v === true);
}

export function promptDialog(title, { label = '', value = '', placeholder = '', confirmText = '确定' } = {}) {
  return modal({
    title,
    body: `<label class="field"><span>${esc(label)}</span><input class="input" id="modal-prompt-input" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="32" /></label>`,
    actions: [
      { label: '取消', value: null, kind: 'ghost' },
      { label: confirmText, value: 'ok', kind: 'primary' },
    ],
    width: 420,
    onMount: (root) => {
      const input = root.querySelector('#modal-prompt-input');
      setTimeout(() => {
        input?.focus();
        input?.select();
      }, 40);
      input?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') root.querySelector('[data-value="ok"]')?.click();
      });
    },
  }).then((v) => {
    if (v !== 'ok') return null;
    return document.getElementById('modal-prompt-input')?.value?.trim() || '';
  });
}

export function modal({ title, body, actions = [], width = 460, onMount }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
      <div class="modal" style="max-width:${width}px" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${esc(title)}</h3>
          <button class="icon-btn modal-x" aria-label="关闭">${icon('close')}</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-actions">
          ${actions
            .map(
              (a) =>
                `<button class="btn btn-${a.kind || 'ghost'}" data-value="${esc(
                  typeof a.value === 'string' ? a.value : JSON.stringify(a.value)
                )}">${esc(a.label)}</button>`
            )
            .join('')}
        </div>
      </div>`;
    root.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    const close = (value) => {
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 180);
      resolve(value);
    };
    wrap.querySelector('.modal-x').addEventListener('click', () => close(undefined));
    wrap.addEventListener('mousedown', (e) => {
      if (e.target === wrap) close(undefined);
    });
    for (const btn of wrap.querySelectorAll('.modal-actions .btn')) {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.value;
        let value = raw;
        try {
          value = JSON.parse(raw);
        } catch {
          /* 保持字符串 */
        }
        close(value);
      });
    }
    onMount?.(wrap);
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(String(text));
    toast('已复制到剪贴板', 'success', 1800);
  } catch {
    toast('复制失败，请手动选中复制', 'error');
  }
}

export function spinner(label = '') {
  return `<span class="spinner"></span>${label ? `<span>${esc(label)}</span>` : ''}`;
}

export function emptyState(iconName, title, desc = '', action = '') {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName)}</div>
    <h3>${esc(title)}</h3>
    ${desc ? `<p>${esc(desc)}</p>` : ''}
    ${action}
  </div>`;
}

export function highlightMatch(text, query) {
  const q = String(query || '').trim();
  if (!q) return esc(text);
  const idx = String(text).toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return esc(text);
  return `${esc(String(text).slice(0, idx))}<mark>${esc(String(text).slice(idx, idx + q.length))}</mark>${esc(
    String(text).slice(idx + q.length)
  )}`;
}

export function bytesToSpeed(bytes, ms) {
  if (!ms) return '—';
  return `${fmtBytes((bytes / ms) * 1000)}/s`;
}
