'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const net = require('../src/main/util/net');
const { ConfigStore } = require('../src/main/config');

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const LIB = 'https://libraries.minecraft.net/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar';
const ASSET = 'https://resources.download.minecraft.net/b6/b62ca8ec10d07e6bf5ac8dae0c8c1d2e6a1e3356';
const FORGE =
  'https://files.minecraftforge.net/maven/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar';

test('下载源 id 兼容旧的 mirror，并拒绝未知值', () => {
  assert.equal(net.normalizeSourceId('mirror'), 'bmclapi');
  assert.equal(net.normalizeSourceId('USTC'), 'ustc');
  assert.equal(net.normalizeSourceId('unknown-value'), 'auto');
  assert.equal(net.isKnownSource('mirror'), true);
  assert.equal(net.isKnownSource('ustc'), true);
  assert.equal(net.isKnownSource('unknown-value'), false);
});

test('自动模式默认 BMCLAPI 优先，并把官方源放在最后兜底', () => {
  net.setCustomMirror('');
  net.setSourceRanking(null);
  const list = net.candidates(LIB, 'auto');
  assert.equal(
    list[0],
    'https://bmclapi2.bangbang93.com/maven/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
  assert.equal(list[list.length - 1], LIB);
});

test('HKMC 只用于清单和 Maven：客户端/版本 JSON/资源文件自动跳过它', () => {
  const CLIENT = 'https://piston-data.mojang.com/v1/objects/abc/client.jar';
  const hkmc = net.candidates(CLIENT, 'hkmc');
  assert.ok(!hkmc.some((url) => url.includes('mirror.hkmc.online')));
  assert.equal(hkmc[0], 'https://bmclapi2.bangbang93.com/v1/objects/abc/client.jar');
  assert.equal(hkmc[hkmc.length - 1], CLIENT);

  const VERSION_JSON = 'https://piston-meta.mojang.com/v1/packages/sha/26.4.json';
  const hkmcVersion = net.candidates(VERSION_JSON, 'hkmc');
  assert.ok(!hkmcVersion.some((url) => url.includes('mirror.hkmc.online')));
  assert.equal(hkmcVersion[0], 'https://bmclapi2.bangbang93.com/v1/packages/sha/26.4.json');
  assert.equal(hkmcVersion[hkmcVersion.length - 1], VERSION_JSON);

  const ASSET = 'https://resources.download.minecraft.net/ab/abcdef';
  const hkmcAsset = net.candidates(ASSET, 'hkmc');
  assert.ok(!hkmcAsset.some((url) => url.includes('mirror.hkmc.online')));
  assert.equal(hkmcAsset[0], 'https://bmclapi2.bangbang93.com/assets/ab/abcdef');
});

test('官方源模式只返回官方地址', () => {
  assert.deepEqual(net.candidates(LIB, 'official'), [LIB]);
});

test('中科大镜像走 Maven 根目录，不重复拼 /maven', () => {
  const list = net.candidates(LIB, 'ustc');
  assert.equal(
    list[0],
    'https://mirrors.ustc.edu.cn/bmclapi/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
  assert.ok(list.includes('https://bmclapi2.bangbang93.com/maven/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'));
  assert.equal(list[list.length - 1], LIB);
});

test('高校 Maven 镜像跳过 com/mojang 库，直接回退 BMCLAPI', () => {
  const MOJANG_LIB = 'https://libraries.minecraft.net/com/mojang/authlib/13.0.85/authlib-13.0.85.jar';
  const campusBases = [
    'mirrors.ustc.edu.cn',
    'mirrors.lzu.edu.cn',
    'mirrors.ha.edu.cn',
    'mirrors.nju.edu.cn',
    'mirrors.hit.edu.cn',
    'mirrors.zju.edu.cn',
    'mirror.sjtu.edu.cn',
    'mirrors.qlu.edu.cn',
    'mirrors.nyist.edu.cn',
    'mirrors.cernet.edu.cn',
  ];
  for (const source of ['ustc', 'lzu', 'hernet', 'nju']) {
    const list = net.candidates(MOJANG_LIB, source);
    assert.ok(!list.some((url) => campusBases.some((base) => url.includes(base))));
    assert.equal(
      list[0],
      'https://bmclapi2.bangbang93.com/maven/com/mojang/authlib/13.0.85/authlib-13.0.85.jar'
    );
    assert.equal(list[list.length - 1], MOJANG_LIB);
  }
});

test('新增的兰大 / 河南教育网 Maven 镜像地址正确', () => {
  const lzu = net.candidates(LIB, 'lzu');
  assert.equal(
    lzu[0],
    'https://mirrors.lzu.edu.cn/bmclapi/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
  const hernet = net.candidates(LIB, 'hernet');
  assert.equal(
    hernet[0],
    'https://mirrors.ha.edu.cn/bmclapi/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
});

test('高校镜像只镜像 Maven：清单和资源文件自动回退 BMCLAPI/官方', () => {
  const manifest = net.candidates(MANIFEST, 'ustc');
  assert.equal(manifest[0], 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json');
  assert.equal(manifest[manifest.length - 1], MANIFEST);
  assert.ok(!manifest.some((url) => url.includes('mirrors.ustc.edu.cn')));

  const asset = net.candidates(ASSET, 'ustc');
  assert.equal(asset[0], `https://bmclapi2.bangbang93.com/assets/${ASSET.split('/').slice(-2).join('/')}`);
  assert.equal(asset[asset.length - 1], ASSET);
  assert.ok(!asset.some((url) => url.includes('mirrors.ustc.edu.cn')));
});

test('Forge 官方 Maven 地址映射到 /maven，目录前缀不会被重复拼接', () => {
  const list = net.candidates(FORGE, 'bmclapi');
  assert.equal(
    list[0],
    'https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0-installer.jar'
  );
  assert.equal(list[list.length - 1], FORGE);
});

test('NeoForge 的 releases/snapshots 前缀会去掉，API 地址不套镜像', () => {
  const artifact = 'https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.1/neoforge-21.1.1.jar';
  const list = net.candidates(artifact, 'bmclapi');
  assert.equal(
    list[0],
    'https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/21.1.1/neoforge-21.1.1.jar'
  );
  assert.equal(list[list.length - 1], artifact);

  const api = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';
  assert.deepEqual(net.candidates(api, 'auto'), [api]);
});

test('自定义镜像同时尝试 /maven 与根目录两种布局', () => {
  net.setCustomMirror('https://mirror.example.com/bmclapi/');
  const list = net.candidates(LIB, 'custom');
  assert.equal(
    list[0],
    'https://mirror.example.com/bmclapi/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
  assert.equal(
    list[1],
    'https://mirror.example.com/bmclapi/maven/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
  assert.equal(list[list.length - 1], LIB);
});

test('自动模式按测速结果把最快的依赖源排在最前面', () => {
  net.setCustomMirror('');
  net.setSourceRanking({
    at: Date.now(),
    results: [
      {
        id: 'ustc',
        name: '中科大镜像（USTC）',
        base: 'https://mirrors.ustc.edu.cn/bmclapi',
        ok: true,
        probes: { maven: { ok: true, ms: 20, kbps: 5000, bytes: 262144, status: 206 } },
      },
      {
        id: 'bmclapi',
        name: 'BMCLAPI 官方镜像',
        base: 'https://bmclapi2.bangbang93.com',
        ok: true,
        probes: { maven: { ok: true, ms: 100, kbps: 800, bytes: 262144, status: 206 } },
      },
    ],
  });
  const list = net.candidates(LIB, 'auto');
  assert.equal(
    list[0],
    'https://mirrors.ustc.edu.cn/bmclapi/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'
  );
  assert.ok(list.indexOf('https://mirrors.ustc.edu.cn/bmclapi/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar') <
    list.indexOf('https://bmclapi2.bangbang93.com/maven/at/yawk/lz4/lz4-java/1.12.1-mojang/lz4-java-1.12.1-mojang.jar'));
  net.setSourceRanking(null);
});

test('自定义下载源写入配置后重新载入仍然存在（自动保存）', () => {
  const file = path.join(os.tmpdir(), `aurostrand-download-source-${process.pid}-${Date.now()}.json`);
  try {
    const cfg = new ConfigStore(file);
    cfg.update((data) => {
      data.downloadSource = 'custom';
      data.customDownloadSource = 'https://mirror.example.com/bmclapi/';
    });
    const again = new ConfigStore(file);
    assert.equal(again.get('downloadSource'), 'custom');
    assert.equal(again.get('customDownloadSource'), 'https://mirror.example.com/bmclapi');
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('超长或非 http(s) 的自定义地址不会被保存', () => {
  assert.equal(net.normalizeMirrorBase(`https://example.com/${'a'.repeat(1100)}`), '');
  assert.equal(net.normalizeMirrorBase('javascript:alert(1)'), '');
});

test('清空自定义地址时配置自动回退 auto，非法地址不会保存', () => {
  const file = path.join(os.tmpdir(), `aurostrand-download-source-${process.pid}-${Date.now()}-2.json`);
  try {
    const cfg = new ConfigStore(file);
    cfg.update((data) => {
      data.downloadSource = 'custom';
      data.customDownloadSource = 'https://mirror.example.com/bmclapi';
    });
    cfg.update((data) => {
      data.customDownloadSource = '';
    });
    assert.equal(cfg.get('customDownloadSource'), '');
    assert.equal(cfg.get('downloadSource'), 'auto');

    cfg.update((data) => {
      data.customDownloadSource = 'ftp://example.com/mirror';
    });
    assert.equal(cfg.get('customDownloadSource'), '');
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('measureDownloadUrl 用 Range 读取少量字节并算出吞吐', async () => {
  const data = Buffer.alloc(512 * 1024, 0x5a);
  const server = http.createServer((req, res) => {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const from = Number(range[1]);
      const to = range[2] ? Number(range[2]) : data.length - 1;
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${from}-${to}/${data.length}`,
        'Content-Length': to - from + 1,
      });
      res.end(data.subarray(from, to + 1));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length });
    res.end(data);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await net.measureDownloadUrl(`http://127.0.0.1:${port}/file`, { bytes: 128 * 1024 });
    assert.equal(result.ok, true);
    assert.equal(result.bytes, 128 * 1024);
    assert.ok(result.kbps > 0);
    assert.equal(result.status, 206);
  } finally {
    server.close();
  }
});

test('分片下载会跳过对 Range 回 200 的源，改用支持 206 的候选', async () => {
  const data = crypto.randomBytes(2 * 1024 * 1024);
  const server = http.createServer((req, res) => {
    if (req.url === '/full') {
      // 模拟对 Range 仍回 200 全量正文的镜像（例如部分高校源）
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length });
      res.end(data);
      return;
    }
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (!range) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(data);
      return;
    }
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : data.length - 1;
    res.writeHead(206, {
      'Content-Type': 'application/octet-stream',
      'Content-Range': `bytes ${from}-${to}/${data.length}`,
      'Content-Length': to - from + 1,
    });
    res.end(data.subarray(from, to + 1));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const dest = path.join(os.tmpdir(), `aurostrand-segment-fallback-${process.pid}-${Date.now()}.bin`);
  try {
    const result = await net.downloadFileSegmented(`http://127.0.0.1:${port}/full`, dest, {
      size: data.length,
      source: 'official',
      alternates: [`http://127.0.0.1:${port}/good`],
    });
    assert.equal(result.segments > 1, true);
    assert.ok(fs.readFileSync(dest).equals(data));
  } finally {
    fs.rmSync(dest, { force: true });
    fs.rmSync(`${dest}.${process.pid}.seg.part`, { force: true });
    server.close();
  }
});

test('测速探针拒绝 200 HTML 错误页和空响应', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>not found</body></html>');
      return;
    }
    if (req.url === '/jsonerr') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const html = await net.measureDownloadUrl(`http://127.0.0.1:${port}/html`);
    assert.equal(html.ok, false);
    const empty = await net.measureDownloadUrl(`http://127.0.0.1:${port}/empty`);
    assert.equal(empty.ok, false);
    const badManifest = await net.measureDownloadUrl(`http://127.0.0.1:${port}/jsonerr`, {
      expectManifest: true,
      bytes: 1024 * 1024,
    });
    assert.equal(badManifest.ok, false);
  } finally {
    server.close();
  }
});

test('TaskPool 把 alternates 传给下载引擎：主地址失败后使用备用地址', async () => {
  const data = crypto.randomBytes(128 * 1024);
  const sha1 = crypto.createHash('sha1').update(data).digest('hex');
  const server = http.createServer((req, res) => {
    if (req.url === '/bad') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length });
    res.end(data);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const dest = path.join(os.tmpdir(), `aurostrand-alt-${process.pid}-${Date.now()}.bin`);
  try {
    const pool = new net.TaskPool(2);
    const result = await pool.run([
      {
        url: `${base}/bad`,
        alternates: [`${base}/good`],
        dest,
        size: data.length,
        sha1,
        source: 'official',
      },
    ]);
    assert.equal(result.done, 1);
    assert.ok(fs.readFileSync(dest).equals(data));
  } finally {
    fs.rmSync(dest, { force: true });
    server.close();
  }
});
