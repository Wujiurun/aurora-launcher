'use strict';

/**
 * 随包的外部程序（2026-11-21 起）。
 *
 * 打包时它们被放在 app.asar.unpacked/tools/ 下（asarUnpack: tools/**）：
 *   tools/aria2/aria2c.exe        —— aria2 1.37.0，GPL-2.0-or-later，未修改官方二进制
 *   tools/zerotier/ZeroTierOne.msi —— ZeroTier 官方安装包，BSL-1.1
 *   tools/tailscale/tailscale-setup.exe —— Tailscale 官方安装包，BSD-3-Clause
 *
 * 这里只负责「找到文件」和「用 UAC 提权把安装包跑起来」；
 * aria2 的探测/调用在 launcher/aria2.js（它已经会看 app.asar.unpacked/tools/aria2）。
 * 协议原文在 LICENSES/<name>@<version>/，见 tools/gen-licenses.js。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const platform = require('../platform');

// Windows：包里带安装程序；Linux x64：两个组网客户端也随包带官方 .deb（与 Windows 对齐，用 pkexec+dpkg 安装）；
// 其它架构/平台不随包放二进制，改成「检测系统里装没装 + 给安装命令」
const LINUX_X64 = platform.isLinux && process.arch === 'x64';
const TOOLS = platform.isWin
  ? {
      aria2: { file: 'aria2/aria2c.exe', label: 'aria2', kind: 'exe' },
      zerotier: { file: 'zerotier/ZeroTierOne.msi', label: 'ZeroTier One', kind: 'msi' },
      tailscale: { file: 'tailscale/tailscale-setup.exe', label: 'Tailscale', kind: 'exe' },
    }
  : platform.isLinux
    ? {
        aria2: { file: `aria2/${platform.ARIA2_BIN}`, label: 'aria2', kind: 'bin' },
        zerotier: LINUX_X64
          ? { file: 'zerotier/zerotier-one_1.16.2_amd64.deb', label: 'ZeroTier One', kind: 'deb' }
          : { file: '', label: 'ZeroTier One', kind: 'package' },
        tailscale: LINUX_X64
          ? { file: 'tailscale/tailscale_1.106.6_amd64.deb', label: 'Tailscale', kind: 'deb' }
          : { file: '', label: 'Tailscale', kind: 'package' },
      }
    : {
        aria2: { file: `aria2/${platform.ARIA2_BIN}`, label: 'aria2', kind: 'bin' },
        zerotier: { file: '', label: 'ZeroTier One', kind: 'package' },
        tailscale: { file: '', label: 'Tailscale', kind: 'package' },
      };

// Linux 上这些工具通常来自发行版仓库，不在 app 目录里
const PACKAGE_HINTS = {
  zerotier: 'sudo apt install zerotier-one   # 或 curl -s https://install.zerotier.com | sudo bash',
  tailscale: 'curl -fsSL https://tailscale.com/install.sh | sh',
  aria2: 'sudo apt install aria2',
};

/** 打包后 tools 根目录；开发模式下回落到仓库 build/tools */
function toolsRoot() {
  const roots = [];
  if (process.resourcesPath) {
    roots.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'tools'));
    roots.push(path.join(process.resourcesPath, 'tools'));
  }
  roots.push(path.join(__dirname, '..', '..', '..', 'build', 'tools'));
  return roots.find((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  }) || '';
}

function fileFor(tool) {
  const spec = TOOLS[tool];
  if (!spec) return '';
  const root = toolsRoot();
  if (!root) return '';
  return path.join(root, spec.file);
}

/** 每种随包程序是否在包里 */
function info() {
  const out = { root: toolsRoot(), platform: platform.platform, tools: {} };
  for (const tool of Object.keys(TOOLS)) {
    const file = fileFor(tool);
    let exists = false;
    let size = 0;
    if (file) {
      try {
        size = fs.statSync(file).size;
        exists = true;
      } catch {
        exists = false;
      }
    }
    // 非 Windows：包里的文件本来就没有，改看系统里有没有装
    let systemPath = '';
    if (!platform.isWin) {
      const bin = tool === 'zerotier' ? 'zerotier-cli' : tool === 'tailscale' ? 'tailscale' : platform.ARIA2_BIN;
      systemPath = platform.findOnPath(bin);
      if (systemPath) {
        exists = true;
      }
    }
    out.tools[tool] = {
      label: TOOLS[tool].label,
      file,
      exists,
      size,
      systemPath,
      installHint: platform.isWin || exists ? '' : PACKAGE_HINTS[tool] || '',
    };
  }
  return out;
}

function psQuote(text) {
  return `'${String(text).replace(/'/g, "''")}'`;
}

/**
 * Windows 命令行参数引用。
 *
 * Start-Process -ArgumentList 接收字符串数组时只会用空格把元素拼起来，
 * 不会给含空格的元素补引号。MSI 装在 C:\Program Files\... 时，裸路径会被
 * msiexec 截断成 /i C:\Program，剩下的段落被当成杂项参数，结果弹出帮助框。
 */
function winQuoteArg(value) {
  const s = String(value);
  if (!s) return '""';
  if (!/[\s"]/.test(s) && !/\\$/.test(s)) return s;
  const escaped = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

/**
 * 生成提权启动安装包的 PowerShell 脚本。
 *
 * 参数必须先引用好，再作为单个字符串传给 -ArgumentList，避免二次拼接。
 * -PassThru + exit $p.ExitCode 把安装器的真实退出码带回 Node；
 * Start-Process 被 UAC 取消时抛 NativeErrorCode 1223，统一映射成 1312。
 */
function buildInstallScript(tool, target) {
  const spec = TOOLS[tool];
  if (!spec) throw new Error(`未知的随包程序：${tool}`);
  let launch;
  // 按扩展名兜底识别 MSI：Linux 上的 TOOLS 表是给用户看安装提示用的（kind=package），
  // 但 buildInstallScript 的 MSI 分支本身是平台无关的纯字符串生成，单测在 Linux 上也要能跑。
  if (spec.kind === 'msi' || /\.msi$/i.test(String(target))) {
    const argLine = `/i ${winQuoteArg(target)}`;
    launch =
      `Start-Process -FilePath 'msiexec.exe' -ArgumentList ${psQuote(argLine)} ` +
      '-Verb RunAs -Wait -PassThru';
  } else {
    launch = `Start-Process -FilePath ${psQuote(target)} -Verb RunAs -Wait -PassThru`;
  }
  return [
    "$ErrorActionPreference = 'Stop';",
    'try {',
    `$p = ${launch};`,
    'exit $p.ExitCode;',
    '} catch {',
    "if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.Message -match 'canceled|cancelled|取消') { exit 1312 };",
    '[Console]::Error.WriteLine($_.Exception.Message); exit 1',
    '}',
  ].join(' ');
}

/**
 * 用 UAC 提权启动随包安装包。
 * 返回 Promise<{ ok, started, error }>：started 表示 UAC 已通过、安装程序已拉起。
 */
function install(tool) {
  return new Promise((resolve) => {
    const spec = TOOLS[tool];
    if (!spec) {
      resolve({ ok: false, started: false, error: `未知的随包程序：${tool}` });
      return;
    }
    const file = fileFor(tool);
    let exists = false;
    try {
      exists = fs.statSync(file).isFile();
    } catch {
      exists = false;
    }
    if (platform.isLinux) {
      if (!exists) {
        resolve({
          ok: false,
          started: false,
          manual: true,
          error: `这个平台请手动安装：${PACKAGE_HINTS[tool] || '见文档'}`,
        });
        return;
      }
      // 随包官方 .deb：pkexec 弹系统授权 → dpkg -i；缺依赖时再补一次 apt-get -f install -y
      installLinuxPackage(file, spec.kind).then(resolve);
      return;
    }
    if (!platform.isWin) {
      // 非 Windows/Linux 不替用户装系统包（要 root、还要选发行版包管理器），把命令给出去
      resolve({
        ok: false,
        started: false,
        manual: true,
        error: `这个平台请手动安装：${PACKAGE_HINTS[tool] || '见文档'}`,
      });
      return;
    }
    if (!exists) {
      resolve({ ok: false, started: false, error: `安装包不在当前版本里：${file || spec.file}` });
      return;
    }
    const target = file;
    // msiexec 负责 msi；普通 exe 直接启动。两者都走 Start-Process -Verb RunAs 触发 UAC。
    const script = buildInstallScript(tool, target);
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      resolve({ ok: false, started: false, error: err.message });
    });
    child.on('close', (code) => {
      // 0 = 安装器正常结束；3010/1641 = 安装完成但需要重启
      // 1312 = 用户取消了 UAC；1602 = 用户在安装界面取消
      if (code === 0) resolve({ ok: true, started: true, path: target });
      else if (code === 3010 || code === 1641) resolve({ ok: true, started: true, path: target, rebootRequired: true });
      else if (code === 1312 || code === 1602) {
        resolve({ ok: false, started: false, cancelled: true, error: '已取消管理员授权或安装' });
      }
      else resolve({ ok: false, started: false, error: `安装器退出码 ${code}${stderr ? `：${stderr.slice(0, 200)}` : ''}` });
    });
  });
}

/** 跑一条需要（或不需要）提权的命令，收集输出与退出码 */
function runElevated(cmd, args, { timeoutMs = 600000 } = {}) {
  return new Promise((resolve) => {
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const pkexec = platform.findOnPath('pkexec');
    let file = cmd;
    let argv = args;
    if (!isRoot) {
      if (!pkexec) {
        resolve({ code: -1, output: '需要管理员权限，但没有找到 pkexec（请在终端用 sudo 手动执行）' });
        return;
      }
      file = pkexec;
      argv = [cmd, ...args];
    }
    let child;
    try {
      child = spawn(file, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, output: e.message });
      return;
    }
    let out = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve({ code: -1, output: `${out}\n安装超时（可能还在等系统授权窗口）`.trim() });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => (out += d.toString('utf8')));
    child.stderr.on('data', (d) => (out += d.toString('utf8')));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, output: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, output: out.trim() });
    });
  });
}

/**
 * Linux：用系统包管理器安装随包 .deb。
 * 返回 { ok, started, error?, rebootRequired? }，形状与 Windows 分支一致（前端只认 r.ok / r.error）。
 */
async function installLinuxPackage(target, kind) {
  if (kind !== 'deb') return { ok: false, started: false, error: '这个工具在 Linux 上没有随包安装包' };
  const first = await runElevated('dpkg', ['-i', target]);
  if (first.code === 0) return { ok: true, started: true, path: target };
  if (first.code === 126 || first.code === 127) {
    return { ok: false, started: false, cancelled: true, error: '已取消管理员授权或无法启动 pkexec' };
  }
  // dpkg 因缺依赖中止：补一次依赖安装（pkexec 已授权，可能还要再授权一次）
  if (/depend|依赖|unmet/i.test(first.output)) {
    const fix = await runElevated('apt-get', ['-f', 'install', '-y'], { timeoutMs: 600000 });
    if (fix.code === 0) return { ok: true, started: true, path: target, dependenciesFixed: true };
    return { ok: false, started: false, error: `补依赖失败：${fix.output.slice(-300)}` };
  }
  return { ok: false, started: false, error: `dpkg 退出码 ${first.code}：${first.output.slice(-300)}` };
}

module.exports = { info, install, fileFor, toolsRoot, buildInstallScript, winQuoteArg, installLinuxPackage, TOOLS };
