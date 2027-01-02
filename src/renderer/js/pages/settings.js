import { esc, icon, toast, confirmDialog, promptDialog, fmtDate, spinner } from '../core.js';

export function renderSettings(ctx) {
  const { state } = ctx;
  const config = state.config;
  const info = state.info;
  const accounts = config?.accounts || [];
  const mem = config?.memoryMB || 4096;
  const memPct = Math.round(((mem - 512) / (32768 - 512)) * 100);
  const account = accounts.find((a) => a.id === config?.selectedAccountId) || accounts[0];
  const paths = ctx.state.paths;
  const downloadSources =
    Array.isArray(info?.downloadSources) && info.downloadSources.length
      ? info.downloadSources
      : [
          { id: 'auto', name: '自动（测速选最快）' },
          { id: 'official', name: 'Mojang 官方' },
          { id: 'bmclapi', name: 'BMCLAPI 官方镜像' },
          { id: 'custom', name: '自定义镜像' },
        ];
  const currentDownloadSource = config?.downloadSource || 'auto';
  const customDownloadSource = config?.customDownloadSource || '';

  return `<div class="page">
    <div class="page-head">
      <div><h1>设置</h1><p>修改后立即保存 · 大部分选项下次启动生效</p></div>
      <div class="page-head-actions">
        <button class="btn" data-action="open-data">${icon('folder')}数据目录</button>
        <button class="btn" data-action="open-logs">${icon('external')}日志</button>
      </div>
    </div>

    <div class="settings-grid">
      <section class="panel settings-card">
        <h2>${icon('user')}账号</h2>
        <p class="card-desc">当前版本使用离线账号。离线账号只用于本地游戏和离线服务器，不能进入正版验证服务器。</p>
        <div class="account-list" id="account-list">
          ${accounts
            .map(
              (a) => `<div class="account-row ${a.id === config.selectedAccountId ? 'active' : ''}" data-account="${esc(
                a.id
              )}">
                <div class="avatar" style="--avatar-hue:${hash(a.name) % 360}"><span>${esc(
                String(a.name).slice(0, 1).toUpperCase()
              )}</span></div>
                <div class="info"><strong>${esc(a.name)}</strong><span>${esc(a.uuid)}</span></div>
                ${a.id === config.selectedAccountId ? `<span class="badge badge-release">${icon('check')}使用中</span>` : ''}
                ${
                  accounts.length > 1
                    ? `<button class="icon-btn" data-remove-account="${esc(a.id)}" title="移除">${icon('trash')}</button>`
                    : ''
                }
              </div>`
            )
            .join('')}
        </div>
        <div style="display:flex;gap:8px;margin-top:11px">
          <button class="btn btn-sm btn-primary" data-action="add-account">${icon('plus')}添加离线账号</button>
        </div>
        <div class="hint" style="margin-top:10px;line-height:1.6">
          正版微软登录需要 Azure OAuth 应用审核，这一版没有接入；需要正版服务器时请先用官方启动器登录，或等后续版本。
        </div>
      </section>

      <section class="panel settings-card">
        <h2>${icon('box')}游戏</h2>
        <p class="card-desc">游戏目录、内存和 JVM 参数。内存不是越大越好，Xmx 超过物理内存反而会卡。</p>
        <div class="setting-row">
          <div class="setting-label"><strong>游戏目录</strong><span>版本、Mod、存档、资源都在这里</span></div>
          <div class="setting-control wide"><button class="btn btn-sm" data-action="choose-game-dir" style="width:100%;justify-content:flex-start;overflow:hidden"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(
            config?.gameDir || '—'
          )}</span></button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>最大内存</strong><span>建议 4~8 GB，模组多再往上加</span></div>
          <div class="setting-control">
            <div class="range-row">
              <input type="range" id="mem-range" min="512" max="32768" step="512" value="${mem}" style="--range-pct:${memPct}%" />
              <span class="range-val" id="mem-val">${(mem / 1024).toFixed(1)} GB</span>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>JVM 参数</strong><span>额外参数，例如 -XX:+UseZGC，留空即可</span></div>
          <div class="setting-control wide"><input class="input" id="jvm-args" value="${esc(config?.jvmArgs || '')}" placeholder="-XX:+UseG1GC" /></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>窗口尺寸</strong><span>游戏内分辨率</span></div>
          <div class="setting-control">
            <div class="field-row">
              <input class="input" id="game-width" type="number" min="640" max="7680" step="1" value="${esc(
                config?.gameWidth || 1280
              )}" style="width:90px" />
              <span class="hint">×</span>
              <input class="input" id="game-height" type="number" min="480" max="4320" step="1" value="${esc(
                config?.gameHeight || 720
              )}" style="width:90px" />
            </div>
          </div>
        </div>
      </section>

      <section class="panel settings-card">
        <h2>${icon('coffee')}Java</h2>
        <p class="card-desc">不指定时会按版本自动选择 Java 8 / 17 / 21，缺失时自动下载 Temurin JRE（优先南大 / 南阳理工 / 清华 TUNA 镜像，失败回退官方）。</p>
        <div class="setting-row">
          <div class="setting-label"><strong>当前 Java</strong><span>${esc(config?.javaPath || '自动检测 / 自动下载')}</span></div>
          <div class="setting-control">
            <div style="display:flex;gap:6px">
              <button class="btn btn-sm" data-action="choose-java">${icon('folder')}选择</button>
              <button class="btn btn-sm" data-action="reset-java">自动</button>
            </div>
          </div>
        </div>
        <div class="section-head" style="margin:14px 0 6px"><div class="section-title">${icon('cpu')}<h2 style="font-size:12px">检测到的 Java</h2></div><button class="icon-btn" data-action="detect-java" title="重新检测">${icon('refresh')}</button></div>
        <div class="java-list" id="java-list"><div class="hint">${spinner('检测中…')}</div></div>
      </section>

      <section class="panel settings-card">
        <h2>${icon('download')}下载</h2>
        <p class="card-desc">镜像只代理文件，不接触账号。自动模式按测速结果选最快源，失败会依次换源，最后回退 Mojang 官方。清华 TUNA 主要镜像 Java（Adoptium），Minecraft 游戏文件由 BMCLAPI 和高校 BMCLAPI 镜像提供。</p>
        <div class="setting-row">
          <div class="setting-label"><strong>下载源</strong><span>选一个固定源，或让自动模式按实测速度选择</span></div>
          <div class="setting-control">
            <select class="select" id="download-source">
              ${downloadSources
                .map(
                  (source) =>
                    `<option value="${esc(source.id)}" ${
                      source.id === currentDownloadSource ? 'selected' : ''
                    }>${esc(source.name)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>自定义镜像地址</strong><span>兼容 BMCLAPI 根地址或高校 BMCLAPI 文件镜像，例如 https://mirrors.ustc.edu.cn/bmclapi；输入后自动保存</span></div>
          <div class="setting-control wide">
            <input class="input" id="custom-download-source" placeholder="https://mirror.example.com 或 https://…/bmclapi" value="${esc(
              customDownloadSource
            )}" spellcheck="false" autocomplete="off" />
            <div class="hint" id="custom-source-hint" style="margin-top:5px">${
              customDownloadSource ? '已自动保存' : '留空则不使用自定义镜像'
            }</div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>镜像测速</strong><span>同时测版本清单和依赖库，结果会保存，自动模式按速度排序</span></div>
          <div class="setting-control"><button class="btn btn-sm" data-action="speed-test">测速</button></div>
        </div>
        <div id="source-speed-list" class="source-speed-list"></div>
        <div class="setting-row">
          <div class="setting-label"><strong>并发下载数</strong><span>网络不稳定时调低到 8</span></div>
          <div class="setting-control"><input class="input" id="download-concurrency" type="number" min="1" max="32" value="${esc(
            config?.downloadConcurrency || 16
          )}" /></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>下载引擎</strong><span id="aria2-hint">检测中…</span></div>
          <div class="setting-control">
            <select class="select" id="download-engine">
              <option value="auto" ${config?.downloadEngine === 'auto' ? 'selected' : ''}>自动（有 aria2 就用）</option>
              <option value="builtin" ${config?.downloadEngine === 'builtin' ? 'selected' : ''}>内置分片下载</option>
              <option value="aria2" ${config?.downloadEngine === 'aria2' ? 'selected' : ''}>优先 aria2</option>
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>下载缓存</strong><span>版本 JSON、Java 安装包等</span></div>
          <div class="setting-control"><button class="btn btn-sm" data-action="open-cache">${icon('folder')}打开缓存目录</button></div>
        </div>
      </section>

      <section class="panel settings-card" id="update-card">
        <h2>${icon('download')}自动更新</h2>
        <p class="card-desc">检查新版本 → 下载安装包 → 校验 SHA256 → 静默安装。更新源是一个 JSON 清单地址，留空就不检查。</p>
        <div class="setting-row">
          <div class="setting-label"><strong>更新源</strong><span>JSON 清单地址，例如 https://…/update.json</span></div>
          <div class="setting-control wide"><input class="input" id="update-url" placeholder="https://…/update.json" value="${esc(
            config?.updateUrl || ''
          )}" /></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>启动时自动检查</strong><span>只检查并提示，不会自动安装</span></div>
          <div class="setting-control"><button class="switch ${config?.autoCheckUpdate !== false ? 'on' : ''}" data-toggle="autoCheckUpdate"></button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>当前版本</strong><span id="update-status">${esc(info?.version || '1.0.2')}</span></div>
          <div class="setting-control"><div style="display:flex;gap:6px"><button class="btn btn-sm" data-action="check-update">检查更新</button><button class="btn btn-sm" data-action="download-update">下载</button><button class="btn btn-sm btn-primary" data-action="apply-update">安装</button></div></div>
        </div>
      </section>

      <section class="panel settings-card" id="storage-card">
        <h2>${icon('folder')}存储位置</h2>
      <p class="card-desc">游戏本体、版本、Mod、Java、缓存都放这里；C 盘只留几 KB 的配置。数据默认放在安装目录之外的 AurostrandData，覆盖更新安装包不会清掉；也可以在下面改到别的盘。</p>
        <div class="setting-row">
          <div class="setting-label"><strong>数据目录</strong><span title="${esc(paths?.dataRoot || info?.dataDir || '')}">${esc(
            paths?.dataRoot || info?.dataDir || '—'
          )}</span></div>
          <div class="setting-control">
            <div style="display:flex;gap:6px">
              <button class="btn btn-sm" data-action="choose-data-dir">${icon('folder')}更改</button>
              <button class="btn btn-sm" data-action="open-data-dir">${icon('external')}打开</button>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>配置文件</strong><span>账号、内存等设置，体积很小</span></div>
          <div class="setting-control"><span class="hint" title="${esc(paths?.configFile || '')}">${esc(
            paths?.configFile || '—'
          )}</span></div>
        </div>
        <div class="setting-row">
      <div class="setting-label"><strong>安装位置</strong><span>安装包运行时可以直接选非 C 盘；用户数据在安装目录外的 AurostrandData（便携版在便携 exe 旁），升级不会清掉</span></div>
          <div class="setting-control"><span class="hint">${paths?.packaged ? esc(paths?.exeDir || '') : '开发模式'}</span></div>
        </div>
      </section>

      <section class="panel settings-card">
        <h2>${icon('settings')}启动器</h2>
        <p class="card-desc">这些小开关影响启动器本身。</p>
        <div class="setting-row">
          <div class="setting-label"><strong>启动后关闭启动器</strong><span>游戏已经起来后自动退出，省内存</span></div>
          <div class="setting-control"><button class="switch ${config?.closeAfterLaunch ? 'on' : ''}" data-toggle="closeAfterLaunch"></button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>显示游戏日志</strong><span>在首页实时显示游戏 stdout</span></div>
          <div class="setting-control"><button class="switch ${config?.showGameLog ? 'on' : ''}" data-toggle="showGameLog"></button></div>
        </div>
        <div class="setting-row">
          <div class="setting-label"><strong>打开日志文件夹</strong><span>启动器日志和每次游戏日志</span></div>
          <div class="setting-control"><button class="btn btn-sm" data-action="open-logs">${icon('external')}打开</button></div>
        </div>
      </section>

      <section class="panel settings-card full">
        <h2>${icon('info')}关于</h2>
        <p class="card-desc">Aurostrand 是一个独立的 Minecraft Java 版启动器：下载、启动、联机、语音各自独立，配置都落在自己的数据目录里。PCL2 停止更新之后，我们做了一个新的启动器，想把「打开就能玩」这件事接着做下去——它是 PCL2 的精神续作，与 PCL2 原作者没有关系。</p>
        <div class="about-grid">
          <div><span>启动器版本</span><span>${esc(info?.version || '1.0.2')}</span></div>
          <div><span>Electron</span><span>${esc(info?.electron || '—')}</span></div>
          <div><span>Chromium</span><span>${esc(info?.chrome || '—')}</span></div>
          <div><span>Node</span><span>${esc(info?.node || '—')}</span></div>
          <div><span>系统</span><span>${esc(info?.osVersion || '—')}</span></div>
          <div><span>CPU / 内存</span><span>${esc(info?.cpus || '—')} 核 / ${esc(
            Math.round((info?.totalMemMB || 0) / 1024)
          )} GB</span></div>
          <div><span>游戏目录</span><span title="${esc(info?.gameDir || '')}">${esc(info?.gameDir || '—')}</span></div>
          <div><span>数据目录</span><span title="${esc(info?.dataDir || '')}">${esc(info?.dataDir || '—')}</span></div>
        </div>
        <div class="pcl-note" style="margin-top:14px">
          <strong>从别的启动器迁移：</strong>把原来的 <span class="mono">.minecraft</span> 设为游戏目录，
          版本、存档、Mod、资源包都会被识别；版本隔离目录不在标准位置时，把 <span class="mono">versions/</span>
          下的文件夹拷过来即可。存档与 Mod 都是通用格式，随时能换回任何启动器。
        </div>
      </section>
    </div>
  </div>`;
}

export function mountSettings(root, ctx) {
  const config = ctx.state.config;
  if (!ctx.state.paths) {
    ctx.api.app
      .paths()
      .then((p) => {
        ctx.state.paths = p;
        ctx.render();
      })
      .catch(() => {
        /* 拿不到路径不影响其他设置 */
      });
  }
  root.querySelector('[data-action="open-data-dir"]')?.addEventListener('click', async () => {
    try {
      await ctx.api.app.openFolder('data');
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  root.querySelector('[data-action="choose-data-dir"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const picked = await ctx.api.app.chooseDataDir();
      if (!picked) return;
      if (picked.same) {
        toast('已经在用这个数据目录', 'info');
        return;
      }
      if (!picked.writable) {
        toast('这个目录不可写，换一个盘或目录', 'error');
        return;
      }
      let migrate = true;
      if (!picked.empty) {
        const ok = await confirmDialog(
          '目标目录不是空的',
          `「${picked.path}」里已经有文件。选「继续」会把现有数据合并进去（同名文件保留原样），然后重启启动器。`,
          { confirmText: '继续' }
        );
        if (!ok) return;
      } else {
        migrate = await confirmDialog(
          '要把现有数据复制过去吗？',
          `新目录「${picked.path}」是空的。\n\n选「复制并切换」会把现有游戏、版本、Java 缓存复制过去（数据大时要等一会儿）；\n选「取消」则直接从空目录开始，旧数据留在原处。`,
          { confirmText: '复制并切换' }
        );
      }
      await ctx.api.app.applyDataDir(picked.path, { migrate });
      toast(migrate ? '数据已复制，正在重启启动器…' : '正在重启启动器…', 'success', 6000);
      await ctx.api.app.restart();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  const save = async (patch, quiet = true) => {
    try {
      const next = await ctx.api.config.update(patch);
      ctx.state.config = next;
      ctx.updateChrome?.();
      if (!quiet) toast('设置已保存', 'success', 1600);
      return next;
    } catch (e) {
      toast(e.message, 'error');
      throw e;
    }
  };

  const renderSourceSpeed = (box, data) => {
    if (!box) return;
    let results = (data?.results || []).filter(Boolean);
    const currentCustom = String(ctx.state.config?.customDownloadSource || '').trim().replace(/\/+$/, '');
    // 自定义地址改过之后，旧测速里的 custom 行已经不对应当前地址，不再展示。
    if (data?.customBase && currentCustom !== data.customBase) {
      results = results.filter((row) => row.id !== 'custom');
    }
    if (!results.length) {
      box.innerHTML = '';
      return;
    }
    const fastestBy = {};
    for (const kind of ['meta', 'maven']) {
      const rows = results
        .filter((row) => row.probes?.[kind]?.ok)
        .sort(
          (a, b) =>
            (Number(b.probes[kind].kbps) || 0) - (Number(a.probes[kind].kbps) || 0) ||
            (Number(a.probes[kind].ms) || 0) - (Number(b.probes[kind].ms) || 0)
        );
      if (rows[0]) fastestBy[kind] = rows[0].id;
    }
    const at = data?.at
      ? new Date(data.at).toLocaleString('zh-CN', {
          hour12: false,
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
    box.innerHTML =
      `<div class="hint" style="margin:8px 0 2px">${
        at ? `测速于 ${esc(at)} · ` : ''
      }自动模式会优先用最快的可用源；失败会自动回退</div>` +
      results
        .map((row) => {
          const parts = [];
          for (const [label, key] of [
            ['清单', 'meta'],
            ['依赖', 'maven'],
          ]) {
            const probe = row.probes?.[key];
            if (!probe) continue;
            parts.push(
              probe.ok
                ? `${label} ${Math.round(Number(probe.kbps) || 0)} KB/s · ${Math.round(Number(probe.ms) || 0)} ms`
                : `${label} 不可用`
            );
          }
          const badges = [];
          if (fastestBy.meta === row.id) badges.push('清单最快');
          if (fastestBy.maven === row.id) badges.push('依赖最快');
          return `<div class="speed-row ${badges.length ? 'fastest' : ''}">
            <span class="speed-name">${esc(row.name || row.id)}${badges
              .map((badge) => ` <span class="badge badge-release">${esc(badge)}</span>`)
              .join('')}</span>
            <span class="speed-detail" title="${esc(parts.join(' · '))}">${esc(
              parts.length ? parts.join(' · ') : '未测试'
            )}</span>
          </div>`;
        })
        .join('');
  };

  root.querySelector('[data-action="add-account"]')?.addEventListener('click', async () => {
    const name = await promptDialog('添加离线账号', {
      label: '玩家名（1~16 个字符）',
      value: '',
      placeholder: '例如 Steve',
      confirmText: '添加',
    });
    if (!name) return;
    try {
      await ctx.api.config.addAccount(name);
      await ctx.refreshConfig();
      toast(`已添加账号 ${name}`, 'success');
      ctx.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  root.querySelector('#account-list')?.addEventListener('click', async (e) => {
    const removeBtn = e.target.closest('[data-remove-account]');
    if (removeBtn) {
      e.stopPropagation();
      const id = removeBtn.dataset.removeAccount;
      const ok = await confirmDialog('移除账号', '只会从启动器里移除，不会删除任何游戏数据。', {
        confirmText: '移除',
        danger: true,
      });
      if (!ok) return;
      try {
        await ctx.api.config.removeAccount(id);
        await ctx.refreshConfig();
        ctx.render();
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    const row = e.target.closest('[data-account]');
    if (!row) return;
    try {
      await ctx.api.config.selectAccount(row.dataset.account);
      await ctx.refreshConfig();
      const account = ctx.state.config.accounts.find((a) => a.id === ctx.state.config.selectedAccountId);
      if (account) ctx.state.config.voice.name = account.name;
      ctx.render();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  root.querySelector('[data-action="choose-game-dir"]')?.addEventListener('click', async () => {
    try {
      const dir = await ctx.api.system.chooseGameDir();
      if (!dir) return;
      await ctx.refreshConfig();
      await ctx.refreshVersions();
      toast(`游戏目录已切换到 ${dir}`, 'success');
      ctx.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  const mem = root.querySelector('#mem-range');
  const memVal = root.querySelector('#mem-val');
  mem?.addEventListener('input', () => {
    const value = Number(mem.value);
    if (memVal) memVal.textContent = `${(value / 1024).toFixed(1)} GB`;
    mem.style.setProperty('--range-pct', `${((value - 512) / (32768 - 512)) * 100}%`);
  });
  mem?.addEventListener('change', () => save({ memoryMB: Number(mem.value) }));

  root.querySelector('#jvm-args')?.addEventListener('change', (e) => save({ jvmArgs: e.target.value }));
  root.querySelector('#game-width')?.addEventListener('change', (e) =>
    save({ gameWidth: Math.max(640, Math.min(7680, Number(e.target.value) || 1280)) })
  );
  root.querySelector('#game-height')?.addEventListener('change', (e) =>
    save({ gameHeight: Math.max(480, Math.min(4320, Number(e.target.value) || 720)) })
  );
  root.querySelector('#download-source')?.addEventListener('change', async (e) => {
    const select = e.target;
    const value = select.value;
    let customValue = '';
    if (value === 'custom') {
      customValue = String(root.querySelector('#custom-download-source')?.value || '').trim();
      if (!customValue || !/^https?:\/\//i.test(customValue)) {
        toast('先在下面填写自定义镜像地址，再选择自定义镜像', 'warn', 3500);
        select.value = ctx.state.config?.downloadSource || 'auto';
        return;
      }
    }
    try {
      await save(value === 'custom' ? { downloadSource: value, customDownloadSource: customValue } : { downloadSource: value }, false);
      if (value === 'custom' && customHint) {
        customHint.textContent = '已自动保存';
        customHint.style.color = '';
      }
    } catch {
      select.value = ctx.state.config?.downloadSource || 'auto';
    }
  });

  // 自定义镜像地址：输入停顿后自动保存，失焦/回车也会立即保存。
  const customInput = root.querySelector('#custom-download-source');
  const customHint = root.querySelector('#custom-source-hint');
  let customTimer = null;
  let lastSavedCustom = String(customInput?.value || '')
    .trim()
    .replace(/\/+$/, '');
  let queuedCustom = lastSavedCustom;
  let customSavePromise = null;
  const saveCustomSource = async (showToast = false) => {
    if (customTimer) {
      clearTimeout(customTimer);
      customTimer = null;
    }
    const rawValue = String(customInput?.value || '').trim();
    if (rawValue && !/^https?:\/\/\S+$/i.test(rawValue)) {
      if (customHint) {
        customHint.textContent = '地址需要以 http:// 或 https:// 开头';
        customHint.style.color = 'var(--danger)';
      }
      if (showToast) toast('镜像地址需要以 http:// 或 https:// 开头', 'error');
      return false;
    }
    const value = rawValue.replace(/\/+$/, '');
    if (value === lastSavedCustom) {
      if (customSavePromise) return customSavePromise;
      return true;
    }
    if (value === queuedCustom && customSavePromise) return customSavePromise;
    queuedCustom = value;
    const patch = { customDownloadSource: value };
    if (!value && (ctx.state.config?.downloadSource || 'auto') === 'custom') {
      patch.downloadSource = 'auto';
    }
    const run = (async () => {
      try {
        const next = await save(patch, false);
        lastSavedCustom = next.customDownloadSource || value;
        queuedCustom = lastSavedCustom;
        if (patch.downloadSource) {
          const select = root.querySelector('#download-source');
          if (select) select.value = next.downloadSource || 'auto';
        }
        if (customHint) {
          customHint.textContent = value ? '已自动保存' : '留空则不使用自定义镜像';
          customHint.style.color = '';
        }
        // 地址变了，旧测速里的 custom 行不再对应当前地址；内置源结果仍有效。
        renderSourceSpeed(root.querySelector('#source-speed-list'), ctx.state.sourceSpeed);
        return true;
      } catch (e) {
        queuedCustom = lastSavedCustom;
        if (customHint) {
          customHint.textContent = `保存失败：${e.message}`;
          customHint.style.color = 'var(--danger)';
        }
        if (showToast) toast(e.message, 'error');
        return false;
      } finally {
        if (customSavePromise === run) customSavePromise = null;
      }
    })();
    customSavePromise = run;
    return run;
  };
  customInput?.addEventListener('input', () => {
    const value = String(customInput.value || '').trim();
    if (customTimer) {
      clearTimeout(customTimer);
      customTimer = null;
    }
    if (customHint) customHint.style.color = '';
    if (!value) {
      if (customHint) customHint.textContent = '正在自动保存…';
      customTimer = setTimeout(() => saveCustomSource(false), 650);
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(value)) {
      if (customHint) {
        customHint.textContent = '地址需要以 http:// 或 https:// 开头';
        customHint.style.color = 'var(--danger)';
      }
      return;
    }
    if (customHint) customHint.textContent = '输入后自动保存…';
    customTimer = setTimeout(() => saveCustomSource(false), 650);
  });
  // change 在失焦且值变化时触发；不再额外监听 blur，避免二次保存。
  customInput?.addEventListener('change', () => saveCustomSource(true));

  const speedBtn = root.querySelector('[data-action="speed-test"]');
  speedBtn?.addEventListener('click', async () => {
    if (speedBtn.disabled) return;
    const oldText = speedBtn.textContent;
    speedBtn.disabled = true;
    speedBtn.textContent = '测速中…';
    // 点测速前先把输入框里还没落盘的自定义地址保存掉，避免用到旧的地址。
    const saved = await saveCustomSource(false);
    if (!saved) {
      speedBtn.disabled = false;
      speedBtn.textContent = oldText;
      toast('自定义镜像地址不合法，没有开始测速', 'warn', 3200);
      return;
    }
    const box = root.querySelector('#source-speed-list');
    if (box) box.innerHTML = `<div class="hint" style="margin-top:8px">${spinner('正在测试各镜像…')}</div>`;
    try {
      const data = await ctx.api.download.measureSources();
      ctx.state.sourceSpeed = data;
      if (ctx.state.config) ctx.state.config.sourceRanking = data;
      renderSourceSpeed(box, data);
      const anyOk = (data?.results || []).some((row) => row && row.ok);
      toast(
        anyOk ? '测速完成，自动模式会优先选择最快的可用源' : '测速完成，但没有可用源，请检查网络',
        anyOk ? 'success' : 'warn',
        3200
      );
    } catch (e) {
      if (box) {
        box.innerHTML = `<div class="hint" style="margin-top:8px;color:var(--danger)">测速失败：${esc(
          e.message
        )}</div>`;
      }
      toast(e.message, 'error');
    } finally {
      speedBtn.disabled = false;
      speedBtn.textContent = oldText;
    }
  });
  root.querySelector('#download-concurrency')?.addEventListener('change', (e) =>
    save({ downloadConcurrency: Math.max(1, Math.min(32, Number(e.target.value) || 16)) })
  );
  root.querySelector('#download-engine')?.addEventListener('change', (e) => save({ downloadEngine: e.target.value }, false));

  if (ctx.api.aria2?.status) {
    ctx.api.aria2
      .status()
      .then((info) => {
        const el = root.querySelector('#aria2-hint');
        if (!el) return;
        if (info?.found) {
          el.textContent = `aria2 ${info.version} · ${info.path}`;
          el.title = info.path;
        } else {
          el.textContent = '未检测到 aria2 —— 放到「数据根/tools/aria2/aria2c.exe」或安装目录下即可自动启用';
        }
      })
      .catch(() => {
        const el = root.querySelector('#aria2-hint');
        if (el) el.textContent = 'aria2 状态检测失败';
      });
  }

  // ---- 自动更新（OTA） ----
  const updateState = { manifest: null, saved: null };
  const setUpdateStatus = (text) => {
    const el = root.querySelector('#update-status');
    if (el) el.textContent = text;
  };
  root.querySelector('#update-url')?.addEventListener('change', (e) => save({ updateUrl: e.target.value.trim() }, false));
  root.querySelector('[data-action="check-update"]')?.addEventListener('click', async () => {
    setUpdateStatus('检查中…');
    try {
      const r = await ctx.api.updater.check();
      updateState.manifest = r && r.available ? r : null;
      if (!r.ok) {
        setUpdateStatus(r.error || '检查失败');
        return;
      }
      if (r.available) {
        setUpdateStatus(
          `发现新版本 ${r.version}（当前 ${r.currentVersion}）` + (r.notes ? `：${String(r.notes).slice(0, 60)}` : '')
        );
      } else {
        setUpdateStatus(`已是最新版本（${r.currentVersion}）`);
      }
    } catch (e) {
      setUpdateStatus(e.message);
    }
  });
  root.querySelector('[data-action="download-update"]')?.addEventListener('click', async () => {
    if (!updateState.manifest) {
      toast('先点「检查更新」，确认有新版本再下载', 'info');
      return;
    }
    setUpdateStatus('下载中 0%');
    const off = ctx.api.updater.onProgress?.((p) => {
      if (p && p.received != null && p.total) setUpdateStatus(`下载中 ${Math.round((p.received / p.total) * 100)}%`);
    });
    try {
      updateState.saved = await ctx.api.updater.download(updateState.manifest);
      setUpdateStatus(`已下载并通过 SHA256 校验（${updateState.saved.size} 字节）`);
      toast('更新包下载完成', 'success');
    } catch (e) {
      updateState.saved = null;
      setUpdateStatus(`下载失败：${e.message}`);
    } finally {
      if (typeof off === 'function') off();
    }
  });
  root.querySelector('[data-action="apply-update"]')?.addEventListener('click', async () => {
    if (!updateState.saved?.path) {
      toast('先检查并下载更新包', 'info');
      return;
    }
    const how =
      info?.platform === 'win32'
        ? '启动器会退出，并静默运行安装包：'
        : info?.platform === 'linux'
          ? 'AppImage 版会原地替换当前文件并重启（替换失败则打开所在目录手动安装）：'
          : '更新包会交给系统打开，请按提示安装：';
    const ok = await confirmDialog('安装更新？', `${how}\n${updateState.saved.path}`, {
      confirmText: '安装',
    });
    if (!ok) return;
    try {
      const r = await ctx.api.updater.apply(updateState.saved.path);
      toast(
        r && r.manual ? r.message || '已打开更新包所在目录，请手动安装' : '正在安装更新，启动器会重启…',
        r && r.manual ? 'info' : 'success',
        5000
      );
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  root.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.toggle;
      const next = !ctx.state.config[key];
      btn.classList.toggle('on', next);
      try {
        await save({ [key]: next });
      } catch {
        btn.classList.toggle('on', !next);
      }
    });
  });

  root.querySelector('[data-action="choose-java"]')?.addEventListener('click', async () => {
    try {
      const info = await ctx.api.system.chooseJava();
      if (!info) return;
      await ctx.refreshConfig();
      toast(`已选择 Java ${info.major}：${info.path}`, 'success');
      ctx.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  root.querySelector('[data-action="reset-java"]')?.addEventListener('click', async () => {
    try {
      await ctx.api.system.resetJava();
      await ctx.refreshConfig();
      toast('已改为自动选择 Java', 'success');
      ctx.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  root.querySelector('[data-action="open-data"]')?.addEventListener('click', () => ctx.api.app.openFolder('data'));
  root.querySelector('[data-action="open-logs"]')?.addEventListener('click', () => ctx.api.app.openFolder('logs'));
  root.querySelector('[data-action="open-cache"]')?.addEventListener('click', () => ctx.api.app.openFolder('data'));

  const renderJava = (list) => {
    const box = root.querySelector('#java-list');
    if (!box) return;
    if (!list?.length) {
      box.innerHTML = `<div class="hint" style="line-height:1.6">没有检测到系统 Java。启动游戏时会自动下载 Temurin JRE，也可以手动选择。</div>`;
      return;
    }
    box.innerHTML = list
      .map(
        (j) => `<div class="java-row">
          <span class="major">Java ${j.major}</span>
          <span class="path" title="${esc(j.path)}">${esc(j.path)}</span>
          <span class="hint">${esc(j.arch)}</span>
          ${
            j.path === ctx.state.config.javaPath
              ? `<span class="badge badge-release">使用中</span>`
              : `<button class="btn btn-sm" data-use-java="${esc(j.path)}">使用这个</button>`
          }
        </div>`
      )
      .join('');
  };

  const detect = async () => {
    const box = root.querySelector('#java-list');
    if (box) box.innerHTML = `<div class="hint">${spinner('检测中…')}</div>`;
    try {
      const list = await ctx.api.system.java();
      ctx.state.javaList = list;
      renderJava(list);
    } catch (e) {
      if (box) box.innerHTML = `<div class="hint" style="color:var(--danger)">检测失败：${esc(e.message)}</div>`;
    }
  };
  root.querySelector('[data-action="detect-java"]')?.addEventListener('click', detect);
  root.querySelector('#java-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-use-java]');
    if (!btn) return;
    const target = btn.dataset.useJava;
    btn.disabled = true;
    try {
      await ctx.api.config.update({ javaPath: target });
      await ctx.refreshConfig();
      toast(`已切换到这个 Java：${target}`, 'success');
      ctx.render();
    } catch (err) {
      btn.disabled = false;
      toast(err.message, 'error');
    }
  });
  const cachedSpeed = ctx.state.sourceSpeed || ctx.state.config?.sourceRanking;
  if (cachedSpeed && !ctx.state.sourceSpeed) ctx.state.sourceSpeed = cachedSpeed;
  renderSourceSpeed(root.querySelector('#source-speed-list'), cachedSpeed);
  detect();

  if (config?.closeAfterLaunch) {
    // 该选项由主进程在启动成功后处理；这里只保留 UI 状态
  }
}

function hash(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}
