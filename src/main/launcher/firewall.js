'use strict';

/**
 * Windows 防火墙放行（入站 TCP 端口）。
 *
 * 为什么需要：服务端只监听还不够。Windows 默认对入站连接是「丢弃」，
 * 同一个局域网里的同学连过来会一直卡在「正在连接」，看不出任何错误。
 * 网络被识别成「公用」时尤其如此，连提示弹窗都没有。
 *
 * 做法：按端口加一条入站放行规则（不是按 java.exe 路径 —— 自动下载的
 * Java 换版本就换路径，按端口更稳）。加规则需要管理员权限，所以走
 * Start-Process -Verb RunAs 触发 UAC，由用户点「是」。
 *
 * 规则名固定带前缀，卸载/关闭时按名字删，不会误删别人的规则。
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const platform = require('../platform');

const RULE_PREFIX = 'Aurostrand server';
// 局域网发现是 UDP 4445：不单独放行的话，别人发给你的联机广播会被静默丢弃，
// 表现就是「明明开着联机，对方永远扫不到」，而且没有任何报错。
const DISCOVERY_RULE_PREFIX = 'Aurostrand discovery';
// 改名前的规则名：老用户机上可能还留着，查询/关闭时一并认，避免新版本把“已放行”看成没放行。
const LEGACY_RULE_PREFIX = 'Aurora Launcher server';
const LEGACY_DISCOVERY_RULE_PREFIX = 'Aurora Launcher discovery';
const DISCOVERY_PORT = 4445;
const PROTOCOLS = new Set(['TCP', 'UDP']);

function ruleName(port, prefix = RULE_PREFIX) {
  return `${prefix} ${normalizePort(port)}`;
}

/** 新前缀 → 旧前缀的对应关系；只认这两对，其它自定义前缀不猜。 */
function legacyPrefixFor(prefix) {
  if (prefix === RULE_PREFIX) return LEGACY_RULE_PREFIX;
  if (prefix === DISCOVERY_RULE_PREFIX) return LEGACY_DISCOVERY_RULE_PREFIX;
  return '';
}

function normalizePort(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('端口不合法');
  return n;
}

function normalizeProtocol(protocol) {
  const value = String(protocol || 'TCP').toUpperCase();
  if (!PROTOCOLS.has(value)) throw new Error('协议只支持 TCP / UDP');
  return value;
}

/** netsh 加规则的参数（拆成数组，避免引号在多层 shell 里被吃掉） */
function buildAddArgs(port, { protocol = 'TCP', prefix = RULE_PREFIX } = {}) {
  const p = normalizePort(port);
  const proto = normalizeProtocol(protocol);
  return [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    `name=${ruleName(p, prefix)}`,
    'dir=in',
    'action=allow',
    `protocol=${proto}`,
    `localport=${p}`,
    'profile=any',
    'enable=yes',
  ];
}

function buildDeleteArgs(port, { prefix = RULE_PREFIX } = {}) {
  const p = normalizePort(port);
  return ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleName(p, prefix)}`];
}

/**
 * 从 `netsh advfirewall firewall show rule name=... verbose` 的输出里取本地端口。
 * 中文 / 英文系统输出不同，所以只找 「LocalPort」或「本地端口」后面那一行。
 */
function parseLocalPorts(output) {
  const text = String(output || '');
  const ports = new Set();
  const re = /(?:LocalPort|本地端口)\s*:?\s*([0-9,\s-]+)/gi;
  let m;
  while ((m = re.exec(text))) {
    for (const piece of m[1].split(',')) {
      const t = piece.trim();
      if (!t) continue;
      const range = /^(\d+)\s*-\s*(\d+)$/.exec(t);
      if (range) {
        ports.add(`${range[1]}-${range[2]}`);
      } else if (/^\d+$/.test(t)) {
        ports.add(t);
      }
    }
  }
  return [...ports];
}

/* ───────────── Linux：ufw / firewalld（经 pkexec 提权） ─────────────
 * 和 Windows 的 netsh+UAC 对齐：Windows 由系统默认丢弃入站，所以必须放行；
 * Linux 多数发行版默认放行，但装了 ufw / firewalld 并启用后同样会挡。
 * 有这两种管理器就自动管；都没有就只给提示，不动 nftables/iptables。
 */

function linuxBackend() {
  return platform.linuxFirewallBackend();
}

function linuxToolPath(backend) {
  return platform.findOnPath(backend === 'ufw' ? 'ufw' : 'firewall-cmd');
}

/** 生成 ufw / firewall-cmd 的参数（纯函数，便于测试） */
function buildLinuxArgs(backend, action, port, { protocol = 'TCP' } = {}) {
  const p = normalizePort(port);
  const proto = normalizeProtocol(protocol).toLowerCase();
  if (backend === 'ufw') {
    return action === 'add' ? ['allow', `${p}/${proto}`] : ['delete', 'allow', `${p}/${proto}`];
  }
  if (backend === 'firewalld') {
    return ['--permanent', action === 'add' ? `--add-port=${p}/${proto}` : `--remove-port=${p}/${proto}`];
  }
  throw new Error(`不支持的 Linux 防火墙后端：${backend}`);
}

/** 解析 `ufw status` 的输出（只关心 Status 与 ALLOW 规则） */
function parseUfwStatus(output) {
  const text = String(output || '');
  const out = { status: '', rules: [] };
  const m = /Status:\s*(\w+)/i.exec(text);
  out.status = m ? m[1].toLowerCase() : '';
  for (const line of text.split(/\r?\n/)) {
    const mm = /^(\d+)(?:\/(tcp|udp))?(?:\s*\(v6\))?\s+(ALLOW|DENY|REJECT|LIMIT)\b/i.exec(line.trim());
    if (mm) out.rules.push({ port: mm[1], proto: (mm[2] || '').toLowerCase(), action: mm[3].toUpperCase() });
  }
  return out;
}

function linuxStateFile() {
  return path.join(platform.configHome(), 'firewall-state.json');
}

/** 普通用户查不到防火墙状态（需要 root）时，用上次放行/撤销成功后记下的结果兜底 */
function readLinuxState() {
  try {
    const data = JSON.parse(fs.readFileSync(linuxStateFile(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function recordLinuxState(backend, prefix, port, proto, on) {
  try {
    const data = readLinuxState();
    const key = `${backend}|${prefix} ${port} ${proto}`;
    if (on) data[key] = Date.now();
    else delete data[key];
    fs.mkdirSync(path.dirname(linuxStateFile()), { recursive: true });
    fs.writeFileSync(linuxStateFile(), JSON.stringify(data, null, 2), 'utf8');
  } catch {
    /* 状态文件写不了不影响放行本身 */
  }
}

function execCapture(cmd, args, timeoutMs = 90000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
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
      resolve({ code: -1, output: `${out}\n命令超时（可能还在等授权窗口）`.trim() });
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
      resolve({ code: code == null ? -1 : code, output: out.trim().slice(0, 2000) });
    });
  });
}

function isElevatedSync() {
  try {
    return typeof process.getuid === 'function' && process.getuid() === 0;
  } catch {
    return false;
  }
}

async function queryLinuxRule(port, { prefix = RULE_PREFIX, protocol = 'TCP' } = {}) {
  const p = normalizePort(port);
  const proto = normalizeProtocol(protocol).toLowerCase();
  const backend = linuxBackend();
  if (!backend) return { exists: false, ports: [], supported: false, error: '没有找到 ufw / firewalld' };
  const tool = linuxToolPath(backend);
  const state = readLinuxState();
  const key = `${backend}|${prefix} ${p} ${proto}`;
  if (backend === 'ufw') {
    const res = await execCapture(tool, ['status'], 8000);
    if (res.code === 0) {
      const parsed = parseUfwStatus(res.output);
      // ufw 没启用 = 防火墙默认不挡，视为已放行（不额外加规则）
      if (parsed.status === 'inactive') return { exists: true, ports: [String(p)], supported: true, backend, note: 'ufw 未启用' };
      if (parsed.status === 'active') {
        const hit = parsed.rules.some(
          (r) => r.port === String(p) && r.action === 'ALLOW' && (!r.proto || r.proto === proto)
        );
        return { exists: hit, ports: hit ? [String(p)] : [], supported: true, backend };
      }
    }
  } else {
    const res = await execCapture(tool, ['--query-port', `${p}/${proto}`], 8000);
    if (res.code === 0) return { exists: true, ports: [String(p)], supported: true, backend };
    if (res.code === 1) return { exists: false, ports: [], supported: true, backend };
  }
  // 查询需要 root（普通用户拿到的是失败退出码）：退回本机记录
  return { exists: Boolean(state[key]), ports: state[key] ? [String(p)] : [], supported: true, backend, fromState: true };
}

async function linuxApply(backend, action, port, { protocol = 'TCP' } = {}) {
  const tool = linuxToolPath(backend);
  if (!tool) return { code: -1, output: `没有找到 ${backend === 'ufw' ? 'ufw' : 'firewall-cmd'}` };
  const baseArgs = buildLinuxArgs(backend, action, port, { protocol });
  const pkexec = platform.findOnPath('pkexec');
  const run = (args) => {
    if (isElevatedSync()) return execCapture(tool, args);
    if (!pkexec) return Promise.resolve({ code: -1, output: '需要管理员权限，但没有找到 pkexec' });
    return execCapture(pkexec, [tool, ...args]);
  };
  const changed = await run(baseArgs);
  if (backend !== 'firewalld' || changed.code !== 0) return changed;
  const reloaded = await run(['--reload']);
  if (reloaded.code !== 0) {
    return { code: reloaded.code, output: reloaded.output || 'firewall-cmd --reload 失败' };
  }
  return changed;
}

/** 规则是否已存在（Windows 用 netsh 查；Linux 用 ufw status / firewall-cmd --query-port） */
function queryRule(port, { prefix = RULE_PREFIX, protocol = 'TCP' } = {}) {
  const p = normalizePort(port);
  if (platform.isLinux) return queryLinuxRule(p, { prefix, protocol });
  return new Promise((resolve) => {
    const child = spawn('netsh.exe', ['advfirewall', 'firewall', 'show', 'rule', `name=${ruleName(p, prefix)}`], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString('utf8')));
    child.stderr.on('data', (c) => (out += c.toString('utf8')));
    child.on('error', () => resolve({ exists: false, ports: [], error: 'netsh 不可用' }));
    child.on('close', (code) => {
      const ports = parseLocalPorts(out);
      // netsh 在规则不存在时退出码是 1，输出「没有与指定标准相符的规则」
      const exists = code === 0 && ports.length > 0;
      resolve({ exists, ports, raw: out.trim().slice(0, 2000) });
    });
  });
}

/** 当前进程是否已经是管理员 */
function isElevated() {
  if (platform.isLinux) return Promise.resolve(isElevatedSync());
  return new Promise((resolve) => {
    const child = spawn('net.exe', ['session'], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

function runNetsh(args) {
  return new Promise((resolve) => {
    const child = spawn('netsh.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString('utf8')));
    child.stderr.on('data', (c) => (out += c.toString('utf8')));
    child.on('error', (e) => resolve({ ok: false, output: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, output: out.trim() }));
  });
}

/** 把单个参数安全地包成 PowerShell 单引号字符串 */
function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * Windows 命令行参数引用：含空格或引号就整体加双引号。
 *
 * 这一步必须自己做 —— Start-Process -ArgumentList 接收字符串数组时，
 * 只是用空格把元素拼起来，**不会**给含空格的元素补引号。我们的规则名
 * 形如 `name=Aurostrand discovery 4445`，不引用就会在空格处断成
 * 三个裸参数：netsh 只吃到 `name=Aurostrand`，剩下的被丢掉，规则照样建成功
 * （退出码 0）但名字是「Aurostrand」，随后按全名回查当然查不到。
 */
function winQuoteArg(value) {
  const s = String(value);
  if (!s) return '""';
  if (!/[\s"]/.test(s)) return s;
  return '"' + s.replace(/"/g, '\\"') + '"';
}

/**
 * 生成提权执行 netsh 的 PowerShell 脚本。
 * 参数先自己引用好，再作为**单个字符串**交给 -ArgumentList，避免被二次拼接。
 */
function buildElevatedScript(args) {
  const argLine = (Array.isArray(args) ? args : []).map(winQuoteArg).join(' ');
  return [
    `$p = Start-Process -FilePath 'netsh.exe' -ArgumentList ${psQuote(argLine)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden;`,
    'exit $p.ExitCode',
  ].join(' ');
}

/**
 * 提权执行 netsh。UAC 弹窗由 Start-Process -Verb RunAs 触发；
 * 用户点「否」时 Start-Process 抛异常，退出码非 0。
 */
function runNetshElevated(args) {
  const script = buildElevatedScript(args);
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString('utf8')));
    child.stderr.on('data', (c) => (out += c.toString('utf8')));
    child.on('error', (e) => resolve({ ok: false, cancelled: false, output: e.message }));
    child.on('close', (code) => {
      const text = out.trim();
      // 用户点了「否」：PowerShell 报 "The operation was canceled by the user"
      const cancelled = /canceled by the user|cancelled by the user|已被用户取消|操作已被取消|用户取消|canceled|cancelled/i.test(
        text
      );
      resolve({ ok: code === 0, cancelled, output: text.slice(0, 2000) });
    });
  });
}

/**
 * 放行端口。已经放行过就直接返回，不重复弹 UAC。
 * @returns {{allowed:boolean, changed:boolean, needsAdmin:boolean, message:string}}
 */
async function openPort(port, { protocol = 'TCP', prefix = RULE_PREFIX } = {}) {
  const p = normalizePort(port);
  if (platform.isLinux) {
    const proto = normalizeProtocol(protocol);
    const backend = linuxBackend();
    if (!backend) {
      return { allowed: false, changed: false, needsAdmin: false, supported: false, message: platform.firewallSupport().hint };
    }
    const now = await queryLinuxRule(p, { prefix, protocol: proto });
    if (now.exists) return { allowed: true, changed: false, needsAdmin: false, supported: true, message: `端口 ${p} 已经放行过了` };
    const legacy = legacyPrefixFor(prefix);
    if (legacy) {
      const old = await queryLinuxRule(p, { prefix: legacy, protocol: proto });
      if (old.exists) {
        return { allowed: true, changed: false, needsAdmin: false, supported: true, message: `端口 ${p} 已经放行过了` };
      }
    }
    const result = await linuxApply(backend, 'add', p, { protocol: proto });
    if (result.code !== 0) {
      return {
        allowed: false,
        changed: false,
        needsAdmin: !isElevatedSync(),
        supported: true,
        message: result.output || '加防火墙规则失败',
      };
    }
    recordLinuxState(backend, prefix, p, proto, true);
    return {
      allowed: true,
      changed: true,
      needsAdmin: false,
      supported: true,
      message: `已放行入站 ${proto} ${p}（${backend === 'ufw' ? 'ufw' : 'firewalld'}）`,
    };
  }
  if (!platform.isWin) {
    const support = platform.firewallSupport();
    return { allowed: false, changed: false, needsAdmin: false, supported: false, message: support.hint };
  }
  const proto = normalizeProtocol(protocol);
  const now = await queryRule(p, { prefix });
  if (now.exists) {
    return { allowed: true, changed: false, needsAdmin: false, message: `端口 ${p} 已经放行过了` };
  }
  const legacy = legacyPrefixFor(prefix);
  if (legacy) {
    const old = await queryRule(p, { prefix: legacy });
    if (old.exists) {
      return { allowed: true, changed: false, needsAdmin: false, message: `端口 ${p} 已经放行过了` };
    }
  }
  const elevated = await isElevated();
  const args = buildAddArgs(p, { protocol: proto, prefix });
  const result = elevated ? await runNetsh(args) : await runNetshElevated(args);
  if (!result.ok) {
    if (result.cancelled) {
      return { allowed: false, changed: false, needsAdmin: true, message: '你取消了管理员授权，端口没有放行' };
    }
    return {
      allowed: false,
      changed: false,
      needsAdmin: !elevated,
      message: result.output || '加防火墙规则失败',
    };
  }
  const after = await queryRule(p, { prefix });
  if (after.exists) {
    return { allowed: true, changed: true, needsAdmin: false, message: `已放行入站 ${proto} ${p}` };
  }
  // netsh 说成功，但按全名查不到 —— 只有两种可能：名字被截断，或本地安全软件
  // 拦住了写防火墙。这里不猜「组策略」（本机根本没有该策略键时用户会被误导），
  // 把 netsh 的原话贴出来让人能自己判断。
  return {
    allowed: false,
    changed: false,
    needsAdmin: false,
    message: `netsh 返回成功，但按名字查不到规则（netsh 输出：${result.output || '空'}）`,
  };
}

/** 关掉放行（删除规则）。找不到规则就当作已完成 */
async function closePort(port, { prefix = RULE_PREFIX, protocol = 'TCP' } = {}) {
  const p = normalizePort(port);
  if (platform.isLinux) {
    const backend = linuxBackend();
    if (!backend) {
      return { allowed: false, changed: false, supported: false, message: '没有检测到可管理的防火墙（ufw / firewalld）' };
    }
    const proto = normalizeProtocol(protocol);
    let now = await queryLinuxRule(p, { prefix, protocol: proto });
    let usedPrefix = prefix;
    if (!now.exists) {
      const legacy = legacyPrefixFor(prefix);
      if (legacy) {
        const old = await queryLinuxRule(p, { prefix: legacy, protocol: proto });
        if (old.exists) {
          now = old;
          usedPrefix = legacy;
        }
      }
    }
    if (!now.exists) return { allowed: false, changed: false, supported: true, message: `端口 ${p} 本来就没放行` };
    const result = await linuxApply(backend, 'delete', p, { protocol: proto });
    if (result.code !== 0) {
      return { allowed: true, changed: false, supported: true, message: result.output || '删除规则失败' };
    }
    recordLinuxState(backend, usedPrefix, p, proto, false);
    return { allowed: false, changed: true, supported: true, message: `已撤销 ${p} 的放行` };
  }
  if (!platform.isWin) {
    return { allowed: false, changed: false, supported: false, message: '非 Windows 平台不管理防火墙规则' };
  }
  let now = await queryRule(p, { prefix, protocol });
  let usedPrefix = prefix;
  if (!now.exists) {
    const legacy = legacyPrefixFor(prefix);
    if (legacy) {
      const old = await queryRule(p, { prefix: legacy, protocol });
      if (old.exists) {
        now = old;
        usedPrefix = legacy;
      }
    }
  }
  if (!now.exists) return { allowed: false, changed: false, message: `端口 ${p} 本来就没放行` };
  const elevated = await isElevated();
  const args = buildDeleteArgs(p, { prefix: usedPrefix });
  const result = elevated ? await runNetsh(args) : await runNetshElevated(args);
  if (!result.ok) {
    return { allowed: true, changed: false, message: result.output || '删除规则失败' };
  }
  const after = await queryRule(p, { prefix: usedPrefix });
  return { allowed: after.exists, changed: !after.exists, message: after.exists ? '规则还在' : `已撤销 ${p} 的放行` };
}

/** 局域网发现（UDP 4445）当前是否已放行 */
async function discoveryStatus() {
  if (platform.isLinux) {
    const backend = linuxBackend();
    if (!backend) {
      const support = platform.firewallSupport();
      return {
        port: DISCOVERY_PORT,
        protocol: 'UDP',
        allowed: true, // 默认同网段可收，没有可管理的防火墙时不去动规则
        ports: [DISCOVERY_PORT],
        elevated: false,
        supported: false,
        hint: support.hint,
      };
    }
    let rule = await queryLinuxRule(DISCOVERY_PORT, { prefix: DISCOVERY_RULE_PREFIX, protocol: 'UDP' });
    if (!rule.exists) {
      const old = await queryLinuxRule(DISCOVERY_PORT, { prefix: LEGACY_DISCOVERY_RULE_PREFIX, protocol: 'UDP' });
      if (old.exists) rule = old;
    }
    return {
      port: DISCOVERY_PORT,
      protocol: 'UDP',
      allowed: rule.exists,
      ports: rule.ports,
      elevated: isElevatedSync(),
      supported: true,
      backend,
      hint: '',
    };
  }
  if (!platform.isWin) {
    const support = platform.firewallSupport();
    return {
      port: DISCOVERY_PORT,
      protocol: 'UDP',
      allowed: true, // 非 Windows/Linux 平台默认同网段可收，不去动规则
      ports: [DISCOVERY_PORT],
      elevated: false,
      supported: false,
      hint: support.hint,
    };
  }
  let rule = await queryRule(DISCOVERY_PORT, { prefix: DISCOVERY_RULE_PREFIX });
  if (!rule.exists) {
    const old = await queryRule(DISCOVERY_PORT, { prefix: LEGACY_DISCOVERY_RULE_PREFIX });
    if (old.exists) rule = old;
  }
  return {
    port: DISCOVERY_PORT,
    protocol: 'UDP',
    allowed: rule.exists,
    ports: rule.ports,
    elevated: await isElevated(),
    supported: true,
    hint: '',
  };
}

function openDiscovery() {
  return openPort(DISCOVERY_PORT, { protocol: 'UDP', prefix: DISCOVERY_RULE_PREFIX });
}

function closeDiscovery() {
  return closePort(DISCOVERY_PORT, { prefix: DISCOVERY_RULE_PREFIX });
}

module.exports = {
  RULE_PREFIX,
  DISCOVERY_RULE_PREFIX,
  LEGACY_RULE_PREFIX,
  LEGACY_DISCOVERY_RULE_PREFIX,
  DISCOVERY_PORT,
  ruleName,
  normalizePort,
  normalizeProtocol,
  buildAddArgs,
  buildDeleteArgs,
  parseLocalPorts,
  buildLinuxArgs,
  parseUfwStatus,
  queryLinuxRule,
  queryRule,
  openPort,
  closePort,
  discoveryStatus,
  openDiscovery,
  closeDiscovery,
  isElevated,
  psQuote,
  winQuoteArg,
  buildElevatedScript,
};
