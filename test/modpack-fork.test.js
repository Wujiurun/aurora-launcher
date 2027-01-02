'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { forkVersionForInstance, versionLabelFromFile, sanitizeVersionIdInput } = require('../src/main/launcher/modpacks');

test('整合包文件名推导版本标签：去掉扩展名、Windows/Linux 完整包后缀', () => {
  assert.equal(
    versionLabelFromFile('/x/惊变100天-蒸汽重制版-1.1.3-Windows-完整整合包.zip', 'jingbian-steam'),
    '惊变100天-蒸汽重制版-1.1.3'
  );
  assert.equal(versionLabelFromFile('/x/惊变100天-蒸汽重制版-1.1.3.mrpack', 'jingbian-steam'), '惊变100天-蒸汽重制版-1.1.3');
  assert.equal(versionLabelFromFile('/x/modpack.mrpack', '我的整合包'), '我的整合包');
  assert.equal(sanitizeVersionIdInput('a/b:c*d?'), 'abcd');
  assert.equal(sanitizeVersionIdInput('x..y.'), 'x.y');
});

test('forkVersionForInstance：复制版本目录并重命名 JSON/独立版 jar，原版本保留', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aurostrand-fork-'));
  try {
    const versionId = '1.20.1-Forge_47.4.32';
    const dir = path.join(root, 'versions', versionId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${versionId}.json`), JSON.stringify({ id: versionId, downloads: { client: {} } }));
    fs.writeFileSync(path.join(dir, `${versionId}.jar`), 'jar');
    fs.writeFileSync(path.join(dir, 'aurora.json'), JSON.stringify({ loader: 'forge' }));
    const newId = await forkVersionForInstance({
      gameDir: root,
      sourceVersionId: versionId,
      label: '火影忍者整合包',
    });
    assert.equal(newId, '火影忍者整合包');
    const newDir = path.join(root, 'versions', newId);
    assert.ok(fs.existsSync(path.join(newDir, `${newId}.json`)));
    assert.ok(fs.existsSync(path.join(newDir, `${newId}.jar`)));
    assert.ok(!fs.existsSync(path.join(newDir, `${versionId}.json`)));
    assert.equal(JSON.parse(fs.readFileSync(path.join(newDir, `${newId}.json`), 'utf8')).id, newId);
    // 原基础版本还在
    assert.ok(fs.existsSync(path.join(root, 'versions', versionId, `${versionId}.json`)));
    // 同名再次复制会得到 -2，不覆盖已有版本
    const second = await forkVersionForInstance({ gameDir: root, sourceVersionId: versionId, label: '火影忍者整合包' });
    assert.equal(second, '火影忍者整合包-2');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
