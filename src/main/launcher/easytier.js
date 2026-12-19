'use strict';

/**
 * EasyTier 集成 —— 把「虚拟局域网」做成启动器里的一等公民，而不是让用户自己去点 exe。
 *
 * 设计取舍：
 *  - 不随包内置二进制：EasyTier 各平台产物几十 MB，且升级频繁。启动器只负责
 *    ①找到它 ②按房间参数拉起 ③把状态/延迟读回来 ④退出时收干净。
 *  - 二进制放在 `tools/easytier/`（与 aria2 / zerotier / tailscale 同一个约定），
 *    文件名 `easytier-core`（Linux/macOS）或 `easytier-core.exe`（Windows），
 *    也接受 `easytier/easytier-core-<三连>` 这种分平台目录。
 *  - 没装的时候不报错：available=false，把「放哪儿」直接告诉界面，用户自己决定装不装。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { BASE_DIR } = require('../paths');

const EXE = process.platform === 'win32' ? 'easytier-core.exe' : 'easytier-core';
const CLI = process.platform === 'win32' ? 'easytier-cli.exe' : 'easytier-cli';

const runtime = {
  child: null,
  opts: null,
  startedAt: 0,
  version: null,
  probed: false,
  available: false,
  corePath: '',
  cliPath: '',
  lastError: '',
};

function candidateDirs() {
  const dirs = [
    path.join(BASE_DIR, 'tools', 'easytier'),
    path.join(BASE_DIR, 'tools', 'easytier', `${process.platform}-${process.arch}`),
    path.join(BASE_DIR, 'tools', 'easytier', process.platform),
  ];
  if (process.resourcesPath) {
    dirs.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'tools', 'easytier'));
    dirs.push(path.join(process.resourcesPath, 'tools', 'easytier'));
  }
  return dirs;
}

/** 先看约定目录，再退回 PATH（用户自己 apt/pacman 装过的情况）。 */
function locate() {
  for (const dir of candidateDirs()) {
    const core = path.join(dir, EXE);
    const cli = path.join(dir, CLI);
    if (fs.existsSync(core)) return { core, cli: fs.existsSync(cli) ? cli : '', from: 'bundled' };
  }
  return { core: EXE, cli: CLI, from: 'path' };
}

function run(cmd, args, { timeout = 2500 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    let child;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child?.kill();
      } catch {
        /* ignore */
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, code: -1, out, err: err || 'timeout' }), timeout);
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      return finish({ ok: false, code: -1, out: '', err: e.message });
    }
    child.stdout?.on('data', (d) => {
      out += d.toString();
    });
    child.stderr?.on('data', (d) => {
      err += d.toString();
    });
    child.once('error', (e) => finish({ ok: false, code: -1, out, err: e.message }));
    child.once('close', (code) => finish({ ok: code === 0, code, out, err }));
    return undefined;
  });
}

async function detect(force = false) {
  if (runtime.probed && !force) {
    return { available: runtime.available, corePath: runtime.corePath, cliPath: runtime.cliPath, version: runtime.version };
  }
  const found = locate();
  runtime.probed = true;
  runtime.corePath = found.core;
  runtime.cliPath = found.cli;
  const probe = await run(found.core, ['--version'], { timeout: 2000 });
  const text = `${probe.out}${probe.err}`.trim();
  runtime.available = probe.ok || /easytier/i.test(text);
  runtime.version = runtime.available ? (text.split('\n')[0] || '').slice(0, 120) : '';
  runtime.lastError = runtime.available ? '' : text.slice(0, 200) || '未找到 easytier-core';
  return { available: runtime.available, corePath: runtime.corePath, cliPath: runtime.cliPath, version: runtime.version };
}

/**
 * 把房间参数翻译成命令行（纯函数，测试直接盯这里）。
 * 房间码的约定：`networkName` = 房间名，`networkSecret` = 房间密码；
 * 两者都由用户在联机页填，不内置公共网络，避免「默认所有人都进同一个网」。
 */
function buildArgs(options = {}) {
  const name = String(options.networkName || '').trim();
  const secret = String(options.networkSecret || '').trim();
  if (!name) throw new Error('房间名不能为空');
  if (name.length > 64) throw new Error('房间名最长 64 个字符');
  if (secret && secret.length > 64) throw new Error('房间密码最长 64 个字符');
  const args = ['--network-name', name];
  if (secret) args.push('--network-secret', secret);
  const peers = (Array.isArray(options.peers) ? options.peers : [])
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .map((p) => (/^\w+:\/\//.test(p) ? p : `tcp://${p}`));
  const peerList = peers.length ? peers : ['tcp://public.easytier.cn:11010'];
  for (const peer of peerList) args.push('-p', peer);
  if (options.ipv4) args.push('--ipv4', String(options.ipv4));
  if (options.dhcp) args.push('--dhcp');
  if (options.noTun) args.push('--no-tun');
  if (options.mtu) args.push('--mtu', String(Number(options.mtu) || 1380));
  if (options.latencyFirst) args.push('--latency-first');
  if (options.relayAll) args.push('--relay-all-peer-rpc');
  if (options.listeners) {
    for (const l of String(options.listeners).split(',').map((s) => s.trim()).filter(Boolean)) {
      args.push('-l', l);
    }
  }
  return args;
}

function status() {
  const running = Boolean(runtime.child && runtime.child.exitCode === null && !runtime.child.killed);
  return {
    available: runtime.available,
    corePath: runtime.corePath,
    cliPath: runtime.cliPath,
    version: runtime.version,
    running,
    pid: running ? runtime.child.pid : null,
    startedAt: running ? runtime.startedAt : 0,
    options: runtime.opts,
    lastError: runtime.lastError,
    installHint: `把 easytier-core（Windows 是 easytier-core.exe）和 easytier-cli 放进 ${path.join(
      BASE_DIR,
      'tools',
      'easytier'
    )}`,
  };
}

async function start(options = {}, { logger } = {}) {
  await detect();
  if (!runtime.available) {
    const info = status();
    throw new Error(`没找到 EasyTier 二进制。${info.installHint}`);
  }
  if (status().running) return status();
  const args = buildArgs(options);
  const child = spawn(runtime.corePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  runtime.child = child;
  runtime.opts = { ...options, networkSecret: options.networkSecret ? '***' : '' };
  runtime.startedAt = Date.now();
  const pipe = (stream, level) => {
    stream?.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) logger?.[level]?.(`[easytier] ${text.slice(0, 500)}`);
    });
  };
  pipe(child.stdout, 'info');
  pipe(child.stderr, 'warn');
  child.once('exit', (code, signal) => {
    logger?.info?.(`[easytier] 退出 code=${code} signal=${signal || ''}`);
    runtime.child = null;
    runtime.startedAt = 0;
  });
  child.once('error', (e) => {
    runtime.lastError = e.message;
    logger?.error?.(`[easytier] 启动失败：${e.message}`);
    runtime.child = null;
  });
  return status();
}

async function stop() {
  const child = runtime.child;
  if (!child) return status();
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  runtime.child = null;
  runtime.startedAt = 0;
  return status();
}

/** 读对端表（能解析就解析，解析不了把原始文本带回去，界面自己决定怎么显示）。 */
async function peers() {
  await detect();
  if (!runtime.cliPath) return { ok: false, peers: [], raw: '', error: '没有 easytier-cli，无法读对端' };
  const res = await run(runtime.cliPath, ['peer'], { timeout: 3000 });
  const raw = `${res.out}${res.err}`.trim();
  const list = [];
  for (const line of res.out.split('\n')) {
    const m = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)\s+(\d+)\s*(?:ms)?/);
    if (m) list.push({ ip: m[1], hostname: m[2], latencyMs: Number(m[3]) });
  }
  return { ok: res.ok, peers: list, raw: raw.slice(0, 4000), error: res.ok ? '' : raw.slice(0, 200) };
}

/** 进程退出前收尾（index.js 会调）。 */
function dispose() {
  try {
    runtime.child?.kill();
  } catch {
    /* ignore */
  }
  runtime.child = null;
}

module.exports = { detect, buildArgs, start, stop, status, peers, dispose, candidateDirs, runtime };
