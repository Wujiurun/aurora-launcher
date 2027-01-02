import { esc, icon, fmtDate, relTime, loaderName, loaderClass } from '../core.js';

export function renderHome(ctx) {
  const { state } = ctx;
  const versions = state.versions || [];
  const selected = ctx.getSelected();
  const running = state.launchState?.running;
  const latest = state.latest?.release;
  const latestInstalled = latest && versions.some((v) => v.id === latest.id || v.mcVersion === latest.id);
  const account =
    state.config?.accounts?.find((a) => a.id === state.config.selectedAccountId) || state.config?.accounts?.[0];
  const peers = state.voicePeers?.length || 0;
  const memoryGB = state.config ? (state.config.memoryMB / 1024).toFixed(state.config.memoryMB % 1024 ? 1 : 0) : '4';

  return `
  <div class="page">
    <section class="hero">
      <div class="hero-inner">
        <div class="hero-content">
          <div class="eyebrow"><span class="dot"></span>AUROSTRAND · JAVA EDITION</div>
          <h1>把世界，<span class="thin">点亮。</span></h1>
          <p class="hero-desc">
            版本、Mod、存档、资源包都在一处；局域网发现与直连、独立语音窗口、
            实时遥测与日志流。装得下日常，也扛得住折腾。
          </p>
          <p class="hero-note">
            PCL2 停止更新之后，我们做了一个新的启动器，想把「打开就能玩」这件事接着做下去——它是 PCL2 的精神续作，与 PCL2 原作者没有关系。
          </p>
          <div class="hero-actions">
            ${
              running
                ? `<button class="btn btn-danger btn-lg" data-action="stop">${icon('stop')}结束游戏</button>`
                : selected
                ? `<button class="btn btn-primary btn-lg" data-action="launch">${icon('play')}启动游戏</button>`
                : `<button class="btn btn-primary btn-lg" data-route="download">${icon('download')}安装第一个版本</button>`
            }
            <button class="btn btn-lg" data-route="download">${icon('download')}下载中心</button>
            ${
              selected
                ? `<button class="btn btn-ghost btn-lg" data-route="multiplayer">${icon('signal')}联机</button>`
                : ''
            }
          </div>
          <div class="hero-meta">
            ${
              selected
                ? `<span class="badge ${loaderClass(selected.loader)}">${esc(loaderName(selected.loader))}</span>
                   <span>${esc(selected.id)}</span>
                   <span style="color:var(--muted-2)">·</span>
                   <span>${esc(selected.mcVersion || '')}</span>
                   <span style="color:var(--muted-2)">·</span>
                   <span>${memoryGB} GB 内存</span>`
                : `<span>还没有安装版本</span><span style="color:var(--muted-2)">·</span><span>先去下载中心挑一个</span>`
            }
          </div>
        </div>
        <div class="hero-art" aria-hidden="true">
          <div class="hero-orb"></div>
          <div class="hero-cube">
            <div class="cube-face cube-top"></div>
            <div class="cube-face cube-left"></div>
            <div class="cube-face cube-right"></div>
          </div>
          <div class="hero-cube-shadow"></div>
        </div>
      </div>
    </section>

    <div class="home-grid">
      <div class="home-main">
        <div class="quick-grid">
          <button class="quick-card" data-route="multiplayer">
            <span class="quick-arrow">${icon('chevron')}</span>
            <span class="quick-icon">${icon('signal')}</span>
            <span class="quick-title">局域网联机</span>
            <span class="quick-desc">${
              state.lan.length ? `发现 ${state.lan.length} 个世界，点击加入` : '自动发现局域网世界，一键进入'
            }</span>
          </button>
          <button class="quick-card" data-action="open-voice">
            <span class="quick-arrow">${icon('chevron')}</span>
            <span class="quick-icon purple">${icon('mic')}</span>
            <span class="quick-title">语音房间</span>
            <span class="quick-desc">${peers ? `房间内 ${peers} 人正在语音` : '独立窗口，边玩边聊'}</span>
          </button>
          <button class="quick-card" data-route="saves">
            <span class="quick-arrow">${icon('chevron')}</span>
            <span class="quick-icon orange">${icon('map')}</span>
            <span class="quick-title">存档管理</span>
            <span class="quick-desc">导入、导出、备份你的世界</span>
          </button>
          <button class="quick-card" data-route="mods">
            <span class="quick-arrow">${icon('chevron')}</span>
            <span class="quick-icon blue">${icon('puzzle')}</span>
            <span class="quick-title">Mod 管理</span>
            <span class="quick-desc">Fabric / Forge，Modrinth 一键装</span>
          </button>
        </div>

        <div class="panel panel-pad recent-panel">
          <div class="section-head" style="margin-bottom:10px">
            <div class="section-title">
              ${icon('clock')}
              <h2>运行日志</h2>
              <span class="hint">最近 ${Math.min(120, state.logs.length)} 行</span>
            </div>
            <button class="btn btn-sm btn-ghost" data-action="open-log">${icon('external')}完整日志</button>
          </div>
          <div class="recent-log" id="home-log">
            ${
              state.logs.length
                ? state.logs
                    .slice(-40)
                    .map(
                      (entry) =>
                        `<div class="log-line ${entry.source === 'launcher' ? 'sys' : ''}"><span class="t">${new Date().toLocaleTimeString(
                          'zh-CN',
                          { hour12: false }
                        )}</span>${esc(entry.line)}</div>`
                    )
                    .join('')
                : `<div class="log-line sys"><span class="t">--:--:--</span>Aurostrand 已就绪。</div>
                   <div class="log-line"><span class="t">--:--:--</span>安装一个版本，或在“下载中心”里挑一个整合包。</div>
                   <div class="log-line"><span class="t">--:--:--</span>局域网世界会自动出现在“联机”页。</div>`
            }
          </div>
        </div>

        <div class="pcl-note">
          <strong>关于兼容：</strong>版本目录、存档、Mod、资源包都是<strong>启动器无关的通用格式</strong>，
          <span class="mono">.minecraft</span> 整个拿过来就能用；换别的启动器也不会把东西锁在这里。
          离线登录的 UUID 与 vanilla 规则一致（<span class="mono">MD5("OfflinePlayer:"+名字)</span> 取 v3），
          所以玩家数据、OP 名单、服务器白名单都能对上。
        </div>
      </div>

      <aside class="home-side">
        <div class="panel account-card">
          <div class="account-head">
            <div class="avatar" style="--avatar-hue:${hashHue(account?.name || '')}"><span>${esc(
              String(account?.name || '?').slice(0, 1).toUpperCase()
            )}</span></div>
            <div style="flex:1;min-width:0">
              <div class="account-name">${esc(account?.name || '未设置账号')}</div>
              <div class="account-type">离线账号 · 本地 UUID</div>
            </div>
            <button class="icon-btn" data-route="settings" title="管理账号">${icon('settings')}</button>
          </div>
          <div class="account-uuid">${esc(account?.uuid || '—')}</div>
          <div class="stat-list">
            <div class="stat-row"><span>游戏目录</span><span title="${esc(state.config?.gameDir || '')}">${esc(
              shortenPath(state.config?.gameDir || '—')
            )}</span></div>
            <div class="stat-row"><span>下载源</span><span>${esc(downloadSourceName(state))}</span></div>
            <div class="stat-row"><span>Java</span><span>${state.config?.javaPath ? '自定义' : '自动检测 / 下载'}</span></div>
          </div>
        </div>

        <div class="panel panel-pad">
          <div class="section-head" style="margin-bottom:10px">
            <div class="section-title">${icon('layers')}<h2>当前版本</h2></div>
            ${
              versions.length
                ? `<select class="select" id="home-version-select" style="width:auto;max-width:170px;height:30px;font-size:11px">
                    ${versions
                      .map(
                        (v) =>
                          `<option value="${esc(v.id)}" ${v.id === selected?.id ? 'selected' : ''}>${esc(v.id)}</option>`
                      )
                      .join('')}
                  </select>`
                : ''
            }
          </div>
          ${
            selected
              ? `<div class="stat-list">
                  <div class="stat-row"><span>加载器</span><span>${esc(loaderName(selected.loader))}</span></div>
                  <div class="stat-row"><span>Minecraft</span><span>${esc(selected.mcVersion || selected.id)}</span></div>
                  <div class="stat-row"><span>Java 要求</span><span>Java ${esc(selected.javaMajor || '自动')}</span></div>
                  <div class="stat-row"><span>安装时间</span><span>${relTime(selected.installedAt)}</span></div>
                </div>
                <div style="display:flex;gap:7px;margin-top:12px">
                  <button class="btn btn-primary btn-sm" style="flex:1" data-action="launch">${icon('play')}启动</button>
                  <button class="btn btn-sm" data-route="versions">${icon('settings')}管理</button>
                </div>`
              : `<div class="hint" style="padding:8px 0 12px">还没有安装任何版本。去下载中心挑一个正式版，或者装个 Fabric 再开始加 Mod。</div>
                 <button class="btn btn-primary btn-sm" style="width:100%" data-route="download">${icon('download')}去下载</button>`
          }
        </div>

        <div class="panel latest-card">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <span class="hint" style="letter-spacing:.12em;color:var(--purple)">LATEST RELEASE</span>
            ${latestInstalled ? `<span class="badge badge-release">${icon('check')}已安装</span>` : ''}
          </div>
          <div class="big-id">${esc(latest?.id || '—')}</div>
          <div class="date">${latest ? `发布于 ${fmtDate(latest.releaseTime)}` : '正在获取 Mojang 版本清单…'}</div>
          <div style="margin-top:14px">
            ${
              latest
                ? latestInstalled
                  ? `<button class="btn btn-sm" data-route="versions">${icon('layers')}查看已安装版本</button>`
                  : `<button class="btn btn-sm btn-blue" data-action="install-latest">${icon('download')}安装 ${esc(
                      latest.id
                    )}</button>`
                : `<button class="btn btn-sm" data-action="refresh-latest">${icon('refresh')}重新获取</button>`
            }
          </div>
        </div>

        <div class="panel voice-cta">
          <h3>${icon('mic')}Aurostrand 语音</h3>
          <p>独立窗口、不占游戏画面。局域网或虚拟局域网内直连，最多 10 人，边挖矿边聊天。</p>
          <button class="btn btn-sm btn-primary" data-action="open-voice">${icon('mic')}打开语音窗口</button>
          ${
            peers
              ? `<div class="voice-partners"><div class="mini-avatar-row">${state.voicePeers
                  .slice(0, 5)
                  .map(
                    (p) =>
                      `<div class="avatar" style="--avatar-hue:${hashHue(p.name)}"><span>${esc(
                        String(p.name).slice(0, 1)
                      )}</span></div>`
                  )
                  .join('')}</div><span>${peers} 人在线</span></div>`
              : ''
          }
        </div>
      </aside>
    </div>
  </div>`;
}

export function mountHome(root, ctx) {
  root.querySelector('[data-action="launch"]')?.addEventListener('click', () => ctx.launchVersion());
  root.querySelector('[data-action="stop"]')?.addEventListener('click', () => ctx.stopGame());
  root.querySelector('[data-action="install-latest"]')?.addEventListener('click', () => {
    const latest = ctx.state.latest?.release;
    if (latest) ctx.installVersion('vanilla', latest.id);
  });
  root.querySelector('[data-action="refresh-latest"]')?.addEventListener('click', () => ctx.refreshLatest(true));
  root.querySelector('[data-action="open-voice"]')?.addEventListener('click', () => ctx.openVoice());
  root.querySelector('[data-action="open-log"]')?.addEventListener('click', () => ctx.api.app.openLogFile());
  root.querySelector('#home-version-select')?.addEventListener('change', (e) => {
    ctx.selectVersion(e.target.value);
  });
  const log = root.querySelector('#home-log');
  if (log) log.scrollTop = log.scrollHeight;
}

function shortenPath(p) {
  if (!p) return '—';
  if (p.length <= 34) return p;
  return `${p.slice(0, 14)}…${p.slice(-17)}`;
}

function hashHue(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 360;
}

const SOURCE_LABEL_FALLBACK = {
  auto: '自动（测速选最快）',
  official: 'Mojang 官方',
  bmclapi: 'BMCLAPI 镜像',
  mirror: 'BMCLAPI 镜像',
  custom: '自定义镜像',
};

function downloadSourceName(state) {
  const id = state.config?.downloadSource || 'auto';
  const choices = state.info?.downloadSources;
  const found = Array.isArray(choices) ? choices.find((item) => item.id === id) : null;
  return found?.name || SOURCE_LABEL_FALLBACK[id] || id;
}
