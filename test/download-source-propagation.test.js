'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Installer } = require('../src/main/launcher/installer');
const { buildInputFile } = require('../src/main/launcher/aria2');

test('依赖库和 natives 的下载任务会继承设置里的下载源', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-source-prop-'));
  try {
    const config = {
      get(key) {
        if (key === 'gameDir') return gameDir;
        if (key === 'downloadSource') return 'ustc';
        return undefined;
      },
    };
    const installer = new Installer({
      config,
      logger: { info() {}, warn() {}, error() {} },
      versions: {},
      java: {},
    });
    const resolved = {
      libraries: [
        {
          name: 'com.example:demo:1.0',
          downloads: {
            artifact: {
              path: 'com/example/demo/1.0/demo-1.0.jar',
              url: 'https://libraries.minecraft.net/com/example/demo/1.0/demo-1.0.jar',
              sha1: 'abc',
              size: 1,
            },
          },
        },
      ],
    };
    const { jobs } = installer._collectLibraries(resolved);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].source, 'ustc');
  } finally {
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('aria2 input-file 的多镜像 URI 必须写在同一行并用 TAB 分隔', () => {
  const sha1 = 'a'.repeat(40);
  const file = buildInputFile([
    {
      url: 'https://libraries.minecraft.net/a/b.jar',
      urls: [
        'https://mirrors.ustc.edu.cn/bmclapi/a/b.jar',
        'https://mirrors.hit.edu.cn/bmclapi/a/b.jar',
        'https://libraries.minecraft.net/a/b.jar',
      ],
      dest: path.join(os.tmpdir(), 'a', 'b.jar'),
      sha1,
    },
  ]);
  const lines = file.split(/\r?\n/);
  const uriLines = lines.filter((line) => line.startsWith('https://'));
  assert.equal(uriLines.length, 1, '一个任务只能有一行 URI，否则 aria2 会当成多个下载任务');
  assert.equal(
    uriLines[0],
    [
      'https://mirrors.ustc.edu.cn/bmclapi/a/b.jar',
      'https://mirrors.hit.edu.cn/bmclapi/a/b.jar',
      'https://libraries.minecraft.net/a/b.jar',
    ].join('\t')
  );
  assert.ok(file.includes(`checksum=sha-1=${sha1}`));
});

test('aria2 input-file 会过滤带换行的 URL，并拒绝带控制字符的目标路径', () => {
  const file = buildInputFile([
    {
      url: 'https://example.com/a.jar\n  dir=C:/evil',
      dest: path.join(os.tmpdir(), 'a', 'b.jar'),
    },
  ]);
  assert.ok(!file.includes('dir=C:/evil'));
  assert.throws(
    () =>
      buildInputFile([
        {
          url: 'https://example.com/a.jar',
          dest: path.join(os.tmpdir(), 'a\n  out=evil', 'b.jar'),
        },
      ]),
    /控制字符/
  );
});
