import { esc, icon, toast, emptyState, loaderName, confirmDialog } from '../core.js';

// 网络体检结果（页面级缓存，重新检测时覆盖）
const diag = { data: null };
// 组网客户端状态（ZeroTier / Tailscale）缓存
const vpnState = { list: null, timer: null };
// 陶瓦联机状态轮询（页面级，切走页面自动停）
const tcState = { timer: null };
// 广播订阅句柄：每次挂载先解绑上一次，避免重复订阅
let offSessions = null;

// 组网客户端是「装完/加入后才出现」的东西，用户在别的窗口装完回来，
// 页面必须自己重新探测一次，不能等重开启动器
async function refreshVpnStatus(ctx, { silent = true } = {}) {
  try {
    const list = (await ctx.api.net.vpnStatus()) || [];
    const before = JSON.stringify(vpnState.list);
    vpnState.list = list;
    if (before !== JSON.stringify(list)) {
      ctx.render();
      if (!silent) toast('已重新检测组网客户端', 'info', 1800);
    }
  } catch {
    if (!vpnState.list) vpnState.list = [];
  }
}

function lanRadarHtml() {
  return `<div class="lan-radar">
    <div class="lan-radar-sweep"></div>
    <div class="lan-radar-grid"></div>
    <div class="lan-radar-ring r1"></div>
    <div class="lan-radar-ring r2"></div>
    <div class="lan-radar-ring r3"></div>
    <div class="lan-radar-core">${icon('wifi')}</div>
    <div class="lan-radar-caption">正在扫描 UDP 4445 广播…</div>
  </div>`;
}

// 扫不到世界时的明确出口：跨网（热点/公网/ZeroTier）本来就不走广播，
// 与其让雷达一直转，不如把「直接填 IP:端口」这条路摆到面前。
function directHintHtml() {
  return `<div class="lan-direct-hint">
    <div class="hint"><strong>跨网 / 没扫到？</strong>广播只走同一网段，跨网（手机热点、公网、ZeroTier / Tailscale）不会出现在这里。直接填对方的 <span class="mono">IP:端口</span> 也能进。</div>
    <button class="btn btn-sm btn-primary" data-action="focus-direct">${icon('send')}去填地址</button>
  </div>`;
}

/** 剪贴板：Linux 上渲染进程的 navigator.clipboard.writeText 会被 Chromium 拒绝（Write permission denied），
 *  走主进程的 system:clipboard-write 才可靠。 */
function copyText(ctx, text, msg = '已复制') {
  if (!text) return;
  const done = () => toast(msg, 'success', 1500);
  try {
    if (ctx?.api?.system?.copyText) {
      ctx.api.system.copyText(String(text)).then(done).catch(() => toast('复制失败', 'warn', 1800));
      return;
    }
  } catch {
    /* 掉回浏览器 API */
  }
  navigator.clipboard.writeText(String(text)).then(done).catch(() => toast('复制失败，请手动选中复制', 'warn', 2500));
}
function copyAddress(ctx, addr) {
  copyText(ctx, addr);
}

// 组网客户端卡片：点一下能真的做事（有 IP 就复制，没装就去下载）
function vpnCardHtml(client, primary = false) {
  if (!client) return '';
  const addresses = client.addresses || [];
  const connected = addresses.length > 0;
  const stateText = connected ? '已组网' : client.installed ? '已安装 · 未组网' : '未安装';
  const body = connected
    ? `虚拟网 IP：<span class="mono">${esc(addresses.join(' / '))}</span>　可直接填到「直接连接」里`
    : client.installed
      ? `客户端已经装好，但还没加入网络。加入后这里会直接显示 ${esc(client.ipHint)} 地址（本页每 8 秒自动重测，不用重开）。`
      : `装客户端 → 加入同一个 Network ID → 双方都能 ping 通对方的 ${esc(client.ipHint)} 地址即可。`;
  const action = connected
    ? `点一下复制 ${esc(addresses[0])}`
    : client.installed
      ? '点一下看怎么加入网络'
      : '点一下去官网下载';
  return `<div class="vpn-card ${primary ? 'primary' : ''} ${connected ? 'ready' : ''}"
    data-action="vpn" data-vpn="${esc(client.tool)}" data-download="${esc(client.download)}">
    <div class="vpn-head">
      <strong>${esc(client.label)}</strong>
      <span class="badge">${esc(client.tagline)}</span>
      <span class="vpn-state ${connected ? 'on' : ''}">${stateText}</span>
    </div>
    <div class="hint">${body}</div>
    <div class="vpn-act">${action}<span class="vpn-arrow">→</span></div>
  </div>`;
}

function vpnGridHtml() {
  const list = vpnState.list || [];
  if (!list.length) {
    return '<div class="hint">正在检查 ZeroTier / Tailscale 是否已安装…</div>';
  }
  return list.map((c, i) => vpnCardHtml(c, i === 0)).join('');
}

function netRiskClass() {
  const risk = diag.data?.risk;
  if (risk === 'high') return 'warn';
  if (risk === 'low') return 'on';
  return '';
}

function netSummary() {
  if (!diag.data) return '正在检测…';
  if (diag.data.risk === 'high') return '有高风险项，看下面的建议';
  if (diag.data.risk === 'low') return '看起来没问题';
  return '';
}

function netAdviceHtml() {
  if (!diag.data) return '<div class="hint">正在检测…</div>';
  const advice = diag.data.advice || [];
  const vpn = diag.data.vpn || [];
  return [
    ...advice.map((a) => `<div class="net-advice-item">${esc(a)}</div>`),
    vpn.length
      ? `<div class="net-vpn">${vpn
          .map((v) => `<span class="badge">${esc(v.label)} · ${esc(v.address)}</span>`)
          .join(' ')}</div>`
      : '',
  ].join('');
}

export function renderMultiplayer(ctx) {
  const { state } = ctx;
  const selected = ctx.getSelected();
  const worlds = state.lan || [];
  const addresses = state.addresses || [];
  const sessions = state.sessions || [];
  const announcing = state.announcing || { active: false };
  const discovery = state.discovery || null;
  const lanInfo = state.lanInfo || null;

  return `<div class="page">
    <div class="page-head">
      <div><h1>联机</h1><p>局域网世界自动发现 · 虚拟局域网直连 · 语音开黑</p></div>
      <div class="page-head-actions">
        <button class="btn" data-action="refresh">${icon('refresh')}重新扫描</button>
        <button class="btn btn-primary" data-action="voice">${icon('mic')}打开语音</button>
      </div>
    </div>

    ${
      selected
        ? `<div class="update-banner" style="border-color:rgba(126,231,135,.15);background:rgba(126,231,135,.045)">
            ${icon('box')}
            <div>加入世界时使用当前版本 <strong>${esc(selected.id)}</strong>（${esc(
              loaderName(selected.loader)
            )}）。版本不一致会连不上。</div>
            <div class="spacer"></div>
            <button class="btn btn-sm" data-route="versions">切换版本</button>
          </div>`
        : `<div class="update-banner" style="border-color:rgba(227,179,65,.22);background:rgba(227,179,65,.06)">
            ${icon('warning')}<div>还没有安装版本，无法加入世界。</div><div class="spacer"></div><button class="btn btn-sm" data-route="download">去下载</button>
          </div>`
    }

    <div class="mp-grid">
      <div style="display:flex;flex-direction:column;gap:18px;min-width:0">
        <div class="panel mp-panel">
          <div class="lan-head">
            <span class="status-dot ${worlds.length ? 'on' : ''}"></span>
            <div style="flex:1">
              <div style="font-size:13px;font-weight:700">局域网世界</div>
              <div class="hint">${worlds.length ? `发现 ${worlds.length} 个，10 秒内自动刷新` : '在游戏里「对局域网开放」，房间会出现在这里'}</div>
              <div class="hint">${
                lanInfo && lanInfo.listening
                  ? `本机广播：${lanInfo.joined || 0} 块网卡入组 · ${(lanInfo.targets || []).length} 个目标地址`
                  : '本机广播未启动'
              }</div>
            </div>
            <span class="badge">UDP 4445</span>
          </div>
          <div class="lan-list" id="lan-list">
            ${
              worlds.length
                ? worlds
                    .map(
                      (w) => `<div class="lan-item">
                        <div class="lan-icon">${icon('globe')}</div>
                        <div class="lan-info">
                          <div class="lan-name">${esc(w.motd)}</div>
                          <div class="lan-addr">${esc(w.address)}:${w.port}</div>
                        </div>
                        <button class="btn btn-sm btn-primary" data-join="${esc(w.address)}:${w.port}">${icon(
                        'play'
                      )}加入</button>
                      </div>`
                    )
                    .join('')
                : lanRadarHtml()
            }
          </div>
          ${
            state.lanError
              ? `<div class="hint" style="margin-top:10px;color:var(--warn)">监听 UDP 4445 失败：${esc(state.lanError)}。仍可手动填地址加入。</div>`
              : ''
          }
          ${worlds.length ? '' : directHintHtml()}
        </div>

        <div class="panel mp-panel">
          <div class="lan-head">
            <span class="status-dot ${sessions.length ? 'on' : ''}"></span>
            <div style="flex:1">
              <div style="font-size:13px;font-weight:700">附近的联机广播</div>
              <div class="hint">${
                sessions.length
                  ? `发现 ${sessions.length} 个正在开联机的启动器`
                  : '别人开了语音房或本机服务器会自动广播，这里每 5 秒刷新'
              }</div>
            </div>
            <span class="badge">${announcing?.active ? '本机广播中' : 'UDP 4445'}</span>
          </div>
          <div class="lan-list" id="session-list">
            ${
              sessions.length
                ? sessions
                    .map(
                      (s) => `<div class="lan-item">
                        <div class="lan-icon">${icon(s.kind === 'voice' ? 'mic' : 'server')}</div>
                        <div class="lan-info">
                          <div class="lan-name">${esc(s.name || (s.kind === 'voice' ? '语音房间' : '服务器'))}${
                            s.room ? ` <span class="hint">房间 ${esc(s.room)}</span>` : ''
                          }</div>
                          <div class="lan-addr">${esc(s.address)}:${s.port} · ${
                            s.kind === 'voice' ? '语音' : '游戏服务端'
                          }</div>
                        </div>
                        <button class="btn btn-sm" data-session="${esc(s.address)}:${s.port}">复制地址</button>
                      </div>`
                    )
                    .join('')
                : emptyState('signal', '暂时没扫到别人的联机广播', '同一个局域网里的人开语音房或服务器后会出现在这里；跨网段看不到广播属于正常，用下面的「直接连接」填 IP:端口，或先用 ZeroTier / Tailscale 组网。', `<button class="btn btn-sm" data-action="focus-direct">${icon('send')}直接填 IP:端口</button>`)
            }
          </div>
        </div>

        <div class="panel mp-panel">
          <div class="section-head" style="margin-bottom:10px">
            <div class="section-title">${icon('send')}<h2>直接连接</h2></div>
            <span class="hint">支持 IP:端口，或域名</span>
          </div>
          <div class="mp-address">
            <input class="input" id="direct-address" placeholder="例如 192.168.1.10:25565" value="" />
            <button class="btn btn-sm" data-action="probe-tcp" title="只做 TCP 握手，量一下延迟，不进游戏">${icon('clock')}测延迟</button>
            <button class="btn btn-primary" data-action="join-direct">${icon('play')}加入</button>
          </div>
          <div class="hint" style="margin-top:8px" id="probe-result">会自动写入 servers.dat，1.20+ 使用快速加入参数，老版本使用 --server 参数。</div>

          <div class="section-head" style="margin:18px 0 8px"><div class="section-title">${icon('globe')}<h2>虚拟局域网 · EasyTier</h2></div><span class="hint" id="et-state">检测中…</span></div>
          <p class="card-desc" style="margin:0 0 8px">房间名 + 密码就是一张虚拟局域网；两台机器填同一组参数，跨网也能互相看见。需要 <code>easytier-core</code>（放 <code>tools/easytier/</code>）。</p>
          <div class="field-row">
            <input class="input" id="et-room" placeholder="房间名，例如 aurostrand-home" />
            <input class="input" id="et-secret" type="password" placeholder="房间密码（可留空）" />
          </div>
          <div class="mp-address" style="margin-top:8px">
            <button class="btn btn-primary btn-sm" data-action="et-start">${icon('zap')}启动组网</button>
            <button class="btn btn-sm" data-action="et-stop">${icon('stop')}停止</button>
            <button class="btn btn-sm" data-action="et-peers">${icon('signal')}读对端</button>
          </div>
          <div class="hint" id="et-hint"></div>
          <pre class="et-peers" id="et-peers" hidden></pre>

          <div class="section-head" style="margin:18px 0 8px"><div class="section-title">${icon('globe')}<h2>陶瓦联机 · Terracotta</h2></div><span class="hint" id="tc-state">检测中…</span></div>
          <p class="card-desc" style="margin:0 0 8px">房主开房、把邀请码发给同学；同学填邀请码就能进同一个世界（P2P，不经过第三方转发流量）。房主需要先在游戏里「对局域网开放」。陶瓦联机是第三方开源软件，启动器随包带了官方未修改的二进制。</p>
          <div id="tc-waiting" hidden>
            <div class="mp-address">
              <input class="input" id="tc-player" placeholder="显示名（可选，默认账号名）" />
              <button class="btn btn-primary btn-sm" data-action="tc-host">${icon('zap')}创建房间（我当房主）</button>
            </div>
            <div class="mp-address" style="margin-top:8px">
              <input class="input" id="tc-invite" placeholder="粘贴房主给的邀请码，例如 U/XXXX-XXXX-XXXX-XXXX" />
              <button class="btn btn-sm" data-action="tc-join">${icon('send')}加入房间</button>
            </div>
          </div>
          <div id="tc-active" hidden>
            <div class="hint" id="tc-phase" style="margin-bottom:8px"></div>
            <div id="tc-code-row" class="mp-address" hidden>
              <code id="tc-code" class="mono" style="flex:1"></code>
              <button class="btn btn-sm" data-action="tc-copy">${icon('copy')}复制邀请码</button>
            </div>
            <div id="tc-url-row" class="mp-address" hidden>
              <code id="tc-url" class="mono" style="flex:1"></code>
              <button class="btn btn-sm" data-action="tc-copy-url">复制地址</button>
            </div>
            <div id="tc-members" class="hint" style="margin:6px 0"></div>
            <div class="mp-address" style="margin-top:8px">
              <button class="btn btn-sm" data-action="tc-reset">${icon('refresh')}返回待机</button>
              <button class="btn btn-sm" data-action="tc-stop">${icon('stop')}退出陶瓦</button>
            </div>
          </div>
          <div class="hint" id="tc-hint" style="margin-top:6px">陶瓦联机（Terracotta）v0.4.2 © Burning_TNT，GNU AGPL-3.0-or-later · github.com/burningtnt/Terracotta（未修改的官方二进制，经官方本地 HTTP API 集成）</div>

          <div class="section-head" style="margin:18px 0 8px"><div class="section-title">${icon('wifi')}<h2>本机地址</h2></div></div>
          <div class="addr-list">
            ${
              addresses.length
                ? addresses
                    .map(
                      (a) => `<div class="addr-item">
                        <span class="name">${esc(a.name)}</span>
                        <span class="val">${esc(a.address)}</span>
                        <button class="icon-btn" data-copy="${esc(a.address)}" title="复制">${icon('copy')}</button>
                      </div>`
                    )
                    .join('')
                : `<div class="hint">没有检测到可用的 IPv4 地址。</div>`
            }
          </div>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:18px;min-width:0">
        <div class="panel voice-cta">
          <h3>${icon('mic')}语音开黑</h3>
          <p>独立窗口，不挡游戏画面。房主开房间，队友填地址和房间号就能进；走局域网或你自己的虚拟局域网。</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" data-action="voice">${icon('mic')}打开语音窗口</button>
            <button class="btn btn-sm" data-action="voice-status">${icon('signal')}查看房间</button>
          </div>
          <div class="voice-partners">
            <span class="status-dot ${state.voiceStatus?.running ? 'on' : ''}"></span>
            ${
              state.voiceStatus?.running
                ? `房间 ${esc(state.voiceStatus.room)} · 端口 ${state.voiceStatus.port} · ${state.voicePeers.length} 人`
                : '当前没有开房间'
            }
          </div>
        </div>

        <div class="panel mp-panel">
          <div class="section-head" style="margin-bottom:6px">
            <div class="section-title">${icon('globe')}<h2>跨网络组网</h2></div>
            <button class="btn btn-sm" data-action="vpn-refresh">重新检测</button>
          </div>
          <p class="hint" style="line-height:1.65;margin:0 0 10px">
            启动器不内置虚拟局域网，也不改你的网络配置。跨网络（不在同一个 Wi-Fi）时，用下面两种方式之一把双方放进同一个虚拟网段，再填虚拟 IP 直连。
          </p>
          <div class="vpn-grid">
            ${vpnGridHtml()}
          </div>
          <div class="guide-steps" style="margin-top:12px">
            <div class="step"><div class="step-num">1</div><div class="step-text"><strong>先组网。</strong>双方加入同一个 ZeroTier 网络（不行再换 Tailscale），确认能 ping 通。</div></div>
            <div class="step"><div class="step-num">2</div><div class="step-text"><strong>房主开游戏。</strong>进入世界 → Esc → 对局域网开放，记下聊天栏里的端口。</div></div>
            <div class="step"><div class="step-num">3</div><div class="step-text"><strong>队友加入。</strong>把「虚拟网 IP:端口」填到上面的直接连接里，点加入。</div></div>
            <div class="step"><div class="step-num">4</div><div class="step-text"><strong>延迟高就换通道。</strong>ZeroTier 中转延迟高时切 Tailscale，不用换端口，只换 IP。</div></div>
          </div>

          <div class="net-diag">
            <div class="net-diag-head">
              <span class="status-dot ${netRiskClass()}" id="net-dot"></span>
              <strong>网络体检</strong>
              <span class="hint" id="net-summary">${netSummary()}</span>
              <div class="spacer"></div>
              <button class="btn btn-sm" data-action="net-diag">重新检测</button>
            </div>
            <div class="net-advice" id="net-advice">${netAdviceHtml()}</div>
            <div class="net-hosts" id="net-hosts"><span class="hint net-hosts-wait"><span class="spinner"></span>正在测延迟…</span></div>
            <div class="net-fw">
              <span class="status-dot ${discovery?.allowed ? 'on' : ''}"></span>
              <div style="flex:1;min-width:0">
                <div style="font-size:12.5px;font-weight:600">局域网发现 · UDP 4445</div>
                <div class="hint">${
                  discovery?.allowed
                    ? '已放行入站广播，同一个网络里的人能扫到你的联机状态'
                    : '未放行时 Windows 防火墙会静默丢弃别人的广播，表现是「永远扫不到」'
                }</div>
              </div>
              <button class="btn btn-sm ${discovery?.allowed ? '' : 'btn-primary'}" data-action="fw-discovery">
                ${discovery?.allowed ? '撤销放行' : '放行（需管理员）'}
              </button>
            </div>
          </div>
        </div>

        <div class="panel mp-panel">
          <div class="section-head" style="margin-bottom:6px">
            <div class="section-title">${icon('user')}<h2>和其他启动器一起玩</h2></div>
          </div>
          <div class="hint" style="line-height:1.8">
            · 联机协议是游戏本体的事，跟启动器无关：<strong>版本（和 Mod）一致就能进同一个世界</strong>，对方用哪个启动器都行。<br />
            · 我们开的局域网世界，同一个 Wi-Fi 下的其他启动器也能看到 —— 广播（UDP 4445）是游戏自己发的，不是启动器。<br />
            · 反过来，他们开的局域网世界我们也能在这里看到；跨网段或虚拟局域网看不到广播时，用上面的「直接连接」填 <span class="mono">IP:端口</span>。<br />
            · 离线 UUID 与 vanilla 规则完全一致（同名同 UUID），所以玩家数据、OP 名单能对上。<br />
            · <strong>限制：</strong>目前只支持离线账号，进不了开正版验证（<span class="mono">online-mode=true</span>）的服务器；局域网世界本身不验证账号，不受影响。
          </div>
        </div>

        <div class="panel mp-panel">
          <div class="section-head" style="margin-bottom:6px">
            <div class="section-title">${icon('shield')}<h2>排障小贴士</h2></div>
          </div>
          <div class="hint" style="line-height:1.8">
            · 连不上先确认双方游戏版本、Mod 列表一致。<br />
            · Windows 防火墙第一次会弹窗，记得允许「专用网络」。<br />
            · 虚拟局域网工具要允许 UDP/TCP，不只 ICMP。<br />
            · 端口不是 25565 也没关系，填 <span class="mono">IP:端口</span> 即可。<br />
            · 语音走 TCP 直连，不需要 STUN/TURN 服务器。
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

export function mountMultiplayer(root, ctx) {
  root.querySelector('[data-action="refresh"]')?.addEventListener('click', async () => {
    try {
      // rescan：清过期项 + 立刻补发一轮广播，不用等 5 秒 tick（老实现只 start，等于「什么都不做」）
      const status = ctx.api.lan.rescan ? await ctx.api.lan.rescan() : await ctx.api.lan.start();
      ctx.state.lan = status.worlds || [];
      ctx.state.addresses = status.addresses || [];
      ctx.state.sessions = status.sessions || [];
      ctx.state.announcing = status.announcing || { active: false };
      ctx.state.lanInfo = status.info || null;
      ctx.state.lanError = status.error || '';
      ctx.render();
      toast(status.worlds?.length ? `发现 ${status.worlds.length} 个世界` : '扫描已刷新，等待游戏广播…', 'info', 2200);
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  if (offSessions) {
    try {
      offSessions();
    } catch {
      /* ignore */
    }
  }
  offSessions = ctx.api.lan.onSessions?.((list) => {
    ctx.state.sessions = list || [];
    ctx.render();
  });

  if (!ctx.state.sessions || !ctx.state.announcing) {
    ctx.api.lan
      .status()
      .then((s) => {
        ctx.state.sessions = s.sessions || [];
        ctx.state.announcing = s.announcing || { active: false };
        if (!ctx.state.addresses?.length) ctx.state.addresses = s.addresses || [];
        ctx.render();
      })
      .catch(() => {
        /* 忽略 */
      });
  }
  root.querySelector('[data-action="voice"]')?.addEventListener('click', () => ctx.openVoice());
  root.querySelector('[data-action="net-diag"]')?.addEventListener('click', async () => {
    try {
      diag.data = await ctx.api.net.diagnose();
      try {
        vpnState.list = await ctx.api.net.vpnStatus();
      } catch {
        /* 组网状态查不到不影响体检 */
      }
      ctx.render();
      if (diag.data.risk === 'high') toast('网络体检发现高风险项，可能影响联机', 'warn', 5000);
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  if (!diag.data) {
    ctx.api.net
      .diagnose()
      .then((d) => {
        diag.data = d;
        ctx.render();
      })
      .catch(() => {
        /* 体检失败不影响页面 */
      });
  }
  if (!vpnState.list) {
    ctx.api.net
      .vpnStatus()
      .then((list) => {
        vpnState.list = list || [];
        ctx.render();
      })
      .catch(() => {
        vpnState.list = [];
        ctx.render();
      });
  }
  // 每 8 秒重测：用户在别的窗口装完客户端 / 加入网络后，这里会自动变成「已组网」，
  // 不用退出页面或重开启动器
  if (vpnState.timer) clearInterval(vpnState.timer);
  vpnState.timer = setInterval(() => {
    if (!document.body.contains(root)) {
      clearInterval(vpnState.timer);
      vpnState.timer = null;
      return;
    }
    refreshVpnStatus(ctx);
  }, 8000);
  root
    .querySelector('[data-action="vpn-refresh"]')
    ?.addEventListener('click', () => refreshVpnStatus(ctx, { silent: false }));
  root.querySelectorAll('[data-action="vpn"]').forEach((card) => {
    card.addEventListener('click', async () => {
      const client = (vpnState.list || []).find((c) => c.tool === card.dataset.vpn);
      if (client?.addresses?.length) {
        copyAddress(ctx, client.addresses[0]);
        return;
      }
      if (client?.installed) {
        if (client.ui) {
          try {
            const r = await ctx.api.net.vpnOpen(card.dataset.vpn);
            if (r?.ok) {
              toast(`已打开 ${client.label} 客户端，在里面加入网络，回来自动显示 IP`, 'success', 4200);
              return;
            }
          } catch {
            /* 打不开就退回文字提示 */
          }
        }
        toast(
          `${client.label} 已安装，但还没加入网络：去客户端里加入/登录，拿到 ${client.ipHint} 地址后回来这里会直接显示`,
          'info',
          6000
        );
        return;
      }
      // 启动器里带着官方安装包：优先用它装，装不上再让用户去官网
      let bundled = null;
      try {
        bundled = await ctx.api.bundled.info();
      } catch {
        /* 旧内核没有这个接口就当没有 */
      }
      const bt = bundled?.tools?.[card.dataset.vpn];
      if (bt?.exists) {
        const ok = await confirmDialog(
          `安装 ${client?.label || '组网客户端'}？`,
          `启动器里自带官方安装包，会用管理员权限打开安装：\n${bt.file}\n\n装完回来点「重新检测」，就能看到虚拟网 IP。`,
          { confirmText: '安装' }
        );
        if (!ok) return;
        toast('正在打开安装程序…', 'info', 2500);
        try {
          const r = await ctx.api.bundled.install(card.dataset.vpn);
          if (r?.ok) {
            toast(
              r.rebootRequired
                ? '安装完成，需要重启电脑后再点「重新检测」'
                : '安装程序已运行，装完回来点「重新检测」',
              'success',
              5000
            );
          }
          else toast(r?.error || '安装没有启动', 'error');
        } catch (e) {
          toast(e.message, 'error');
        }
        return;
      }
      try {
        await ctx.api.app.openExternal(card.dataset.download);
        toast(`已打开 ${client?.label || '下载'} 官网，装完回来点「重新检测」`, 'info', 4000);
      } catch (e) {
        toast(e.message, 'error');
      }
    });
  });
  // 实测三个下载源的握手延迟，给个直观的信号
  const hostsEl = root.querySelector('#net-hosts');
  if (hostsEl) {
    const renderHosts = (data) => {
      const items = (data?.results || [])
        .map((r) => {
          const color = !r.ok
            ? 'var(--danger)'
            : r.ms < 150
              ? '#22c55e'
              : r.ms < 400
                ? 'var(--warn)'
                : 'var(--danger)';
          const pct = !r.ok ? 100 : Math.max(6, Math.min(100, (r.ms / 600) * 100));
          return `<div class="net-host">
            <div class="net-host-top">
              <span class="status-dot" style="background:${color};box-shadow:0 0 6px ${color}"></span>
              <span class="net-host-name">${esc(r.name)}</span>
              <span class="net-host-ms" style="color:${color}">${r.ok ? `${r.ms} ms` : '不可达'}</span>
            </div>
            <div class="net-host-bar"><i style="width:${pct}%;background:${color}"></i></div>
          </div>`;
        })
        .join('');
      hostsEl.innerHTML = items || '<span class="hint">没有测到结果</span>';
    };
    try {
      const cached = localStorage.getItem('aurostrand.netProbe');
      if (cached) renderHosts(JSON.parse(cached));
    } catch {
      /* ignore */
    }
    ctx.api.net
      .probe()
      .then((data) => {
        try {
          localStorage.setItem('aurostrand.netProbe', JSON.stringify(data));
        } catch {
          /* ignore */
        }
        renderHosts(data);
      })
      .catch(() => {
        /* 保留缓存/占位 */
      });
  }
  if (!ctx.state.lanInfo) {
    ctx.api.lan
      .status()
      .then((s) => {
        ctx.state.lanInfo = s.info || null;
        ctx.render();
      })
      .catch(() => {
        /* 查不到就按未启动显示 */
      });
  }
  if (!ctx.state.discovery) {
    ctx.api.net
      .discoveryStatus()
      .then((d) => {
        ctx.state.discovery = d;
        ctx.render();
      })
      .catch(() => {
        /* 查不到就按未放行显示 */
      });
  }
  root.querySelector('[data-action="fw-discovery"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const allowed = Boolean(ctx.state.discovery?.allowed);
    try {
      const res = allowed ? await ctx.api.net.closeDiscovery() : await ctx.api.net.openDiscovery();
      const type = res.allowed === !allowed ? 'success' : res.cancelled ? 'warn' : 'error';
      toast(res.message || (res.allowed ? '已放行' : '没有放行'), type, 4200);
      ctx.state.discovery = await ctx.api.net.discoveryStatus();
      ctx.render();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
  root.querySelector('[data-action="voice-status"]')?.addEventListener('click', () => ctx.navigate('voice'));
  root.querySelector('[data-action="probe-tcp"]')?.addEventListener('click', async (e) => {
    const input = root.querySelector('#direct-address');
    const out = root.querySelector('#probe-result');
    const btn = e.currentTarget;
    const parsed = parseAddress(input?.value || '');
    if (!parsed) {
      if (out) out.textContent = '先填成 IP:端口 或 域名:端口（默认 25565）';
      return;
    }
    btn.disabled = true;
    if (out) out.textContent = `正在探测 ${parsed.host}:${parsed.port} …（会真做一次 MC 状态握手，不只看端口开没开）`;
    try {
      // 不只用 TCP connect：本机若装了 Clash TUN，不可路由的地址也会「连上」，
      // 所以走 probeServer：先 TUN 自证，再握一次 Minecraft status，拿到 JSON 才算活。
      const res = await (ctx.api.net.probeServer
        ? ctx.api.net.probeServer(parsed.host, parsed.port, 3000)
        : ctx.api.net.probeTcp(parsed.host, parsed.port, 3000));
      const tunWarn = res.tun?.hijacked
        ? `｜⚠ 检测到本地 TUN/透明代理接管出向 TCP（${res.tun.evidence?.[0]?.target || '不可路由地址'} 也报「连上」），端口类结论只能当参考`
        : '';
      if (out) {
        if (res.verdict === 'alive-mc') {
          const p = res.mc?.players;
          out.textContent = `活着 · ${res.host}:${res.port}｜握手 ${res.mc?.ms ?? res.tcp?.ms} ms｜版本 ${
            res.mc?.version || '—'
          }｜在线 ${p?.online ?? 0}/${p?.max ?? 0}｜MOTD：${res.mc?.motd || '（空）'}${tunWarn}`;
        } else if (res.verdict === 'tcp-open-no-mc' || (res.ok && !res.verdict)) {
          out.textContent = `端口「通」但没回 MC 状态包（可能不是 Minecraft、或连接被代理接走）｜TCP ${res.tcp?.ms ?? res.ms} ms${tunWarn}`;
        } else {
          out.textContent = `连不上 · ${res.tcp?.error || res.error || '超时'}（对方没开房、防火墙挡了，或映射没做对）${tunWarn}`;
        }
      }
      out?.classList.toggle('warn-text', res.verdict !== 'alive-mc');
    } catch (err) {
      if (out) out.textContent = `探测失败：${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });

  // ── EasyTier 卡片 ───────────────────────────────
  const etState = root.querySelector('#et-state');
  const etHint = root.querySelector('#et-hint');
  const etPeers = root.querySelector('#et-peers');
  const etRoom = root.querySelector('#et-room');
  const etSecret = root.querySelector('#et-secret');
  const savedEt = ctx.state.config?.easytier || {};
  if (etRoom && savedEt.networkName && !etRoom.value) etRoom.value = savedEt.networkName;
  function paintEt(status) {
    if (!status) return;
    if (etState) {
      etState.textContent = status.running
        ? `运行中 · pid ${status.pid}`
        : status.available
          ? '已就绪 · 未启动'
          : '未安装';
      etState.className = `hint ${status.running ? 'ok-text' : ''}`;
    }
    if (etHint) {
      etHint.textContent = status.running
        ? `房间 ${status.options?.networkName || '—'} · 对端 ${status.options?.peers?.join(', ') || '默认公共节点'}`
        : status.available
          ? '填房间名后点「启动组网」；两台机器用同一组房间名/密码即可互通。'
          : status.installHint || '没找到 easytier-core';
    }
  }
  ctx.api.easytier?.status?.().then(paintEt).catch(() => {
    if (etState) etState.textContent = '检测失败';
  });
  root.querySelector('[data-action="et-start"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const networkName = (etRoom?.value || '').trim();
    if (!networkName) return toast('先填房间名', 'warn');
    btn.disabled = true;
    try {
      const status = await ctx.api.easytier.start({
        networkName,
        networkSecret: (etSecret?.value || '').trim(),
        peers: savedEt.peers || [],
        ipv4: savedEt.ipv4 || '',
      });
      paintEt(status);
      toast(status.running ? `EasyTier 已启动：${networkName}` : '已提交启动', 'success');
    } catch (err) {
      toast(err.message, 'error', 6000);
      ctx.api.easytier?.status?.().then(paintEt).catch(() => {});
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelector('[data-action="et-stop"]')?.addEventListener('click', async () => {
    paintEt(await ctx.api.easytier.stop());
    toast('EasyTier 已停止', 'info');
  });
  root.querySelector('[data-action="et-peers"]')?.addEventListener('click', async () => {
    const res = await ctx.api.easytier.peers();
    if (etPeers) {
      etPeers.hidden = false;
      etPeers.textContent = res.peers.length
        ? res.peers.map((p) => `${p.ip}\t${p.hostname}\t${p.latencyMs} ms`).join('\n')
        : res.raw || `没有对端（${res.error || '可能还没握手'}）`;
    }
  });

  // ── 陶瓦联机（Terracotta）卡片 ───────────────────
  const tcEl = {
    state: root.querySelector('#tc-state'),
    waiting: root.querySelector('#tc-waiting'),
    active: root.querySelector('#tc-active'),
    phase: root.querySelector('#tc-phase'),
    codeRow: root.querySelector('#tc-code-row'),
    code: root.querySelector('#tc-code'),
    urlRow: root.querySelector('#tc-url-row'),
    url: root.querySelector('#tc-url'),
    members: root.querySelector('#tc-members'),
    player: root.querySelector('#tc-player'),
    invite: root.querySelector('#tc-invite'),
  };
  const TC_EXCEPTION = {
    0: '无法连接房主（房间已关闭或网络不稳定）',
    1: '与房主的连接中断',
    2: '加入方 EasyTier 崩溃',
    3: '房主 EasyTier 崩溃',
    4: '房主端 Minecraft 服务器失联（房主退出存档，房间自动关闭）',
    5: '脚手架协议错误（请向开发者反馈）',
  };
  const TC_DIFFICULTY = { UNKNOWN: '未知', EASIEST: '很容易', SIMPLE: '简单', MEDIUM: '中等', TOUGH: '困难' };
  const TC_LOBBY = ['host-scanning', 'host-starting', 'host-ok', 'guest-connecting', 'guest-starting', 'guest-ok', 'exception'];
  if (tcEl.player && !tcEl.player.value) {
    const acc = (ctx.state.config?.accounts || []).find((a) => a.id === ctx.state.config?.selectedAccountId);
    if (acc?.name) tcEl.player.value = acc.name;
  }
  function paintTerracotta(st) {
    if (!st || !tcEl.state) return;
    if (!st.available) {
      tcEl.state.textContent = '未安装';
      tcEl.state.className = 'hint';
      if (tcEl.waiting) tcEl.waiting.hidden = true;
      if (tcEl.active) tcEl.active.hidden = true;
      return;
    }
    const s = st.state || null;
    const kind = s?.state || 'waiting';
    const inLobby = TC_LOBBY.includes(kind);
    tcEl.state.textContent = st.running
      ? st.meta?.version
        ? `运行中 · 陶瓦 v${String(st.meta.version).replace(/^v/, '')}`
        : '运行中'
      : '已就绪 · 未启动';
    tcEl.state.className = 'hint ok-text';
    if (tcEl.waiting) tcEl.waiting.hidden = inLobby;
    if (tcEl.active) tcEl.active.hidden = !inLobby;
    if (!inLobby) return;
    const room = s.room || '';
    const phaseText = {
      'host-scanning': '已开始扫描：请先在本机游戏里对局域网开放，陶瓦会自动找到端口…',
      'host-starting': '正在创建房间…',
      'host-ok': '房间已就绪，把邀请码发给同学：',
      'guest-connecting': '正在连接房主…',
      'guest-starting': `正在与房主建立 P2P 连接（难度：${TC_DIFFICULTY[s.difficulty] || s.difficulty || '未知'}）…`,
      'guest-ok': '加入成功：进游戏「多人游戏」列表就能看到房间；连不上时可用下面的直连地址。',
      exception: `出了点问题：${TC_EXCEPTION[s.type] || `未知异常（type ${s.type}）`}。点「返回待机」重来。`,
    };
    if (tcEl.phase) tcEl.phase.textContent = phaseText[kind] || '';
    const showCode = (kind === 'host-ok' || kind === 'host-starting') && Boolean(room);
    if (tcEl.codeRow) tcEl.codeRow.hidden = !showCode;
    if (tcEl.code && room) tcEl.code.textContent = room;
    const showUrl = kind === 'guest-ok' && Boolean(s.url);
    if (tcEl.urlRow) tcEl.urlRow.hidden = !showUrl;
    if (tcEl.url && showUrl) tcEl.url.textContent = s.url;
    const profiles = Array.isArray(s.profiles) ? s.profiles : [];
    if (tcEl.members) {
      tcEl.members.textContent = profiles.length
        ? `房内 ${profiles.length} 人：` +
          profiles
            .map((p) => `${p.name || '匿名'}${p.kind === 'HOST' ? '（房主）' : p.kind === 'LOCAL' ? '（本机）' : ''}`)
            .join('、')
        : '';
    }
  }
  async function tcRefresh() {
    try {
      paintTerracotta(await ctx.api.terracotta.status());
    } catch {
      if (tcEl.state) tcEl.state.textContent = '检测失败';
    }
  }
  if (ctx.api.terracotta) {
    tcRefresh();
    if (tcState.timer) clearInterval(tcState.timer);
    tcState.timer = setInterval(() => {
      if (!document.body.contains(root)) {
        clearInterval(tcState.timer);
        tcState.timer = null;
        return;
      }
      tcRefresh();
    }, 800);
  } else if (tcEl.state) {
    tcEl.state.textContent = '旧内核不支持';
  }
  root.querySelector('[data-action="tc-host"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await ctx.api.terracotta.host({ player: (tcEl.player?.value || '').trim() });
      await tcRefresh();
      toast('已让陶瓦开始找本机的局域网世界…', 'info', 2500);
    } catch (err) {
      toast(err.message, 'error', 6000);
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelector('[data-action="tc-join"]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const room = (tcEl.invite?.value || '').trim();
    if (!room) return toast('先粘贴房主给的邀请码', 'warn');
    btn.disabled = true;
    try {
      await ctx.api.terracotta.join({ room, player: (tcEl.player?.value || '').trim() });
      await tcRefresh();
    } catch (err) {
      toast(err.message, 'error', 6000);
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelector('[data-action="tc-copy"]')?.addEventListener('click', () => {
    const text = tcEl.code?.textContent || '';
    if (text) copyText(ctx, text, '邀请码已复制');
  });
  root.querySelector('[data-action="tc-copy-url"]')?.addEventListener('click', () => {
    const text = tcEl.url?.textContent || '';
    if (text) copyText(ctx, text, '直连地址已复制');
  });
  root.querySelector('[data-action="tc-reset"]')?.addEventListener('click', async () => {
    try {
      await ctx.api.terracotta.reset();
      await tcRefresh();
    } catch (err) {
      toast(err.message, 'error', 5000);
    }
  });
  root.querySelector('[data-action="tc-stop"]')?.addEventListener('click', async () => {
    try {
      await ctx.api.terracotta.stop();
      await tcRefresh();
      toast('陶瓦联机已退出', 'info', 2000);
    } catch (err) {
      toast(err.message, 'error', 5000);
    }
  });

  root.querySelector('[data-action="join-direct"]')?.addEventListener('click', () => {
    const value = root.querySelector('#direct-address')?.value?.trim();
    join(value);
  });
  root.querySelector('#direct-address')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') join(e.target.value.trim());
  });
  root.querySelectorAll('[data-action="focus-direct"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = root.querySelector('#direct-address');
      if (!input) return;
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      input.focus();
      input.classList.remove('flash');
      void input.offsetWidth;
      input.classList.add('flash');
      setTimeout(() => input.classList.remove('flash'), 1400);
    });
  });
  root.querySelector('#lan-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-join]');
    if (btn) join(btn.dataset.join);
  });
  root.querySelector('#session-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-session]');
    if (btn) copyAddress(ctx, btn.dataset.session);
  });
  root.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => copyText(ctx, btn.dataset.copy));
  });

  function parseAddress(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    const m = text.match(/^\[?([^\]:]+)\]?(?::(\d{1,5}))?$/);
    if (!m) return null;
    const port = Number(m[2] || 25565);
    if (!port || port < 1 || port > 65535) return null;
    return { host: m[1], port };
  }

  function join(address) {
    if (!address) return toast('先填服务器地址', 'warn');
    if (!ctx.getSelected()) {
      toast('先安装一个版本再联机', 'warn');
      return ctx.navigate('download');
    }
    ctx.launchVersion(ctx.state.selectedVersionId, { server: address });
  }
}
