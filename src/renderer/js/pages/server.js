import { api, esc, icon, toast, emptyState } from '../core.js';
/**
* 开服页：在本机起一个官方 Minecraft 服务端，别人用 IP:端口 连进来。
* 逻辑都在主进程 ServerManager 里，这里只负责界面和日志。
*/
const view = {
servers: [],
addresses: [],
activeId: '',
logs: new Map(), // id -> [{at, line}]
progress: null,
busy: false,
firewall: null, // { port, allowed, elevated, checking }
};
function activeServer() {
return view.servers.find((s) => s.id === view.activeId) || null;
}
function logsOf(id) {
return view.logs.get(id) || [];
}
function statusDot(server) {
if (server.running && server.ready) return '<span class="status-dot on"></span>';
if (server.running) return '<span class="status-dot warn"></span>';
return '<span class="status-dot"></span>';
}
function serverCard(server) {
const isActive = server.id === view.activeId;
return `<div class="srv-card ${isActive ? 'active' : ''}" data-srv="${esc(server.id)}">
<div class="srv-main">
<div class="srv-title">
${statusDot(server)}
<strong>${esc(server.name)}</strong>
<span class="badge">${esc(server.versionId)}</span>
${server.running ? `<span class="badge on">运行中 · ${server.players} 人</span>` : '<span class="badge">已停止</span>'}
</div>
<div class="srv-meta">
端口 <span class="mono">${server.port}</span>
· 内存 ${esc(String(server.memoryMB || 2048))} MB
· 离线验证
<span class="mono">${esc(server.id)}</span>
</div>
</div>
<div class="srv-actions">
${
server.running
? `<button class="btn btn-sm" data-act="stop" data-id="${esc(server.id)}">${icon('stop')}停止</button>`
: `<button class="btn btn-sm btn-primary" data-act="start" data-id="${esc(server.id)}">${icon('play')}启动</button>`
}
<button class="btn btn-sm" data-act="open" data-id="${esc(server.id)}">${icon('folder')}目录</button>
<button class="btn btn-sm" data-act="del" data-id="${esc(server.id)}">${icon('trash')}删除</button>
</div>
</div>`;
}
export function renderServer(ctx) {
const versions = (ctx.state.versions || []).filter((v) => v.loader === 'vanilla');
const active = activeServer();
const addresses = view.addresses;
const logLines = active ? logsOf(active.id) : [];
const fw = active && view.firewall && view.firewall.port === active.port ? view.firewall : null;
return `<div class="page">
<div class="page-head">
<div><h1>开服</h1><p>在本机起一个官方服务端，开个端口，别人用「IP:端口」连进来</p></div>
<div class="page-head-actions">
<button class="btn" data-action="refresh">${icon('refresh')}刷新</button>
</div>
</div>
<div class="update-banner" style="border-color:rgba(126,231,135,.15);background:rgba(126,231,135,.045)">
${icon('info')}
<div>
服务器是<strong>离线验证</strong>（online-mode=false），谁都能用名字进，不用正版账号。
本机和朋友要能互通：同一局域网，或者一起挂虚拟局域网（ZeroTier / Tailscale），然后把本机地址发给他们。
</div>
</div>
<div class="mp-grid">
<div style="display:flex;flex-direction:column;gap:18px;min-width:0">
<div class="panel mp-panel">
<div class="section-head" style="margin-bottom:12px">
<div class="section-title">${icon('plus')}<h2>新建服务器</h2></div>
<span class="hint">从已安装的原版版本里选一个</span>
</div>
${
versions.length
? `<div class="srv-form">
<label>名字<input class="input" id="srv-name" placeholder="我的服务器" value="我的世界服务器" maxlength="40" /></label>
<label>版本
<select class="input" id="srv-version">
${versions.map((v) => `<option value="${esc(v.id)}">${esc(v.id)}</option>`).join('')}
</select>
</label>
<label>端口<input class="input" id="srv-port" value="25565" inputmode="numeric" /></label>
<label>人数<input class="input" id="srv-max" value="10" inputmode="numeric" /></label>
<label>模式
<select class="input" id="srv-gamemode">
<option value="survival">生存</option>
<option value="creative">创造</option>
<option value="adventure">冒险</option>
</select>
</label>
<label>难度
<select class="input" id="srv-difficulty">
<option value="normal">普通</option>
<option value="easy">简单</option>
<option value="hard">困难</option>
<option value="peaceful">和平</option>
</select>
</label>
<label>内存 MB<input class="input" id="srv-memory" value="2048" inputmode="numeric" /></label>
<label>MOTD<input class="input" id="srv-motd" placeholder="Aurostrand · 我的世界服务器" maxlength="100" /></label>
<label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--line,#333);border-radius:8px">
<input type="checkbox" id="srv-allow-commands" checked />
<span>允许指令 <span class="hint">自动把房主设为管理员（OP）</span></span>
</label>
<label style="grid-column:1 / -1;display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--line,#333);border-radius:8px">
<input type="checkbox" id="srv-auto-launch" checked />
<span>开服后自动启动游戏 <span class="hint">用当前离线账号连接 127.0.0.1</span></span>
</label>
</div>
<div style="display:flex;gap:10px;align-items:center;margin-top:12px;flex-wrap:wrap">
<button class="btn btn-primary" data-action="create" ${view.busy ? 'disabled' : ''}>${icon('download')}下载服务端并创建</button>
<button class="btn" data-action="check-port">检查端口</button>
<span class="hint" id="srv-progress">${view.progress ? esc(view.progress.label || '') : '首次创建要下载约 50 MB 官方服务端'}</span>
</div>`
: emptyState(
'box',
'还没有原版版本',
'服务端跟原版版本一一对应。先去「下载中心」装一个原版（比如最新的正式版），再回来开服。',
''
)
}
</div>
<div class="panel mp-panel">
<div class="section-head" style="margin-bottom:10px">
<div class="section-title">${icon('server')}<h2>我的服务器</h2></div>
<span class="hint">${view.servers.length} 个</span>
</div>
<div class="srv-list" id="srv-list">
${
view.servers.length
? view.servers.map(serverCard).join('')
: emptyState('server', '还没有服务器', '上面填个名字和端口，点「下载服务端并创建」就行。', '')
}
</div>
</div>
</div>
<div style="display:flex;flex-direction:column;gap:18px;min-width:0">
<div class="panel mp-panel">
<div class="section-head" style="margin-bottom:8px">
<div class="section-title">${icon('wifi')}<h2>让别人连进来</h2></div>
</div>
${
active
? `<div class="hint" style="margin-bottom:8px">把下面任意一个地址发朋友，客户端里「直接连接」填 <span class="mono">${esc(
addresses[0]?.address || '你的IP'
)}:${active.port}</span>。</div>`
: '<div class="hint">先创建并启动一个服务器。</div>'
}
<div class="addr-list">
${
addresses.length
? addresses
.map(
(a) => `<div class="addr-item">
<span class="name">${esc(a.name)}</span>
<span class="val">${esc(a.address)}${active ? ':' + active.port : ''}</span>
<button class="icon-btn" data-copy="${esc(a.address)}${active ? ':' + active.port : ''}" title="复制">${icon(
'copy'
)}</button>
</div>`
)
.join('')
: '<div class="hint">没有检测到 IPv4 地址。</div>'
}
</div>
${
active
? `<div class="fw-box ${fw?.allowed ? 'ok' : ''}">
<div class="fw-head">
<span class="status-dot ${fw?.allowed ? 'on' : fw?.checking ? 'warn' : ''}"></span>
<strong>防火墙</strong>
<span class="hint">${
!fw
? '正在检查…'
: fw.checking
? '正在检查…'
: fw.allowed
? `入站 TCP ${active.port} 已放行，外面连得进来`
: fw.supported === false
? `没检测到 ufw / firewalld（多数发行版默认同网段放行）`
: `入站 TCP ${active.port} 没放行，同学连过来会一直「正在连接」`
}</span>
</div>
<div class="fw-actions">
${
fw?.allowed
? `<button class="btn btn-sm" data-action="fw-close" data-port="${active.port}">撤销放行</button>`
: fw?.supported === false
? `<span class="hint">装好 ufw 或 firewalld 后这里会自动出现「放行端口」</span>`
: `<button class="btn btn-sm btn-primary" data-action="fw-open" data-port="${active.port}" ${
fw?.checking ? 'disabled' : ''
}>${icon('shield')}放行端口</button>
<span class="hint">会弹一次系统授权（Windows 是 UAC，Linux 是 polkit），同意后生效</span>`
}
</div>
</div>`
: ''
}
<div class="hint" style="margin-top:10px;line-height:1.7">
· 放行只对当前端口生效；换端口要重新放行一次。<br />
· 虚拟局域网要多播/UDP 能通，光 ping 通不够。<br />
· 端口被占用时换个端口，比如 25566。
</div>
</div>
<div class="panel mp-panel">
<div class="section-head" style="margin-bottom:8px">
<div class="section-title">${icon('send')}<h2>控制台</h2></div>
<span class="hint">${active ? esc(active.name) : '未选择'}</span>
</div>
<div class="srv-console" id="srv-log">${logLines
.map((l) => `<div class="srv-line">${esc(l.line)}</div>`)
.join('')}</div>
<div class="mp-address" style="margin-top:8px">
<input class="input" id="srv-cmd" placeholder="输入命令，比如 list / op 名字 / whitelist add 名字" ${active && active.running ? '' : 'disabled'} />
<button class="btn" data-action="send" ${active && active.running ? '' : 'disabled'}>发送</button>
</div>
</div>
</div>
</div>
</div>`;
}
export function mountServer(root, ctx) {
const requestRender = () => {
const active = document.activeElement;
if (active && root.contains(active) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) return;
ctx.render();
};
const refresh = async () => {
try {
view.servers = await api.server.list();
const lan = await api.lan.status();
view.addresses = lan.addresses || [];
if (!view.activeId && view.servers[0]) view.activeId = view.servers[0].id;
} catch (e) {
toast(e.message, 'error');
}
};
const unsubs = [];
const snapshot = () =>
JSON.stringify({ servers: view.servers, activeId: view.activeId, addresses: view.addresses });
const checkFirewall = async (port) => {
if (!port) {
view.firewall = null;
requestRender();
return;
}
view.firewall = { port, allowed: false, checking: true };
requestRender();
try {
const res = await api.server.firewallStatus(port);
view.firewall = {
        port,
        allowed: !!res.allowed,
        elevated: !!res.elevated,
        supported: res.supported !== false,
        checking: false,
      };
} catch (e) {
view.firewall = { port, allowed: false, checking: false, error: e.message };
}
requestRender();
};
const appendLine = (id, line) => {
const list = view.logs.get(id) || [];
list.push({ at: Date.now(), line });
while (list.length > 400) list.shift();
view.logs.set(id, list);
if (id !== view.activeId) return;
const box = root.querySelector('#srv-log');
if (!box) return;
const el = document.createElement('div');
el.className = 'srv-line';
el.textContent = line;
box.appendChild(el);
while (box.childElementCount > 400) box.removeChild(box.firstElementChild);
box.scrollTop = box.scrollHeight;
};
unsubs.push(
api.server.onLog(({ id, line }) => {
appendLine(id, line);
})
);
unsubs.push(
api.server.onState(async (state) => {
const before = snapshot();
if (state && state.id) {
const target = view.servers.find((s) => s.id === state.id);
if (target) Object.assign(target, state);
}
await refresh();
if (snapshot() !== before) requestRender();
})
);
unsubs.push(
api.server.onProgress((p) => {
view.progress = p;
const el = root.querySelector('#srv-progress');
if (el) el.textContent = `${p.label || ''}${p.percent != null ? `（${p.percent}%）` : ''}`;
})
);
const withBusy = async (fn) => {
if (view.busy) return;
view.busy = true;
try {
await fn();
} finally {
view.busy = false;
}
};
const waitReady = async (id) => {
for (let i = 0; i < 60; i += 1) {
const st = await api.server.status(id).catch(() => null);
if (!st) return false;
if (st.ready) return true;
if (!st.running) return false;
await new Promise((r) => setTimeout(r, 1000));
}
return false;
};
const afterStart = async (srv) => {
const ready = await waitReady(srv.id);
if (!ready) {
toast('服务端没有在 60 秒内就绪，自动开游戏/OP 已跳过', 'warn', 6000);
return;
}
const cfg = ctx.state.config || {};
const account = (cfg.accounts || []).find((a) => a.id === cfg.selectedAccountId) || (cfg.accounts || [])[0];
if (srv.allowCommands !== false) {
if (account?.name) {
try {
await api.server.send(srv.id, 'op ' + account.name);
toast('已把 ' + account.name + ' 设为管理员（OP）', 'success', 4000);
} catch (e) {
toast('自动 OP 失败：' + e.message, 'warn', 5000);
}
} else {
toast('没有离线账号，无法自动 OP；进服后在控制台执行 op 玩家名', 'warn', 6000);
}
}
if (srv.autoLaunch !== false) {
toast('正在启动游戏并连接 127.0.0.1:' + srv.port, 'info', 4000);
ctx.launchVersion(srv.versionId, { server: '127.0.0.1:' + srv.port }).catch((e) => toast(e.message, 'error', 5000));
}
};
const readForm = () => ({
name: root.querySelector('#srv-name')?.value?.trim() || '',
versionId: root.querySelector('#srv-version')?.value || '',
port: Number(root.querySelector('#srv-port')?.value) || 25565,
maxPlayers: Number(root.querySelector('#srv-max')?.value) || 10,
gamemode: root.querySelector('#srv-gamemode')?.value || 'survival',
difficulty: root.querySelector('#srv-difficulty')?.value || 'normal',
memoryMB: Number(root.querySelector('#srv-memory')?.value) || 2048,
motd: root.querySelector('#srv-motd')?.value?.trim() || '',
allowCommands: root.querySelector('#srv-allow-commands')?.checked !== false,
autoLaunch: root.querySelector('#srv-auto-launch')?.checked !== false,
});
root.querySelector('[data-action="refresh"]')?.addEventListener('click', async () => {
await refresh();
requestRender();
toast('已刷新', 'info', 1500);
});
root.querySelector('[data-action="check-port"]')?.addEventListener('click', async () => {
const port = Number(root.querySelector('#srv-port')?.value) || 25565;
try {
const res = await api.server.checkPort(port);
toast(res.free ? `端口 ${res.port} 可以用` : `端口 ${res.port} 不可用：${res.error}`, res.free ? 'success' : 'warn', 2600);
} catch (e) {
toast(e.message, 'error');
}
});
root.querySelector('[data-action="create"]')?.addEventListener('click', () =>
withBusy(async () => {
const options = readForm();
if (!options.name) return toast('先给服务器起个名字', 'warn');
try {
view.progress = { label: '正在下载服务端…', percent: 0 };
const created = await api.server.create(options);
view.activeId = created.id;
view.logs.set(created.id, []);
await refresh();
requestRender();
toast(`服务器「${created.name}」已创建（端口 ${created.port}）`, 'success');
} catch (e) {
view.progress = null;
toast(e.message, 'error', 5000);
requestRender();
}
})
);
root.querySelector('#srv-list')?.addEventListener('click', async (e) => {
const btn = e.target.closest('[data-act]');
const card = e.target.closest('[data-srv]');
if (card && !btn) {
view.activeId = card.dataset.srv;
requestRender();
return;
}
if (!btn) return;
const id = btn.dataset.id;
const act = btn.dataset.act;
try {
if (act === 'start') {
view.activeId = id;
const target = view.servers.find((s) => s.id === id);
await api.server.start(id);
toast('正在启动服务端…', 'info', 2000);
if (target?.port) {
try {
const fw = await api.server.firewallStatus(target.port);
if (!fw.allowed) {
toast(`端口 ${target.port} 还没放行，同学会连不上——点右边「放行端口」`, 'warn', 7000);
}
} catch {
/* 查不到就算了，不挡启动 */
}
}
if (target) afterStart(target).catch(() => {});
} else if (act === 'stop') {
toast('正在停止（最多等 25 秒）…', 'info', 2500);
await api.server.stop(id);
} else if (act === 'open') {
await api.server.openFolder(id);
return;
} else if (act === 'del') {
const ok = await ctx.confirmDialog('删除服务器', `会删掉「${id}」的整个世界和配置，删了就找不回来了。确定？`, {
confirmText: '删除',
danger: true,
});
if (!ok) return;
await api.server.remove(id);
if (view.activeId === id) view.activeId = '';
toast('已删除', 'success');
}
await refresh();
requestRender();
} catch (e) {
toast(e.message, 'error', 5000);
await refresh();
requestRender();
}
});
const sendCmd = async () => {
const input = root.querySelector('#srv-cmd');
if (!input || !view.activeId) return;
const command = input.value.trim();
if (!command) return;
input.value = '';
try {
await api.server.send(view.activeId, command);
} catch (e) {
toast(e.message, 'error');
}
};
root.querySelector('[data-action="send"]')?.addEventListener('click', sendCmd);
root.querySelector('#srv-cmd')?.addEventListener('keydown', (e) => {
if (e.key === 'Enter') sendCmd();
});
root.querySelectorAll('[data-action="fw-open"]').forEach((btn) =>
btn.addEventListener('click', async () => {
const port = Number(btn.dataset.port);
btn.disabled = true;
view.firewall = { port, allowed: false, checking: true };
requestRender();
try {
const res = await api.server.firewallOpen(port);
toast(res.message || (res.allowed ? '已放行' : '没放行'), res.allowed ? 'success' : 'warn', 4200);
} catch (e) {
toast(e.message, 'error', 4200);
}
await checkFirewall(port);
})
);
root.querySelectorAll('[data-action="fw-close"]').forEach((btn) =>
btn.addEventListener('click', async () => {
const port = Number(btn.dataset.port);
try {
const res = await api.server.firewallClose(port);
toast(res.message || '已撤销', 'info', 3200);
} catch (e) {
toast(e.message, 'error', 4200);
}
await checkFirewall(port);
})
);
root.querySelectorAll('[data-copy]').forEach((btn) => {
btn.addEventListener('click', () => {
navigator.clipboard.writeText(btn.dataset.copy).then(() => toast('已复制', 'success', 1500));
});
});
(async () => {
const before = snapshot();
await refresh();
if (!view.activeId && view.servers[0]) view.activeId = view.servers[0].id;
if (view.activeId) {
try {
const status = await api.server.status(view.activeId);
view.logs.set(view.activeId, (status.lines || []).slice(-400));
} catch {
/* ignore */
}
}
if (snapshot() !== before) requestRender();
else root.querySelector('#srv-log')?.scrollTo(0, 1e9);
const act = activeServer();
if (act && (!view.firewall || view.firewall.port !== act.port)) checkFirewall(act.port);
})();
return () => {
for (const off of unsubs) {
try {
off();
} catch {
/* ignore */
}
}
};
}                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              