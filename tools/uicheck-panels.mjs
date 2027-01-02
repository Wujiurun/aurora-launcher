/**
 * 四面板实测（打包版）：系统状态 / 进程遥测 / 软件日志 / 游戏日志。
 *
 * 证明的事：
 *   1. 四个面板各自是独立且已映射的窗口（标题对、IsViewable）；
 *   2. status 显示整机数据：CPU/内存与 /proc 独立采样同量级、核数 = 整机核数、网速字段有数；
 *   3. tele 显示启动器本体占用：进程条数与 app.getAppMetrics() 对得上、有 主进程/渲染进程/pid；
 *   4. logs 只出现 launcher.log 的标记，不出现游戏日志标记；trace 相反；
 *   5. 每个窗口各截一张图留档。
 *
 * 用法：env -u DISPLAY node tools/uicheck-panels.mjs [--mode=packaged|dev] [--keep]
 * 退出码：0 全过；1 有检查失败；2 环境缺件。
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const MODE = args.find((a) => a.startsWith('--mode='))?.split('=')[1] || (args.includes('--mode') ? args[args.indexOf('--mode') + 1] : 'packaged');
const KEEP = args.includes('--keep');
const DISPLAY = process.env.DISPLAY || ':97';
const CDP_PORT = Number(process.env.CDP_PORT || 9334);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-panels-'));
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const LOG_MARK = 'UI-PANEL-CHECK launcherlog-marker-ONLY-IN-SOFTWARE-LOG';
const GAME_MARK = 'UI-PANEL-CHECK gamelog-marker-ONLY-IN-GAME-LOG';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const which = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).status === 0;
function run(cmd, argv, opts = {}) {
  const res = spawnSync(cmd, argv, { encoding: 'utf8', timeout: opts.timeout || 8000, env: { ...process.env, DISPLAY } });
  return { code: res.status, out: (res.stdout || '').trim(), err: (res.stderr || '').trim() };
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}
function windowTitle(id) {
  const res = run('xprop', ['-id', String(id), 'WM_NAME']);
  if (res.code !== 0) return null;
  const m = /WM_NAME\((\w+)\)\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(res.out);
  return m ? m[2].replace(/\\(.)/g, '$1') : null;
}
function listWindows() {
  const ids = run('xdotool', ['search', '--name', '.']).out.split('\n').filter(Boolean);
  return ids.map((id) => ({ id, title: windowTitle(id) || '' })).filter((w) => w.title);
}
async function cdpTargets() {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return res.json();
}
async function evaluate(wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP 超时')), 10000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id === 1) {
        clearTimeout(timer);
        resolve(msg.result);
      }
    });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  ws.close();
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本抛错');
  return result?.result?.value;
}

/* 独立于应用的整机采样（/proc），用来交叉验 status 面板 */
function readCpuTimes() {
  const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0];
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  const idle = n[3] + (n[4] || 0);
  const total = n.reduce((a, b) => a + b, 0);
  return { idle, total };
}
function readMemInfo() {
  const txt = fs.readFileSync('/proc/meminfo', 'utf8');
  const kb = (name) => Number((new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(txt) || [])[1] || 0) * 1024;
  const total = kb('MemTotal');
  return { total, usedPercent: total ? ((total - kb('MemAvailable')) / total) * 100 : 0 };
}
function readNetBytes() {
  const lines = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
  let rx = 0;
  let tx = 0;
  for (const l of lines) {
    const m = /^\s*([^:]+):\s*(.*)$/.exec(l);
    if (!m) continue;
    const name = m[1].trim();
    if (name === 'lo') continue;
    const cols = m[2].trim().split(/\s+/).map(Number);
    rx += cols[0] || 0;
    tx += cols[8] || 0;
  }
  return { rx, tx };
}

async function main() {
  const checks = [];
  const note = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? '[ok]' : '[x] '} ${name}${detail ? ` —— ${detail}` : ''}`);
  };

  if (!which('xdotool') || !which('xprop') || !which('xwininfo')) {
    console.error('[x] 需要 xdotool / xprop / xwininfo');
    process.exit(2);
  }

  let xvfb = null;
  if (!process.env.DISPLAY) {
    xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', '1600x1000x24'], { stdio: 'ignore' });
    await sleep(1200);
  }

  const electronBin = path.join(ROOT, 'release', 'linux-unpacked', 'aurostrand');
  const devElectron = process.env.AUROSTRAND_ELECTRON || '/TASK/1/shared/tools/electron-44.10.2-linux-x64/electron';
  const bin = MODE === 'dev' ? devElectron : electronBin;
  if (!fs.existsSync(bin)) {
    console.error(`[x] 找不到 ${bin}（先 npm run dist:linux:dir）`);
    process.exit(2);
  }

  // 两份日志各放一个「只属于自己」的标记：用来证明软件日志与游戏日志没有串台
  const gameLogsDir = path.join(TMP, 'data', '.minecraft', 'logs');
  fs.mkdirSync(gameLogsDir, { recursive: true });
  fs.writeFileSync(
    path.join(gameLogsDir, 'latest.log'),
    [
      '[15:40:00] [main/INFO]: Starting minecraft server/ client test fixture',
      `[15:40:01] [main/INFO]: ${GAME_MARK}`,
      '[15:40:02] [Render thread/INFO]: Loading 140 mods (fixture)',
      '',
    ].join('\n')
  );

  const env = {
    ...process.env,
    DISPLAY,
    AUROSTRAND_DISABLE_GPU: '1',
    AUROSTRAND_LOCAL_DIR: path.join(TMP, 'local'),
    AUROSTRAND_DATA_DIR: path.join(TMP, 'data'),
  };
  const noOcclusion = [
    '--disable-features=CalculateNativeWinOcclusion,WebContentsOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ];
  const appArgs =
    MODE === 'dev'
      ? ['--no-sandbox', `--user-data=${path.join(TMP, 'ud')}`, `--remote-debugging-port=${CDP_PORT}`, ...noOcclusion, ROOT]
      : ['--no-sandbox', `--user-data=${path.join(TMP, 'ud')}`, `--remote-debugging-port=${CDP_PORT}`, ...noOcclusion];
  const logFile = path.join(TMP, 'app.log');
  const out = fs.openSync(logFile, 'w');
  const app = spawn(bin, appArgs, { env, stdio: ['ignore', out, out] });
  const procs = [app, ...(xvfb ? [xvfb] : [])];
  const cleanup = () => {
    for (const p of procs) {
      try {
        if (p && !p.killed) process.kill(p.pid, 'SIGTERM');
      } catch {
        /* 已退出 */
      }
    }
  };

  try {
    let deck = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const list = await cdpTargets();
        deck = list.find((t) => /deck\.html/.test(t.url)) || null;
        if (deck?.webSocketDebuggerUrl) break;
      } catch {
        /* 还没起来 */
      }
      await sleep(400);
    }
    if (!deck?.webSocketDebuggerUrl) {
      console.error('[x] CDP 连不上主页面，日志尾：');
      console.error(fs.readFileSync(logFile, 'utf8').split('\n').slice(-12).join('\n'));
      cleanup();
      process.exit(1);
    }
    note('CDP 连上主页面', true, deck.url.split('/').pop());
    note('打包版进程在', alive(app.pid), `pid=${app.pid} · ${path.relative(ROOT, bin)}`);

    // 主进程启动时已经写了 launcher.log；追加一个只应出现在「软件日志」的标记
    const launcherLog = path.join(TMP, 'data', 'data', 'logs', 'launcher.log');
    fs.mkdirSync(path.dirname(launcherLog), { recursive: true });
    fs.appendFileSync(launcherLog, `[${new Date().toISOString()}] [INFO] ${LOG_MARK}\n`);

    // 等主页面 boot() 跑完再点：CDP 连上时 DOM 可能已解析、但 deck.js 的 click 监听还没挂上
    // （之前一连接就瞬间连点四个按钮，结果只有首次启动自动摆出的 tele 开了窗）。
    let ready = false;
    const readyDeadline = Date.now() + 15000;
    while (Date.now() < readyDeadline) {
      try {
        const r = await evaluate(deck.webSocketDebuggerUrl, `document.readyState + '|' + document.querySelectorAll('[data-panel]').length`);
        if (typeof r === 'string' && r.startsWith('complete|') && Number(r.split('|')[1]) >= 4) {
          ready = true;
          break;
        }
      } catch {
        /* 页面还在加载 */
      }
      await sleep(300);
    }
    await sleep(1200); // 让 DOMContentLoaded 后的 boot()/首次自动开窗（tele）先落定
    note('主页面已就绪（DOM + 开窗按钮监听）', ready, ready ? 'complete' : '超时');

    const btnIds = ['panel-status-btn', 'panel-tele-btn', 'panel-logs-btn', 'panel-trace-btn'];
    let clicked = 0;
    for (const id of btnIds) {
      const r = await evaluate(
        deck.webSocketDebuggerUrl,
        `(() => { const b = document.getElementById('${id}'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`
      );
      if (r === 'clicked') clicked += 1;
      await sleep(500);
    }
    const openList = await evaluate(deck.webSocketDebuggerUrl, `window.aurostrand.panels.list().then((v) => JSON.stringify(v))`);
    const open = (() => {
      try {
        return JSON.parse(openList || '[]');
      } catch {
        return [];
      }
    })();
    const allFour = ['status', 'tele', 'logs', 'trace'].every((k) => open.includes(k));
    note(
      '点了 系统状态/进程遥测/软件日志/游戏日志 四个开窗按钮',
      clicked === 4 && allFour,
      `点击 ${clicked}/4 · 主进程面板列表 [${open.join(', ')}]`
    );

    let wins = [];
    const winDeadline = Date.now() + 20000;
    const want = [
      ['main', /Aurostrand · DECK/],
      ['status', /^系统状态 · Aurostrand/],
      ['tele', /^进程遥测 · Aurostrand/],
      ['logs', /^软件日志 · Aurostrand/],
      ['trace', /^游戏日志 · Aurostrand/],
    ];
    while (Date.now() < winDeadline) {
      wins = listWindows().filter((w) => /Aurostrand/.test(w.title));
      const titles = wins.map((w) => w.title);
      if (want.every(([, re]) => titles.some((t) => re.test(t)))) break;
      await sleep(400);
    }
    const titles = wins.map((w) => w.title);
    for (const [label, re] of want) {
      const title = titles.find((t) => re.test(t)) || '';
      note(`「${label}」独立窗口`, Boolean(title), title || '—');
    }
    note('窗口数 = 5（主窗 + 四个独立面板）', wins.length === 5, `${wins.length} 个`);

    await sleep(3200); // 等四块面板各刷新至少一轮

    const targets = await cdpTargets();
    const findPanel = (kind) => targets.find((t) => new RegExp(`panel\\.html\\?kind=${kind}`).test(t.url) || new RegExp(`kind=${kind}`).test(t.url));
    const grab = async (kind) => {
      const t = findPanel(kind);
      if (!t?.webSocketDebuggerUrl) return null;
      const raw = await evaluate(
        t.webSocketDebuggerUrl,
        `JSON.stringify({
          title: document.title,
          text: document.body.innerText,
          status: document.getElementById('pnl-status')?.innerText || '',
          meta: document.getElementById('pnl-meta')?.innerText || '',
          cpu: document.getElementById('s-cpu')?.innerText || '',
          cpuLoad: document.getElementById('s-load')?.innerText || '',
          mem: document.getElementById('s-mem')?.innerText || '',
          memSub: document.getElementById('s-mem-sub')?.innerText || '',
          net: document.getElementById('s-net')?.innerText || '',
          netSub: document.getElementById('s-net-sub')?.innerText || '',
          procCpu: document.getElementById('telx-cpu-line')?.innerText || '',
          procMem: document.getElementById('telx-mem-line')?.innerText || '',
          procCount: document.getElementById('telx-game')?.innerText || '',
          procRows: document.getElementById('telx-procs')?.innerText || ''
        })`
      );
      return JSON.parse(raw || '{}');
    };
    const statsJson = await evaluate(deck.webSocketDebuggerUrl, `window.aurostrand.diagnostics.stats().then((v) => JSON.stringify(v))`);
    const stats = JSON.parse(statsJson || '{}');
    const metricsJson = await evaluate(deck.webSocketDebuggerUrl, `window.aurostrand.diagnostics.appMetrics().then((v) => JSON.stringify(v))`);
    const metrics = JSON.parse(metricsJson || '[]');

    /* 独立整机采样：CPU 2 秒平均、内存、网速 */
    const c1 = readCpuTimes();
    const n1 = readNetBytes();
    await sleep(2000);
    const c2 = readCpuTimes();
    const n2 = readNetBytes();
    const hostCpu = ((1 - (c2.idle - c1.idle) / (c2.total - c1.total)) * 100);
    const hostMem = readMemInfo();
    const hostNetRate = ((n2.rx - n1.rx) + (n2.tx - n1.tx)) / 2;

    /* ① 系统状态 = 整机 */
    const st = await grab('status');
    if (!st) {
      note('status 面板页面可达', false, '没找到 kind=status 的 CDP 目标');
    } else {
      const shownCpu = Number((/([\d.]+)/.exec(st.cpu) || [])[1]);
      const shownMem = Number((/([\d.]+)/.exec(st.mem) || [])[1]);
      note(
        'status 显示整机 CPU / 内存 / 磁盘 / 网络 四块',
        /CPU/.test(st.text) && /MEMORY/.test(st.text) && /DISK/.test(st.text) && /NETWORK/.test(st.text),
        `CPU ${st.cpu} · MEM ${st.mem} · NET ${st.net}`
      );
      // 面板每 1.2 秒刷新一次，直接拿「现在的」stats() 和上一帧的显示比 CPU 会因采样窗口不同而抖动；
      // 用变化慢的负载值 + stats() 自身口径来证明面板读的就是整机 stats。
      const shownLoad = Number((/负载\s+([\d.]+)/.exec(st.cpuLoad) || [])[1]);
      note(
        'status 的负载读数与主进程 stats().load1 同源',
        Number.isFinite(shownLoad) && Math.abs(shownLoad - Number(stats.load1 || 0)) <= 0.5,
        `面板负载 ${shownLoad} · stats().load1 ${Number(stats.load1 || 0).toFixed(2)}`
      );
      note(
        '主进程 stats() 本身是整机口径（主机名/核数/整机内存）',
        stats.hostname === os.hostname() && Number(stats.cores) === os.cpus().length && Math.abs(Number(stats.memUsedPercent) - hostMem.usedPercent) <= 4,
        `host ${stats.hostname} · cores ${stats.cores} · mem ${Number(stats.memUsedPercent).toFixed(1)}%`
      );
      note(
        'status 的 CPU 落在 /proc/stat 独立 2 秒采样附近',
        Number.isFinite(shownCpu) && Math.abs(shownCpu - hostCpu) <= 25,
        `面板 ${shownCpu}% · /proc 独立采样 ${hostCpu.toFixed(1)}%`
      );
      note(
        'status 的内存百分比是整机内存',
        Number.isFinite(shownMem) && Math.abs(shownMem - hostMem.usedPercent) <= 4,
        `面板 ${shownMem}% · /proc/meminfo ${hostMem.usedPercent.toFixed(1)}% · ${st.memSub}`
      );
      note(
        'status 的核数是整机核数（不是启动器进程数）',
        st.cpuLoad.includes(`${os.cpus().length} 核`),
        `${st.cpuLoad} · 整机 os.cpus().length=${os.cpus().length}`
      );
      note(
        'status 的网速字段有读数（整机 /proc/net/dev）',
        /\/s/.test(st.net) && !/未取到/.test(st.netSub) && Number.isFinite(Number(stats.net?.rxBps)) && Number.isFinite(Number(stats.net?.txBps)),
        `面板 ${st.net} · ${st.netSub} · /proc 独立采样合计 ${(hostNetRate / 1024).toFixed(1)} KiB/s`
      );
    }

    /* ② 进程遥测 = 启动器本体 */
    const tele = await grab('tele');
    if (!tele) {
      note('tele 面板页面可达', false, '没找到 kind=tele 的 CDP 目标');
    } else {
      const shownProcs = Number((/(\d+)\s*个/.exec(tele.procCount) || [])[1]);
      const pidRows = (tele.procRows.match(/\bpid\s+\d+/g) || []).length;
      note(
        'tele 显示启动器本体 CPU 与内存（不是整机）',
        /^\s*启动器 CPU\s*[\d.]+%/.test(tele.procCpu) && /^\s*内存\s/.test(tele.procMem),
        `${tele.procCpu} · ${tele.procMem}`
      );
      note(
        'tele 的进程数与 app.getAppMetrics() 对得上',
        Number.isFinite(shownProcs) && Math.abs(shownProcs - metrics.length) <= 1 && shownProcs > 0,
        `面板 ${shownProcs} 个 · appMetrics ${metrics.length} 个`
      );
      note(
        'tele 逐进程列出 主进程/渲染进程 + pid',
        /主进程/.test(tele.procRows) && /渲染进程/.test(tele.procRows) && pidRows >= 2,
        `进程行 ${pidRows} 条`
      );
      note(
        'tele 的「游戏进程」行有运行状态',
        /游戏进程/.test(tele.text) && /(未运行|运行中)/.test(tele.text),
        /运行中/.test(tele.text) ? '运行中' : '未运行'
      );
    }

    /* ③ 软件日志 与 ④ 游戏日志 各管一件事 */
    const logs = await grab('logs');
    const trace = await grab('trace');
    if (!logs) {
      note('logs 面板页面可达', false, '没找到 kind=logs 的 CDP 目标');
    } else {
      note('软件日志出现 launcher.log 标记', logs.text.includes(LOG_MARK), logs.text.includes(LOG_MARK) ? '命中' : '未命中');
      note('软件日志里没有游戏日志标记', !logs.text.includes(GAME_MARK), logs.text.includes(GAME_MARK) ? '串台了' : '未出现');
      note('软件日志底部状态行指向 launcher.log', /launcher\.log/.test(logs.status), logs.status.split('\n')[0].slice(0, 80));
    }
    if (!trace) {
      note('trace 面板页面可达', false, '没找到 kind=trace 的 CDP 目标');
    } else {
      note('游戏日志出现 latest.log 标记', trace.text.includes(GAME_MARK), trace.text.includes(GAME_MARK) ? '命中' : '未命中');
      note('游戏日志里没有软件日志标记', !trace.text.includes(LOG_MARK), trace.text.includes(LOG_MARK) ? '串台了' : '未出现');
      note('游戏日志底部状态行指向 latest.log', /latest\.log/.test(trace.status), trace.status.split('\n')[0].slice(0, 80));
    }

    /* 截图：逐窗抬到最上层再抓（与 uicheck-split 同法） */
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const parseState = (id) => {
      const res = run('xwininfo', ['-id', String(id)]);
      return /Map State:\s*(\w+)/.exec(res.out)?.[1] || 'unknown';
    };
    const wantShot = [
      ['status', /^系统状态 · Aurostrand/, 'panels-status-latest.png'],
      ['tele', /^进程遥测 · Aurostrand/, 'panels-tele-latest.png'],
      ['logs', /^软件日志 · Aurostrand/, 'panels-logs-latest.png'],
      ['trace', /^游戏日志 · Aurostrand/, 'panels-trace-latest.png'],
    ];
    for (const [label, re, file] of wantShot) {
      const w = wins.find((x) => re.test(x.title));
      if (!w) {
        note(`${label} 面板可截图`, false, '没找到窗口');
        continue;
      }
      const state = parseState(w.id);
      note(`${label} 窗口已映射（IsViewable）`, state === 'IsViewable', `id=${w.id} state=${state}`);
      if (which('import')) {
        run('xdotool', ['windowmove', String(w.id), '0', '0']);
        run('xdotool', ['windowraise', String(w.id)]);
        await sleep(900);
        const shot = path.join(OUT_DIR, file);
        run('import', ['-window', String(w.id), shot], { timeout: 20000 });
        const ok = fs.existsSync(shot) && fs.statSync(shot).size > 3000;
        note(`${label} 面板截图`, ok, ok ? `${file} (${fs.statSync(shot).size} B)` : 'import 失败');
      }
    }
  } finally {
    if (!KEEP) {
      cleanup();
      await sleep(1000);
      try {
        fs.rmSync(TMP, { recursive: true, force: true });
      } catch {
        /* 文件可能还被占着 */
      }
    }
  }

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n==== 四面板实测 ${failed.length === 0 ? '通过' : '失败'}：${checks.length - failed.length}/${checks.length} ====`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('[x] 脚本自身出错：', e);
  process.exit(1);
});
