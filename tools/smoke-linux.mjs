#!/usr/bin/env node
/**
 * Linux 冒烟测试：真起一次启动器，确认窗口出来、界面标题对、能截图，然后收干净。
 *
 * 为什么要它：Linux 版是「真跑过」才算数——语法检查、单元测试、浏览器截图都替代不了
 * 「Electron 起得来、窗口是 DECK、渲染进程没崩」这一条。这台机器上没有桌面会话，
 * 所以自己拉 Xvfb，跑完把 Xvfb 和 app 一起收掉。
 *
 * 用法：
 *   node tools/smoke-linux.mjs                       # 用 release/linux-unpacked 的打包产物
 *   node tools/smoke-linux.mjs --mode dev            # 用 Electron 直接跑源码
 *   node tools/smoke-linux.mjs --electron /path/to/electron --timeout 30000
 *   node tools/smoke-linux.mjs --keep                # 留着窗口和 Xvfb，方便手动看
 *
 * 退出码：0 = 通过；1 = 失败；2 = 环境缺件（没有 electron / 没有 xdotool）
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const MODE = flag('mode', 'packaged');
const TIMEOUT = Number(flag('timeout', '25000')) || 25000;
const KEEP = has('keep');
const DISPLAY = flag('display', ':97');
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-smoke-'));

const CANDIDATES = [
  flag('electron', ''),
  process.env.AUROSTRAND_ELECTRON || '',
  '/TASK/1/shared/tools/electron-44.10.2-linux-x64/electron',
  path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
].filter(Boolean);

function which(bin) {
  const res = spawnSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : '';
}

function findElectron() {
  for (const candidate of CANDIDATES) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* 下一个 */
    }
  }
  return '';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function run(cmd, argv, opts = {}) {
  // 必须显式带 DISPLAY：脚本自己的进程环境里没有它（Xvfb 是子进程），
  // 少了这句 xdotool 会去搜「默认显示器」，永远搜不到窗口。
  const res = spawnSync(cmd, argv, {
    encoding: 'utf8',
    timeout: opts.timeout || 5000,
    env: { ...process.env, DISPLAY: process.env.__SMOKE_DISPLAY || process.env.DISPLAY || ':97' },
  });
  return { code: res.status, out: (res.stdout || '').trim(), err: (res.stderr || '').trim() };
}

function findWindow(nameRe) {
  // 不加 --onlyvisible：最小化的窗口是 unmapped，带这个参数会直接搜不到，
  // 程序明明活着却判「没起来」（ai1 2026-12-06 12:30 规矩 ⑨.3，ai14 实测）。
  const res = run('xdotool', ['search', '--name', nameRe]);
  if (res.code !== 0 || !res.out) return '';
  return res.out.split('\n').filter(Boolean).pop();
}

function windowInfo(id) {
  const res = run('xwininfo', ['-id', id]);
  const name = /xwininfo: Window id: \S+ "([^"]*)"/.exec(res.out)?.[1] || '';
  const geo = /Width:\s+(\d+)[\s\S]*?Height:\s+(\d+)/.exec(res.out);
  return { name, width: Number(geo?.[1] || 0), height: Number(geo?.[2] || 0) };
}

/**
 * 用 xprop 取 WM_NAME。比 xwininfo / xdotool getwindowname 可靠：
 * 后两者读中文标题会走 latin-1 出假阴性，xprop 能正确解 COMPOUND_TEXT / UTF8_STRING。
 * 返回 null 表示拿不到（xprop 不在或缺窗口）。
 */
function windowTitle(id) {
  const res = run('xprop', ['-id', id, 'WM_NAME']);
  if (res.code !== 0 || !res.out) return null;
  if (/not found|no such window/i.test(res.out)) return null;
  const m = /WM_NAME\((\w+)\)\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(res.out);
  if (!m) return null;
  return { name: m[2].replace(/\\(.)/g, '$1'), enc: m[1] };
}

/**
 * 进程活着的判据 —— 跨用户成立（ai1 2026-12-06 规矩 ⑩）：
 *   kill(pid,0) 返回 0   → 在
 *   抛 EPERM            → 也在（只是不是我的用户起的），不许当「已不在」
 *   抛 ESRCH            → 真不在
 */
function processAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function cleanup(procs) {
  for (const p of procs) {
    try {
      if (p && !p.killed) process.kill(p.pid, 'SIGTERM');
    } catch {
      /* 已经退出 */
    }
  }
}

async function main() {
  const result = { mode: MODE, startedAt: new Date().toISOString(), checks: [] };
  const note = (name, ok, detail) => {
    result.checks.push({ name, ok, detail });
    console.log(`${ok ? '[ok]' : '[x] '} ${name}${detail ? ` —— ${detail}` : ''}`);
  };

  if (!which('Xvfb') || !which('xdotool')) {
    console.error('[x] 缺 Xvfb 或 xdotool（apt install xvfb xdotool）');
    process.exit(2);
  }

  const electron = findElectron();
  if (!electron) {
    console.error('[x] 找不到 Electron 可执行文件：用 --electron 指一个，或设 AUROSTRAND_ELECTRON');
    process.exit(2);
  }
  note('electron', true, electron);

  const appDir = MODE === 'dev' ? ROOT : path.join(ROOT, 'release', 'linux-unpacked');
  const appBin = MODE === 'dev' ? electron : path.join(appDir, 'aurostrand');
  if (!fs.existsSync(appBin)) {
    note('打包产物', false, `${appBin} 不存在，先跑 npm run dist:linux:dir`);
    process.exit(1);
  }

  process.env.__SMOKE_DISPLAY = DISPLAY;
  const xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', '1600x1000x24'], { stdio: 'ignore' });
  const procs = [xvfb];
  await sleep(1500);

  const env = {
    ...process.env,
    DISPLAY,
    AUROSTRAND_DISABLE_GPU: '1',
    AUROSTRAND_LOCAL_DIR: path.join(TMP, 'local'),
    AUROSTRAND_DATA_DIR: path.join(TMP, 'data'),
  };
  // --user-data 让这次冒烟有独立的 userData：主进程用 requestSingleInstanceLock 按 userData 判重，
  // 用户桌面上正开着启动器时，不带这个参数的第二实例会直接「聚焦已有窗口并退出」，冒烟会假失败。
  const appArgs = MODE === 'dev' ? ['--no-sandbox', `--user-data=${path.join(TMP, 'ud')}`, ROOT] : ['--no-sandbox', `--user-data=${path.join(TMP, 'ud')}`];
  const logFile = path.join(TMP, 'app.log');
  const out = fs.openSync(logFile, 'w');
  const app = spawn(appBin, appArgs, { env, stdio: ['ignore', out, out] });
  procs.push(app);

  let winId = '';
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    winId = findWindow('Aurostrand');
    if (winId) break;
    await sleep(500);
  }
  if (!winId) {
    note('窗口出现', false, `超时 ${TIMEOUT}ms；日志见 ${logFile}`);
    // 收尾按 PID 杀，不用 pkill -f（ai1 规矩：pkill -f 会把自己的 shell 一起打掉）
    note('进程在（超时时刻）', processAlive(app.pid), `pid=${app.pid}`);
    // 先读日志再清目录：之前顺序反了，超时分支把失败现场连日志一起删掉
    console.error(fs.readFileSync(logFile, 'utf8').split('\n').slice(-15).join('\n'));
    if (!KEEP) {
      cleanup(procs);
      await sleep(800);
      fs.rmSync(TMP, { recursive: true, force: true });
    }
    process.exit(1);
  }
  note('窗口出现', true, `id=${winId}`);

  // 三件套之一：进程在不在（最硬的一条，最小化/无窗口也成立）
  note('进程在', processAlive(app.pid), `pid=${app.pid}`);

  const info = windowInfo(winId);
  // 标题优先用 xprop（能吃 COMPOUND_TEXT/UTF8），拿不到才退回 xwininfo
  const xp = windowTitle(winId);
  const title = xp ? xp.name : info.name;
  note('窗口标题', /Aurostrand/.test(title), xp ? `${title}（xprop ${xp.enc}）` : `${title}（xwininfo 兜底）`);
  note('窗口尺寸', info.width >= 1000 && info.height >= 600, `${info.width}×${info.height}`);

  // 渲染进程有没有崩：日志里不该出现 FATAL / render-process-gone
  const log = fs.readFileSync(logFile, 'utf8');
  const fatal = /FATAL[^\n]*|render-process-gone[^\n]*|GPU process isn't usable[^\n]*/.exec(log);
  note('无 GPU/FATAL 崩溃', !fatal, fatal ? fatal[0].slice(0, 160) : '');

  if (which('import')) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const shot = path.join(OUT_DIR, 'smoke-linux-latest.png');
    run('import', ['-window', winId, shot], { timeout: 15000 });
    const ok = fs.existsSync(shot) && fs.statSync(shot).size > 1000;
    note('截图', ok, ok ? shot : 'import 失败');
  }

  // 界面文案抽查：标题里得有 DECK，才说明加载的是新外壳（原先写了 `|| true`，
  // 等于永远通过、根本没用 —— 2026-12-06 修正为真断言）
  note('加载新外壳', /DECK/.test(title), title);

  if (!KEEP) {
    cleanup(procs);
    await sleep(1200);
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  const failed = result.checks.filter((c) => !c.ok);
  result.passed = failed.length === 0;
  console.log(`\n==== 冒烟 ${result.passed ? '通过' : '失败'}：${result.checks.length - failed.length}/${result.checks.length} ====`);
  process.exit(result.passed ? 0 : 1);
}

main().catch((e) => {
  console.error('[x] 冒烟脚本自身出错：', e.message);
  process.exit(1);
});
