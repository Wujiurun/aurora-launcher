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

// Windows：包里带安装程序；Linux/macOS：不随包放二进制，改成「检测系统里装没装 + 给安装命令」
const TOOLS = platform.isWin
  ? {
      aria2: { file: 'aria2/aria2c.exe', label: 'aria2', kind: 'exe' },
      zerotier: { file: 'zerotier/ZeroTierOne.msi', label: 'ZeroTier One', kind: 'msi' },
      tailscale: { file: 'tailscale/tailscale-setup.exe', label: 'Tailscale', kind: 'exe' },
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
      installHint: platform.isWin ? '' : PACKAGE_HINTS[tool] || '',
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
  if (spec.kind === 'msi') {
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
    if (!platform.isWin) {
      // 非 Windows 不替用户装系统包（要 root、还要选发行版包管理器），把命令给出去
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

module.exports = { info, install, fileFor, toolsRoot, buildInstallScript, winQuoteArg, TOOLS };
