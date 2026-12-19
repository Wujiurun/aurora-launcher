import { esc, icon, fmtDate, loaderName, toast } from '../core.js';

let pageLimit = 90;
// 整合包导入进度订阅：重新挂载前先解绑
let offModpackProgress = null;

export function renderDownload(ctx) {
  const manifest = ctx.state.latest?.versions || [];
  const latest = ctx.state.latest?.release;
  const installed = new Set((ctx.state.versions || []).map((v) => v.mcVersion || v.id));
  const releases = manifest.filter((v) => v.type === 'release');
  const mcOptions = (releases.length ? releases : manifest)
    .slice(0, 80)
    .map((v) => `<option value="${esc(v.id)}">${esc(v.id)}</option>`)
    .join('');
  const rows = manifest.slice(0, pageLimit);

  return `
  <div class="page">
    <div class="page-head">
      <div>
        <h1>下载中心</h1>
        <p>Mojang 官方版本清单 · 支持 BMCLAPI / 高校镜像加速与自定义镜像 · 原版 / Fabric / Forge</p>
      </div>
      <div class="page-head-actions">
        <button class="btn" data-action="refresh-manifest">${icon('refresh')}刷新清单</button>
        <button class="btn" data-action="open-folder">${icon('folder')}游戏目录</button>
      </div>
    </div>

    ${
      latest
        ? `<div class="release-hero">
            <div class="release-icon">${icon('box')}</div>
            <div class="release-info">
              <h2>${esc(latest.id)}</h2>
              <p>最新正式版 · 发布于 ${fmtDate(latest.releaseTime)} ${
                installed.has(latest.id) ? '· 已安装' : ''
              }</p>
            </div>
            <button class="btn btn-primary" data-install="${esc(latest.id)}" ${
              installed.has(latest.id) ? 'disabled' : ''
            }>${installed.has(latest.id) ? icon('check') + '已安装' : icon('download') + '安装正式版'}</button>
          </div>`
        : ''
    }

    <div class="download-layout">
      <div class="panel" style="overflow:hidden">
        <div class="toolbar" style="padding:12px 14px 2px;margin-bottom:8px">
          <div class="tabs" id="dl-tabs">
            <button class="tab active" data-type="all">全部</button>
            <button class="tab" data-type="release">正式版</button>
            <button class="tab" data-type="snapshot">快照</button>
            <button class="tab" data-type="old">旧版本</button>
          </div>
          <div class="search-box">${icon('search')}<input class="input" id="dl-search" placeholder="搜索版本，例如 1.20.1" /></div>
          <div class="toolbar-spacer"></div>
          <span class="hint" id="dl-count">${manifest.length} 个版本</span>
        </div>
        <div class="mc-list" id="mc-list">
          ${
            rows.length
              ? rows.map((v) => mcRow(v, installed)).join('')
              : `<div class="empty-state" style="border:0"><div class="empty-icon">${icon(
                  'download'
                )}</div><h3>版本清单还没加载好</h3><p>检查一下网络，或换个下载源再刷新。</p><button class="btn btn-primary" data-action="refresh-manifest">${icon(
                  'refresh'
                )}重新获取</button></div>`
          }
        </div>
        ${
          manifest.length > pageLimit
            ? `<div style="padding:10px 14px;text-align:center"><button class="btn btn-sm" data-action="more">${icon(
                'plus'
              )}显示更多（还有 ${manifest.length - pageLimit} 个）</button></div>`
            : ''
        }
      </div>

      <div class="panel loader-panel">
        <h3>${icon('puzzle')} 安装 Mod 加载器</h3>
        <p>选一个 Minecraft 版本，装 Fabric 或 Forge。加载器装好后可以在「Mod 管理」里直接从 Modrinth 下载 Mod。</p>
        <div class="field">
          <span>Minecraft 版本</span>
          <select class="select" id="loader-mc">${mcOptions}</select>
        </div>
        <div class="radio-cards" id="loader-kind">
          <div class="radio-card active" data-loader="fabric">
            <strong>Fabric</strong>
            <span>轻量 · 更新快 · 适合优化/原版+</span>
          </div>
          <div class="radio-card" data-loader="forge">
            <strong>Forge</strong>
            <span>老牌 · 大型整合包常用</span>
          </div>
        </div>
        <button class="btn btn-primary" data-action="install-loader">${icon('download')}安装加载器</button>
        <div class="hint" style="margin-top:10px;line-height:1.6">
          Fabric/Forge 会先自动装好对应的原版，再补全依赖和资源。Forge 安装器需要几分钟，期间请别关启动器。
        </div>
        <div style="height:14px"></div>
        <div class="section-head" style="margin-bottom:8px"><div class="section-title">${icon('zap')}<h2>常用推荐</h2></div></div>
        <div class="suggest">
          <button class="chip" data-jump="1.21.8">1.21.8</button>
          <button class="chip" data-jump="1.20.1">1.20.1</button>
          <button class="chip" data-jump="1.19.2">1.19.2</button>
          <button class="chip" data-jump="1.12.2">1.12.2</button>
          <button class="chip" data-jump="1.8.9">1.8.9</button>
        </div>

        <div style="height:16px"></div>
        <div class="section-head" style="margin-bottom:8px"><div class="section-title">${icon('box')}<h2>整合包</h2></div></div>
        <p class="hint" style="line-height:1.6;margin:0 0 10px">
          导入 Modrinth 的 <span class="mono">.mrpack</span>：自动装好对应 Minecraft + 加载器，再把 mods / 配置放进独立实例目录，不污染现有版本。
          同目录下已经下好的同名 mod/光影会校验后直接复用，不重复下载；也可以导入「完整整合包 zip」，把游戏版本、依赖库、资源、实例和 Java 一起离线恢复。
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" data-action="import-modpack" title="导入 Modrinth .mrpack，同目录下已有的同名文件会校验后复用">${icon('download')}导入整合包（.mrpack）</button>
          <button class="btn" data-action="import-modpack-full" title="导入完整整合包 .zip：实例、版本、libraries、assets 和 Java 一起恢复，不联网下载">${icon('box')}导入完整整合包（.zip）</button>
        </div>
        <div class="hint" id="modpack-progress" style="margin-top:8px"></div>
      </div>
    </div>
  </div>`;
}

function mcRow(v, installed) {
  const isOld = v.type === 'old_beta' || v.type === 'old_alpha';
  const typeClass = v.type === 'release' ? 'badge-release' : v.type === 'snapshot' ? 'badge-snapshot' : 'badge';
  const typeText = v.type === 'release' ? '正式版' : v.type === 'snapshot' ? '快照' : isOld ? '旧版' : v.type;
  const has = installed.has(v.id);
  return `<div class="mc-row" data-id="${esc(v.id)}" data-type="${esc(v.type)}">
    <div class="mc-id">${esc(v.id)}</div>
    <span class="badge ${typeClass}">${typeText}</span>
    <div class="mc-date">${fmtDate(v.releaseTime)}</div>
    ${has ? `<span class="mc-installed">${icon('check')}已安装</span>` : ''}
    <button class="btn ${has ? '' : 'btn-primary'}" data-install="${esc(v.id)}" ${has ? 'disabled' : ''}>${
    has ? '已安装' : '安装'
  }</button>
  </div>`;
}

export function mountDownload(root, ctx) {
  let type = 'all';
  const list = root.querySelector('#mc-list');
  const search = root.querySelector('#dl-search');
  const count = root.querySelector('#dl-count');
  const apply = () => {
    if (!list) return;
    let shown = 0;
    const query = (search?.value || '').trim().toLowerCase();
    for (const row of list.querySelectorAll('.mc-row')) {
      const t = row.dataset.type;
      const id = row.dataset.id.toLowerCase();
      const typeOk = type === 'all' || (type === 'old' ? t.startsWith('old') : t === type);
      const show = typeOk && (!query || id.includes(query));
      row.hidden = !show;
      if (show) shown += 1;
    }
    if (count) count.textContent = `${shown} 个匹配`;
  };
  root.querySelector('#dl-tabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    type = tab.dataset.type;
    for (const t of root.querySelectorAll('#dl-tabs .tab')) t.classList.toggle('active', t === tab);
    apply();
  });
  search?.addEventListener('input', apply);

  root.querySelector('[data-action="refresh-manifest"]')?.addEventListener('click', async () => {
    try {
      await ctx.refreshLatest(true);
      pageLimit = 90;
      toast('版本清单已刷新', 'success', 1800);
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  root.querySelector('[data-action="open-folder"]')?.addEventListener('click', () => ctx.api.app.openFolder('game'));
  root.querySelector('[data-action="more"]')?.addEventListener('click', () => {
    pageLimit += 120;
    ctx.render();
  });

  list?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-install]');
    if (!btn) return;
    const id = btn.dataset.install;
    ctx.installVersion('vanilla', id);
  });
  root.querySelector('.release-hero [data-install]')?.addEventListener('click', (e) => {
    ctx.installVersion('vanilla', e.currentTarget.dataset.install);
  });

  let loaderKind = 'fabric';
  root.querySelector('#loader-kind')?.addEventListener('click', (e) => {
    const card = e.target.closest('.radio-card');
    if (!card) return;
    loaderKind = card.dataset.loader;
    for (const c of root.querySelectorAll('#loader-kind .radio-card')) c.classList.toggle('active', c === card);
  });
  root.querySelector('[data-action="install-loader"]')?.addEventListener('click', () => {
    const mc = root.querySelector('#loader-mc')?.value;
    if (!mc) return toast('先选择一个 Minecraft 版本', 'warn');
    ctx.installVersion(loaderKind, mc);
  });
  root.querySelectorAll('[data-jump]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const sel = root.querySelector('#loader-mc');
      if (sel) {
        if (![...sel.options].some((o) => o.value === chip.dataset.jump)) {
          const opt = document.createElement('option');
          opt.value = chip.dataset.jump;
          opt.textContent = chip.dataset.jump;
          sel.appendChild(opt);
        }
        sel.value = chip.dataset.jump;
      }
      const input = root.querySelector('#dl-search');
      if (input) {
        input.value = chip.dataset.jump;
        apply();
      }
    });
  });

  // ---- 整合包导入 ----
  if (offModpackProgress) {
    try {
      offModpackProgress();
    } catch {
      /* ignore */
    }
    offModpackProgress = null;
  }
  const modpackProgress = root.querySelector('#modpack-progress');
  offModpackProgress = ctx.api.modpacks?.onProgress?.((p) => {
    if (modpackProgress) modpackProgress.textContent = `${p.label || '导入中'}${p.percent ? ` · ${Math.round(p.percent)}%` : ''}`;
  });
  const modpackButtons = [...root.querySelectorAll('[data-action="import-modpack"],[data-action="import-modpack-full"]')];
  let modpackBusy = false;
  const setModpackBusy = (busy) => {
    modpackBusy = busy;
    for (const button of modpackButtons) button.disabled = busy;
  };
  const runModpackImport = async (btn, importer) => {
    if (modpackBusy) return;
    setModpackBusy(true);
    if (modpackProgress) modpackProgress.textContent = '正在读取整合包…';
    try {
      const res = await importer();
      if (!res) {
        if (modpackProgress) modpackProgress.textContent = '';
        return;
      }
      const reused = res.localReused ? ` · 本地复用 ${res.localReused} 个文件` : '';
      if (modpackProgress) modpackProgress.textContent = `已导入：${res.name}（版本 ${res.versionId}${reused}）`;
      toast(`整合包「${res.name}」已导入并选中版本 ${res.versionId}${reused}`, 'success', 7000);
      await ctx.api.config.update({ selectedVersionId: res.versionId });
      ctx.state.instanceGameDirs = null; // 版本页下次进入时重新拉隔离状态
      await ctx.refreshConfig?.();
      await ctx.refreshVersions?.();
    } catch (err) {
      if (modpackProgress) modpackProgress.textContent = '';
      toast(err.message, 'error', 8000);
    } finally {
      setModpackBusy(false);
    }
  };
  root.querySelector('[data-action="import-modpack"]')?.addEventListener('click', (e) =>
    runModpackImport(e.currentTarget, () => ctx.api.modpacks.chooseAndImport())
  );
  root.querySelector('[data-action="import-modpack-full"]')?.addEventListener('click', (e) =>
    runModpackImport(e.currentTarget, () => ctx.api.modpacks.chooseAndImportFull())
  );
}
