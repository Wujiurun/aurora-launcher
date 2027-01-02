'use strict';

/**
 * 平台差异层。
 *
 * 这个项目的产品是 Windows 桌面启动器，但代码本身没有理由只在 Windows 上跑。
 * 把「哪些地方真的依赖 Windows」集中到这里，其余模块只调用这些函数：
 *
 *   配置目录 / 数据目录 / 可执行文件名 / Java 候选目录 /
 *   结束进程树 / 防火墙提示 / 组网客户端路径 / 自更新行为
 *
 * 目前支持：win32（一等公民）、linux（x64/arm64）、darwin（尽力而为，未验证）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const platform = process.platform;
const isWin = platform === 'win32';
const isLinux = platform === 'linux';
const isMac = platform === 'darwin';

function envDir(name, fallback) {
  const value = process.env[name];
  return value && path.isAbsolute(value) ? value : fallback;
}

/** 每用户配置目录：只放 config.json / bootstrap.json 这类小文件。 */
function configHome() {
  if (isWin) return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Aurostrand');
  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support', 'Aurostrand');
  return envDir('XDG_CONFIG_HOME', path.join(os.homedir(), '.config')) + '/aurostrand';
}

/** 打包版的默认数据根（程序目录不可写时兜底）。 */
function dataHome() {
  if (isWin) return path.join(configHome(), 'data');
  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support', 'Aurostrand', 'data');
  return path.join(envDir('XDG_DATA_HOME', path.join(os.homedir(), '.local', 'share')), 'aurostrand');
}

/** 改名（极光启动器 → Aurostrand）前的配置目录，只用于首次启动时迁移老用户数据。 */
function legacyConfigHome() {
  if (isWin) return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'AuroraLauncher');
  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support', 'AuroraLauncher');
  return envDir('XDG_CONFIG_HOME', path.join(os.homedir(), '.config')) + '/aurora-launcher';
}

/** 改名前的默认数据根。 */
function legacyDataHome() {
  if (isWin) return path.join(legacyConfigHome(), 'data');
  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support', 'AuroraLauncher', 'data');
  return path.join(envDir('XDG_DATA_HOME', path.join(os.homedir(), '.local', 'share')), 'aurora-launcher');
}

/** 可执行文件名：java / aria2c 在 Linux 上不带 .exe。 */
const JAVA_BIN = isWin ? 'java.exe' : 'java';
const JAVAW_BIN = isWin ? 'javaw.exe' : 'java';
const ARIA2_BIN = isWin ? 'aria2c.exe' : 'aria2c';

/** 常见 Java 安装位置（除了 JAVA_HOME 和 PATH 之外再扫这些）。 */
function javaRoots() {
  if (isWin) {
    const roots = [
      'C:\\Program Files\\Java',
      'C:\\Program Files\\Eclipse Adoptium',
      'C:\\Program Files\\Microsoft',
      'C:\\Program Files\\Amazon Corretto',
      'C:\\Program Files\\Zulu',
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Eclipse Adoptium'),
    ];
    for (const letter of 'CDEFGHIJ') {
      const p = `${letter}:\\jdk\\JDK`;
      if (fs.existsSync(p)) roots.push(p);
    }
    return roots;
  }
  const roots = [
    '/usr/lib/jvm',
    '/usr/java',
    '/opt/java',
    '/opt/jdk',
    '/opt/openjdk',
    path.join(os.homedir(), '.sdkman', 'candidates', 'java'),
    path.join(os.homedir(), '.jdks'),
    '/usr/lib64/jvm',
    '/snap/openjdk/current',
  ];
  // Nix / Flatpak 之类的非常规布局，有就带上
  for (const p of ['/nix/var/nix/profiles/default', '/var/lib/flatpak/runtime']) {
    if (fs.existsSync(p)) roots.push(p);
  }
  return roots;
}

/** PATH 里第一个能跑的命令（跨平台，不依赖 which/where 是否存在）。 */
function findOnPath(bin) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = isWin ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, bin + ext);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
        /* ignore */
      }
    }
  }
  return '';
}

/**
 * Linux 防火墙管理器：有 ufw 用 ufw，有 firewalld 用 firewall-cmd，都没有返回空串。
 * （Windows 用 netsh，功能对齐见 launcher/firewall.js。）
 */
function linuxFirewallBackend() {
  if (!isLinux) return '';
  if (findOnPath('ufw')) return 'ufw';
  if (findOnPath('firewall-cmd')) return 'firewalld';
  return '';
}

/**
 * 结束整棵进程树。
 * Windows 用 taskkill /T，Linux/macOS 用负 pid 杀进程组（launch() 用 detached + setsid 拉起的）。
 */
/** 读 /proc/<pid>/stat 判断它是不是自己的进程组组长（只有组长才能 kill(-pid)）。 */
function isGroupLeader(pid) {
  if (!isLinux) return false;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    // rest = [state, ppid, pgrp, ...]
    return Number(rest[2]) === Number(pid);
  } catch {
    return false;
  }
}

function killTree(pid, { logger } = {}) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 1) return false;
  try {
    if (isWin) {
      spawn('taskkill', ['/PID', String(id), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return true;
    }
    const group = isGroupLeader(id) ? -id : id;
    try {
      process.kill(group, 'SIGTERM');
    } catch (e) {
      logger?.warn?.(`SIGTERM ${id} 失败：${e.message}`);
      return false;
    }
    // 3 秒后还没退就 SIGKILL
    setTimeout(() => {
      try {
        process.kill(group, 'SIGKILL');
      } catch {
        /* 已经退了 */
      }
    }, 3000).unref?.();
    return true;
  } catch (e) {
    logger?.warn?.(`结束进程 ${pid} 失败：${e.message}`);
    return false;
  }
}

/**
 * 防火墙：Windows 走 netsh + UAC；Linux 上不去动 nftables/ufw
 * （普通用户改防火墙要么要 root、要么写错规则比不放行更糟）。
 * 这里只给「该跑什么命令」的提示，由用户自己决定。
 */
function firewallSupport() {
  if (isWin) {
    return { supported: true, privileged: true, hint: '' };
  }
  if (isLinux) {
    const backend = linuxFirewallBackend();
    if (backend) {
      // 和 Windows 的 netsh+UAC 对齐：Linux 用 pkexec（polkit 图形授权）调 ufw / firewall-cmd。
      return {
        supported: true,
        privileged: true,
        backend,
        hint: `Linux 上通过 pkexec 授权调用 ${backend === 'ufw' ? 'ufw' : 'firewall-cmd'} 放行端口（会弹系统授权窗口）。`,
      };
    }
  }
  const hints = [];
  hints.push('这个系统没有检测到 ufw / firewalld，启动器不改防火墙；多数发行版默认同网段是通的。');
  hints.push('如果同一网段扫不到房间，按你用的防火墙放行 UDP 4445：');
  hints.push('  ufw:       sudo ufw allow 4445/udp');
  hints.push('  firewalld: sudo firewall-cmd --add-port=4445/udp --permanent && sudo firewall-cmd --reload');
  hints.push('  nftables:  nft add rule inet filter input udp dport 4445 accept');
  hints.push('只有跨网段/开了严格防火墙时才需要，默认多数发行版同网段是通的。');
  return { supported: false, privileged: false, hint: hints.join('\n') };
}

/** 组网客户端：各平台常见的安装位置。 */
function vpnClientPaths() {
  if (isWin) {
    return {
      zerotier: [
        'C:\\Program Files (x86)\\ZeroTier\\One\\zerotier-cli.bat',
        'C:\\Program Files\\ZeroTier\\One\\zerotier-cli.bat',
      ],
      zerotierUi: [
        'C:\\Program Files (x86)\\ZeroTier\\One\\zerotier_desktop_ui.exe',
        'C:\\Program Files\\ZeroTier\\One\\zerotier_desktop_ui.exe',
      ],
      tailscale: ['C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe'],
      tailscaleUi: [
        'C:\\Program Files\\Tailscale\\tailscale-ipn.exe',
        'C:\\Program Files (x86)\\Tailscale\\tailscale-ipn.exe',
      ],
    };
  }
  return {
    zerotier: ['/usr/sbin/zerotier-cli', '/usr/bin/zerotier-cli', '/usr/local/bin/zerotier-cli'],
    zerotierUi: ['/usr/bin/zerotier-one'],
    tailscale: ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'],
    tailscaleUi: ['/usr/bin/tailscale'],
  };
}

/** 自动更新：Windows 的 NSIS 安装包能「下载-静默装-重启」；Linux 的 AppImage 能原地替换后重启。 */
function updaterSupport() {
  if (isWin) return { autoApply: true, hint: '' };
  if (isLinux && process.env.APPIMAGE) {
    // AppImage 运行时（type2）会设置 APPIMAGE=当前 .AppImage 的绝对路径
    return {
      autoApply: true,
      hint: 'Linux AppImage：下载校验后原地替换当前 AppImage 并重启（替换失败会改为手动安装）。',
      appImage: process.env.APPIMAGE,
    };
  }
  return {
    autoApply: false,
    hint: isLinux
      ? '当前不是 AppImage 运行方式（deb 或解包目录）：请下载新的 AppImage / deb 手动替换，或用包管理器升级。启动器仍会检查并提示新版本。'
      : '当前平台不做静默自更新，请手动下载新版本。',
  };
}

/** 给界面看的一句话平台信息。 */
function describe() {
  const name = isWin ? 'Windows' : isMac ? 'macOS' : isLinux ? 'Linux' : platform;
  return {
    platform,
    name,
    isWin,
    isLinux,
    isMac,
    arch: process.arch,
    release: os.release(),
    electronOnlyOn: isWin ? 'Windows' : name,
    firewall: firewallSupport(),
    updater: updaterSupport(),
  };
}

module.exports = {
  platform,
  isGroupLeader,
  isWin,
  isLinux,
  isMac,
  configHome,
  dataHome,
  legacyConfigHome,
  legacyDataHome,
  JAVA_BIN,
  JAVAW_BIN,
  ARIA2_BIN,
  javaRoots,
  findOnPath,
  linuxFirewallBackend,
  killTree,
  firewallSupport,
  vpnClientPaths,
  updaterSupport,
  describe,
};
