import { esc, icon, toast, emptyState, confirmDialog, fmtBytes, spinner } from '../core.js';

const KINDS = [
  { key: 'resourcepacks', title: '资源包', icon: 'layers', hint: '游戏里「选项 → 资源包」启用' },
  { key: 'shaderpacks', title: '光影', icon: 'zap', hint: '需要 Iris 或 OptiFine 才能加载' },
];

function packRows(list, kind) {
  if (!list?.length) {
    return emptyState('box', `还没有${kind.title}`, `点右上角「安装${kind.title}」选一个 .zip，或把文件放进 ${kind.key} 文件夹。`, '');
  }
  return list
    .map(
      (p) => `<div class="lan-item">
        <div class="lan-icon">${icon(kind.icon)}</div>
        <div class="lan-info">
          <div class="lan-name">${esc(p.name)}</div>
          <div class="lan-addr">${esc(p.file)} · ${fmtBytes(p.size)}</div>
        </div>
        <button class="icon-btn" data-remove="${esc(kind.key)}|${esc(p.file)}" title="移到回收站">${icon('trash')}</button>
      </div>`
    )
    .join('');
}

export function renderAssets(ctx) {
  const state = ctx.state.assets || { resourcepacks: [], shaderpacks: [] };
  return `<div class="page">
    <div class="page-head">
      <div><h1>资源包 / 光影</h1><p>zip 放对位置 · 游戏内启用，启动器不碰画面设置</p></div>
      <div class="page-head-actions">
        <button class="btn" data-add="resourcepacks">${icon('plus')}安装资源包</button>
        <button class="btn btn-primary" data-add="shaderpacks">${icon('zap')}安装光影</button>
      </div>
    </div>

    <div class="mp-grid">
      ${KINDS.map(
        (kind) => `<div class="panel mp-panel">
          <div class="lan-head">
            <span class="status-dot ${state[kind.key]?.length ? 'on' : ''}"></span>
            <div style="flex:1">
              <div style="font-size:13px;font-weight:700">${esc(kind.title)}</div>
              <div class="hint">${esc(kind.hint)}</div>
            </div>
            <span class="badge">${state[kind.key]?.length || 0} 个</span>
            <button class="btn btn-sm" data-open="${esc(kind.key)}">${icon('folder')}打开</button>
          </div>
          <div class="lan-list" id="list-${esc(kind.key)}">${packRows(state[kind.key], kind)}</div>
          <div class="mod-search-bar" style="margin-top:12px">
            <input class="input" id="search-${esc(kind.key)}" placeholder="在 Modrinth 搜索${esc(kind.title)}…" />
            <button class="btn btn-primary btn-sm" data-search="${esc(kind.key)}">${icon('search')}</button>
          </div>
          <div class="mod-results" id="results-${esc(kind.key)}" style="margin-top:8px"></div>
        </div>`
      ).join('')}
    </div>

    <div class="panel" style="margin-top:18px">
      <div class="hint" style="line-height:1.8">
        · 资源包和光影都是 <span class="mono">.zip</span>，不用解压；名字重复会自动加后缀，不会覆盖。<br />
        · 资源包要生效：游戏里 <span class="mono">选项 → 资源包</span> 选到右边；光影要装 <span class="mono">Iris / OptiFine</span>，在它的设置里选。<br />
        · 删掉只是移到回收站，后悔可以去回收站还原。
      </div>
    </div>
  </div>`;
}

export function mountAssets(root, ctx) {
  const selected = ctx.getSelected?.();
  const versionId = selected?.id || '';
  const mcVersion = selected?.mcVersion || selected?.id || '';
  const refresh = async () => {
    try {
      ctx.state.assets = await ctx.api.assets.list(versionId);
      ctx.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  root.querySelectorAll('[data-add]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const added = await ctx.api.assets.add(btn.dataset.add, versionId);
        if (added?.length) {
          toast(`已安装 ${added.length} 个：${added.join('、')}`, 'success', 4000);
          await refresh();
        }
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });

  root.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await ctx.api.assets.open(btn.dataset.open, versionId);
      } catch (e) {
        toast(e.message, 'error');
      }
    });
  });

  root.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const [kind, file] = btn.dataset.remove.split('|');
      const ok = await confirmDialog('删除这个文件？', `「${file}」会被移到回收站。`, {
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      try {
        await ctx.api.assets.remove(kind, file, versionId);
        toast('已移到回收站', 'success');
        await refresh();
      } catch (e) {
        toast(e.message, 'error');
      }
    });
  });

  // ---- Modrinth 搜索 / 安装 ----
  const kindTitle = (key) => KINDS.find((k) => k.key === key)?.title || key;

  const renderResults = (key, results) => {
    const el = root.querySelector(`#results-${key}`);
    if (!el) return;
    if (!results.length) {
      el.innerHTML = `<div class="hint" style="padding:10px 4px">没有搜到，换个关键词试试。</div>`;
      return;
    }
    el.innerHTML = results
      .map(
        (r) => `<div class="mod-card">
          ${r.icon ? `<img src="${esc(r.icon)}" alt="" loading="lazy" />` : `<div class="mod-ico">${icon('layers')}</div>`}
          <div class="mod-info">
            <div class="mod-card-title">${esc(r.title)} <span>by ${esc(r.author || '未知')}</span></div>
            <div class="mod-card-desc">${esc(r.description || '')}</div>
            <div class="mod-card-bottom">
              <span>${icon('download')}${fmtBytes(r.downloads || 0)}</span>
              <button class="btn btn-sm btn-primary" data-install="${esc(key)}|${esc(r.projectId)}">安装</button>
            </div>
          </div>
        </div>`
      )
      .join('');
  };

  root.querySelectorAll('[data-search]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.search;
      const input = root.querySelector(`#search-${key}`);
      const el = root.querySelector(`#results-${key}`);
      if (el) el.innerHTML = `<div class="hint" style="padding:10px 4px">${spinner(`搜索${kindTitle(key)}…`)}</div>`;
      try {
        const results = await ctx.api.assets.search(key, { query: input?.value?.trim() || '', mcVersion });
        renderResults(key, results);
      } catch (e) {
        if (el) el.innerHTML = `<div class="hint" style="padding:10px 4px;color:var(--danger)">搜索失败：${esc(e.message)}</div>`;
      }
    });
  });

  root.querySelectorAll('input[id^="search-"]').forEach((input) => {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        root.querySelector(`[data-search="${input.id.replace('search-', '')}"]`)?.click();
      }
    });
  });

  root.querySelectorAll('.mod-results').forEach((el) => {
    el.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-install]');
      if (!btn) return;
      const [key, projectId] = btn.dataset.install.split('|');
      btn.disabled = true;
      btn.innerHTML = spinner('安装中');
      try {
        const res = await ctx.api.assets.install(key, projectId, { mcVersion, versionId });
        toast(`已安装 ${res.title || res.file}`, 'success');
        await refresh();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '安装';
        toast(err.message, 'error', 6000);
      }
    });
  });

  if (!ctx.state.assets) {
    ctx.api.assets
      .list()
      .then((data) => {
        ctx.state.assets = data;
        ctx.render();
      })
      .catch(() => {});
  }
}
