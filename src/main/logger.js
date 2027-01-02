'use strict';

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { LOG_DIR } = require('./paths');

// 以管道方式启动（开发/自动化/父进程关闭了 stdout）时，console 写入会变成 EPIPE。
// 日志不该让主进程崩掉：吞掉 stdout/stderr 的异步错误，写入也做同步保护。
for (const stream of [process.stdout, process.stderr]) {
  try {
    stream?.on?.('error', () => {});
  } catch {
    /* ignore */
  }
}

class Logger extends EventEmitter {
  constructor() {
    super();
    this.file = path.join(LOG_DIR, 'launcher.log');
    this.stream = null;
    this._open();
  }

  _open() {
    try {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      try {
        const stat = fs.statSync(this.file);
        if (stat.size > 5 * 1024 * 1024) {
          fs.renameSync(this.file, path.join(LOG_DIR, `launcher-${Date.now()}.log`));
        }
      } catch {
        /* 文件还不存在 */
      }
      this.stream = fs.createWriteStream(this.file, { flags: 'a' });
      this.stream.on('error', () => {});
    } catch {
      this.stream = null;
    }
  }

  log(level, message, meta) {
    const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${message}${meta ? ` ${safeJson(meta)}` : ''}`;
    if (this.stream) {
      try {
        this.stream.write(line + '\n');
      } catch {
        /* 日志文件不可写时不能影响主流程 */
      }
    }
    try {
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.log(line);
    } catch {
      /* stdout 管道断开（EPIPE）不影响启动器运行 */
    }
    this.emit('line', { level, message, meta, line, time: Date.now() });
  }

  info(message, meta) {
    this.log('info', message, meta);
  }

  warn(message, meta) {
    this.log('warn', message, meta);
  }

  error(message, meta) {
    this.log('error', message, meta);
  }

  tail(lines = 160) {
    try {
      const text = fs.readFileSync(this.file, 'utf8');
      return text.trimEnd().split(/\r?\n/).slice(-lines);
    } catch {
      return [];
    }
  }

  close() {
    try {
      this.stream?.end();
    } catch {
      /* ignore */
    }
  }
}

function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

module.exports = new Logger();
