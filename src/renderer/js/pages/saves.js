import { esc, icon, fmtBytes, relTime, toast, confirmDialog, emptyState, spinner } from '../core.js';

export function renderSaves(ctx) {
  return `<div class="page">
    <div class="page-head">
      <div><h1>存档</h1><p id="saves-sub">读取世界中…</p></div>
      <div class="page-head-actions">
        <button class="btn" data-action="open-folder">${icon('folder')}存档目录</button>
        <button class="btn" data-action="import-folder">${icon('folder')}导入文件夹</button>
        <button class="btn btn-primary" data-action="import-zip">${icon('download')}导入 ZIP</button>
      </div>
    </div>
    <div class="saves-grid" id="saves-grid">
      <div style="grid-column:1/-1;padding:50px;text-align:center;color:var(--muted)">${spinner('读取存档…')}</div>
    </div>
  </div>`;
}

export function mountSaves(root, ctx) {
  const grid = root.querySelector('#saves-grid');
  const sub = root.querySelector('#saves-sub');
  const versionId = ctx.getSelected?.()?.id || '';
  let saves = [];

  const refresh = async () => {
    grid.innerHTML = `<div style="grid-column:1/-1;padding:50px;text-align:center;color:var(--muted)">${spinner(
      '读取存档…'
    )}</div>`;
    try {
      saves = await ctx.api.saves.list(versionId);
      render();
    } catch (e) {
      grid.innerHTML = `<div class="hint" style="grid-column:1/-1;padding:20px;color:var(--danger)">读取失败：${esc(
        e.message
      )}</div>`;
    }
  };

  const render = () => {
    if (sub) sub.textContent = `${saves.length} 个世界 · 导入 ZIP 或文件夹即可迁移`;
    if (!saves.length) {
      grid.innerHTML = `<div style="grid-column:1/-1">${emptyState(
        'map',
        '还没有存档',
        '把别处的世界文件夹或 .zip 导进来；也可以直接开游戏新建一个，退出后会自动出现在这里。',
        `<div style="display:flex;gap:8px;justify-content:center"><button class="btn btn-primary" data-action="import-zip">${icon(
          'download'
        )}导入 ZIP</button><button class="btn" data-action="import-folder">${icon('folder')}导入文件夹</button></div>`
      )}</div>`;
      return;
    }
    grid.innerHTML = saves
      .map(
        (s) => `<div class="save-card" data-folder="${esc(s.folder)}">
          <div class="save-thumb">
            ${s.icon ? `<img src="${s.icon}" alt="" />` : `<div class="fallback">${icon('map')}</div>`}
            <span class="world-badge">${esc(gameTypeLabel(s.gameType, s.hardcore))}</span>
          </div>
          <div class="save-body">
            <div class="save-name" title="${esc(s.name)}">${esc(s.name)}</div>
            <div class="save-meta">
              <span>${esc(s.version || '未知版本')}</span>
              <span>${relTime(s.lastPlayed || s.mtime)}</span>
              <span>${fmtBytes(s.size)}</span>
            </div>
            <div class="save-actions">
              <button class="btn btn-sm" data-act="open">${icon('folder')}打开</button>
              <button class="btn btn-sm" data-act="export">${icon('download')}导出</button>
              <button class="icon-btn" data-act="delete" title="删除">${icon('trash')}</button>
            </div>
          </div>
        </div>`
      )
      .join('');
  };

  root.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'import-zip' || action === 'import-folder') {
      try {
        const result = await ctx.api.saves.import(action === 'import-folder' ? 'folder' : 'zip', versionId);
        if (result) {
          toast(`已导入世界「${result.name}」`, 'success');
          await refresh();
        }
      } catch (err) {
        toast(err.message, 'error', 6000);
      }
      return;
    }
    if (action === 'open-folder') {
      ctx.api.app.openFolder('saves');
      return;
    }
    const card = e.target.closest('.save-card');
    if (!card) return;
    const folder = card.dataset.folder;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'open') {
      ctx.api.saves.open(folder, versionId).catch((err) => toast(err.message, 'error'));
    } else if (act === 'export') {
      try {
        const done = await ctx.api.saves.export(folder, versionId);
        if (done) toast('存档已导出', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    } else if (act === 'delete') {
      const ok = await confirmDialog('删除存档', `确定删除「${folder}」吗？会移到回收站，可以从回收站恢复。`, {
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      try {
        await ctx.api.saves.remove(folder, versionId);
        toast('已移到回收站', 'success');
        await refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });

  refresh();
}

function gameTypeLabel(type, hardcore) {
  if (hardcore) return '极限模式';
  return { 0: '生存模式', 1: '创造模式', 2: '冒险模式', 3: '旁观模式' }[type] || '生存模式';
}
