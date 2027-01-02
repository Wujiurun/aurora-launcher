import { esc, icon, fmtDate, relTime, loaderName, loaderClass, confirmDialog, toast, emptyState } from '../core.js';

export function renderVersions(ctx) {
  const { state } = ctx;
  const versions = state.versions || [];
  const latest = state.latest?.release;
  const latestInstalled = latest && versions.some((v) => v.mcVersion === latest.id);
  const runningId = state.launchState?.running ? state.launchState.versionId : null;

  return `
  <div class="page">
    <div class="page-head">
      <div>
        <h1>版本管理</h1>
        <p>${versions.length ? `已安装 ${versions.length} 个版本` : '还没有安装版本'} · 支持原版、Fabric、Forge</p>
      </div>
      <div class="page-head-actions">
        <button class="btn" data-action="import-instance">${icon('download')}导入现有实例</button>
        <button class="btn" data-action="refresh">${icon('refresh')}刷新</button>
        <button class="btn btn-primary" data-route="download">${icon('plus')}安装新版本</button>
      </div>
    </div>

    ${
      latest && !latestInstalled
        ? `<div class="update-banner">
            ${icon('download')}
            <div>Mojang 已发布新的正式版 <strong>${esc(latest.id)}</strong>，发布于 ${fmtDate(latest.releaseTime)}。</div>
            <div class="spacer"></div>
            <button class="btn btn-sm btn-blue" data-action="install-latest">${icon('download')}安装更新</button>
          </div>`
        : ''
    }

    <div class="instance-panel" id="instance-panel" hidden></div>

    ${
      versions.length
        ? `<div class="toolbar">
            <div class="tabs" id="version-tabs">
              <button class="tab active" data-filter="all">全部</button>
              <button class="tab" data-filter="vanilla">原版</button>
              <button class="tab" data-filter="fabric">Fabric</button>
              <button class="tab" data-filter="forge">Forge</button>
            </div>
            <div class="search-box">${icon('search')}<input class="input" id="version-search" placeholder="搜索版本名…" /></div>
            <div class="toolbar-spacer"></div>
            <button class="btn btn-sm" data-action="open-folder">${icon('folder')}版本目录</button>
          </div>
          <div class="version-list" id="version-list">
            ${versions.map((v) => versionRow(v, runningId, ctx)).join('')}
          </div>`
        : emptyState(
            'layers',
            '还没有安装任何版本',
            '先装一个原版，或者直接装 Fabric / Forge。安装完成后会自动补全资源文件和 Java。',
            `<button class="btn btn-primary" data-route="download">${icon('download')}去下载中心</button>`
          )
    }
  </div>`;
}

function versionRow(v, runningId, ctx) {
  const running = runningId === v.id;
  const instanceDir = ctx.state.instanceGameDirs?.[v.id] || '';
  return `<div class="version-row ${ctx.state.selectedVersionId === v.id ? 'selected' : ''}" data-id="${esc(
    v.id
  )}" data-filter="${esc(v.loader || 'vanilla')}">
    <div class="version-icon">${icon(v.loader === 'vanilla' ? 'box' : 'puzzle')}</div>
    <div class="version-main">
      <div class="version-name">
        ${esc(v.id)}
        <span class="badge ${loaderClass(v.loader)}">${esc(loaderName(v.loader))}</span>
        ${instanceDir ? `<span class="badge" title="独立游戏目录：${esc(instanceDir)}">独立目录</span>` : ''}
        ${running ? `<span class="running-dot">运行中</span>` : ''}
      </div>
      <div class="version-meta">
        <span>${icon('box')}${esc(v.mcVersion || v.id)}</span>
        <span>${icon('coffee')}Java ${esc(v.javaMajor || '自动')}</span>
        <span>${icon('clock')}${relTime(v.installedAt)}</span>
        ${v.loaderVersion ? `<span>${icon('puzzle')}${esc(v.loaderVersion)}</span>` : ''}
      </div>
    </div>
    <div class="version-actions">
      ${
        running
          ? `<button class="btn btn-sm btn-danger" data-act="stop">${icon('stop')}结束</button>`
          : `<button class="btn btn-sm btn-primary" data-act="launch">${icon('play')}启动</button>`
      }
      <button class="icon-btn" data-act="isolate" title="${instanceDir ? '取消独立目录' : '设置独立游戏目录（整合包隔离）'}">${icon(
        'layers'
      )}</button>
      <button class="icon-btn" data-act="folder" title="打开版本目录">${icon('folder')}</button>
      <button class="icon-btn" data-act="repair" title="补全文件">${icon('refresh')}</button>
      <button class="icon-btn" data-act="delete" title="删除版本">${icon('trash')}</button>
    </div>
  </div>`;
}

export function mountVersions(root, ctx) {
  const list = root.querySelector('#version-list');
  const search = root.querySelector('#version-search');
  let filter = 'all';
  const apply = () => {
    if (!list) return;
    const query = (search?.value || '').trim().toLowerCase();
    for (const row of list.querySelectorAll('.version-row')) {
      const type = row.dataset.filter;
      const id = row.dataset.id.toLowerCase();
      const show = (filter === 'all' || type === filter) && (!query || id.includes(query));
      row.hidden = !show;
    }
  };
  root.querySelector('#version-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    filter = tab.dataset.filter;
    for (const t of root.querySelectorAll('#version-tabs .tab')) t.classList.toggle('active', t === tab);
    apply();
  });
  search?.addEventListener('input', apply);

  root.querySelector('[data-action="refresh"]')?.addEventListener('click', () => ctx.refreshVersions());
  root.querySelector('[data-action="open-folder"]')?.addEventListener('click', () => ctx.api.app.openFolder('versions'));
  root.querySelector('[data-action="import-instance"]')?.addEventListener('click', async () => {
    const labels = { versions: '版本', mods: 'Mod', resourcepacks: '资源包', shaderpacks: '光影', saves: '存档' };
    try {
      const info = await ctx.api.importers.scan();
      if (!info) return;
      const summary = info.areas.map((a) => `${a.label} ${a.count} 个`).join(' · ');
      const ok = await confirmDialog(
        '导入现有实例',
        `从：${info.dir}\n检测到：${summary}\n\n会导入到当前游戏目录；同名版本会跳过，同名文件自动改名。存档不导入。`,
        { confirmText: '开始导入' }
      );
      if (!ok) return;
      toast('正在导入…', 'info', 3000);
      const res = await ctx.api.importers.run(info.dir, { versionId: ctx.state.selectedVersionId });
      const copied = Object.entries(res.copied)
        .filter(([, n]) => n)
        .map(([k, n]) => `${labels[k] || k} ${n}`)
        .join('，');
      const skipped = Object.values(res.skipped || {}).reduce((s, n) => s + n, 0);
      toast(`导入完成：${copied || '没有新增文件'}${skipped ? `；跳过 ${skipped} 个同名项` : ''}`, 'success', 8000);
      await ctx.refreshVersions();
    } catch (err) {
      toast(err.message, 'error', 8000);
    }
  });

  // 整合包实例列表：只有多个实例共用同一个版本 id 时才需要在这里切换；
  // 现在每个整合包各有一个独立版本（导入时自动复制），这个面板默认就不显示了。
  const instPanel = root.querySelector('#instance-panel');
  const paintInstances = async () => {
    if (!instPanel) return;
    let res = null;
    try {
      res = await ctx.api.app.instanceList();
    } catch {
      res = null;
    }
    const list = res?.list || [];
    const counts = new Map();
    for (const x of list) {
      if (x.versionId) counts.set(x.versionId, (counts.get(x.versionId) || 0) + 1);
    }
    const sharedList = list.filter((x) => x.versionId && (counts.get(x.versionId) || 0) > 1);
    instPanel.hidden = !sharedList.length;
    if (!sharedList.length) {
      instPanel.innerHTML = '';
      return;
    }
    instPanel.innerHTML =
      `<div class="instance-panel-head">共用同一版本的实例（${sharedList.length}）<span class="hint">仅当多个整合包共用一个版本时才需要在这里切换；独立版本直接在版本列表里选</span></div>` +
      sharedList
        .map(
          (x) => `<div class="instance-row${x.current ? ' current' : ''}">
            <div class="instance-main">
              <div class="instance-name">${esc(x.label)}${x.current ? ' <span class="badge">当前使用</span>' : ''}</div>
              <div class="instance-sub">${esc(x.versionId || '-')} · <span class="mono">${esc(x.dir)}</span></div>
            </div>
            <button class="btn btn-sm" data-inst-use="${esc(x.dir)}"${x.current ? ' disabled' : ''}>${x.current ? '使用中' : '使用'}</button>
          </div>`
        )
        .join('');
  };
  paintInstances();
  instPanel?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-inst-use]');
    if (!btn) return;
    try {
      const res = await ctx.api.app.useInstance(btn.dataset.instUse);
      toast(`已切换到实例：${res.versionId}`, 'success');
      ctx.state.instanceGameDirs = null;
      ctx.state.selectedVersionId = res.versionId;
      await ctx.refreshVersions();
      ctx.render();
    } catch (err) {
      toast(err.message, 'error', 6000);
    }
  });

  // 独立目录（整合包隔离）状态
  if (!ctx.state.instanceGameDirs) {
    ctx.api.app
      .instanceStatus()
      .then((st) => {
        ctx.state.instanceGameDirs = st.instanceGameDirs || {};
        ctx.render();
      })
      .catch(() => {
        ctx.state.instanceGameDirs = {};
      });
  }
  root.querySelector('[data-action="install-latest"]')?.addEventListener('click', () => {
    const latest = ctx.state.latest?.release;
    if (latest) ctx.installVersion('vanilla', latest.id);
  });

  list?.addEventListener('click', async (e) => {
    const row = e.target.closest('.version-row');
    if (!row) return;
    const id = row.dataset.id;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) {
      ctx.selectVersion(id);
      return;
    }
    if (act === 'launch') {
      if (ctx.state.launchState?.running) {
        toast('已经有游戏在运行了', 'warn');
        return;
      }
      await ctx.selectVersion(id);
      ctx.launchVersion(id);
    } else if (act === 'stop') {
      ctx.stopGame();
    } else if (act === 'isolate') {
      const current = ctx.state.instanceGameDirs?.[id];
      if (current) {
        const ok = await confirmDialog(
          '取消独立目录',
          `「${id}」会改回使用全局游戏目录。\n实例目录里的文件不会删除：${current}`,
          { confirmText: '取消隔离' }
        );
        if (!ok) return;
        try {
          await ctx.api.app.removeInstance(id);
          toast('已取消隔离，文件保留在原处', 'success');
        } catch (err) {
          toast(err.message, 'error');
          return;
        }
      } else {
        try {
          const dir = await ctx.api.app.chooseInstanceDir(id);
          if (!dir) return;
          toast(`「${id}」已使用独立目录：${dir}`, 'success', 5000);
        } catch (err) {
          toast(err.message, 'error');
          return;
        }
      }
      ctx.state.instanceGameDirs = null;
      ctx.render();
    } else if (act === 'folder') {
      ctx.api.versions.openFolder(id).catch((err) => toast(err.message, 'error'));
    } else if (act === 'repair') {
      toast(`开始补全 ${id} 的文件…`, 'info', 2000);
      ctx.api.versions
        .repair(id)
        .then(() => toast(`${id} 文件检查完成`, 'success'))
        .catch((err) => toast(err.message, 'error', 6000));
    } else if (act === 'delete') {
      const ok = await confirmDialog('删除版本', `确定删除「${id}」吗？版本文件会被移到回收站；存档、Mod 和隔离实例目录会保留，重装同版本后可继续使用。`, {
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      try {
        await ctx.api.versions.remove(id);
        toast(`已删除 ${id}`, 'success');
        await ctx.refreshVersions();
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });
}
