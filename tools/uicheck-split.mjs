/**
 * 拆窗验收：证明「主窗 / 遥测 / 日志流」是三个真的独立窗口（不是画在一张里的区块）。
 *
 * 做法（都是真证据，不看代码猜）：
 *   1. 起打包产物（独立 --user-data，避免撞上用户正开的实例的 single-instance 锁）；
 *   2. 走 CDP（--remote-debugging-port）在真渲染进程里点「遥测」「日志流」两个按钮；
 *   3. 用 `xdotool search`（不加 --onlyvisible）+ `xprop -id … WM_NAME` 数窗口、验标题；
 *   4. 截图整块屏幕，留档给人看布局。
 *
 * 退出码：0 = 三窗俱在且标题对；1 = 失败；2 = 环境缺件。
 *
 *   node tools/uicheck-split.mjs [--mode packaged|dev] [--keep]
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const MODE = args.find((a) => a.startsWith('--mode='))?.split('=')[1] || (args.includes('--mode') ? args[args.indexOf('--mode') + 1] : 'packaged');
const KEEP = args.includes('--keep');
const DISPLAY = process.env.DISPLAY || ':96';
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-split-'));
const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function which(bin) {
  return spawnSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).status === 0;
}

function run(cmd, argv, opts = {}) {
  const res = spawnSync(cmd, argv, {
    encoding: 'utf8',
    timeout: opts.timeout || 8000,
    env: { ...process.env, DISPLAY },
  });
  return { code: res.status, out: (res.stdout || '').trim(), err: (res.stderr || '').trim() };
}

/** 进程活着 = kill(pid,0) 返 0 或抛 EPERM；只有 ESRCH 算不在（规矩 ⑩） */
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

/** 所有窗口（含最小化的，不加 --onlyvisible）→ [{id, title}] */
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
    const timer = setTimeout(() => reject(new Error('CDP 超时')), 8000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id === 1) {
        clearTimeout(timer);
        resolve(msg.result);
      }
    });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  ws.close();
  return result;
}

async function main() {
  const checks = [];
  const note = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
    console.log(`${ok ? '[ok]' : '[x] '} ${name}${detail ? ` —— ${detail}` : ''}`);
  };

  if (!which('xdotool') || !which('xprop')) {
    console.error('[x] 需要 xdotool 与 xprop');
    process.exit(2);
  }

  // 自己的 Xvfb；已有 DISPLAY 就直接用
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

  const env = {
    ...process.env,
    DISPLAY,
    AUROSTRAND_DISABLE_GPU: '1',
    AUROSTRAND_LOCAL_DIR: path.join(TMP, 'local'),
    AUROSTRAND_DATA_DIR: path.join(TMP, 'data'),
  };
  // 验收时要给每个窗单独截图：被遮挡的窗 Chromium 会停止重绘，截出来只有半张。
  // 这两个 feature 关掉遮挡节流（只在这个验收进程里加，不影响正常使用）。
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

  const procs = [app];
  if (xvfb) procs.push(xvfb);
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
    // 等 CDP 起来并拿到 deck 页面
    let target = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const list = await cdpTargets();
        target = list.find((t) => /deck\.html|index\.html/.test(t.url)) || list[0] || null;
        if (target?.webSocketDebuggerUrl) break;
      } catch {
        /* 还没起来 */
      }
      await sleep(400);
    }
    if (!target?.webSocketDebuggerUrl) {
      note('CDP 连上主页面', false, `日志见 ${logFile}`);
      console.error(fs.readFileSync(logFile, 'utf8').split('\n').slice(-12).join('\n'));
      cleanup();
      process.exit(1);
    }
    note('CDP 连上主页面', true, target.url.split('/').pop());

    note('进程在', alive(app.pid), `pid=${app.pid}`);

    const before = listWindows().filter((w) => /Aurostrand/.test(w.title));
    note('起始只有主窗', before.length === 1, before.map((w) => w.title).join(' | '));

    // 真点按钮：遥测 / 日志流
    const click = await evaluate(
      target.webSocketDebuggerUrl,
      `(() => {
        const t = document.querySelector('#panel-tele-btn');
        const r = document.querySelector('#panel-trace-btn');
        if (!t || !r) return 'missing:' + [t ? 'ok' : 'tele', r ? 'ok' : 'trace'].join(',');
        t.click(); r.click();
        return 'clicked';
      })()`
    );
    note('点了「遥测」「日志流」两个按钮', click?.result?.value === 'clicked', String(click?.result?.value));

    // 等三个窗口都在、且标题都「稳定」：
    // 窗口刚建出来时标题还是 panel.html 里的默认值（「面板 · Aurostrand」），
    // 要等渲染进程 boot() 把 document.title 改写成「遥测 · …」/「日志流 · …」才算数。
    let wins = [];
    const winDeadline = Date.now() + 20000;
    while (Date.now() < winDeadline) {
      wins = listWindows().filter((w) => /Aurostrand/.test(w.title));
      const t = wins.map((w) => w.title);
      const ready =
        t.some((x) => /Aurostrand · DECK/.test(x)) && t.some((x) => /^进程遥测/.test(x)) && t.some((x) => /^游戏日志/.test(x));
      if (ready) break;
      await sleep(400);
    }

    const titles = wins.map((w) => w.title);
    const hasMain = titles.some((t) => /Aurostrand · DECK/.test(t));
    const hasTele = titles.some((t) => /^进程遥测/.test(t));
    const hasTrace = titles.some((t) => /^游戏日志/.test(t));

    note('主窗（功能区 + 主区）在', hasMain, titles.find((t) => /DECK/.test(t)) || '—');
    note('「遥测」是独立窗口', hasTele, titles.find((t) => /^进程遥测/.test(t)) || '—');
    note('「日志流」是独立窗口', hasTrace, titles.find((t) => /^游戏日志/.test(t)) || '—');
    note('窗口数 = 3（不是一块面板里分区块）', wins.length === 3, `${wins.length} 个：${titles.join(' | ')}`);

    // 主窗里不该再有遥测竖条/底部日志流
    const leftover = await evaluate(
      target.webSocketDebuggerUrl,
      `JSON.stringify({
        tele: document.querySelectorAll('.deck-tele').length,
        ticker: document.querySelectorAll('.deck-ticker').length,
        teleWinButtons: document.querySelectorAll('[data-panel="tele"],[data-panel="trace"]').length
      })`
    );
    let parsed = {};
    try {
      parsed = JSON.parse(leftover?.result?.value || '{}');
    } catch {
      parsed = {};
    }
    note('主窗里已无遥测竖条', parsed.tele === 0, `deck-tele=${parsed.tele}`);
    note('主窗里已无底部日志流', parsed.ticker === 0, `deck-ticker=${parsed.ticker}`);
    note('主窗保留了开窗入口', parsed.teleWinButtons >= 2, `入口按钮 ${parsed.teleWinButtons} 个`);

    // 逐窗取证：Map State 必须是 IsViewable（建了窗但没映射 = 用户看不到，等于没拆），
    // 再各自截一张，避免「整屏抓图抓不到独立窗」这种合成时序坑。
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const parseState = (id) => {
      const res = run('xwininfo', ['-id', String(id)]);
      return { state: /Map State:\s*(\w+)/.exec(res.out)?.[1] || 'unknown', out: res.out };
    };
    const pick = (re) => wins.find((w) => re.test(w.title)) || null;
    const targets = [
      ['main', /Aurostrand · DECK/, 'split-main-latest.png'],
      ['tele', /^进程遥测/, 'split-tele-latest.png'],
      ['trace', /^游戏日志/, 'split-trace-latest.png'],
    ];
    for (const [label, re, file] of targets) {
      const w = pick(re);
      if (!w) {
        note(`${label} 窗口可截图`, false, '没找到窗口');
        continue;
      }
      const st = parseState(w.id);
      note(`${label} 窗口已映射（IsViewable）`, st.state === 'IsViewable', `id=${w.id} state=${st.state}`);
      if (which('import')) {
        // 抬到最上层再截，等一帧重绘；Xvfb 里没有窗口管理器，windowactivate 不可用，只能 raise。
        run('xdotool', ['windowraise', String(w.id)]);
        await sleep(900);
        const shot = path.join(OUT_DIR, file);
        run('import', ['-window', String(w.id), shot], { timeout: 20000 });
        const ok = fs.existsSync(shot) && fs.statSync(shot).size > 3000;
        note(`${label} 窗口截图`, ok, ok ? `${file}` : 'import 失败');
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
  console.log(`\n==== 拆窗验收 ${failed.length === 0 ? '通过' : '失败'}：${checks.length - failed.length}/${checks.length} ====`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('[x] 脚本自身出错：', e);
  process.exit(1);
});
