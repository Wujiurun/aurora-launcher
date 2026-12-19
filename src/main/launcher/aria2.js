'use strict';

/**
 * aria2 下载引擎（可选）。
 *
 * 启动器自带的分片下载在大多数网络下够用，但 aria2 的「多源 + 断点续传 + 连接复用」
 * 在某些镜像上更快。这里把 aria2 包成一个可插拔的批量下载器：
 *
 *   - 探测：设置里指定的路径 → 数据根/tools/aria2 → 安装目录/tools/aria2 → PATH
 *   - 下载：一个 aria2c 进程 + input-file 批量喂任务，带 sha1 校验
 *   - 进度：每 500ms 按目标文件大小回报一次，接入现有的下载统计
 *   - 失败：不影响正确性，交回 TaskPool 用内置引擎重下（见 net.js）
 *
 * 注意：aria2 只是「加速器」，任何情况下都不能让下载结果变差。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const platform = require('../platform');
const { hashFile, beginTransfer, updateTransfer, endTransfer, candidates } = require('../util/net');

const PROBE_TTL_MS = 60 * 1000;
const probeCache = new Map();

function safeExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** 跑 `aria2c --version`，拿到版本号；失败返回 { ok:false } */
function probeVersion(exePath, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!exePath) {
      resolve({ ok: false, error: '未指定 aria2c 路径' });
      return;
    }
    let out = '';
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      // 固定成 C locale：中文系统上 aria2c 会输出「aria2 版本 1.37.0」，
      // 而 Windows 随包的是英文版「aria2 version 1.37.0」。不锁 locale 就会在 Linux 上探测失败，
      // 明明装了 aria2 却一直退回内置引擎（Windows 上包里的 exe 永远是英文，所以只在 Linux 上中招）。
      child = spawn(exePath, ['--version'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      });
    } catch (e) {
      done({ ok: false, error: e.message });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      done({ ok: false, error: 'aria2c 探测超时' });
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      out += d.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      done({ ok: false, error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // 英文：「aria2 version 1.37.0」；中文/日文等未锁 locale 时可能出现「aria2 版本 1.37.0」。
      // 两种都收：先按英文精确匹配，再退到首行里的版本号。
      const m = /aria2 version ([\w.-]+)/i.exec(out) || /aria2[^\n]*?(\d+(?:\.\d+)+)/i.exec(out);
      if (code === 0 && m) done({ ok: true, path: exePath, version: m[1] });
      else done({ ok: false, error: `退出码 ${code}` });
    });
  });
}

async function probe(exePath, { force = false } = {}) {
  if (!exePath || !safeExists(exePath)) return { ok: false, error: '文件不存在' };
  let mtime = 0;
  try {
    mtime = fs.statSync(exePath).mtimeMs;
  } catch {
    /* ignore */
  }
  const key = `${exePath}|${mtime}`;
  const hit = probeCache.get(key);
  if (!force && hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.value;
  const value = await probeVersion(exePath);
  probeCache.set(key, { at: Date.now(), value });
  return value;
}

/** 按优先级列出可能放 aria2c 的位置 */
function candidatePaths({ configPath = '', dataRoot = '', installDir = '', resourcesPath = '' } = {}) {
  const list = [];
  const push = (p) => {
    if (!p) return;
    const resolved = path.resolve(p);
    if (!list.includes(resolved)) list.push(resolved);
  };
  if (configPath) push(configPath);
  // 打包后：tools/aria2 被 asarUnpack 到 resources/app.asar.unpacked
  if (resourcesPath) {
    push(path.join(resourcesPath, 'app.asar.unpacked', 'tools', 'aria2', platform.ARIA2_BIN));
    push(path.join(resourcesPath, 'tools', 'aria2', platform.ARIA2_BIN));
  }
  for (const base of [dataRoot, installDir]) {
    if (!base) continue;
    push(path.join(base, 'tools', 'aria2', platform.ARIA2_BIN));
    push(path.join(base, 'aria2', 'aria2c.exe'));
    push(path.join(base, platform.ARIA2_BIN));
  }
  return list;
}

/**
 * 找到可用的 aria2c。
 * @returns {Promise<{path:string, version:string}|null>}
 */
async function detect({ configPath = '', dataRoot = '', installDir = '', resourcesPath = '', force = false } = {}) {
  for (const exe of candidatePaths({ configPath, dataRoot, installDir, resourcesPath })) {
    const info = await probe(exe, { force });
    if (info.ok) return { path: info.path, version: info.version };
  }
  // 最后看 PATH（Windows 上 where 命中）
  if (!force) {
    const cached = probeCache.get('PATH');
    if (cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.value;
  }
  const onPath = await probeVersion('aria2c', 5000).catch(() => ({ ok: false }));
  const value = onPath.ok ? { path: onPath.path, version: onPath.version } : null;
  probeCache.set('PATH', { at: Date.now(), value });
  return value;
}

function clearProbeCache() {
  probeCache.clear();
}

/** 把任务写成 aria2 的 input-file 内容 */
function buildInputFile(tasks) {
  const lines = [];
  for (const task of tasks) {
    const rawUrls = Array.isArray(task.urls) && task.urls.length ? task.urls : [task.url];
    const urls = [
      ...new Set(
        rawUrls
          .map((u) => {
            const text = String(u || '').trim();
            if (!text || /\s/.test(text)) return '';
            try {
              const parsed = new URL(text);
              if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
              return text;
            } catch {
              return '';
            }
          })
          .filter(Boolean)
      ),
    ];
    if (!urls.length) continue;
    const dir = path.dirname(task.dest);
    const name = path.basename(task.dest);
    // aria2 的 input-file 里，同一个任务的多个 URI 必须写在同一行、用 TAB 分隔；
    // 写成多行会被当成多个独立下载任务（还会让后续 URI 覆盖目标文件）。
    if (/[\u0000-\u001f\u007f]/.test(dir) || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new Error('aria2 输入包含非法控制字符');
    }
    lines.push(urls.join('\t'));
    lines.push(`  dir=${dir}`);
    lines.push(`  out=${name}`);
    const sha1 = String(task.sha1 || '').trim().toLowerCase();
    if (/^[0-9a-f]{40}$/.test(sha1)) lines.push(`  checksum=sha-1=${sha1}`);
    // 每个 URI 之后空行分隔（aria2 也接受连续块，但空行更稳）
    lines.push('');
  }
  return `${lines.join(os.EOL)}${os.EOL}`;
}

/** aria2 的通用参数（可单测） */
function buildArgs({ inputFile, concurrency = 16 }) {
  const jobs = Math.max(1, Math.min(32, Number(concurrency) || 16));
  return [
    `--input-file=${inputFile}`,
    `--max-concurrent-downloads=${jobs}`,
    '--max-connection-per-server=16',
    '--split=16',
    '--min-split-size=1M',
    '--continue=true',
    '--auto-file-renaming=false',
    '--allow-overwrite=false',
    '--file-allocation=none',
    '--summary-interval=0',
    '--console-log-level=warn',
    '--download-result=hide',
    '--enable-color=false',
    '--max-tries=3',
    '--retry-wait=2',
    '--connect-timeout=20',
    '--timeout=30',
    '--max-file-not-found=2',
    '--user-agent=AuroraLauncher/1.0 (Minecraft Java Edition launcher)',
  ];
}

function fileSize(file) {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

function removeQuietly(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* ignore */
  }
}

/**
 * 用 aria2 下一批文件。
 * @returns {Promise<{ok: object[], failed: {task:object, error:string}[]}>}
 */
async function downloadWithAria2(tasks, { exePath, concurrency = 16, onProgress = null, signal = null } = {}) {
  const list = (tasks || []).filter((t) => t && t.url && t.dest);
  const result = { ok: [], failed: [] };
  if (!list.length) return result;
  if (!exePath) throw new Error('没有可用的 aria2c');

  // 已经完整存在的文件不必过 aria2（否则「检查完整性」时几百个文件都要重下）
  const pending = [];
  for (const task of list) {
    const size = fileSize(task.dest);
    const expect = Number(task.size) || 0;
    if (size && (!expect || size === expect)) {
      let valid = true;
      if (task.verifyExisting && task.sha1) {
        const actual = await hashFile(task.dest).catch(() => '');
        valid = actual === String(task.sha1).toLowerCase();
      }
      if (valid) {
        result.ok.push(task);
        continue;
      }
      removeQuietly(task.dest);
    }
    // 文件比预期还大，说明之前下坏了，直接删掉重下；比预期小则留给 aria2 续传
    if (size && expect && size > expect) removeQuietly(task.dest);
    pending.push(task);
  }
  if (!pending.length) return result;

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aurora-aria2-'));
  const inputFile = path.join(workDir, 'input.txt');
  // aria2 只负责加速：每个任务先把下载源/测速/自定义源解析成镜像候选，再喂给 aria2。
  // 候选顺序与内置下载引擎一致，最多取前 6 个，避免 input-file 过长。
  const inputTasks = pending.map((task) => {
    let urls = [task.url];
    try {
      urls = candidates(task.url, task.source || 'auto');
    } catch {
      /* 解析失败就回退原始 URL */
    }
    if (Array.isArray(task.alternates)) urls = urls.concat(task.alternates);
    return { ...task, urls: [...new Set(urls)].slice(0, 6) };
  });
  await fsp.writeFile(inputFile, buildInputFile(inputTasks), 'utf8');

  const totals = new Map();
  for (const task of pending) {
    const size = Number(task.size) || 0;
    totals.set(task, { received: 0, total: size, done: false });
    beginTransfer(task.dest, size);
  }

  const totalBytes = pending.reduce((sum, t) => sum + (Number(t.size) || 0), 0);
  const emit = () => {
    if (!onProgress) return;
    let bytes = 0;
    let done = 0;
    for (const item of totals.values()) {
      bytes += item.received;
      if (item.done) done += 1;
    }
    onProgress({ done, total: pending.length, bytes, totalBytes });
  };

  const poll = setInterval(() => {
    let changed = false;
    for (const [task, item] of totals) {
      const size = fileSize(task.dest);
      const expect = Number(task.size) || 0;
      const received = expect ? Math.min(size, expect) : size;
      if (received !== item.received) {
        item.received = received;
        updateTransfer(task.dest, received, expect || size);
        changed = true;
      }
      const finished = expect ? size === expect : size > 0 && !safeExists(`${task.dest}.aria2`) && size === item.received;
      if (finished && !item.done) {
        item.done = true;
        changed = true;
      }
    }
    if (changed) emit();
  }, 500);
  poll.unref?.();

  const args = buildArgs({ inputFile, concurrency });
  const child = spawn(exePath, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: workDir,
  });
  let stderr = '';
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => {
    if (stderr.length < 4000) stderr += d.toString();
  });

  const killChild = () => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    // Windows 上 aria2 可能还有子连接，粗暴一点
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  };
  const onAbort = () => killChild();
  signal?.addEventListener('abort', onAbort, { once: true });

  const code = await new Promise((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('close', (c) => resolve(c ?? -1));
  });
  signal?.removeEventListener('abort', onAbort);
  clearInterval(poll);

  for (const task of pending) {
    const item = totals.get(task);
    const size = fileSize(task.dest);
    const expect = Number(task.size) || 0;
    item.received = expect ? Math.min(size, expect) : size;
    updateTransfer(task.dest, item.received, expect || size);
    const aborted = Boolean(signal?.aborted);
    if (aborted) {
      endTransfer(task.dest);
      result.failed.push({ task, error: '已取消' });
      continue;
    }
    let error = '';
    if (!size) error = '文件没有下载下来';
    else if (expect && size !== expect) error = `大小不符：期望 ${expect}，实际 ${size}`;
    else if (task.sha1) {
      const actual = await hashFile(task.dest).catch(() => '');
      if (actual !== String(task.sha1).toLowerCase()) error = `SHA1 不匹配：期望 ${task.sha1}，实际 ${actual}`;
    }
    endTransfer(task.dest);
    if (error) {
      removeQuietly(`${task.dest}.aria2`);
      // 校验失败的文件不能留给内置引擎：同大小会让它误判“已下完”。
      removeQuietly(task.dest);
      result.failed.push({ task, error });
    } else {
      removeQuietly(`${task.dest}.aria2`);
      result.ok.push(task);
    }
  }
  emit();

  removeQuietly(inputFile);
  fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  if (code !== 0 && code !== 7 && !result.ok.length) {
    const hint = stderr.trim().split(/\r?\n/).slice(-3).join(' / ');
    throw new Error(`aria2c 退出码 ${code}${hint ? `：${hint}` : ''}`);
  }
  return result;
}

/** 组装一个可注入 TaskPool 的引擎对象 */
function createEngine({ exePath, version = '', logger = null } = {}) {
  return {
    kind: 'aria2',
    path: exePath,
    version,
    get enabled() {
      return Boolean(exePath);
    },
    async download(tasks, opts = {}) {
      if (logger) logger.info?.(`aria2 开始下载 ${tasks.length} 个文件`);
      const started = Date.now();
      const res = await downloadWithAria2(tasks, { ...opts, exePath });
      if (logger) {
        logger.info?.(
          `aria2 结束：成功 ${res.ok.length}，失败 ${res.failed.length}，用时 ${Math.round((Date.now() - started) / 1000)}s`
        );
      }
      return res;
    },
  };
}

module.exports = {
  detect,
  probe,
  probeVersion,
  clearProbeCache,
  candidatePaths,
  buildInputFile,
  buildArgs,
  downloadWithAria2,
  createEngine,
};
