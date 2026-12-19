'use strict';

/**
 * 网络体检：判断当前走的是哪块网卡、像不像手机热点、有没有装虚拟局域网工具。
 *
 * 目的不是做精确的 NAT 类型探测（那需要 STUN 服务器，会引入外部依赖），
 * 而是把「大概率会失败」的场景提前说清楚：
 *   - 手机热点 / 双 NAT：对方连不进来，先提示
 *   - 有 ZeroTier / Tailscale 网卡：优先用它给的 IP
 */

const os = require('os');
const fs = require('fs');
const platform = require('../platform');

// 跨网组网的两个客户端：ZeroTier 是主方案（上手简单），Tailscale 是备选（穿透更强）。
// 路径写死常见安装位置，找不到就靠网卡名字判断 —— 便携/绿色安装也能识别出来。
const VPN_PATHS = platform.vpnClientPaths();

const VPN_CLIENTS = [
  {
    tool: 'zerotier',
    label: 'ZeroTier',
    tagline: '推荐 · 上手简单',
    download: 'https://www.zerotier.com/download/',
    ipHint: '10.x',
    cli: VPN_PATHS.zerotier,
    // 用户找不到「快捷方式」是常事：这里记住 GUI 在哪，卡片上可以直接拉起来
    ui: VPN_PATHS.zerotierUi,
  },
  {
    tool: 'tailscale',
    label: 'Tailscale',
    tagline: '备用 · 穿透更强',
    download: platform.isWin ? 'https://tailscale.com/download/windows' : 'https://tailscale.com/download/linux',
    ipHint: '100.x',
    cli: VPN_PATHS.tailscale,
    ui: VPN_PATHS.tailscaleUi,
  },
];

// 常见手机热点的网段（Android 共享、iPhone 个人热点）
const HOTSPOT_PREFIXES = [
  { prefix: '192.168.43.', name: 'Android 热点（192.168.43.x）' },
  { prefix: '192.168.42.', name: 'Android 热点（192.168.42.x）' },
  { prefix: '172.20.10.', name: 'iPhone 个人热点（172.20.10.x）' },
  { prefix: '192.168.137.', name: 'Windows 移动热点（192.168.137.x）' },
  { prefix: '192.168.0.', name: '常见家用路由器（192.168.0.x）' },
];

const VPN_HINTS = [
  { re: /zerotier|zt[0-9a-z]*$/i, tool: 'zerotier', label: 'ZeroTier' },
  { re: /tailscale/i, tool: 'tailscale', label: 'Tailscale' },
];

function isPrivateV4(ip) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

/** 把一个网卡候选归类 */
function classifyInterface(name, address) {
  const vpn = VPN_HINTS.find((v) => v.re.test(name));
  if (vpn) return { kind: 'vpn', tool: vpn.tool, label: vpn.label };
  if (/vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker/i.test(name)) return { kind: 'virtual' };
  if (address.startsWith('169.254.')) return { kind: 'linklocal' };
  if (!isPrivateV4(address)) return { kind: 'public' };
  return { kind: 'lan' };
}

/** 判断某个地址像不像手机热点 */
function hotspotHint(address) {
  const hit = HOTSPOT_PREFIXES.find((h) => address.startsWith(h.prefix));
  if (!hit) return null;
  // 192.168.0.x 太常见，只作为弱提示
  if (hit.prefix === '192.168.0.') return { weak: true, name: hit.name };
  return { weak: false, name: hit.name };
}

function listInterfaces(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const item of list || []) {
      const family = item.family === 'IPv4' || item.family === 4;
      if (!family) continue;
      if (item.internal) continue;
      out.push({
        name,
        address: item.address,
        netmask: item.netmask,
        ...classifyInterface(name, item.address),
        hotspot: hotspotHint(item.address),
      });
    }
  }
  return out;
}

/**
 * 汇总一份可读的诊断结果。
 * @returns {{ok:boolean, interfaces:Array, vpn:Array, hotspot:object|null, advice:string[], risk:'low'|'medium'|'high'}}
 */
function diagnose(interfaces = os.networkInterfaces()) {
  const list = listInterfaces(interfaces);
  const vpn = list.filter((i) => i.kind === 'vpn');
  const lan = list.filter((i) => i.kind === 'lan');
  const advice = [];
  let risk = 'low';

  const hotspot = list.find((i) => i.hotspot && !i.hotspot.weak) || null;
  if (hotspot) {
    risk = 'high';
    advice.push(`当前地址 ${hotspot.address} 看起来是${hotspot.hotspot.name}：这种网络通常是「双重 NAT」，外面连不进来。`);
    advice.push('建议：改用 ZeroTier 或 Tailscale 组网，用它们分配的虚拟 IP 联机；或者让所有人在同一个 Wi-Fi 下。');
  }

  if (vpn.length) {
    advice.push(`检测到 ${vpn.map((v) => v.label).join(' / ')} 网卡，联机时优先用它的 IP（${vpn
      .map((v) => v.address)
      .join('、')}）。`);
  } else {
    advice.push('没有检测到 ZeroTier / Tailscale 网卡。跨网络联机建议先装其中一个（ZeroTier 更简单，Tailscale 更稳）。');
  }

  if (!lan.length && !vpn.length) {
    risk = 'high';
    advice.push('没有可用的局域网地址，先确认网卡是不是被禁用了。');
  }

  return {
    ok: true,
    interfaces: list,
    vpn,
    hotspot,
    advice,
    risk,
  };
}

/**
 * 两个组网客户端的当前状态，供「跨网络组网」卡片显示。
 *
 * installed：客户端装没装（CLI 在盘点里，或网卡已经起来了）
 * adapter：网卡存在 = 客户端已经加入网络并拿到地址
 * addresses：虚拟网 IP，联机时应该填这个
 */
function vpnClients(interfaces = os.networkInterfaces(), existsSync = fs.existsSync) {
  const list = listInterfaces(interfaces);
  return VPN_CLIENTS.map((c) => {
    const firstExisting = (paths) => {
      for (const p of paths || []) {
        try {
          if (existsSync(p)) return p;
        } catch {
          /* 权限问题当作没装 */
        }
      }
      return null;
    };
    const cli = firstExisting(c.cli);
    const ui = firstExisting(c.ui);
    const addresses = list.filter((i) => i.kind === 'vpn' && i.tool === c.tool).map((i) => i.address);
    return {
      tool: c.tool,
      label: c.label,
      tagline: c.tagline,
      download: c.download,
      ipHint: c.ipHint,
      cli,
      ui,
      adapter: addresses.length > 0,
      installed: Boolean(cli) || Boolean(ui) || addresses.length > 0,
      addresses,
    };
  });
}

module.exports = {
  diagnose,
  listInterfaces,
  classifyInterface,
  hotspotHint,
  isPrivateV4,
  vpnClients,
  HOTSPOT_PREFIXES,
  VPN_CLIENTS,
};
