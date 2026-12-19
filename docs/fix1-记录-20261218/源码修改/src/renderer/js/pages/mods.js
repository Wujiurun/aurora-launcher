import { esc, icon, fmtBytes, loaderName, loaderClass, toast, confirmDialog, emptyState, spinner } from '../core.js';

export function renderMods(ctx) {
  const { state } = ctx;
  const versions = state.versions || [];
  if (!versions.length) {
    return `<div class="page">
      <div class="page-head"><div><h1>Mod 管理</h1><p>先装一个带加载器的版本，才能加 Mod</p></div></div>
      ${emptyState('puzzle', '还没有可用的版本', 'Fabric 适合优化和原版+，Forge 适合大型整合包。安装加载器时原版会自动装好。', `<button class="btn btn-primary" data-route="download">${icon('download')}去下载</button>`)}
    </div>`;
  }
  if (!state.modsVersionId || !versions.some((v) => v.id === state.modsVersionId)) {
    state.modsVersionId = state.selectedVersionId || versions[0].id;
  }
  const current = versions.find((v) => v.id === state.modsVersionId) || versions[0];
  const moddable = current.loader && current.loader !== 'vanilla';
  const options = versions
    .map((v) => `<option value="${esc(v.id)}" ${v.id === current.id ? 'selected' : ''}>${esc(v.id)} · ${loaderName(v.loader)}</option>`)
    .join('');

  return `<div class="page">
    <div class="page-head">
      <div><h1>Mod 管理</h1><p>把 .jar 放进 mods 文件夹，或直接从 Modrinth 安装</p></div>
      <div class="page-head-actions">
        <button class="btn" data-action="open-folder">${icon('folder')}Mods 文件夹</button>
        <button class="btn" data-action="export-modpack" title="只导出 mods / config / 资源包 / 光影 / 选项（zip）">${icon('box')}导出 Mods 包</button>
        <button class="btn" data-action="export-full" title="导出为 .zip 压缩包：实例、版本、libraries、assets 和 Java 运行时">${icon('box')}导出完整整合包（.zip）</button>
        <button class="btn" data-action="check-updates" ${moddable ? '' : 'disabled'}>${icon('refresh')}检查更新</button>
        <button class="btn btn-primary" data-action="add">${icon('plus')}添加本地 Mod</button>
      </div>
    </div>

    <div class="mods-top">
      ${icon('layers')}
      <span class="hint">当前版本</span>
      <select class="select" id="mods-version">${options}</select>
      <span class="badge ${loaderClass(current.loader)}">${esc(loaderName(current.loader))}</span>
      <span class="hint">Minecraft ${esc(current.mcVersion || current.id)}</span>
      <div class="toolbar-spacer"></div>
      <span class="hint" id="mods-count"></span>
    </div>

    <div id="mods-update-bar"></div>

    ${moddable ? '' : `<div class="update-banner" style="border-color:rgba(227,179,65,.22);background:rgba(227,179,65,.06)">${icon('warning')}<div>当前是原版版本，Mod 不会被加载。要加 Mod，请安装 <strong>Fabric</strong> 或 <strong>Forge</strong> 版本。</div><div class="spacer"></div><button class="btn btn-sm" data-route="download">去装加载器</button></div>`}

    <div class="mods-layout">
      <div class="panel mods-panel">
        <div class="section-head" style="margin-bottom:10px">
          <div class="section-title">${icon('puzzle')}<h2>已安装</h2></div>
          <span class="hint" id="mods-hint">正在读取…</span>
        </div>
        <div class="installed-list" id="installed-mods">
          <div style="padding:30px;text-align:center;color:var(--muted)">${spinner('读取 Mod…')}</div>
        </div>
      </div>

      <div class="panel mods-panel search-panel">
        <div class="section-head" style="margin-bottom:2px">
          <div class="section-title">${icon('globe')}<h2>Modrinth</h2></div>
          <span class="badge badge-fabric">在线</span>
        </div>
        <div class="mod-search-bar">
          <input class="input" id="mod-search-input" placeholder="搜索 Mod，例如 sodium / JEI…" ${moddable ? '' : 'disabled'} />
          <button class="btn btn-primary" data-action="search" ${moddable ? '' : 'disabled'}>${icon('search')}</button>
        </div>
        <div class="suggest" id="mod-suggest">
          ${['sodium', 'fabric-api', 'iris', 'jei', 'lithium', 'xaeros-minimap']
            .map((q) => `<button class="chip" data-q="${q}" ${moddable ? '' : 'disabled'}>${q}</button>`)
            .join('')}
        </div>
        <div class="mod-results" id="mod-results">
          <div class="hint" style="padding:16px 4px;line-height:1.7">
            搜索会按当前版本 <strong>${esc(current.mcVersion || current.id)}</strong> 和加载器 <strong>${esc(
              loaderName(current.loader)
            )}</strong> 过滤。安装时会把必需的前置 Mod 一起装上。
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

export function mountMods(root, ctx) {
  const versions = ctx.state.versions || [];
  // 没有版本时 renderMods 返回的是空状态页，页面上没有列表/搜索节点，直接不挂事件
  if (!versions.length) return;
  const current = versions.find((v) => v.id === ctx.state.modsVersionId) || versions[0];
  const loader = current?.loader || 'vanilla';
  const mcVersion = current?.mcVersion || current?.id || '';
  const versionId = ctx.state.modsVersionId || current?.id;
  let mods = [];
  let searchSeq = 0;
  // file -> { latestVersionId, latestVersionName, currentVersionId }
  let updateMap = new Map();

  const listEl = root.querySelector('#installed-mods');
  const hintEl = root.querySelector('#mods-hint');
  const resultsEl = root.querySelector('#mod-results');
  const countEl = root.querySelector('#mods-count');
  const updateBar = root.querySelector('#mods-update-bar');

  const renderUpdateBar = () => {
    if (!updateBar) return;
    if (!updateMap.size) {
      updateBar.innerHTML = '';
      return;
    }
    updateBar.innerHTML = `<div class="update-banner" style="border-color:rgba(126,231,135,.25);background:rgba(126,231,135,.06)">
      ${icon('download')}
      <div>有 <strong>${updateMap.size}</strong> 个 Mod 可以更新（按当前版本 ${esc(mcVersion)} / ${esc(loaderName(loader))}）</div>
      <div class="spacer"></div>
      <button class="btn btn-sm btn-primary" data-action="update-all">全部更新</button>
    </div>`;
  };

  const refreshMods = async () => {
    listEl.innerHTML = `<div style="padding:26px;text-align:center;color:var(--muted)">${spinner('读取 Mod…')}</div>`;
    try {
      mods = await ctx.api.mods.list(versionId);
      renderList();
    } catch (e) {
      listEl.innerHTML = `<div class="hint" style="padding:12px">读取失败：${esc(e.message)}</div>`;
    }
  };

  const renderList = () => {
    if (hintEl) hintEl.textContent = `${mods.filter((m) => m.enabled).length} 个启用 / ${mods.length} 个文件`;
    if (countEl) countEl.textContent = `共 ${mods.length} 个 Mod`;
    if (!mods.length) {
      listEl.innerHTML = `<div class="empty-state" style="min-height:220px;border:0">
        <div class="empty-icon">${icon('puzzle')}</div>
        <h3>还没有 Mod</h3>
        <p>把 .jar 拖进来（或点右上角“添加本地 Mod”），也可以在右边搜索 Modrinth。</p>
      </div>`;
      return;
    }
    listEl.innerHTML = mods
      .map(
        (m) => `<div class="mod-row ${m.enabled ? '' : 'disabled'}" data-file="${esc(m.file)}">
          <div class="mod-ico">${icon('puzzle')}</div>
          <div class="mod-info">
            <div class="mod-name">${esc(m.name || m.file)}${m.version ? `<span class="badge">${esc(m.version)}</span>` : ''}</div>
            <div class="mod-sub" title="${esc(m.description || m.file)}">${esc(m.description || m.file)}</div>
          </div>
          ${
            updateMap.has(m.file)
              ? `<span class="badge badge-fabric" title="可更新到 ${esc(updateMap.get(m.file).latestVersionName || '新版本')}">可更新</span>
                 <button class="btn btn-sm" data-act="update">更新</button>`
              : ''
          }
          <button class="switch ${m.enabled ? 'on' : ''}" data-act="toggle" title="${m.enabled ? '禁用' : '启用'}"></button>
          <button class="icon-btn" data-act="delete" title="删除">${icon('trash')}</button>
        </div>`
      )
      .join('');
  };

  listEl.addEventListener('click', async (e) => {
    const row = e.target.closest('.mod-row');
    if (!row) return;
    const file = row.dataset.file;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'toggle') {
      const mod = mods.find((m) => m.file === file);
      try {
        await ctx.api.mods.setEnabled(file, !mod.enabled, versionId);
        await refreshMods();
      } catch (err) {
        toast(err.message, 'error');
      }
    } else if (act === 'update') {
      const btn = e.target.closest('[data-act="update"]');
      btn.disabled = true;
      btn.innerHTML = spinner('更新中');
      try {
        const res = await ctx.api.mods.update(file, { mcVersion, loader, versionId });
        updateMap.delete(file);
        toast(`已更新：${res.file || file}`, 'success');
        await refreshMods();
        renderUpdateBar();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '更新';
        toast(err.message, 'error', 6000);
      }
    } else if (act === 'delete') {
      const ok = await confirmDialog('删除 Mod', `把「${file}」移到回收站？`, { confirmText: '删除', danger: true });
      if (!ok) return;
      try {
        await ctx.api.mods.remove(file, versionId);
        toast('已移到回收站', 'success');
        await refreshMods();
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });

  root.querySelector('[data-action="add"]')?.addEventListener('click', async () => {
    try {
      const added = await ctx.api.mods.add(versionId);
      if (added?.length) {
        toast(`已添加 ${added.length} 个 Mod`, 'success');
        await refreshMods();
      }
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  root.querySelector('[data-action="open-folder"]')?.addEventListener('click', () => ctx.api.mods.openFolder(versionId));
  root.querySelector('[data-action="export-modpack"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await ctx.api.modpacks.export(versionId);
      if (res) toast(`已导出：${res.targetZip}`, 'success', 8000);
    } catch (err) {
      toast(err.message, 'error', 8000);
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelector('[data-action="export-full"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const old = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = spinner('导出中');
    try {
      const res = await ctx.api.modpacks.exportFull(versionId);
      if (res) toast(`完整整合包压缩包已导出：${res.targetZip || res.targetDir}`, 'success', 9000);
    } catch (err) {
      toast(err.message, 'error', 9000);
    } finally {
      btn.disabled = false;
      btn.innerHTML = old;
    }
  });

  const doCheckUpdates = async (btn) => {
    if (!moddable) {
      toast('原版不能装 Mod，先装 Fabric 或 Forge 版本', 'warn');
      return;
    }
    const label = btn?.innerHTML;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = spinner('检查中');
    }
    try {
      const res = await ctx.api.mods.checkUpdates({ mcVersion, loader, versionId });
      updateMap = new Map((res.updates || []).map((u) => [u.file, u]));
      renderUpdateBar();
      const bits = [];
      if (res.updates?.length) bits.push(`${res.updates.length} 个可以更新`);
      else if (res.checked) bits.push('Mod 都是最新的');
      else bits.push('没有可查的 Mod');
      if (res.unidentified) bits.push(`${res.unidentified} 个在 Modrinth 上查不到来源`);
      if (res.errors?.length) bits.push(`${res.errors.length} 个检查失败`);
      toast(bits.join('，'), res.updates?.length ? 'info' : 'success', 5200);
      renderList();
    } catch (err) {
      toast(err.message, 'error', 6000);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = label;
      }
    }
  };
  root.querySelector('[data-action="check-updates"]')?.addEventListener('click', (e) => doCheckUpdates(e.currentTarget));

  updateBar?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action="update-all"]');
    if (!btn) return;
    btn.disabled = true;
    const files = [...updateMap.keys()];
    let ok = 0;
    const failures = [];
    for (const file of files) {
      try {
        await ctx.api.mods.update(file, { mcVersion, loader, versionId });
        ok += 1;
        updateMap.delete(file);
        renderUpdateBar();
      } catch (err) {
        failures.push(`${file}：${err.message}`);
      }
    }
    await refreshMods();
    renderUpdateBar();
    toast(
      `更新完成：成功 ${ok} 个${failures.length ? `，失败 ${failures.length} 个` : ''}`,
      failures.length ? 'warn' : 'success',
      6000
    );
    if (failures.length) console.warn('更新失败：', failures);
  });
  root.querySelector('#mods-version')?.addEventListener('change', (e) => {
    ctx.state.modsVersionId = e.target.value;
    ctx.render();
  });

  const doSearch = async (query) => {
    if (!loader || loader === 'vanilla') {
      toast('原版不能装 Mod，先装 Fabric 或 Forge 版本', 'warn');
      return;
    }
    const seq = ++searchSeq;
    resultsEl.innerHTML = `<div style="padding:26px;text-align:center;color:var(--muted)">${spinner('搜索 Modrinth…')}</div>`;
    try {
      const results = await ctx.api.mods.search({ query, mcVersion, loader, limit: 20 });
      if (seq !== searchSeq) return;
      if (!results.length) {
        resultsEl.innerHTML = `<div class="hint" style="padding:16px 4px">没有找到匹配的 Mod。Modrinth 只收录英文名，换成英文关键词再试：连锁挖矿→vein、砍树→timber、小地图→minimap。</div>`;
        return;
      }
      const installedIds = new Set(mods.map((m) => m.projectId).filter(Boolean));
      resultsEl.innerHTML = results
        .map(
          (r) => `<div class="mod-card" data-project="${esc(r.projectId)}">
            ${r.icon ? `<img src="${esc(r.icon)}" alt="" loading="lazy" />` : `<div class="mod-ico">${icon('puzzle')}</div>`}
            <div class="mod-info">
              <div class="mod-card-title">${esc(r.title)} <span>by ${esc(r.author || '未知')}</span></div>
              <div class="mod-card-desc">${esc(r.description || '')}</div>
              <div class="mod-card-bottom">
                <span>${icon('download')}${fmtBytes(r.downloads || 0)}</span>
                <button class="btn ${installedIds.has(r.projectId) ? '' : 'btn-primary'}" data-install="${esc(
                  r.projectId
                )}" ${installedIds.has(r.projectId) ? 'disabled' : ''}>${installedIds.has(r.projectId) ? '已装' : '安装'}</button>
              </div>
            </div>
          </div>`
        )
        .join('');
    } catch (e) {
      if (seq !== searchSeq) return;
      resultsEl.innerHTML = `<div class="hint" style="padding:16px 4px;color:var(--danger)">搜索失败：${esc(e.message)}</div>`;
    }
  };

  root.querySelector('[data-action="search"]')?.addEventListener('click', () => {
    doSearch(root.querySelector('#mod-search-input')?.value || '');
  });
  root.querySelector('#mod-search-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch(e.target.value);
  });
  root.querySelector('#mod-suggest')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-q]');
    if (!chip) return;
    const input = root.querySelector('#mod-search-input');
    if (input) input.value = chip.dataset.q;
    doSearch(chip.dataset.q);
  });
  resultsEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-install]');
    if (!btn) return;
    const projectId = btn.dataset.install;
    btn.disabled = true;
    btn.innerHTML = spinner('安装中');
    try {
      const files = await ctx.api.mods.install(projectId, {
        mcVersion,
        loader,
        installed: mods.map((m) => m.projectId).filter(Boolean),
        versionId,
      });
      toast(`已安装 ${files.length} 个文件${files.length > 1 ? '（含前置）' : ''}`, 'success');
      await refreshMods();
      btn.textContent = '已装';
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '安装';
      toast(err.message, 'error', 6000);
    }
  });

  refreshMods();
  if (loader === 'vanilla') {
    resultsEl.innerHTML = `<div class="hint" style="padding:16px 4px">当前版本是原版。安装 Fabric 或 Forge 后，这里可以搜索并一键安装 Mod。</div>`;
  }
}
