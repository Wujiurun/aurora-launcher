'use strict';

/** aria2 探测：Windows 随包的是英文版，Linux 系统包的 --version 会随 locale 说中文。 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const aria2 = require('../src/main/launcher/aria2');

test('detect：中文输出的 aria2（aria2 版本 1.37.0）也能识别，不再退回内置引擎', async (t) => {
  if (process.platform === 'win32') return t.skip('用 shell 脚本伪造 aria2c 只在类 Unix 上跑');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-aria2-'));
  try {
    const fake = path.join(dir, 'aria2c');
    fs.writeFileSync(fake, '#!/bin/sh\nprintf "aria2 版本 1.37.0\\n\\nCopyright (C) 2006, 2019 Tatsuhiro Tsujikawa\\n"\nexit 0\n');
    fs.chmodSync(fake, 0o755);
    aria2.clearProbeCache();
    const found = await aria2.detect({ configPath: fake, force: true });
    assert.ok(found, '应当识别出伪造的 aria2c');
    assert.equal(found.version, '1.37.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
