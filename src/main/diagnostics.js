'use strict';

/**
 * 诊断数据源 —— 给「系统状态 / 软件日志 / 软件状态」三个独立面板和主界面的遥测栏喂数据。
 *
 * 走 Node 内置能力（os / fs / process），不引第三方依赖；Windows 网速计数用系统自带的
 * netstat -e，Linux 用 /proc/net/dev，个别字段取不到就返回 null，前端显示「—」。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { execFileSync } = require('child_process');
const { LOG_DIR } = require('./paths');

const MAX_TAIL_BYTES = 256 * 1024;

const state = {
  lastNet: null,
  lastNetAt: 0,
  lastCpu: null,
  lastCpuAt: 0,
  lastCpuTimes: null,
  lastCpuTimesAt: 0,
};

function safe(fn, fallback = null) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * 解析 Windows `netstat -e` 的字节累计值。
 * 英文：Bytes <received> <sent>；中文：字节 <received> <sent>。
 */
function parseNetstatBytes(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/);
  const header = lines.findIndex((line) => /Received\s+Sent/i.test(line));
  const start = header >= 0 ? header + 1 : 0;
  for (let i = start; i < lines.length; i += 1) {
    const parts = lines[i].trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 3 && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
      return { rx: Number(parts[1]), tx: Number(parts[2]) };
    }
    if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
      return { rx: Number(parts[0]), tx: Number(parts[1]) };
    }
  }
  const m = raw.match(/(?:Bytes|字节)\s+(\d+)\s+(\d+)/i);
  return m ? { rx: Number(m[1]), tx: Number(m[2]) } : null;
}

/** 读取所有非 lo 网卡的累计收发字节（Linux: /proc/net/dev，Windows: netstat -e）。取不到返回 null。 */
function readNetCounters() {
  if (process.platform === 'win32') {
    return safe(() => {
      const systemNetstat = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netstat.exe');
      const output = execFileSync(fs.existsSync(systemNetstat) ? systemNetstat : 'netstat.exe', ['-e'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000,
      });
      return parseNetstatBytes(output);
    });
  }
  return safe(() => {
    const text = fs.readFileSync('/proc/net/dev', 'utf8');
    let rx = 0;
    let tx = 0;
    for (const line of text.split('\n')) {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const name = line.slice(0, idx).trim();
      if (!name || name === 'lo') continue;
      const nums = line
        .slice(idx + 1)
        .trim()
        .split(/\s+/)
        .map(Number);
      if (nums.length < 9) continue;
      rx += nums[0] || 0;
      tx += nums[8] || 0;
    }
    return { rx, tx };
  });
}

/** os.cpus() 的累计时间，用来算整机 CPU 使用率（Windows 没有 os.loadavg）。 */
function readCpuTimes() {
  return safe(() => {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus() || []) {
      const t = cpu.times || {};
      const i = Number(t.idle) || 0;
      idle += i;
      total +=
        i +
        (Number(t.user) || 0) +
        (Number(t.nice) || 0) +
        (Number(t.sys) || 0) +
        (Number(t.irq) || 0);
    }
    return { idle, total };
  });
}

function systemCpuPercent() {
  const now = Date.now();
  const times = readCpuTimes();
  const prev = state.lastCpuTimes;
  const prevAt = state.lastCpuTimesAt;
  state.lastCpuTimes = times;
  state.lastCpuTimesAt = now;
  if (!times || !prev || !prevAt) return 0;
  if (now - prevAt <= 0) return 0;
  const totalDelta = times.total - prev.total;
  const idleDelta = times.idle - prev.idle;
  if (totalDelta <= 0) return 0;
  return Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100));
}

function readDisk(target) {
  return safe(() => {
    const resolved = path.resolve(target);
    const st = fs.statfsSync(target);
    const bsize = Number(st.bsize || st.frsize || 4096);
    return {
      total: Number(st.blocks) * bsize,
      free: Number(st.bavail ?? st.bfree) * bsize,
      mount: path.parse(resolved).root || '/',
    };
  });
}

/**
 * 进程 CPU：两次采样之间 cpuUsage 的差值 ÷ 墙钟时间，再按核数归一到 0~100。
 * （os.loadavg 在 Windows 上恒为 0，所以这里不用它当唯一来源。）
 */
function processCpuPercent(cores = 1) {
  const now = Date.now();
  const usage = process.cpuUsage();
  const prev = state.lastCpu;
  const prevAt = state.lastCpuAt;
  state.lastCpu = usage;
  state.lastCpuAt = now;
  if (!prev || !prevAt) return 0;
  const elapsedMs = now - prevAt;
  if (elapsedMs <= 0) return 0;
  const usedMs = (usage.user - prev.user + (usage.system - prev.system)) / 1000;
  return Math.max(0, Math.min(100, (usedMs / elapsedMs / Math.max(1, cores)) * 100));
}

function netRates() {
  const counters = readNetCounters();
  const now = Date.now();
  if (!counters) return { rxBps: null, txBps: null, rxTotal: null, txTotal: null };
  const prev = state.lastNet;
  const dt = (now - state.lastNetAt) / 1000;
  state.lastNet = counters;
  state.lastNetAt = now;
  if (!prev || dt <= 0) {
    return { rxBps: 0, txBps: 0, rxTotal: counters.rx, txTotal: counters.tx };
  }
  return {
    rxBps: Math.max(0, Math.round((counters.rx - prev.rx) / dt)),
    txBps: Math.max(0, Math.round((counters.tx - prev.tx) / dt)),
    rxTotal: counters.rx,
    txTotal: counters.tx,
  };
}

/**
 * 一次采样：CPU / 内存 / 磁盘 / 网络 / 进程。
 * 第一次调用时速率为 0，之后按两次调用的时间差算；前端 1~2 秒调一次即可。
 */
function sample({ dataDir } = {}) {
  const mem = process.memoryUsage();
  const total = os.totalmem();
  const free = os.freemem();
  const cpus = os.cpus();
  const disk = readDisk(dataDir || LOG_DIR || process.cwd());
  const netStats = netRates();
  const load = safe(() => os.loadavg(), [0, 0, 0]);
  const cores = cpus.length || 1;
  const load1 = process.platform === 'win32' ? null : Number(load[0] || 0);
  const procCpu = Number(processCpuPercent(cores).toFixed(1));
  const cpuPercent = Number(systemCpuPercent().toFixed(1));
  return {
    at: Date.now(),
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    cores,
    model: cpus[0]?.model || '',
    load1,
    loadPercent: load1 == null ? 0 : Math.min(100, Math.round((load1 / cores) * 100)),
    cpuPercent,
    memTotal: total,
    memFree: free,
    memUsedPercent: total ? Math.round(((total - free) / total) * 100) : 0,
    proc: {
      pid: process.pid,
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
      external: mem.external,
      uptimeSec: Math.round(process.uptime()),
      cpuPercent: procCpu,
    },
    disk,
    net: netStats,
    osUptimeSec: Math.round(os.uptime()),
  };
}

/** 读日志尾部 N 行（只读文件末尾 MAX_TAIL_BYTES，避免把 5 MB 日志整个读进来）。 */
function tailLog(lines = 200, file = path.join(LOG_DIR, 'launcher.log')) {
  const count = Math.max(1, Math.min(2000, Number(lines) || 200));
  return safe(
    () => {
      const stat = fs.statSync(file);
      const start = Math.max(0, stat.size - MAX_TAIL_BYTES);
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(stat.size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        const text = buf.toString('utf8');
        const all = text.split('\n');
        if (start > 0) all.shift(); // 第一行可能被截断
        const picked = all.filter(Boolean).slice(-count);
        return {
          file,
          size: stat.size,
          mtime: stat.mtimeMs,
          truncated: start > 0,
          lines: picked.map((rawLine) => {
            const line = rawLine.replace(/\r$/, '');
            const m = line.match(/^\[([^\]]+)\]\s*\[([A-Z]+)\]\s*(.*)$/);
            if (m) return { time: m[1], level: m[2].toLowerCase(), text: m[3] };
            // 游戏日志： [22:27:06] [main/INFO] [logger]: ...
            const g = line.match(/^\[([^\]]+)\]\s+\[[^\]]*?([A-Z]+)\]\s*(.*)$/i);
            if (g) return { time: g[1], level: g[2].toLowerCase(), text: g[3] };
            return { time: '', level: 'raw', text: line };
          }),
        };
      } finally {
        fs.closeSync(fd);
      }
    },
    { file, size: 0, mtime: 0, truncated: false, lines: [], error: '读不到日志文件' }
  );
}

/** TCP 握手耗时，用来在联机页给「直连地址」量延迟。 */
function tcpProbe(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const socket = new net.Socket();
    const done = (ok, error) => {
      if (settled) return;
      settled = true;
      const ms = Number((process.hrtime.bigint() - started) / 1000000n);
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      resolve({ ok, ms, host, port, error: error || null, at: Date.now() });
    };
    socket.setTimeout(Math.max(200, Math.min(15000, timeoutMs)));
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false, 'timeout'));
    socket.once('error', (e) => done(false, e.code || e.message));
    try {
      socket.connect(Number(port), host);
    } catch (e) {
      done(false, e.code || e.message);
    }
  });
}


/* ────────────────────────────────────────────────────────────
   Minecraft 状态握手 + TUN 自证
   ────────────────────────────────────────────────────────────
   为什么要有这一段：本机装了 Clash TUN（mihomo）之后，任何出向 TCP 的 SYN 都被
   本地 TUN 直接回 SYN-ACK —— `nc -z` / 单纯 connect 成功**没有区分力**，
   连 198.51.100.1 这种全球不可路由地址都会「连上」。
   所以「这个服务器通不通」不能看 connect，要真的跟它完成一次 Minecraft 状态握手，
   拿到 JSON（版本/MOTD/在线人数）才算数；同时先跑一次 TUN 自证，把结论标清楚。
*/

/** Varint 编码（Minecraft 协议） */
function encodeVarint(value) {
  let v = Number(value) | 0;
  const bytes = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

/** 从 Buffer 里读一个 Varint；数据不够返回 null */
function decodeVarint(buf, offset = 0) {
  let value = 0;
  let shift = 0;
  for (let i = 0; i < 5; i += 1) {
    if (offset + i >= buf.length) return null;
    const b = buf[offset + i];
    value |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: value >>> 0, size: i + 1 };
    shift += 7;
  }
  return null;
}

/** 拼一条 status 请求：handshake + status request */
function buildStatusRequest(host, port, protocol = 767) {
  const hostBuf = Buffer.from(String(host), 'utf8');
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(Number(port) || 25565);
  const handshakeBody = Buffer.concat([
    encodeVarint(0x00), // packet id
    encodeVarint(protocol),
    encodeVarint(hostBuf.length),
    hostBuf,
    portBuf,
    encodeVarint(1), // next state = status
  ]);
  const handshake = Buffer.concat([encodeVarint(handshakeBody.length), handshakeBody]);
  const request = Buffer.from([0x01, 0x00]); // length=1, packet id=0
  return Buffer.concat([handshake, request]);
}

/** 解析服务器返回的 status JSON；数据不完整返回 null */
function parseStatusResponse(buf) {
  const lenField = decodeVarint(buf, 0);
  if (!lenField) return null;
  if (buf.length < lenField.size + lenField.value) return null;
  const body = buf.subarray(lenField.size, lenField.size + lenField.value);
  const idField = decodeVarint(body, 0);
  if (!idField || idField.value !== 0x00) return null;
  const strLen = decodeVarint(body, idField.size);
  if (!strLen) return null;
  const start = idField.size + strLen.size;
  if (body.length < start + strLen.value) return null;
  let text;
  try {
    text = body.subarray(start, start + strLen.value).toString('utf8');
  } catch {
    return null;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const motdRaw = data?.description;
  const motd =
    typeof motdRaw === 'string'
      ? motdRaw
      : [motdRaw?.text, ...(motdRaw?.extra || []).map((e) => e?.text)].filter(Boolean).join('');
  return {
    version: data?.version?.name || '',
    protocol: data?.version?.protocol ?? null,
    motd: String(motd || '').replace(/§./g, '').slice(0, 120),
    players: {
      online: Number(data?.players?.online ?? 0),
      max: Number(data?.players?.max ?? 0),
      names: Array.isArray(data?.players?.sample) ? data.players.sample.map((p) => p?.name).filter(Boolean).slice(0, 20) : [],
    },
  };
}

/** 真的跟服务器握手一次状态，拿到 JSON 才算它活着 */
function mcStatus(host, port, timeoutMs = 3000, protocol = 767) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    let buf = Buffer.alloc(0);
    const socket = new net.Socket();
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      const ms = Number((process.hrtime.bigint() - started) / 1000000n);
      resolve({ host, port, ms, ...payload });
    };
    socket.setTimeout(Math.max(300, Math.min(15000, timeoutMs)));
    socket.once('connect', () => {
      try {
        socket.write(buildStatusRequest(host, port, protocol));
      } catch (e) {
        finish({ ok: false, error: e.message });
      }
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > 64 * 1024) return finish({ ok: false, error: '响应过大（不是标准状态包）' });
      const parsed = parseStatusResponse(buf);
      if (parsed) finish({ ok: true, ...parsed });
    });
    socket.once('timeout', () => finish({ ok: false, error: 'timeout', silent: true }));
    socket.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
    // 对端在我们拿到完整包之前就把连接关了：要落定，不能一直等
    socket.once('close', () => finish({ ok: false, error: 'closed' }));
    try {
      socket.connect(Number(port), host);
    } catch (e) {
      finish({ ok: false, error: e.code || e.message });
    }
  });
}

/**
 * TUN 自证：拿一个**全球不可路由**的地址做靶，连上了就说明出向 TCP 被本地 TUN 接管了。
 * 198.51.100.0/24（TEST-NET-2）与 192.0.2.0/24（TEST-NET-1）永远不该有服务在听。
 */
let _tunCache = { at: 0, result: null };

async function tunSelfTest({ probe = tcpProbe, targets = ['198.51.100.1', '192.0.2.1'], port = 9 } = {}) {
  if (!probe) probe = tcpProbe;
  const evidence = [];
  for (const target of targets) {
    const res = await probe(target, port, 1200);
    evidence.push({ target, port, connected: Boolean(res.ok), ms: res.ms ?? null, error: res.error || null });
    if (res.ok) {
      return {
        hijacked: true,
        at: Date.now(),
        evidence,
        hint: '不可路由地址也能「连上」→ 出向 TCP 被本地 TUN/透明代理接管；端口与延迟结论不可信',
      };
    }
  }
  return { hijacked: false, at: Date.now(), evidence, hint: '' };
}

async function tunSelfTestCached(opts) {
  if (_tunCache.result && Date.now() - _tunCache.at < 60 * 1000) return _tunCache.result;
  const result = await tunSelfTest(opts);
  _tunCache = { at: Date.now(), result };
  return result;
}

/**
 * 「这台服务器活着吗」的统一入口：
 *   verdict = alive-mc（真握手拿到 JSON）| tcp-open-no-mc（连上了但不说 MC 协议）
 *           | unreachable（连不上）
 * 并附 tun 自证，界面必须把 tun.hijacked 一起显示，免得把假阳性当真。
 */
async function probeServer(host, port, { timeoutMs = 3000, tun } = {}) {
  const tunResult = tun || (await tunSelfTestCached());
  const tcp = await tcpProbe(host, port, timeoutMs);
  let mc = null;
  if (tcp.ok) mc = await mcStatus(host, port, Math.max(1500, timeoutMs));
  const verdict = mc?.ok ? 'alive-mc' : tcp.ok ? 'tcp-open-no-mc' : 'unreachable';
  return { at: Date.now(), host, port, verdict, tun: tunResult, tcp, mc };
}

module.exports = {
  sample,
  tailLog,
  tcpProbe,
  mcStatus,
  probeServer,
  tunSelfTest,
  tunSelfTestCached,
  encodeVarint,
  decodeVarint,
  buildStatusRequest,
  parseStatusResponse,
  readNetCounters,
  parseNetstatBytes,
  readDisk,
};
