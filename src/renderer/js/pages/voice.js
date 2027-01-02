import { esc, icon, toast, confirmDialog, fmtDate } from '../core.js';

export function renderVoice(ctx) {
  const { state } = ctx;
  const status = state.voiceStatus || { running: false };
  const peers = state.voicePeers || [];
  const account =
    state.config?.accounts?.find((a) => a.id === state.config.selectedAccountId) || state.config?.accounts?.[0];

  return `<div class="page">
    <div class="page-head">
      <div><h1>语音</h1><p>独立窗口 · 局域网 / 虚拟局域网直连 · 边玩边聊</p></div>
      <div class="page-head-actions">
        <button class="btn" data-action="join">${icon('send')}加入房间</button>
        <button class="btn btn-primary" data-action="host">${icon('mic')}创建 / 打开语音</button>
      </div>
    </div>

    <section class="voice-hero">
      <div>
        <div class="eyebrow" style="border-color:rgba(188,140,255,.28);background:rgba(188,140,255,.08);color:#d9b8ff"><span class="dot" style="background:#bc8cff;box-shadow:0 0 10px #bc8cff"></span>AUROSTRAND VOICE</div>
        <h1>边挖矿，边聊天。</h1>
        <p>
          语音在单独的窗口里运行，不占游戏画面，也不用在游戏里打字。房主开一个房间，
          队友填房主的局域网 / 虚拟局域网 IP 和房间号就能进来 —— 不需要登录、不需要公网服务器。
        </p>
        <div class="hero-actions">
          <button class="btn btn-primary" data-action="host">${icon('mic')}${status.running ? '打开语音窗口' : '创建房间'}</button>
          <button class="btn" data-action="join">${icon('send')}加入房间</button>
          ${status.running ? `<button class="btn btn-danger" data-action="stop">${icon('stop')}关闭房间</button>` : ''}
        </div>
        <div class="voice-status-grid">
          <div class="voice-stat"><span>房间</span><strong>${esc(status.running ? status.room : '—')}</strong></div>
          <div class="voice-stat"><span>端口</span><strong>${esc(status.running ? status.port : '—')}</strong></div>
          <div class="voice-stat"><span>在线</span><strong>${peers.length} 人</strong></div>
        </div>
      </div>
      <div class="voice-art"><div class="voice-orb-big">${icon('mic')}</div></div>
    </section>

    <div class="voice-feature-grid">
      <div class="feature-card">
        <div class="quick-icon purple">${icon('mic')}</div>
        <h3>16 kHz 清晰语音</h3>
        <p>回声消除、噪声抑制、自动增益。按空格说话或常开麦克风，窗口内可随时静音 / 闭麦。</p>
      </div>
      <div class="feature-card">
        <div class="quick-icon blue">${icon('signal')}</div>
        <h3>局域网直连</h3>
        <p>房主的启动器内置 WebSocket 语音中继，队友直接连 IP:端口。不经过第三方服务器，延迟低。</p>
      </div>
      <div class="feature-card">
        <div class="quick-icon orange">${icon('shield')}</div>
        <h3>最多 10 人</h3>
        <p>房间号 + 可选密码。掉线自动清理，说话状态实时显示；配合虚拟局域网工具可跨公网。</p>
      </div>
    </div>

    <div class="home-grid" style="margin-top:18px">
      <div class="panel panel-pad">
        <div class="section-head" style="margin-bottom:10px">
          <div class="section-title">${icon('user')}<h2>${status.running ? '房间成员' : '语音使用说明'}</h2></div>
          ${status.running ? `<span class="badge badge-release">${icon('wifi')}房间运行中</span>` : ''}
        </div>
        ${
          status.running && peers.length
            ? `<div class="installed-list">${peers
                .map(
                  (p) => `<div class="mod-row">
                    <div class="avatar" style="width:34px;height:34px;border-radius:9px;font-size:13px;--avatar-hue:${
                      Math.abs(hash(p.name)) % 360
                    }"><span>${esc(String(p.name).slice(0, 1))}</span></div>
                    <div class="mod-info"><div class="mod-name">${esc(p.name)} ${p.speaking ? '<span class="badge badge-release">说话中</span>' : ''}</div>
                    <div class="mod-sub">${p.muted ? '已静音' : '麦克风开启'} · ${new Date(p.joinedAt).toLocaleTimeString('zh-CN', { hour12: false })} 加入</div></div>
                    ${p.speaking ? `<span style="color:var(--accent)">${icon('volume')}</span>` : ''}
                  </div>`
                )
                .join('')}</div>`
            : `<div class="guide-steps">
                <div class="step"><div class="step-num">1</div><div class="step-text"><strong>房主：</strong>点“创建房间”，选一个房间号，把地址和房间号发给队友。</div></div>
                <div class="step"><div class="step-num">2</div><div class="step-text"><strong>队友：</strong>点“加入房间”，填房主的 IP、端口、房间号。局域网直接填内网 IP；跨公网先开虚拟局域网。</div></div>
                <div class="step"><div class="step-num">3</div><div class="step-text"><strong>开始聊：</strong>语音窗口会一直浮在游戏旁边，可以置顶、最小化，也可以边玩边调音量。</div></div>
              </div>`
        }
      </div>

      <div class="panel panel-pad">
        <div class="section-head" style="margin-bottom:10px"><div class="section-title">${icon('info')}<h2>连接信息</h2></div></div>
        <div class="stat-list">
          <div class="stat-row"><span>你的名字</span><span>${esc(account?.name || '—')}</span></div>
          <div class="stat-row"><span>本机地址</span><span>${esc(ctx.state.addresses?.[0]?.address || '—')}</span></div>
          <div class="stat-row"><span>默认端口</span><span>${esc(state.config?.voice?.port || 25919)}</span></div>
          <div class="stat-row"><span>房间状态</span><span>${status.running ? '运行中' : '未开启'}</span></div>
          <div class="stat-row"><span>启动时间</span><span>${status.running ? fmtDate(status.startedAt, true) : '—'}</span></div>
        </div>
        <div class="pcl-note" style="margin-top:12px">
          <strong>没有公网服务器？</strong>用 ZeroTier 或 Tailscale 把双方放进同一虚拟网段，
          然后按上面的 IP 直连即可。语音和游戏走同一条虚拟局域网。
        </div>
      </div>
    </div>
  </div>`;
}

export function mountVoice(root, ctx) {
  root.querySelectorAll('[data-action="host"]').forEach((btn) =>
    btn.addEventListener('click', () => ctx.openVoice({ mode: 'host' }))
  );
  root.querySelectorAll('[data-action="join"]').forEach((btn) =>
    btn.addEventListener('click', () => ctx.openVoice({ mode: 'join' }))
  );
  root.querySelector('[data-action="stop"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog('关闭语音房间', '关闭后房间里的其他人会断开，确定吗？', {
      confirmText: '关闭房间',
      danger: true,
    });
    if (!ok) return;
    try {
      await ctx.api.voice.stop();
      ctx.state.voiceStatus = { running: false };
      ctx.state.voicePeers = [];
      toast('语音房间已关闭', 'success');
      ctx.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  ctx.api.voice
    .status()
    .then((status) => {
      if (!status) return;
      const changed =
        JSON.stringify(status) !== JSON.stringify(ctx.state.voiceStatus) ||
        JSON.stringify(status.peers || []) !== JSON.stringify(ctx.state.voicePeers);
      if (!changed) return;
      ctx.state.voiceStatus = status;
      ctx.state.voicePeers = status.peers || [];
      ctx.render();
    })
    .catch(() => {});
}

function hash(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash;
}
