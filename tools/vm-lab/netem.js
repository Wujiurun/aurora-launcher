'use strict';

/**
 * 弱网损伤代理（本地 TCP，用来模拟 tc netem 的效果）。
 *
 * 为什么不用 OpenWrt + tc：这个项目的语音走 WebSocket(TCP)，模拟重点是
 * 「延迟 / 抖动 / 带宽」这三项，用本地代理就能精确控制并复现；
 * 单独起一台 Linux 路由 VM 成本高，且这台宿主的 Hyper-V 家庭版回退后不可用。
 *
 * 用法：
 *   node tools/vm-lab/netem.js --listen=28130 --target=127.0.0.1:25919 \
 *     --delay=150 --jitter=40 --bandwidth=48 --report=data/vm-lab/netem.jsonl
 *
 *   --delay     单向基础延迟（毫秒）
 *   --jitter    额外随机延迟上限（毫秒）
 *   --bandwidth 每方向限速（kbps，0 或省略表示不限）
 *   --stall-every / --stall-for  周期性卡顿（毫秒），模拟弱网打嗝
 *   --report    JSONL 统计文件，每秒一行
 *
 * 统计里 up = 客户端→服务端（上行），down = 服务端→客户端（下行）。
 */

const net = require('net');
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = { delay: 0, jitter: 0, bandwidth: 0, stallEvery: 0, stallFor: 0 };
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const [key, value] = arg.slice(2).split('=');
    const num = Number(value);
    switch (key) {
      case 'listen':
        out.listen = num;
        break;
      case 'target': {
        const [host, port] = String(value).split(':');
        out.targetHost = host || '127.0.0.1';
        out.targetPort = Number(port);
        break;
      }
      case 'delay':
        out.delay = Math.max(0, num || 0);
        break;
      case 'jitter':
        out.jitter = Math.max(0, num || 0);
        break;
      case 'bandwidth':
        out.bandwidth = Math.max(0, num || 0);
        break;
      case 'stall-every':
        out.stallEvery = Math.max(0, num || 0);
        break;
      case 'stall-for':
        out.stallFor = Math.max(0, num || 0);
        break;
      case 'report':
        out.report = String(value || '');
        break;
      case 'label':
        out.label = String(value || '');
        break;
      default:
        break;
    }
  }
  return out;
}

class Pipe {
  constructor({ from, to, delay, jitter, bandwidth, stats, counter, throttle }) {
    this.from = from;
    this.to = to;
    this.delay = delay;
    this.jitter = jitter;
    this.rate = bandwidth > 0 ? (bandwidth * 1024) / 8 : 0; // bytes/ms
    this.stats = stats;
    this.counter = counter;
    this.throttle = throttle;
    this.queue = [];
    this.timer = null;
    this.lastEmit = 0;
    this.closed = false;
    from.on('data', (chunk) => this.push(chunk));
    from.on('end', () => this.finish());
    from.on('error', () => this.finish());
  }

  push(chunk) {
    const now = Date.now();
    let at = now + this.delay + (this.jitter > 0 ? Math.random() * this.jitter : 0);
    if (this.rate > 0) at = Math.max(at, this.lastEmit + chunk.length / this.rate);
    if (this.throttle?.active) at = Math.max(at, this.throttle.until);
    if (this.rate > 0) this.lastEmit = at;
    this.queue.push({ chunk, at });
    this.stats[this.counter] += chunk.length;
    this.stats[`${this.counter}Chunks`] += 1;
    this.drain();
  }

  drain() {
    if (this.timer || this.closed) return;
    const head = this.queue[0];
    if (!head) return;
    const wait = Math.max(0, head.at - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  flush() {
    if (this.closed) return;
    const now = Date.now();
    while (this.queue.length) {
      const head = this.queue[0];
      if (head.at > now) break;
      this.queue.shift();
      if (this.to.writableEnded) break;
      this.to.write(head.chunk);
    }
    this.drain();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = null;
    this.queue.length = 0;
    try {
      this.to.end();
    } catch {
      /* ignore */
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.listen || !opts.targetPort) {
    console.error('用法：node tools/vm-lab/netem.js --listen=28130 --target=127.0.0.1:25919 [--delay=150] [--jitter=40] [--bandwidth=48] [--report=file.jsonl]');
    process.exit(2);
  }
  const reportPath = opts.report ? path.resolve(opts.report) : '';
  if (reportPath) fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  const stats = { up: 0, down: 0, upChunks: 0, downChunks: 0 };
  const throttle = { active: false, until: 0 };
  let connections = 0;

  if (opts.stallEvery > 0) {
    setInterval(() => {
      throttle.active = true;
      throttle.until = Date.now() + opts.stallFor;
      setTimeout(() => {
        throttle.active = false;
      }, opts.stallFor);
    }, opts.stallEvery).unref?.();
  }

  let last = { up: 0, down: 0, upChunks: 0, downChunks: 0, at: Date.now() };
  const report = setInterval(() => {
    const now = Date.now();
    const dt = Math.max(1, now - last.at) / 1000;
    const line = {
      at: new Date(now).toISOString(),
      label: opts.label || '',
      live: connections,
      upBps: Math.round((stats.up - last.up) / dt),
      downBps: Math.round((stats.down - last.down) / dt),
      upChunks: stats.up - last.upChunks,
      downChunks: stats.down - last.downChunks,
      totalUp: stats.up,
      totalDown: stats.down,
      delay: opts.delay,
      jitter: opts.jitter,
      bandwidth: opts.bandwidth,
    };
    last = { up: stats.up, down: stats.down, upChunks: stats.upChunks, downChunks: stats.downChunks, at: now };
    if (reportPath) fs.appendFileSync(reportPath, `${JSON.stringify(line)}\n`);
    else console.log(JSON.stringify(line));
  }, 1000);

  const server = net.createServer((client) => {
    connections += 1;
    client.setNoDelay(true);
    const upstream = net.connect(opts.targetPort, opts.targetHost, () => {
      upstream.setNoDelay(true);
      new Pipe({
        from: client,
        to: upstream,
        delay: opts.delay,
        jitter: opts.jitter,
        bandwidth: opts.bandwidth,
        stats,
        counter: 'up',
        throttle,
      });
      new Pipe({
        from: upstream,
        to: client,
        delay: opts.delay,
        jitter: opts.jitter,
        bandwidth: opts.bandwidth,
        stats,
        counter: 'down',
        throttle,
      });
    });
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => connections = Math.max(0, connections - 1));
    upstream.on('close', () => upstream.destroy());
  });

  server.listen(opts.listen, '127.0.0.1', () => {
    console.error(
      `netem 代理已启动：127.0.0.1:${opts.listen} → ${opts.targetHost}:${opts.targetPort} ` +
        `delay=${opts.delay}ms jitter=${opts.jitter}ms bandwidth=${opts.bandwidth || '不限'}`
    );
  });

  const shutdown = () => {
    clearInterval(report);
    server.close();
    console.error(`netem 汇总：up=${stats.up}B down=${stats.down}B upChunks=${stats.upChunks} downChunks=${stats.downChunks}`);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) main();

module.exports = { parseArgs, Pipe };
