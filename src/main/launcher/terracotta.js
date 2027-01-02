'use strict';

/**
 * 陶瓦联机（Terracotta）集成。
 *
 * 陶瓦联机是开源的 Minecraft 联机工具（AGPL-3.0-or-later，附例外），基于 EasyTier。
 * 我们随包带**未修改的官方二进制**，按官方 AGPL 例外第 1 条（打包未修改二进制）
 * 与第 2 条（经官方 HTTP API 驱动，并在界面明显处标注版权）集成，不改它的代码。
 *
 * 工作方式（见 https://burningtnt.github.io/Terracotta/http-api/）：
 *   - 启动：`terracotta --hmcl <file>`（集成模式），HTTP 服务就绪后把 `{"port":N}`
 *     原子写进 <file>；服务只监听 127.0.0.1。
 *   - GET /meta、GET /state（state/index/room/profiles/url…）。
 *   - 房主：GET /state/scanning?player=… （陶瓦会自动扫描本机 Minecraft 局域网端口）。
 *   - 房客：GET /state/guesting?room=<邀请码>&player=…
 *   - 返回待机：GET /state/ide；退出：GET /panic?peaceful=true。
 *
 * 二进制位置：resources/app.asar.unpacked/tools/terracotta/terracotta[.exe]，
 * 也接受 <数据根>/tools/terracotta/ 与 PATH。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const platform = require('../platform');
const { BASE_DIR } = require('../paths');

const EXE = platform.isWin ? 'terracotta.exe' : 'terracotta';

const INFO = {
  name: '陶瓦联机（Terracotta）',
  version: 'v0.4.2',
  license: 'AGPL-3.0-or-later',
  author: 'Burning_TNT',
  source: 'https://github.com/burningtnt/Terracotta',
};

const runtime = {
  child: null,
  port: 0,
  baseUrl: '',
  meta: null,
  portFile: '',
  stderrTail: '',
  starting: null,
  lastError: '',
};

function candidatePaths() {
  const list = [];
  const push = (p) => {
    if (p && !list.includes(p)) list.push(p);
  };
  if (process.resourcesPath) {
    push(path.join(process.resourcesPath, 'app.asar.unpacked', 'tools', 'terracotta', EXE));
    push(path.join(process.resourcesPath, 'tools', 'terracotta', EXE));
  }
  push(path.join(BASE_DIR, 'tools', 'terracotta', EXE));
  push(path.join(BASE_DIR, 'tools', 'terracotta', `${platform.platform}-${process.arch}`, EXE));
  return list;
}

/** 找随包 / 数据根 / PATH 里的 terracotta（不运行它） */
function detect() {
  for (const p of candidatePaths()) {
    try {
      if (fs.statSync(p).isFile()) return { available: true, path: p, from: 'bundled' };
    } catch {
      /* 继续找 */
    }
  }
  const onPath = platform.findOnPath('terracotta');
  if (onPath) return { available: true, path: onPath, from: 'path' };
  return { available: false, path: '', from: '' };
}

/** 只允许访问本机回环地址：陶瓦的 HTTP 接口无鉴权，不能把端口暴露到外边 */
function isLoopbackUrl(url) {
  return /^http:\/\/127\.0\.0\.1:\d{1,5}(\/|$)/.test(String(url || ''));
}

function getJson(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!isLoopbackUrl(url)) {
      resolve({ ok: false, status: 0, data: null, error: '只允许访问本机 127.0.0.1' });
      return;
    }
    let req;
    try {
      req = http.get(url, { timeout: timeoutMs }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => {
          body += d;
          if (body.length > 4 * 1024 * 1024) req.destroy(new Error('响应过大'));
        });
        res.on('end', () => {
          let data = null;
          try {
            data = JSON.parse(body);
          } catch {
            data = null;
          }
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data, raw: body.slice(0, 2000) });
        });
      });
      req.on('timeout', () => req.destroy(new Error('请求超时')));
      req.on('error', (e) => resolve({ ok: false, status: 0, data: null, error: e.message }));
    } catch (e) {
      resolve({ ok: false, status: 0, data: null, error: e.message });
    }
  });
}

function buildHostUrl(base, { player = '', nodes = [] } = {}) {
  const root = String(base || '').replace(/\/+$/, '');
  const q = new URLSearchParams();
  if (player) q.set('player', player);
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n) q.append('public_nodes', String(n));
  }
  const qs = q.toString();
  return `${root}/state/scanning${qs ? `?${qs}` : ''}`;
}

function buildJoinUrl(base, { room = '', player = '', nodes = [] } = {}) {
  const root = String(base || '').replace(/\/+$/, '');
  const code = String(room || '').trim();
  if (!code) throw new Error('先填陶瓦邀请码');
  const q = new URLSearchParams();
  q.set('room', code);
  if (player) q.set('player', player);
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n) q.append('public_nodes', String(n));
  }
  return `${root}/state/guesting?${q.toString()}`;
}

/** HTTP 客户端：测试可以指到本地假服务，运行时指到 127.0.0.1:<随机端口> */
function createClient(base) {
  const root = String(base || '').replace(/\/+$/, '');
  return {
    meta: () => getJson(`${root}/meta`),
    state: () => getJson(`${root}/state`),
    host: (opts = {}) => getJson(buildHostUrl(root, opts)),
    join: (opts = {}) => getJson(buildJoinUrl(root, opts)),
    reset: () => getJson(`${root}/state/ide`),
    panic: () => getJson(`${root}/panic?peaceful=true`),
  };
}

function portFileFor(pid) {
  return path.join(os.tmpdir(), `aurostrand-terracotta-${pid}.json`);
}

function readPortFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const port = Number(raw && raw.port);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 0;
  } catch {
    return 0;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function alive(child) {
  return Boolean(child && child.exitCode == null && !child.killed);
}

function clearRuntime() {
  runtime.port = 0;
  runtime.baseUrl = '';
  runtime.meta = null;
  runtime.child = null;
  runtime.stderrTail = '';
}

/**
 * 启动陶瓦（集成模式）。已有本进程拉起的实例就直接复用。
 * @returns {Promise<{ok:boolean, running:boolean, port?:number, meta?:object, error?:string, available:boolean}>}
 */
async function start({ timeoutMs = 15000 } = {}) {
  if (runtime.port && runtime.baseUrl) {
    // Windows 版陶瓦会在写端口后派生工作进程并让启动它的子进程退出；
    // 不能只看 runtime.child，必须用 HTTP /meta 判断服务是否还在。
    const probe = await getJson(`${runtime.baseUrl}/meta`, 1500).catch(() => null);
    if (probe && probe.ok) return { ok: true, running: true, available: true, port: runtime.port, meta: runtime.meta };
    clearRuntime();
  }
  if (runtime.starting) return runtime.starting;
  const found = detect();
  if (!found.available) {
    return {
      ok: false,
      available: false,
      running: false,
      error: '没有找到陶瓦联机二进制（应随包放在 tools/terracotta/，或 PATH 里的 terracotta）',
    };
  }
  const run = (async () => {
    const portFile = portFileFor(process.pid);
    try {
      fs.rmSync(portFile, { force: true });
    } catch {
      /* ignore */
    }
    let child;
    try {
      // Linux/macOS：给陶瓦一个按 UID 隔离的 TMPDIR。它默认把锁/日志写进 /tmp/terracotta，
      // 如果别的用户（例如 root 下跑的测试）先建了这个目录，当前用户会写不进去并直接 core dump，
      // 表现就是「陶瓦没有在限定时间内就绪」。Windows 用 %TEMP% 本来按用户隔离，不动。
      const spawnEnv = { ...process.env };
      if (!platform.isWin) {
        const isolate = path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), `aurostrand-terracotta-${typeof process.getuid === 'function' ? process.getuid() : 'u'}`);
        try {
          fs.mkdirSync(isolate, { recursive: true, mode: 0o700 });
          spawnEnv.TMPDIR = isolate;
        } catch {
          /* 建不了就用默认临时目录 */
        }
      }
      child = spawn(found.path, ['--hmcl', portFile], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: spawnEnv,
      });
    } catch (e) {
      return { ok: false, available: true, running: false, error: `启动陶瓦失败：${e.message}` };
    }
    runtime.child = child;
    runtime.portFile = portFile;
    runtime.stderrTail = '';
    child.stderr?.on('data', (d) => {
      runtime.stderrTail = (runtime.stderrTail + d.toString('utf8')).slice(-2000);
    });
    child.on('exit', () => {
      if (runtime.child === child) {
        runtime.child = null;
        // 不在这里清 port/baseUrl：Windows 版陶瓦会 fork 出真正的工作进程，
        // 最早启动的子进程会先退出（exit 0），但 HTTP API 仍然活着。
        // 是否还活着由 status()/ensureStarted() 用 HTTP 探测决定。
      }
    });
    const deadline = Date.now() + timeoutMs;
    let port = 0;
    while (Date.now() < deadline) {
      port = readPortFile(portFile);
      if (port) break;
      if (!alive(child)) break;
      await sleep(150);
    }
    if (!port) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      runtime.child = null;
      return {
        ok: false,
        available: true,
        running: false,
        error: alive(child) ? '陶瓦没有在限定时间内就绪' : `陶瓦启动后立即退出${runtime.stderrTail ? `：${runtime.stderrTail.slice(-300)}` : ''}`,
      };
    }
    const base = `http://127.0.0.1:${port}`;
    const meta = await getJson(`${base}/meta`, 3000);
    if (!meta.ok) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      runtime.child = null;
      return { ok: false, available: true, running: false, error: `陶瓦 HTTP API 没就绪：${meta.error || meta.status || '无响应'}` };
    }
    runtime.port = port;
    runtime.baseUrl = base;
    runtime.meta = meta.data || null;
    // 端口文件用完就删（陶瓦自己已经启动完成）
    try {
      fs.rmSync(portFile, { force: true });
    } catch {
      /* ignore */
    }
    return { ok: true, available: true, running: true, port, meta: runtime.meta, info: INFO };
  })();
  runtime.starting = run;
  try {
    return await run;
  } finally {
    runtime.starting = null;
  }
}

async function ensureStarted() {
  if (runtime.port && runtime.baseUrl) {
    const probe = await getJson(`${runtime.baseUrl}/meta`, 1500).catch(() => null);
    if (probe && probe.ok) return { ok: true };
    clearRuntime();
  }
  return start();
}

async function status() {
  const found = detect();
  const base = { available: found.available, path: found.path, info: INFO };
  if (!found.available) return { ...base, running: false, installHint: '把官方 terracotta 二进制放到 tools/terracotta/ 即可' };
  if (!runtime.port || !runtime.baseUrl) return { ...base, running: false };
  const res = await getJson(`http://127.0.0.1:${runtime.port}/state`, 2000);
  if (!res.ok) {
    return { ...base, running: alive(runtime.child), port: runtime.port, meta: runtime.meta, state: null, error: res.error || `HTTP ${res.status}` };
  }
  return { ...base, running: true, port: runtime.port, meta: runtime.meta, state: res.data };
}

function needBase() {
  if (!runtime.port || !runtime.baseUrl) throw new Error('陶瓦联机还没启动');
  return runtime.baseUrl;
}

/** 房主：开始扫描本机 Minecraft 局域网端口并开房；房间就绪后由 /state 返回 host-ok + 邀请码 */
async function host({ player = '', nodes = [] } = {}) {
  const st = await ensureStarted();
  if (!st.ok) throw new Error(st.error || '陶瓦联机启动失败');
  const res = await createClient(needBase()).host({ player: String(player || '').slice(0, 64), nodes });
  if (!res.ok) throw new Error(res.error || `请求失败（HTTP ${res.status}）`);
  return { ok: true, state: (await createClient(needBase()).state()).data };
}

/** 房客：输入邀请码加入房间 */
async function join({ room = '', player = '', nodes = [] } = {}) {
  const code = String(room || '').trim();
  if (!code) throw new Error('先填陶瓦邀请码');
  const st = await ensureStarted();
  if (!st.ok) throw new Error(st.error || '陶瓦联机启动失败');
  const res = await createClient(needBase()).join({ room: code, player: String(player || '').slice(0, 64), nodes });
  if (res.status === 400) throw new Error('邀请码格式不对，或陶瓦当前不在待机状态（先点「返回待机」）');
  if (!res.ok) throw new Error(res.error || `请求失败（HTTP ${res.status}）`);
  return { ok: true, state: (await createClient(needBase()).state()).data };
}

async function reset() {
  if (!runtime.port) return { ok: true, state: { state: 'waiting', index: 0 } };
  const res = await createClient(needBase()).reset();
  if (!res.ok) throw new Error(res.error || `请求失败（HTTP ${res.status}）`);
  return { ok: true, state: (await createClient(needBase()).state()).data };
}

async function stop() {
  const child = runtime.child;
  const base = runtime.baseUrl;
  if (base) {
    await createClient(base).panic().catch(() => {});
  }
  const deadline = Date.now() + 2500;
  while (alive(child) && Date.now() < deadline) await sleep(100);
  if (alive(child)) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  clearRuntime();
  return { ok: true, running: false };
}

/** 应用退出时调用：同步清理，不让陶瓦成为孤儿进程 */
function dispose() {
  const child = runtime.child;
  const base = runtime.baseUrl;
  if (base) getJson(`${base}/panic?peaceful=true`, 800).catch(() => {});
  if (alive(child)) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  clearRuntime();
}

module.exports = {
  INFO,
  detect,
  start,
  status,
  host,
  join,
  reset,
  stop,
  dispose,
  createClient,
  buildHostUrl,
  buildJoinUrl,
  isLoopbackUrl,
  candidatePaths,
  runtime,
};
