'use strict';

const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');

const LAN_GROUP = '224.0.2.60';
const LAN_PORT = 4445;
// 单条广播的上限（正常包不到 1 KB），以及最多记多少个世界，
// 都是为了防止伪造广播把内存或界面刷爆
const MAX_PACKET = 4 * 1024;
const MAX_WORLDS = 200;
const EMIT_INTERVAL = 400;

// ---- 主动广播（开联机后每 5 秒播一次自己的状态）----
const BEACON_PREFIX = '[AUROSTRAND]';
const BEACON_SUFFIX = '[/AUROSTRAND]';
// 旧版（极光启动器）的广播前缀：接收时新旧都认，避免新旧版本互相扫不到；发送统一用新前缀。
const LEGACY_BEACON_PREFIX = '[AURORA]';
const LEGACY_BEACON_SUFFIX = '[/AURORA]';
const BEACON_INTERVAL = 5000;
const SESSION_TTL = 16000;
const MAX_SESSIONS = 100;
// 双通道：多播是 Minecraft 的发现组，部分路由器/热点会丢多播，
// 所以同一条状态再补发一次全网广播，两者都不依赖目标地址存活。
const LAN_BROADCAST = '255.255.255.255';
// 默认目标：全网广播 + Minecraft 多播。两者都只走“默认路由那块网卡”，
// 所以在装了 Hyper-V / WSL / WSA / VMware 的多网卡机器上会漏掉真正的局域网口，
// 因此每块 IPv4 网卡还会额外补发一条“子网定向广播”（见 directedBroadcast）。
const BEACON_TARGETS = [LAN_GROUP, LAN_BROADCAST];

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function intToIpv4(n) {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

/** 由地址 + 掩码算出子网定向广播地址（如 10.10.0.2/24 → 10.10.0.255）；/31、/32 没有广播地址 */
function directedBroadcast(address, netmask) {
  const ip = ipv4ToInt(address);
  const mask = ipv4ToInt(netmask);
  if (ip === null || mask === null) return null;
  const hostBits = (~mask) >>> 0;
  if (hostBits === 0 || hostBits === 1) return null; // /32、/31：点对点，没有广播
  return intToIpv4((ip | hostBits) >>> 0);
}

/** 本机所有可用的 IPv4 网卡（跳过 loopback 和没拿到地址的） */
function ipv4Interfaces(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const name of Object.keys(ifaces || {})) {
    for (const item of ifaces[name] || []) {
      if (!item) continue;
      const isV4 = item.family === 'IPv4' || item.family === 4;
      if (!isV4 || item.internal) continue;
      if (!item.address || item.address === '0.0.0.0') continue;
      out.push({ name, address: item.address, netmask: item.netmask });
    }
  }
  return out;
}

/** 一条广播要发到的全部目标：多播 + 全网广播 + 每块网卡的定向广播（去重） */
/**
 * 哪些网卡不该参与局域网广播/入组：
 *   - 本机 Clash TUN（接口名 Meta，地址在 198.18.0.0/15 这块 benchmark 网段）：它是本机代理的
 *     假网卡，往它发定向广播没有意义，入组还会 EADDRINUSE 刷警告（这台机器每天日志都在刷）。
 *   - 容器/虚拟网桥（docker/veth/br-/virbr/vmnet/vboxnet）：同理，不属于「同一局域网」。
 * 真 VPN（ZeroTier/Tailscale）不在这里过滤：它们是用户故意用来跨网的，由 addMembership 自己失败即可。
 */
const TUN_NAME_RE = /^(meta|tun\d*|tap\d*|utun\d*|wg\d*|cni\d*|flannel|docker\d*|veth|br-|virbr\d*|vmnet\d*|vboxnet\d*)/i;

function isTunOrVirtual(name, address) {
  if (name && TUN_NAME_RE.test(String(name))) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\./.exec(String(address || ''));
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    // 198.18.0.0/15：RFC 2544 benchmark 网段，Clash/mihomo TUN 与部分代理工具的默认取址
    if (a === 198 && (b === 18 || b === 19)) return true;
  }
  return false;
}

function announceTargets(ifaces) {
  const seen = new Set();
  const out = [];
  for (const t of BEACON_TARGETS) {
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  for (const item of ifaces || []) {
    if (isTunOrVirtual(item.name, item.address)) continue;
    const bc = directedBroadcast(item.address, item.netmask);
    if (!bc || seen.has(bc)) continue;
    seen.add(bc);
    out.push(bc);
  }
  return out;
}

function stripMinecraftColors(text) {
  return String(text || '').replace(/§[0-9a-fk-or]/gi, '');
}

function parseLanMessage(text) {
  const motdMatch = /\[MOTD\]([\s\S]*?)\[\/MOTD\]/i.exec(text);
  const adMatch = /\[AD\]([\s\S]*?)\[\/AD\]/i.exec(text);
  if (!adMatch) return null;
  let port = Number(adMatch[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const motd = stripMinecraftColors(motdMatch ? motdMatch[1].trim() : '').slice(0, 120);
  return { motd: motd || 'Minecraft 局域网世界', port };
}

/** 组装一条广播：带自己的标识，收到自己发的包直接忽略 */
function encodeBeacon(payload = {}) {
  const port = Number(payload.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('广播必须带合法端口');
  const data = {
    v: 1,
    id: String(payload.id || '').slice(0, 32),
    kind: String(payload.kind || 'session').slice(0, 16),
    name: String(payload.name || '').slice(0, 60),
    port,
    room: String(payload.room || '').slice(0, 32),
    version: String(payload.version || '').slice(0, 40),
    ts: Date.now(),
  };
  return BEACON_PREFIX + JSON.stringify(data) + BEACON_SUFFIX;
}

function parseBeacon(text) {
  const raw = String(text || '');
  let prefix = BEACON_PREFIX;
  let suffix = BEACON_SUFFIX;
  if (!raw.startsWith(prefix)) {
    if (!raw.startsWith(LEGACY_BEACON_PREFIX)) return null;
    prefix = LEGACY_BEACON_PREFIX;
    suffix = LEGACY_BEACON_SUFFIX;
  }
  const end = raw.indexOf(suffix, prefix.length);
  if (end < 0) return null;
  let data;
  try {
    data = JSON.parse(raw.slice(prefix.length, end));
  } catch {
    return null;
  }
  if (!data || data.v !== 1) return null;
  const port = Number(data.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    id: String(data.id || '').slice(0, 32),
    kind: String(data.kind || 'session').slice(0, 16),
    name: String(data.name || '').slice(0, 60),
    port,
    room: String(data.room || '').slice(0, 32),
    version: String(data.version || '').slice(0, 40),
    ts: Number(data.ts) || 0,
  };
}

class LanScanner extends EventEmitter {
  constructor({ logger }) {
    super();
    this.logger = logger;
    this.socket = null;
    this.worlds = new Map();
    this.sessions = new Map();
    this.instanceId = Math.random().toString(36).slice(2, 10);
    this._announce = null;
    this._announceTimer = null;
    this._pruneTimer = null;
    this.error = null;
  }

  localAddresses() {
    const { listInterfaces } = require('./netdiag');
    const items = listInterfaces(os.networkInterfaces()).map((i) => ({
      name: i.kind === 'vpn' ? `${i.label}（虚拟网）` : i.name,
      address: i.address,
      netmask: i.netmask,
      kind: i.kind,
      tool: i.tool || '',
    }));
    // 同一个 Wi-Fi 的地址排最前，其次 ZeroTier、Tailscale；
    // 虚拟网卡（VMware / WSL）和 169.254 排最后，免得发错地址给队友
    const score = (item) => {
      if (item.kind === 'lan') return 0;
      if (item.tool === 'zerotier') return 1;
      if (item.tool === 'tailscale') return 2;
      if (item.kind === 'public') return 3;
      if (item.kind === 'vpn') return 4;
      if (item.kind === 'virtual') return 8;
      if (item.kind === 'linklocal') return 9;
      return 5;
    };
    items.sort((a, b) => score(a) - score(b) || a.address.localeCompare(b.address));
    return items;
  }

  /** 在每块 IPv4 网卡上都加入一次多播组；返回成功入组的网卡数 */
  _joinAllInterfaces(socket) {
    let ok = 0;
    let skipped = 0;
    for (const item of ipv4Interfaces()) {
      if (isTunOrVirtual(item.name, item.address)) {
        skipped += 1;
        continue; // TUN/虚拟网桥：静默跳过，别每天刷 EADDRINUSE
      }
      try {
        socket.addMembership(LAN_GROUP, item.address);
        ok += 1;
      } catch (e) {
        // VPN 适配器、/32 地址这类网卡本来就不支持入组，逐块提示一次即可
        this.logger.warn(`网卡 ${item.name}(${item.address}) 加入多播失败：${e.message}`);
      }
    }
    if (skipped > 0) this.logger.info(`局域网发现：跳过 ${skipped} 块 TUN/虚拟网卡（不发广播、不入组）`);
    this._joinedCount = ok;
    return ok;
  }

  start() {
    if (this.socket) return { ok: true, port: LAN_PORT };
    this.error = null;
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = socket;
    socket.on('error', (err) => {
      this.error = err.message;
      this.logger.warn(`局域网监听失败：${err.message}`);
      this.emit('error', err.message);
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      this.socket = null;
    });
    socket.on('message', (msg, rinfo) => {
      try {
        if (!msg || msg.length > MAX_PACKET) return;
        const text = msg.toString('utf8');

        // 先看是不是本启动器的联机广播
        const beacon = parseBeacon(text);
        if (beacon) {
          if (beacon.id && beacon.id === this.instanceId) return; // 自己发的不记
          const key = `${rinfo.address}:${beacon.kind}:${beacon.port}`;
          const existingSession = this.sessions.get(key);
          if (!existingSession && this.sessions.size >= MAX_SESSIONS) return;
          this.sessions.set(key, {
            ...beacon,
            key,
            address: rinfo.address,
            lastSeen: Date.now(),
            firstSeen: existingSession?.firstSeen || Date.now(),
          });
          this._emitThrottled();
          return;
        }

        const parsed = parseLanMessage(text);
        if (!parsed) return;
        const key = `${rinfo.address}:${parsed.port}`;
        const existing = this.worlds.get(key);
        // 伪造广播可以刷出无数个 key，加个上限防止内存被撑爆
        if (!existing && this.worlds.size >= MAX_WORLDS) return;
        this.worlds.set(key, {
          key,
          address: rinfo.address,
          port: parsed.port,
          motd: parsed.motd,
          lastSeen: Date.now(),
          firstSeen: existing?.firstSeen || Date.now(),
        });
        this._emitThrottled();
      } catch (e) {
        this.logger.warn(`处理局域网广播失败：${e.message}`);
      }
    });
    try {
      socket.bind(LAN_PORT, '0.0.0.0', () => {
        try {
          socket.setMulticastTTL(1);
        } catch (e) {
          this.logger.warn(`设置多播 TTL 失败：${e.message}`);
        }
        // 只在「每块 IPv4 网卡」上入组，别再加一次 INADDR_ANY 的默认入组：
        // 同一个 socket 先 addMembership(group)（0.0.0.0）再按网卡 addMembership(group, addr)
        // 在 Linux 上会报 EADDRINUSE（内核认为该组已在同一接口上），结果就是每块网卡都警告、
        // 实际只有默认路由那块网卡真的入组。顺序反过来也一样会冲突，所以二选一。
        const joined = this._joinAllInterfaces(socket);
        if (joined > 0) {
          this.logger.info(`已在 ${joined} 块网卡上加入局域网多播组`);
        } else {
          // 一块都没成功（例如只有 /32 的 VPN 地址）才退回默认接口入组
          try {
            socket.addMembership(LAN_GROUP);
            this.logger.info('已按默认接口加入局域网多播组（逐网卡入组均失败）');
          } catch (e) {
            this.logger.warn(`加入局域网多播组失败：${e.message}`);
          }
        }
        try {
          socket.setBroadcast(true);
        } catch (e) {
          this.logger.warn(`开启 UDP 广播失败：${e.message}`);
        }
        this.logger.info(`局域网发现已启动，监听 UDP ${LAN_PORT}`);
        this.emit('started', { port: LAN_PORT });
      });
    } catch (e) {
      this.error = e.message;
      this.logger.warn(`局域网监听失败：${e.message}`);
    }
    this._pruneTimer = setInterval(() => this._prune(), 5000);
    this._pruneTimer.unref?.();
    return { ok: true, port: LAN_PORT };
  }

  _prune() {
    const now = Date.now();
    let changed = false;
    for (const [key, world] of this.worlds) {
      if (now - world.lastSeen > 12000) {
        this.worlds.delete(key);
        changed = true;
      }
    }
    for (const [key, session] of this.sessions) {
      // 每 5 秒播一次，超过 16 秒没收到就算下线
      if (now - session.lastSeen > SESSION_TTL) {
        this.sessions.delete(key);
        changed = true;
      }
    }
    if (changed) this._emit();
  }

  _emit() {
    this.emit('update', this.list());
  }

  /** 广播可能是每秒一批，别每个包都重绘一次界面 */
  _emitThrottled() {
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      this._emit();
      this.emit('sessions', this.listSessions());
    }, EMIT_INTERVAL);
    this._emitTimer.unref?.();
  }

  /**
   * 手动重扫：用户点「重新扫描」或刚开房间时用。
   * 做三件事——清掉过期项、重算一次要发的目标地址、如果有广播就立刻补发一轮，
   * 而不是等下一个 5 秒 tick。等 tick 是「加入房间要 16~20 秒」里最冤的一段。
   */
  rescan() {
    this.start();
    if (!this.socket) return { ...this.discoveryInfo(), worlds: 0, sent: 0, error: this.error };
    this._prune();
    let sent = 0;
    if (this._announce) {
      this.startAnnounce({ ...this._announce });
      sent = (this.lastTargets || []).length;
    }
    this._emit();
    this.emit('sessions', this.listSessions());
    return { ...this.discoveryInfo(), worlds: this.list().length, sent, at: Date.now() };
  }

  list() {
    return [...this.worlds.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  }

  listSessions() {
    return [...this.sessions.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /** 联机页/体检用的发现链路信息：监听状态、入组网卡数、实际会发到哪些地址 */
  discoveryInfo() {
    const ifaces = ipv4Interfaces();
    return {
      listening: Boolean(this.socket),
      announcing: Boolean(this._announce),
      joined: this._joinedCount || 0,
      targets: announceTargets(ifaces),
      interfaces: ifaces.map((i) => ({ name: i.name, address: i.address, netmask: i.netmask })),
    };
  }

  /** 对外广播自己的联机状态（语音房 / 本机服务器） */
  startAnnounce(payload = {}) {
    this.start(); // 没在监听就先起监听，复用同一个 socket
    const data = { ...payload, id: this.instanceId };
    this._announce = data;
    const tick = () => {
      if (!this.socket || !this._announce) return;
      let buf;
      try {
        buf = Buffer.from(encodeBeacon({ ...this._announce, id: this.instanceId }), 'utf8');
      } catch (e) {
        this.logger.warn(`组装联机广播失败：${e.message}`);
        return;
      }
      // 每块网卡各发一条定向广播：只发 255.255.255.255 时包只会从默认路由那块网卡出去，
      // 装了 Hyper-V / WSL / VMware 的机器上另一段局域网（如 10.10.0.0/24）永远收不到
      const targets = announceTargets(ipv4Interfaces());
      this.lastTargets = targets;
      for (const target of targets) {
        this.socket.send(buf, 0, buf.length, LAN_PORT, target, (err) => {
          // 广播发不出去通常只是某块网卡不支持，同一个目标只提示一次，别每 5 秒刷屏
          if (!err) return;
          this._sendWarned = this._sendWarned || new Set();
          if (this._sendWarned.has(target)) return;
          this._sendWarned.add(target);
          this.logger.warn(`发送联机广播到 ${target} 失败：${err.message}`);
        });
      }
    };
    if (this._announceTimer) clearInterval(this._announceTimer);
    tick();
    this._announceTimer = setInterval(tick, BEACON_INTERVAL);
    this._announceTimer.unref?.();
    this.logger.info(`开始广播联机状态：${data.kind} :${data.port}（${(this.lastTargets || []).length} 个目标地址）`);
    return { ok: true, interval: BEACON_INTERVAL, port: LAN_PORT };
  }

  stopAnnounce() {
    if (this._announceTimer) clearInterval(this._announceTimer);
    this._announceTimer = null;
    this._announce = null;
    return { ok: true };
  }

  announceStatus() {
    return this._announce ? { active: true, ...this._announce } : { active: false };
  }

  stop() {
    this.stopAnnounce();
    if (this._pruneTimer) clearInterval(this._pruneTimer);
    this._pruneTimer = null;
    if (this._emitTimer) clearTimeout(this._emitTimer);
    this._emitTimer = null;
    if (this.socket) {
      try {
        this.socket.dropMembership(LAN_GROUP);
      } catch {
        /* ignore */
      }
      try {
        this.socket.close();
      } catch {
        /* ignore */
      }
      this.socket = null;
    }
    this.worlds.clear();
    this.sessions.clear();
  }
}

module.exports = {
  LanScanner,
  isTunOrVirtual,
  parseLanMessage,
  encodeBeacon,
  parseBeacon,
  directedBroadcast,
  ipv4Interfaces,
  announceTargets,
  LAN_PORT,
  LAN_GROUP,
  BEACON_INTERVAL,
  MAX_PACKET,
  MAX_WORLDS,
  MAX_SESSIONS,
};
