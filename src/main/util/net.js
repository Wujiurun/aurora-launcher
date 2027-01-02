'use strict';

/**
 * 网络层：不走 Chromium 的 net，避免系统代理把下载带偏。
 * 支持 BMCLAPI 镜像 + 官方源回退、重定向、超时、重试、SHA1 校验。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { ensureDir, readJson, writeJsonAtomic, pathExists } = require('./fs');

const USER_AGENT = 'Aurostrand/1.0 (Minecraft Java Edition launcher)';

// ---- 全局下载统计：给渲染层的「分块进度」浮层提供速度/剩余/并发 ----
const transfers = new Map();
const statsListeners = new Set();
let statsTimer = null;
// 速度窗口：最近 1 秒内的 (时间, 已下载字节) 采样。
// 以前只比较「相邻两次 emit」的差值，而 emit 由 begin/end/定时器混合触发，
// 间隔可能只有几毫秒（差值≈0 → 速度被压成 0 B/s），界面上就会出现
// 「40.5 MB / 136 MB、峰值 1 B/s」这种自相矛盾的显示。
const SPEED_WINDOW_MS = 1000;
let speedSamples = [{ t: Date.now(), bytes: 0 }];
let statsSpeed = 0;
/**
 * 本轮批量下载的累计值。
 *
 * 以前只统计「正在传输」的文件：一个文件下完就从 transfers 里删掉，
 * 分子和分母同时变小，于是百分比会往回跳、速度被钳成 0 B/s。
 * 现在把下完的字节单独累计（batchDone），总量只增不减（batchTotal），
 * 进度才是单调的。
 */
let batchTotal = 0;
let batchDone = 0;
let batchEndedAt = 0;
// 本轮出现过的文件，用来画分块矩阵：下完的保留在表里，段位不会消失
const batchFiles = new Map();
// 一份批量下载之间允许的空档：顺序下载时每个文件开始前 transfers 都是空的，
// 2 秒内的新文件仍算同一批，否则每下一个文件进度条就重来一次。
const BATCH_GAP_MS = 2000;

function inflightReceived() {
  let sum = 0;
  for (const item of transfers.values()) sum += item.received || 0;
  return sum;
}

function transferTotals() {
  const received = batchDone + inflightReceived();
  return { received, total: Math.max(batchTotal, received) };
}

function buildStats() {
  const { received, total } = transferTotals();
  return {
    active: transfers.size,
    received,
    total,
    speed: statsSpeed,
    files: [...batchFiles.entries()].slice(0, 64).map(([dest, item]) => ({
      name: path.basename(dest),
      received: item.received || 0,
      total: item.total || 0,
    })),
  };
}

function emitTransferStats(force = false) {
  const { received } = transferTotals();
  const now = Date.now();
  speedSamples.push({ t: now, bytes: received });
  // 只保留窗口内的采样，再加一个窗口外的基准点，算 1 秒平均速度
  while (speedSamples.length > 2 && now - speedSamples[0].t > SPEED_WINDOW_MS) speedSamples.shift();
  const base = speedSamples[0];
  const dt = (now - base.t) / 1000;
  const delta = received - base.bytes;
  if (dt >= 0.15 && delta >= 0) {
    statsSpeed = delta / dt;
  } else if (delta < 0) {
    // 换了一批任务（batchDone 归零），速度不能为负
    statsSpeed = 0;
    speedSamples = [{ t: now, bytes: received }];
  }
  const stats = buildStats();
  for (const fn of statsListeners) {
    try {
      fn(stats);
    } catch {
      /* 监听方出错不影响下载 */
    }
  }
}

function ensureStatsTimer() {
  if (statsTimer) return;
  statsTimer = setInterval(() => {
    emitTransferStats();
    if (!transfers.size) {
      clearInterval(statsTimer);
      statsTimer = null;
      statsSpeed = 0;
      // 保留当前累计字节作为下一次差值的基准，避免新文件开始时算出巨大速度
      speedSamples = [{ t: Date.now(), bytes: transferTotals().received }];
      emitTransferStats(true);
    }
  }, 250);
  statsTimer.unref?.();
}

function resetBatch() {
  batchTotal = 0;
  batchDone = 0;
  batchEndedAt = 0;
  batchFiles.clear();
  speedSamples = [{ t: Date.now(), bytes: 0 }];
  statsSpeed = 0;
}

/** 清空传输统计状态（给测试用，正常运行不需要调用） */
function resetTransferState() {
  transfers.clear();
  if (statsTimer) {
    clearInterval(statsTimer);
    statsTimer = null;
  }
  resetBatch();
}

function beginTransfer(dest, total) {
  const size = Number(total) || 0;
  const now = Date.now();
  // transfers 空了、且距上一个文件结束超过空档，才当新一批
  if (!transfers.size && (now - batchEndedAt > BATCH_GAP_MS || !batchFiles.size)) {
    resetBatch();
  }
  transfers.set(dest, { received: 0, total: size, startedAt: now });
  batchTotal += size;
  batchFiles.set(dest, { total: size, received: 0 });
  ensureStatsTimer();
  emitTransferStats(true);
}

function updateTransfer(dest, received, total) {
  const item = transfers.get(dest);
  if (!item) return;
  item.received = received;
  if (total) item.total = Number(total);
  const rec = batchFiles.get(dest);
  if (rec) {
    rec.received = received;
    if (total) rec.total = Number(total);
  }
}

function endTransfer(dest) {
  const item = transfers.get(dest);
  if (item) {
    batchDone += item.received || 0;
    const rec = batchFiles.get(dest);
    if (rec) rec.received = item.received || rec.received || 0;
  }
  transfers.delete(dest);
  batchEndedAt = Date.now();
  emitTransferStats(true);
}

/** 监听全局下载统计（每 250ms 一次）。返回取消函数 */
function onTransferStats(fn) {
  statsListeners.add(fn);
  return () => statsListeners.delete(fn);
}

/** 探测一个地址的连通延迟（HEAD，只测握手/首包，不下载正文） */
function probeLatency(url, { timeout = 5000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ ok: false, ms: null, error: '地址不合法' });
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(
      parsed,
      { method: 'HEAD', timeout, headers: { 'User-Agent': USER_AGENT } },
      (res) => {
        res.resume();
        resolve({ ok: true, ms: Date.now() - started, status: res.statusCode || 0 });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, ms: null, error: '超时' });
    });
    req.on('error', (e) => resolve({ ok: false, ms: null, error: e.message }));
    req.end();
  });
}
const DEFAULT_TIMEOUT = 45000;

/* ------------------------------------------------------------------ *
 * 下载源与镜像
 *
 * 官方文件地址交给「源定义」映射成镜像地址。当前支持两类布局：
 * - bmclapi：元数据直接换域名，依赖库走 /maven，资源文件走 /assets。
 * - maven-root：高校镜像站把 BMCLAPI 的 Maven 目录直接挂在根下，只镜像依赖库。
 *
 * 另外支持用户填写的自定义镜像根地址（同时尝试 /maven 和根目录两种布局）。
 * 清华 TUNA 目前只镜像 Adoptium（Java），不镜像 Minecraft 游戏文件；Java
 * 下载在 launcher/java.js 里单独走 TUNA / 南大镜像。
 * ------------------------------------------------------------------ */
const MANIFEST_PROBE_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const MAVEN_PROBE_URL =
  'https://maven.minecraftforge.net/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar';

const ALL_SOURCE_CAPS = { meta: true, version: true, client: true, maven: true, assets: true };
const DOWNLOAD_SOURCE_DEFS = [
  {
    id: 'bmclapi',
    name: 'BMCLAPI 官方镜像',
    base: 'https://bmclapi2.bangbang93.com',
    layout: 'bmclapi',
    caps: { ...ALL_SOURCE_CAPS },
    note: '全量代理：版本、客户端、依赖库、资源文件',
  },
  {
    id: 'hkmc',
    name: 'MC 光速镜像（HKMC）',
    base: 'https://mirror.hkmc.online',
    layout: 'bmclapi',
    caps: { meta: true, version: false, client: false, maven: true, assets: false },
    note: '只镜像版本清单和 Maven 依赖；版本 JSON、客户端、资源文件回退 BMCLAPI',
  },
  {
    id: 'ustc',
    name: '中科大镜像（USTC）',
    base: 'https://mirrors.ustc.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: '只镜像 Minecraft Maven 依赖（库、Forge、Fabric）',
  },
  {
    id: 'lzu',
    name: '兰州大学镜像（LZU）',
    base: 'https://mirrors.lzu.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'hernet',
    name: '河南教育网镜像（HERNET）',
    base: 'https://mirrors.ha.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'nju',
    name: '南京大学镜像（NJU）',
    base: 'https://mirrors.nju.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'hit',
    name: '哈尔滨工业大学镜像（HIT）',
    base: 'https://mirrors.hit.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'zju',
    name: '浙江大学镜像（ZJU）',
    base: 'https://mirrors.zju.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'sjtu',
    name: '上海交通大学镜像（SJTU）',
    base: 'https://mirror.sjtu.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'qlu',
    name: '齐鲁工业大学镜像（QLU）',
    base: 'https://mirrors.qlu.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'nyist',
    name: '南阳理工学院镜像（NYIST）',
    base: 'https://mirrors.nyist.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: 'BMCLAPI Maven 目录镜像',
  },
  {
    id: 'cernet',
    name: '教育网联合镜像（MirrorZ 自动调度）',
    base: 'https://mirrors.cernet.edu.cn/bmclapi',
    layout: 'maven-root',
    caps: { maven: true },
    note: '自动跳转到离你最近的校园镜像；只镜像 Maven 依赖',
  },
];
const DOWNLOAD_SOURCE_MAP = new Map(DOWNLOAD_SOURCE_DEFS.map((def) => [def.id, def]));
const DEFAULT_SOURCE_ORDER = [
  'bmclapi',
  'hkmc',
  'custom',
  'ustc',
  'lzu',
  'hernet',
  'nju',
  'hit',
  'zju',
  'qlu',
  'sjtu',
  'nyist',
  'cernet',
];

let customMirrorUrl = '';
let sourceRanking = null;

function normalizeMirrorBase(value) {
  let text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (text.length > 1000) return '';
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    url.hash = '';
    url.search = '';
    text = url.href.replace(/\/+$/, '');
    return text;
  } catch {
    return '';
  }
}

function normalizeSourceId(value) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  if (!raw) return 'auto';
  if (raw === 'mirror') return 'bmclapi';
  if (raw === 'auto' || raw === 'official' || raw === 'custom') return raw;
  return DOWNLOAD_SOURCE_MAP.has(raw) ? raw : 'auto';
}

function isKnownSource(value) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  return raw === 'mirror' || raw === 'auto' || raw === 'official' || raw === 'custom' || DOWNLOAD_SOURCE_MAP.has(raw);
}

function setCustomMirror(value) {
  customMirrorUrl = normalizeMirrorBase(value);
}

function getCustomMirror() {
  return customMirrorUrl;
}

function sanitizeProbe(probe) {
  if (!probe || typeof probe !== 'object' || !probe.ok) {
    return { ok: false, error: String(probe?.error || '不可用').slice(0, 200) };
  }
  return {
    ok: true,
    ms: Math.max(0, Math.round(Number(probe.ms) || 0)),
    kbps: Math.max(0, Number(probe.kbps) || 0),
    bytes: Math.max(0, Number(probe.bytes) || 0),
    status: Number(probe.status) || 0,
    url: String(probe.url || '').slice(0, 1000),
  };
}

function sanitizeSourceRanking(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.results)) return null;
  const results = [];
  for (const row of value.results.slice(0, 40)) {
    if (!row || typeof row !== 'object') continue;
    const id = String(row.id || '');
    if (!id) continue;
    const probes = {};
    for (const kind of ['meta', 'maven']) {
      if (row.probes && row.probes[kind]) probes[kind] = sanitizeProbe(row.probes[kind]);
    }
    results.push({
      id,
      name: String(row.name || '').slice(0, 100),
      base: String(row.base || '').slice(0, 1000),
      ok: Boolean(row.ok),
      probes,
    });
  }
  return {
    at: Number(value.at) || 0,
    customBase: normalizeMirrorBase(value.customBase || ''),
    results,
  };
}

function setSourceRanking(value) {
  sourceRanking = sanitizeSourceRanking(value);
}

function getSourceRanking() {
  return sourceRanking;
}

function getSourceDefs(customUrl = customMirrorUrl) {
  const defs = DOWNLOAD_SOURCE_DEFS.slice();
  const base = normalizeMirrorBase(customUrl);
  if (base) {
    defs.push({
      id: 'custom',
      name: '自定义镜像',
      base,
      layout: 'custom',
      caps: { ...ALL_SOURCE_CAPS },
      note: base,
    });
  }
  return defs;
}

function getDownloadSources({ customUrl = customMirrorUrl } = {}) {
  const base = normalizeMirrorBase(customUrl);
  return [
    { id: 'auto', name: '自动（测速选最快）', note: '按上次测速结果排序，失败自动回退' },
    { id: 'official', name: 'Mojang 官方', note: '直连官方源' },
    ...DOWNLOAD_SOURCE_DEFS.map((def) => ({ id: def.id, name: def.name, note: def.note })),
    {
      id: 'custom',
      name: '自定义镜像',
      note: base ? base : '填写自定义镜像地址后启用',
    },
  ];
}

function sourceLabel(value, customUrl = customMirrorUrl) {
  const id = normalizeSourceId(value);
  if (id === 'auto') return '自动（测速选最快）';
  if (id === 'official') return 'Mojang 官方';
  if (id === 'custom') return normalizeMirrorBase(customUrl) ? '自定义镜像' : '自定义镜像（未配置）';
  return DOWNLOAD_SOURCE_MAP.get(id)?.name || '自动（测速选最快）';
}

function sourceSupports(def, kind) {
  return Boolean(def && def.caps && def.caps[kind]);
}

/** 识别官方地址属于哪类资源；不认识的地址不套镜像。 */
function classifyDownloadUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname + url.search;
  if (host === 'piston-meta.mojang.com' || host === 'launchermeta.mojang.com' || host === 'launcher.mojang.com') {
    if (/^\/mc\/game\/version_manifest/.test(url.pathname)) return { kind: 'meta', path };
    if (/^\/v1\/objects\//.test(url.pathname)) return { kind: 'client', path };
    return { kind: 'version', path };
  }
  if (host === 'piston-data.mojang.com') return { kind: 'client', path };
  if (host === 'resources.download.minecraft.net') return { kind: 'assets', path };
  if (host === 'libraries.minecraft.net') return { kind: 'maven', path };
  if (host === 'maven.minecraftforge.net') return { kind: 'maven', path };
  if (host === 'files.minecraftforge.net') {
    const cleanPath = url.pathname.replace(/^\/maven(?=\/)/, '') + url.search;
    return { kind: 'maven', path: cleanPath };
  }
  if (host === 'maven.neoforged.net') {
    const cleanPath = url.pathname.replace(/^\/(releases|snapshots)(?=\/)/, '') + url.search;
    if (/^\/api(?:\/|$)/.test(cleanPath)) return { kind: 'other', path: cleanPath };
    return { kind: 'maven', path: cleanPath };
  }
  if (host === 'maven.fabricmc.net' || host === 'maven.quiltmc.org') {
    return { kind: 'maven', path };
  }
  return { kind: 'other', path };
}

/**
 * 有些镜像（BMCLAPI/HKMC 布局）返回的 version_manifest 里，版本 JSON 的 url 已经改写成它自己的域名；
 * 这种 URL 不是官方域名，classifyDownloadUrl 认不出来，候选源只剩它自己——镜像缺某个快照（如
 * 25w14craftmine）时就直接 404，不会回退官方。这里把镜像 URL 还原成官方 URL，再走正常的换源逻辑。
 */
function toOfficialUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return '';
  }
  const defs = getSourceDefs(customMirrorUrl);
  const origin = u.origin.toLowerCase();
  for (const def of defs) {
    if (!def.base || def.layout !== 'bmclapi') continue;
    let b;
    try {
      b = new URL(def.base);
    } catch {
      continue;
    }
    if (b.origin.toLowerCase() !== origin) continue;
    let p = u.pathname;
    const basePath = b.pathname.replace(/\/+$/, '');
    if (basePath && p.startsWith(basePath + '/')) p = p.slice(basePath.length);
    if (p.startsWith('/maven/')) return 'https://libraries.minecraft.net' + p.slice('/maven'.length) + u.search;
    if (p.startsWith('/assets/')) return 'https://resources.download.minecraft.net' + p.slice('/assets'.length) + u.search;
    if (p.startsWith('/v1/packages/') || p.startsWith('/mc/') || p.startsWith('/v1/objects/')) {
      return 'https://piston-meta.mojang.com' + p + u.search;
    }
    return '';
  }
  return '';
}

/** 一个源定义可以生成的一个或多个镜像地址（自定义源可能同时尝试两种布局）。 */
function mirrorUrls(def, rawUrl, info = classifyDownloadUrl(rawUrl)) {
  if (!info || info.kind === 'other' || !sourceSupports(def, info.kind)) return [];
  const base = String(def.base || '').replace(/\/+$/, '');
  if (!base) return [];
  const join = (p) => `${base}${p.startsWith('/') ? p : `/${p}`}`;
  if (def.layout === 'bmclapi') {
    if (info.kind === 'maven') return [join(`/maven${info.path}`)];
    if (info.kind === 'assets') return [join(`/assets${info.path}`)];
    return [join(info.path)];
  }
  if (def.layout === 'maven-root') {
    if (info.kind !== 'maven') return [];
    // 这些高校镜像只同步 BMCLAPI 的常用 Maven 子集，com/mojang/* 实测 404。
    // 跳过它们，避免每个 com/mojang 库都先打一轮 404 再回退 BMCLAPI。
    if (/^\/com\/mojang\//i.test(info.path)) return [];
    return [join(info.path)];
  }
  if (def.layout === 'custom') {
    if (info.kind === 'maven') {
      if (/\/maven$/i.test(base)) return [join(info.path)];
      if (/\/bmclapi$/i.test(base)) return [join(info.path), join(`/maven${info.path}`)];
      return [join(`/maven${info.path}`), join(info.path)];
    }
    if (info.kind === 'assets') return [join(`/assets${info.path}`)];
    return [join(info.path)];
  }
  return [];
}

function mirrorUrl(url) {
  const info = classifyDownloadUrl(url);
  const def = DOWNLOAD_SOURCE_DEFS[0];
  return mirrorUrls(def, url, info)[0] || null;
}

function rankedSourceIds(kind, defs) {
  if (!sourceRanking || !Array.isArray(sourceRanking.results)) return [];
  const probeKind = kind === 'maven' ? 'maven' : 'meta';
  const rows = [];
  for (const row of sourceRanking.results) {
    if (!row || !row.ok || !row.probes) continue;
    const probe = row.probes[probeKind];
    if (!probe || !probe.ok) continue;
    const def = defs.find((item) => item.id === row.id && item.base === row.base);
    if (!def || !sourceSupports(def, kind)) continue;
    rows.push({
      id: row.id,
      kbps: Number(probe.kbps) || 0,
      ms: Number(probe.ms) || Number.MAX_SAFE_INTEGER,
    });
  }
  rows.sort((a, b) => b.kbps - a.kbps || a.ms - b.ms);
  return rows.map((row) => row.id);
}

function defaultSourceIds(kind, defs) {
  return defs
    .filter((def) => sourceSupports(def, kind))
    .sort((a, b) => {
      const ia = DEFAULT_SOURCE_ORDER.indexOf(a.id);
      const ib = DEFAULT_SOURCE_ORDER.indexOf(b.id);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    })
    .map((def) => def.id);
}

function orderedSourceIds(source, kind, customUrl) {
  const defs = getSourceDefs(customUrl);
  const wanted = normalizeSourceId(source);
  if (wanted === 'official') return [];
  const out = [];
  const push = (id) => {
    if (id && !out.includes(id)) out.push(id);
  };
  if (wanted !== 'auto') push(wanted);
  for (const id of rankedSourceIds(kind, defs)) push(id);
  for (const id of defaultSourceIds(kind, defs)) push(id);
  return out.filter((id) => {
    const def = defs.find((item) => item.id === id);
    return def && sourceSupports(def, kind);
  });
}

/** 返回按优先顺序尝试的 URL 列表。source: auto | official | mirror | bmclapi | 高校/自定义源 id */
function candidates(url, source = 'auto', options = {}) {
  const info = classifyDownloadUrl(url);
  if (!info || info.kind === 'other') return [url];
  if (normalizeSourceId(source) === 'official') return [url];
  const customUrl = options.customUrl !== undefined ? options.customUrl : customMirrorUrl;
  const defs = getSourceDefs(customUrl);
  const out = [];
  for (const id of orderedSourceIds(source, info.kind, customUrl)) {
    const def = defs.find((item) => item.id === id);
    if (!def) continue;
    for (const candidate of mirrorUrls(def, url, info)) {
      if (!out.includes(candidate)) out.push(candidate);
    }
  }
  if (!out.includes(url)) out.push(url);
  return out;
}

/** 下载一个很小的字节区间，测量首包延迟与吞吐。用于镜像测速。 */
async function measureDownloadUrl(url, { timeout = 8000, bytes = 256 * 1024, expectManifest = false } = {}) {
  const started = Date.now();
  let firstByteAt = 0;
  try {
    const { res, url: finalUrl } = await httpRequest(url, {
      timeout,
      acceptPartial: true,
      headers: { Range: `bytes=0-${Math.max(0, bytes - 1)}` },
    });
    const contentType = String(res.headers && res.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html')) {
      res.destroy();
      return {
        ok: false,
        status: res.statusCode || 0,
        error: '返回了 HTML 页面，不是镜像文件',
        url: finalUrl,
        ms: Date.now() - started,
      };
    }
    let received = 0;
    const chunks = expectManifest ? [] : null;
    for await (const chunk of res) {
      if (!firstByteAt) firstByteAt = Date.now();
      received += chunk.length;
      if (chunks) chunks.push(chunk);
      if (received >= bytes) break;
    }
    res.destroy();
    if (!received) {
      return {
        ok: false,
        status: res.statusCode || 0,
        error: '响应为空',
        url: finalUrl,
        ms: Date.now() - started,
      };
    }
    if (chunks) {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || !Array.isArray(parsed.versions)) throw new Error('缺少 versions 字段');
      } catch (e) {
        return {
          ok: false,
          status: res.statusCode || 0,
          error: `返回的不是有效版本清单：${e.message}`,
          url: finalUrl,
          ms: Date.now() - started,
        };
      }
    }
    const totalMs = Math.max(1, Date.now() - started);
    return {
      ok: true,
      status: res.statusCode || 0,
      ms: firstByteAt ? Math.max(0, firstByteAt - started) : totalMs,
      totalMs,
      bytes: received,
      kbps: received / 1024 / (totalMs / 1000),
      url: finalUrl,
    };
  } catch (e) {
    return {
      ok: false,
      status: Number(e.status) || 0,
      error: String(e.message || e).slice(0, 200),
      url,
      ms: Date.now() - started,
    };
  }
}

async function measureMirrorCandidateUrls(urls, opts) {
  let last = null;
  for (const url of urls) {
    const result = await measureDownloadUrl(url, opts);
    if (result.ok) return result;
    last = result;
  }
  return last || { ok: false, error: '没有可用的镜像地址' };
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length || 1) }, () => worker()));
  return results;
}

/** 测量所有可用下载源。返回结构可直接保存进 config.sourceRanking。 */
async function measureSources({ customUrl = customMirrorUrl, timeout = 8000, sources = null } = {}) {
  const defs = getSourceDefs(customUrl).filter((def) => !sources || sources.includes(def.id));
  const results = await mapLimit(defs, 4, async (def) => {
    const probes = {};
    if (sourceSupports(def, 'meta')) {
      probes.meta = await measureMirrorCandidateUrls(mirrorUrls(def, MANIFEST_PROBE_URL), {
        timeout,
        bytes: 1024 * 1024,
        expectManifest: true,
      });
    }
    if (sourceSupports(def, 'maven')) {
      probes.maven = await measureMirrorCandidateUrls(mirrorUrls(def, MAVEN_PROBE_URL), {
        timeout,
        bytes: 256 * 1024,
      });
    }
    const ok = Object.values(probes).some((probe) => probe.ok);
    return { id: def.id, name: def.name, base: def.base, ok, probes };
  });
  return { at: Date.now(), customBase: normalizeMirrorBase(customUrl), results };
}

// 哪些 Content-Type 的错误正文值得回显。下载失败时服务器常常返回 HTML 错误页，
// 但如果是二进制（比如把文件流当成错误正文发回来），拼进错误信息就是一堆乱码。
const TEXTUAL_TYPE = /^(text\/|application\/(json|xml|xhtml\+xml|problem\+json|javascript))/i;

/** 采样够不够“像文本”：控制字符占比太高就当二进制，不回显 */
function looksTextual(buf) {
  if (!buf.length) return true;
  let bad = 0;
  for (const byte of buf) {
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    if (byte < 0x20 || byte === 0x7f) bad += 1;
  }
  return bad / buf.length <= 0.05;
}

/** 去掉控制字符、压平空白，限制长度，避免错误信息在界面上撑爆或乱码 */
function cleanPreview(text) {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

/* ------------------------------------------------------------------ *
 * 重试策略
 *
 * BMCLAPI 的镜像会限流（429）、偶尔 TLS 握手被断（socket disconnected）、
 * 节点过载回 502/503。这些都不该把一个文件直接判死：统一退避重试。
 * ------------------------------------------------------------------ */
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);
const MAX_BACKOFF_MS = 8000;

/** Retry-After: 支持「秒数」和 HTTP 日期，上限 30 秒 */
function parseRetryAfter(value) {
  if (!value) return 0;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.min(30000, Math.max(0, secs * 1000));
  const when = Date.parse(String(value));
  return Number.isFinite(when) ? Math.min(30000, Math.max(0, when - Date.now())) : 0;
}

/** 这个错误值不值得重试 */
function isRetryable(err) {
  if (!err) return false;
  if (err.retryable !== undefined) return Boolean(err.retryable);
  const status = Number(err.status) || 0;
  if (status) return status >= 500 || RETRYABLE_STATUS.has(status);
  if (err.code && RETRYABLE_CODES.has(err.code)) return true;
  return /socket hang up|socket disconnected|TLS|network|timed? ?out|timeout|ECONNRESET|EPIPE|premature close|连接超时/i.test(
    err.message || ''
  );
}

/** 第 attempt 次（0 开始）失败后的等待时间：指数退避 + 抖动，并尊重 Retry-After */
function backoffDelay(attempt, err, base = 400) {
  const hinted = Number(err?.retryAfter) || 0;
  const exp = Math.min(MAX_BACKOFF_MS, base * 2 ** Math.max(0, attempt));
  const jitter = Math.floor(Math.random() * Math.min(400, exp / 2));
  return Math.max(hinted, exp + jitter);
}

function sleep(ms) {
  // 注意：不要 unref。重试等待期间如果没有任何 ref 的句柄，Node 会直接退出进程，
  // 表现为「下载到一半脚本就没了」，在 CLI/测试里尤其明显。
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** 构造带 status / retryAfter / retryable 的 HTTP 错误，供上层决定退避重试 */
function makeHttpError(status, res, url, preview) {
  const err = new Error(`HTTP ${status} ${res.statusMessage || ''} ${url}${preview ? `：${preview}` : ''}`);
  err.status = status;
  err.retryAfter = parseRetryAfter(res.headers && res.headers['retry-after']);
  err.retryable = status >= 500 || RETRYABLE_STATUS.has(status);
  return err;
}

function httpRequest(url, { timeout = DEFAULT_TIMEOUT, headers = {}, redirects = 0, acceptPartial = false } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error(`无效的下载地址：${url}`));
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error(`不支持的协议：${parsed.protocol}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(
      parsed,
      {
        agent: parsed.protocol === 'https:' ? httpsAgent : httpAgent,
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Encoding': 'identity',
          ...headers,
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 8) {
            reject(new Error('重定向次数过多'));
            return;
          }
          const next = new URL(res.headers.location, url).href;
          // acceptPartial 必须一起带下去：BMCLAPI 会 302 到节点，节点对 Range 请求回 206。
          // 以前重定向后这个开关丢了，206 被当成错误，正文（文件二进制）还被拼进错误信息，
          // 界面上就是「HTTP 206 Partial Content … + 一堆乱码」。
          resolve(httpRequest(next, { timeout, headers, redirects: redirects + 1, acceptPartial }));
          return;
        }
        const partialOk = acceptPartial && status === 206;
        if (status !== 200 && !partialOk) {
          // 只给调用方看“像文本”的错误正文；二进制正文直接丢掉，避免错误信息变成乱码。
          const chunks = [];
          let size = 0;
          res.on('data', (d) => {
            if (size < 2048) {
              chunks.push(d);
              size += d.length;
            }
          });
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const type = String(res.headers['content-type'] || '');
            const textual = type ? TEXTUAL_TYPE.test(type) : looksTextual(buf);
            const preview = textual ? cleanPreview(buf.toString('utf8')) : '';
            reject(makeHttpError(status, res, url, preview));
          });
          res.on('error', () => {
            reject(makeHttpError(status, res, url, ''));
          });
          return;
        }
        resolve({ res, url, headers: res.headers });
      }
    );
    req.setTimeout(timeout, () => {
      req.destroy(new Error(`连接超时（${Math.round(timeout / 1000)}s）：${url}`));
    });
    req.on('error', reject);
  });
}

async function fetchBuffer(url, { maxBytes = 64 * 1024 * 1024, timeout, source = 'official' } = {}) {
  let lastErr;
  for (const candidate of candidates(url, source)) {
    try {
      const { res } = await httpRequest(candidate, { timeout });
      const chunks = [];
      let total = 0;
      for await (const chunk of res) {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          throw new Error(`响应过大（>${Math.round(maxBytes / 1024 / 1024)}MB）：${candidate}`);
        }
        chunks.push(chunk);
      }
      // 连接提前结束但对方没报错时（Windows 上实测版本清单收到 282782/283077 字节就被当成完整响应），
      // 以前会把半截 JSON 交给 JSON.parse，报「Unterminated string」且不重试别的镜像。
      // 这里按 Content-Length 与 res.complete 双判：短了就算失败，让候选循环换下一个源重试。
      const compressed = Boolean(res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity');
      const declared = Number(res.headers['content-length']);
      if (!compressed && res.complete === false) {
        throw new Error(`响应被截断（连接提前结束，收到 ${total} 字节）：${candidate}`);
      }
      if (!compressed && Number.isFinite(declared) && declared >= 0 && total !== declared) {
        throw new Error(`响应长度不符（收到 ${total} / 声明 ${declared} 字节）：${candidate}`);
      }
      return Buffer.concat(chunks);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function fetchText(url, opts = {}) {
  const buf = await fetchBuffer(url, opts);
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

async function fetchJson(url, opts = {}) {
  // 镜像偶尔会回一份「短了但 HTTP 正常」的 JSON（实测 282782/283077 字节，Unterminated string）。
  // 以前只换一次源：JSON.parse 失败就直接报错，不会去试下一个候选。这里把「解析失败」也当成
  // 这个候选失败，按 candidates() 的顺序继续换源，全部失败才把最后一个错误抛出去。
  const source = opts.source || 'auto';
  const urls = candidates(url, source);
  // 元数据很小，但某个源挂起会拖到超时（实测 BMCLAPI 的版本 JSON 会 302 到不可达节点，
  // 官方有时也慢）。并发请求所有候选、取第一个成功，避免 45 秒干等一个坏源。
  if (opts.race) {
    const timeout = Number(opts.timeout) || 20000;
    try {
      return await Promise.any(
        urls.map(async (candidate) => {
          const text = await fetchText(candidate, { ...opts, source: 'official', timeout });
          try {
            return JSON.parse(text);
          } catch (e) {
            throw new Error(`返回的不是有效 JSON：${url}（${e.message}）`);
          }
        })
      );
    } catch (e) {
      const errs = Array.isArray(e?.errors) ? e.errors : [];
      throw errs[errs.length - 1] || e;
    }
  }
  let lastErr = null;
  for (const candidate of urls) {
    try {
      const text = await fetchText(candidate, { ...opts, source: 'official' });
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error(`返回的不是有效 JSON：${url}（${e.message}）`);
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`返回的不是有效 JSON：${url}`);
}

/**
 * 带缓存地取 JSON。缓存新鲜就直接用；网络失败时回退到旧缓存。
 */
async function fetchJsonCached(
  url,
  cachePath,
  { ttlMs = 10 * 60 * 1000, force = false, source = 'auto', race = false, timeout } = {}
) {
  let cached = null;
  try {
    const stat = await fsp.stat(cachePath);
    cached = { data: await readJson(cachePath), mtime: stat.mtimeMs };
  } catch {
    cached = null;
  }
  if (!force && cached && cached.data && Date.now() - cached.mtime < ttlMs) {
    return cached.data;
  }
  try {
    const data = await fetchJson(url, { source, race, timeout });
    await writeJsonAtomic(cachePath, data);
    return data;
  } catch (e) {
    if (cached && cached.data) return cached.data;
    throw e;
  }
}

function sha1Buffer(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

/* ------------------------------------------------------------------ *
 * 全局连接池与分片调度
 *
 * 老做法是「一个文件 = 一条连接」：队列尾部只剩一个文件时，配置了 16 并发
 * 也只有 1 条连接在跑，吞吐从 12 MB/s 掉到 90 KB/s。这里改成：
 *   - 所有下载共享一个连接池（容量 = 用户设置的并发数）
 *   - 大文件按 Range 切成分片，分片竞争池里的连接
 *   - 于是「只剩一个文件」时，它也能吃满全部连接
 *
 * 分片大小按实测取折中：太小会让请求/握手开销吃掉收益，太大会在尾部
 * 出现「一块下完、其余连接干等」。目标是每个连接手里至少 CHUNKS_PER_LANE 片。
 * ------------------------------------------------------------------ */

const SEGMENT_MIN_FILE = 1.5 * 1024 * 1024; // 小于 1.5 MB 不值得切
const SEGMENT_MIN_BYTES = 1024 * 1024; // 单片下限：更小会被请求/握手开销吃掉
const SEGMENT_MAX_BYTES = 32 * 1024 * 1024; // 单片上限
const SEGMENT_ALIGN = 64 * 1024;
const CHUNKS_PER_LANE = 2; // 每个连接期望分到的片数（多一倍便于动态补位）
const SEGMENT_RETRIES = 3; // 单个分片失败后的尝试次数（含首次）
// 连接复用：分片请求走同一个 keep-alive 连接池，避免每片都重新握手
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });

class Semaphore {
  constructor(capacity = 16) {
    this.capacity = Math.max(1, Math.floor(Number(capacity) || 1));
    this.active = 0;
    this.queue = [];
  }

  setCapacity(n) {
    const next = Math.max(1, Math.min(64, Math.floor(Number(n) || 1)));
    if (next === this.capacity) return;
    this.capacity = next;
    this._drain();
  }

  acquire() {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this._drain();
    });
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    this._drain();
  }

  _drain() {
    while (this.active < this.capacity && this.queue.length) {
      this.active += 1;
      const resolve = this.queue.shift();
      resolve();
    }
  }
}

const downloadSlots = new Semaphore(16);

/**
 * 把一个文件切成分片。返回 [{from,to}]，闭区间。
 * 纯函数，方便单测：分片不重叠、不漏字节、片数足够喂饱连接。
 */
function planSegments(size, slots = 16) {
  const total = Math.floor(Number(size) || 0);
  if (total <= 0) return [];
  const lanes = Math.max(1, Math.min(32, Math.floor(Number(slots) || 1)));
  let chunk = Math.ceil(total / (lanes * CHUNKS_PER_LANE));
  chunk = Math.max(SEGMENT_MIN_BYTES, Math.min(SEGMENT_MAX_BYTES, chunk));
  chunk = Math.ceil(chunk / SEGMENT_ALIGN) * SEGMENT_ALIGN;
  const out = [];
  for (let from = 0; from < total; from += chunk) {
    out.push({ from, to: Math.min(total, from + chunk) - 1 });
  }
  return out;
}

/**
 * 在候选源里找第一个真正支持 Range（返回 206）的地址，同时解析 302 到最终节点。
 *
 * BMCLAPI 每个资源都会 302 到一个随机节点，如果每个分片都各跳一次，
 * 光是握手就把速度吃光了。这里只解析一次，后面所有分片直接打最终地址。
 * 高校镜像里有些对 Range 返回 200 全量（例如 USTC），不能用于分片，跳过它，
 * 不能让所有分片先失败一轮再退回单连接。
 */
async function resolveSegmentSource(urls, { timeout = 60000, signal = null } = {}) {
  let lastErr = null;
  for (const url of urls) {
    if (signal?.aborted) throw new Error('已取消');
    await downloadSlots.acquire();
    try {
      const { res, url: finalUrl } = await httpRequest(url, {
        timeout,
        acceptPartial: true,
        headers: { Range: 'bytes=0-0' },
      });
      const status = res.statusCode || 0;
      if (status === 206) {
        res.resume();
        return { url: finalUrl, sourceUrl: url };
      }
      res.destroy();
      lastErr = new Error(`服务器不支持分片下载（Range 返回 ${status}）`);
    } catch (e) {
      lastErr = e;
    } finally {
      downloadSlots.release();
    }
  }
  throw lastErr || new Error('没有支持分片下载的源');
}

/** 从 URL 拉一个字节区间写进已打开的句柄 */
async function fetchSegmentTo(handle, url, seg, { timeout, signal, onBytes }) {
  await downloadSlots.acquire();
  try {
    const { res } = await httpRequest(url, {
      timeout,
      acceptPartial: true,
      headers: { Range: `bytes=${seg.from}-${seg.to}` },
    });
    if (res.statusCode !== 206) {
      res.resume();
      throw new Error('服务器不支持分片下载（没有返回 206）');
    }
    let pos = seg.from;
    for await (const chunk of res) {
      if (signal?.aborted) {
        res.destroy(new Error('已取消'));
        throw new Error('已取消');
      }
      await handle.write(chunk, 0, chunk.length, pos);
      pos += chunk.length;
      if (onBytes) onBytes(chunk.length);
    }
    const expected = seg.to - seg.from + 1;
    if (pos - seg.from !== expected) {
      throw new Error(`分片长度不符：期望 ${expected} 字节，实际 ${pos - seg.from}`);
    }
  } finally {
    downloadSlots.release();
  }
}

/**
 * 分片下载大文件：多个 Range 请求竞争全局连接池，再按偏移写入同一文件。
 * 校验 sha1 / 大小通过后才改名。
 */
async function downloadFileSegmented(url, dest, opts = {}) {
  const {
    sha1 = null,
    size = null,
    timeout = 60000,
    source = 'auto',
    onProgress = null,
    signal = null,
    alternates = [],
  } = opts;

  const total = Number(size) || 0;
  if (total < SEGMENT_MIN_FILE) throw new Error('文件不够大，不分片');
  await ensureDir(path.dirname(dest));

  // 已有文件且大小对得上就跳过（与 downloadFile 同语义）。
  // 少了这段，TaskPool 里凡是「大文件走分片」的任务每轮都会重下
  // （资源包里几十个 2~20 MB 的对象，每次启动白下几百 MB —— 2026-12-13 实测）。
  try {
    const existing = await fsp.stat(dest);
    if (existing.isFile() && (!size || existing.size === Number(size))) {
      return { skipped: true, size: existing.size, sha1: null };
    }
  } catch {
    /* 不存在，继续下载 */
  }

  const tmp = `${dest}.${process.pid}.seg.part`;
  const plan = planSegments(total, downloadSlots.capacity);
  const urls = [...new Set([...candidates(url, source), ...alternates])];
  let received = 0;
  let next = 0;
  let fatal = null;
  beginTransfer(dest, total);
  const handle = await fsp.open(tmp, 'w');

  // 先挑出支持 206 的源并解析重定向，之后所有分片直接打最终节点。
  let target = urls[0];
  let segmentSource = urls[0];
  try {
    const resolved = await resolveSegmentSource(urls, { timeout, signal });
    target = resolved.url;
    segmentSource = resolved.sourceUrl || urls[0];
  } catch (e) {
    await handle.close().catch(() => {});
    await fsp.rm(tmp, { force: true }).catch(() => {});
    endTransfer(dest);
    throw new Error(`分片下载失败：${e.message}`);
  }

  const report = () => {
    updateTransfer(dest, received, total);
    if (onProgress) onProgress({ received, total, url: target });
  };

  const lane = async () => {
    while (!fatal) {
      if (signal?.aborted) {
        fatal = new Error('已取消');
        return;
      }
      const seg = plan[next];
      next += 1;
      if (!seg) return;
      // 一个分片最多试 3 次（退避），最终节点不行再退回原始源地址
      const targets = target !== segmentSource ? [target, segmentSource] : [segmentSource];
      let lastErr = null;
      let done = false;
      for (const url of targets) {
        for (let attempt = 0; attempt < SEGMENT_RETRIES && !done; attempt += 1) {
          let written = 0;
          try {
            await fetchSegmentTo(handle, url, seg, {
              timeout,
              signal,
              onBytes: (n) => {
                written += n;
                received += n;
                report();
              },
            });
            done = true;
          } catch (e) {
            if (/不支持分片/.test(e.message)) {
              fatal = e; // 换单连接重下，由调用方决定
              return;
            }
            if (signal?.aborted) {
              fatal = e;
              return;
            }
            // 这次尝试已经算进进度的字节要退回去，否则重试会让进度超 100%
            if (written) {
              received -= written;
              report();
            }
            lastErr = e;
            if (attempt + 1 < SEGMENT_RETRIES && isRetryable(e)) {
              await sleep(backoffDelay(attempt, e, 300));
              continue;
            }
            break;
          }
        }
      }
      if (!done) {
        // 带上「分片」两个字：TaskPool 看到它会退回单连接整包下载再试一次
        fatal = new Error(`分片下载失败（已重试 ${SEGMENT_RETRIES} 次）：${lastErr?.message || '未知错误'}`);
        return;
      }
    }
  };

  const lanes = Math.min(plan.length, downloadSlots.capacity);
  try {
    const lanesResult = await Promise.allSettled(Array.from({ length: lanes }, () => lane()));
    if (fatal) throw fatal;
    for (const r of lanesResult) {
      if (r.status === 'rejected') throw r.reason;
    }
    await handle.close();
    const st = await fsp.stat(tmp);
    if (st.size !== total) {
      throw new Error(`分片拼装后大小不符：期望 ${total}，实际 ${st.size}`);
    }
    const actual = sha1 ? await hashFile(tmp) : null;
    if (sha1 && actual !== sha1) {
      throw new Error(`SHA1 不匹配：期望 ${sha1}，实际 ${actual}`);
    }
    await fsp.rename(tmp, dest);
    return { skipped: false, size: total, sha1: actual, segments: plan.length };
  } catch (e) {
    await handle.close().catch(() => {});
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  } finally {
    endTransfer(dest);
  }
}

/**
 * 下载到文件。先写 .part，校验后原子改名。
 * @returns {Promise<{skipped:boolean, size:number, sha1:string|null}>}
 */
async function downloadFile(url, dest, opts = {}) {
  const {
    sha1 = null,
    size = null,
    timeout = 60000,
    source = 'auto',
    onProgress = null,
    verifyExisting = false,
    retries = 4,
    signal = null,
    alternates = [],
  } = opts;

  await ensureDir(path.dirname(dest));

  try {
    const stat = await fsp.stat(dest);
    if (stat.isFile() && (size == null || stat.size === size)) {
      if (!verifyExisting || !sha1) {
        return { skipped: true, size: stat.size, sha1: null };
      }
      const actual = await hashFile(dest);
      if (actual === sha1) return { skipped: true, size: stat.size, sha1: actual };
    }
  } catch {
    /* 文件不存在 */
  }

  let lastErr = null;
  const urls = [...new Set([...candidates(url, source), ...alternates])];
  for (let attempt = 0; attempt < retries; attempt += 1) {
    let retryableSeen = false;
    for (const candidate of urls) {
      const tmp = `${dest}.${process.pid}.${attempt}.part`;
      let slotHeld = false;
      const releaseSlot = () => {
        if (slotHeld) {
          slotHeld = false;
          downloadSlots.release();
        }
      };
      try {
        if (signal && signal.aborted) throw new Error('已取消');
        await downloadSlots.acquire();
        slotHeld = true;
        const { res } = await httpRequest(candidate, { timeout });
        const total = Number(res.headers['content-length']) || size || 0;
        let received = 0;
        beginTransfer(dest, total);
        const hash = crypto.createHash('sha1');
        const meter = new Transform({
          transform(chunk, enc, callback) {
            received += chunk.length;
            hash.update(chunk);
            updateTransfer(dest, received, total);
            if (onProgress) onProgress({ received, total, url: candidate });
            if (signal && signal.aborted) {
              callback(new Error('已取消'));
              return;
            }
            callback(null, chunk);
          },
        });
        res.setTimeout(timeout, () => res.destroy(new Error('下载超时（长时间没有数据）')));
        const out = fs.createWriteStream(tmp);
        const onAbort = () => {
          res.destroy(new Error('已取消'));
          out.destroy(new Error('已取消'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          await pipeline(res, meter, out);
        } finally {
          signal?.removeEventListener('abort', onAbort);
          releaseSlot();
          endTransfer(dest);
        }
        const actual = hash.digest('hex');
        if (sha1 && actual !== sha1) {
          await fsp.rm(tmp, { force: true });
          // 内容坏了：先重下一次（可能只是这次传输被截断），重试用尽再报错
          const err = new Error(`SHA1 不匹配：期望 ${sha1}，实际 ${actual}`);
          err.retryable = true;
          throw err;
        }
        if (size != null && received !== size) {
          await fsp.rm(tmp, { force: true });
          const err = new Error(`文件大小不匹配：期望 ${size}，实际 ${received}`);
          err.retryable = true;
          throw err;
        }
        await fsp.rename(tmp, dest);
        return { skipped: false, size: received, sha1: actual };
      } catch (e) {
        lastErr = e;
        if (isRetryable(e)) retryableSeen = true;
        releaseSlot();
        await fsp.rm(tmp, { force: true }).catch(() => {});
      }
    }
    if (signal && signal.aborted) break;
    // 404 / 403 这类错误换源也没用，直接给出结果，不要白等四轮退避
    if (!retryableSeen) break;
    if (attempt + 1 < retries) {
      // 429 会带 Retry-After；5xx / TLS 断连走指数退避
      await sleep(backoffDelay(attempt, lastErr));
    }
  }
  throw lastErr || new Error(`下载失败：${url}`);
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * 小并发任务池。用于几千个资源文件。
 */
class TaskPool {
  constructor(concurrency = 12, { aria2 = null } = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.cancelled = false;
    // 可选的外部加速器（见 launcher/aria2.js）；为空就只用内置分片下载
    this.aria2 = aria2 && aria2.enabled ? aria2 : null;
    this.lastAria2Error = null;
    // 用户设置的并发数 = 全局连接池容量。大文件的分片和小文件的整包都从这里申请连接。
    downloadSlots.setCapacity(this.concurrency);
  }

  cancel() {
    this.cancelled = true;
  }

  async run(tasks, { onProgress, label = '' } = {}) {
    const total = tasks.length;
    let done = 0;
    let bytes = 0;
    let skipped = 0; // 本地已有、未真正下载的任务数（不进 bytes）
    let totalBytes = tasks.reduce((sum, t) => sum + (Number(t.size) || 0), 0);
    let pendingTasks = tasks;
    let next = 0;
    const errors = [];
    let lastEmit = 0;

    const emit = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 120) return;
      lastEmit = now;
      if (onProgress) {
        onProgress({
          label,
          done,
          total,
          bytes,
          totalBytes,
          percent: total ? Math.round((done / total) * 1000) / 10 : 0,
          skipped,
        });
      }
    };

    // 可选：先交给 aria2 批量加速。成功的不再重复下载；失败的交回内置引擎（结果不变差）。
    if (this.aria2?.enabled && tasks.length) {
      try {
        const batch = tasks.slice();
        const res = await this.aria2.download(batch, {
          concurrency: this.concurrency,
          signal: tasks[0]?.signal || null,
          onProgress: (p) => {
            done = Math.max(done, Number(p.done) || 0);
            bytes = Math.max(bytes, Number(p.bytes) || 0);
            emit();
          },
        });
        // onProgress 已经把 aria2 完成的文件计进 done/bytes；这里按最终成功列表
        // 「对齐」而不是再累加一遍（否则 1 个文件会显示成 2/1）。
        // 失败的文件会被重新交给内置引擎，不能把它们的半截字节留在进度里。
        done = res.ok.length;
        bytes = res.ok.reduce((sum, task) => sum + (Number(task.size) || 0), 0);
        emit(true);
        if (!res.failed.length) {
          return { done, bytes, skipped, totalBytes };
        }
        pendingTasks = res.failed.map((item) => item.task);
      } catch (e) {
        // aria2 起不来 / 全挂：整批退回内置引擎，并把原因记下来供日志排查
        this.lastAria2Error = e;
        pendingTasks = tasks;
        done = 0;
        bytes = 0;
        for (const task of pendingTasks) task._lastReceived = 0;
      }
    }

    const worker = async () => {
      while (true) {
        if (this.cancelled) return;
        const index = next;
        next += 1;
        if (index >= pendingTasks.length) return;
        const task = pendingTasks[index];
        try {
          const size = Number(task.size) || 0;
          const fileOpts = {
            sha1: task.sha1,
            size: task.size,
            source: task.source,
            alternates: Array.isArray(task.alternates) ? task.alternates : [],
            verifyExisting: Boolean(task.verifyExisting),
            signal: task.signal,
            onProgress: (p) => {
              const delta = p.received - (task._lastReceived || 0);
              task._lastReceived = p.received;
              bytes += delta;
              emit();
            },
          };
          let result;
          if (size >= SEGMENT_MIN_FILE && !task.singleStream) {
            // 大文件走分片，尾部只剩它一个时也能吃满连接池
            try {
              result = await downloadFileSegmented(task.url, task.dest, fileOpts);
            } catch (e) {
              if (!/分片/.test(e.message)) throw e;
              task._lastReceived = 0;
              result = await downloadFile(task.url, task.dest, fileOpts);
            }
          } else {
            result = await downloadFile(task.url, task.dest, fileOpts);
          }
          if (result.skipped) {
            // 跳过 ≠ 下载：以前把 task.size 加进 bytes，进度浮层就永远显示「已下载几百 MB」
            skipped += 1;
          }
        } catch (e) {
          // 不再「攒够 8 个错误就中止整批」：一个坏文件不该拖垮其余几百个。
          // 失败先记下来，把能下的都下完，最后统一汇总报错。
          errors.push({ task, error: e });
        } finally {
          done += 1;
          emit();
        }
      }
    };

    emit(true);
    await Promise.all(Array.from({ length: Math.min(this.concurrency, Math.max(total, 1)) }, () => worker()));
    emit(true);
    if (errors.length) {
      const first = errors[0];
      const err = new Error(
        `${label || '下载'}失败（${errors.length}/${total} 个文件）：${first.error.message}`
      );
      err.failed = errors.length;
      err.total = total;
      err.details = errors.map((x) => ({ url: x.task.url, dest: x.task.dest, message: x.error.message }));
      throw err;
    }
    return { done, bytes, skipped, totalBytes };
  }
}

module.exports = {
  USER_AGENT,
  DEFAULT_TIMEOUT,
  DOWNLOAD_SOURCE_DEFS,
  normalizeSourceId,
  isKnownSource,
  normalizeMirrorBase,
  setCustomMirror,
  getCustomMirror,
  setSourceRanking,
  getSourceRanking,
  sanitizeSourceRanking,
  getDownloadSources,
  sourceLabel,
  classifyDownloadUrl,
  toOfficialUrl,
  measureSources,
  measureDownloadUrl,
  mirrorUrl,
  candidates,
  httpRequest,
  fetchBuffer,
  fetchText,
  fetchJson,
  fetchJsonCached,
  downloadFile,
  hashFile,
  sha1Buffer,
  TaskPool,
  onTransferStats,
  probeLatency,
  // 分片调度（给测试与诊断用）
  planSegments,
  downloadFileSegmented,
  downloadSlots,
  Semaphore,
  SEGMENT_MIN_FILE,
  SEGMENT_MIN_BYTES,
  SEGMENT_MAX_BYTES,
  CHUNKS_PER_LANE,
  SEGMENT_RETRIES,
  // 重试策略（给测试与诊断用）
  isRetryable,
  backoffDelay,
  parseRetryAfter,
  // 传输统计：导出是为了让测试能验证「进度单调、下完不清零」
  beginTransfer,
  updateTransfer,
  endTransfer,
  transferSnapshot: buildStats,
  resetTransferState,
};
