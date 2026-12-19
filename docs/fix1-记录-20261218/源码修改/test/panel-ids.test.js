'use strict';

/**
 * 面板脚本里的 DOM id 必须唯一。
 *
 * 起因（2026-12-06）：遥测面板里我把进度条填充写成 id="telx-cpu"，又把顶部文字行也写成
 * id="telx-cpu"，重复 id 让 getElementById 抓到第一个（文字行），于是 setBar 把 0% 写到了
 * 文字行的 style.width 上 —— 进度条永远不涨、文字被挤成一列。肉眼看着像「样式没生效」，
 * 其实是 id 撞车。这个测试把这类错误钉死在测试里。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FILES = ['src/renderer/js/panel.js', 'src/renderer/deck.html', 'src/renderer/panel.html'];

function idsIn(source) {
  const ids = [];
  const re = /\bid="([^"$`]+)"/g; // 跳过模板里插值的 id（那种本来就动态）
  let m;
  while ((m = re.exec(source))) ids.push(m[1]);
  return ids;
}

test('渲染层 HTML 字面量里的 id 不重复', () => {
  for (const rel of FILES) {
    const file = path.join(__dirname, '..', rel);
    const src = fs.readFileSync(file, 'utf8');
    const ids = idsIn(src);
    const seen = new Map();
    const dups = [];
    for (const id of ids) {
      const n = (seen.get(id) || 0) + 1;
      seen.set(id, n);
      if (n === 2) dups.push(id);
    }
    assert.deepStrictEqual(dups, [], `${rel} 里有重复 id：${dups.join(', ')}`);
  }
});

test('遥测面板：文字行与进度条填充用的是不同 id', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/js/panel.js'), 'utf8');
  // 进度条填充是模板生成的 id="telx-${k}"（cpu/mem/disk/net）
  assert.ok(/id="telx-\$\{k\}"/.test(src), '进度条填充应由 id="telx-${k}" 生成');
  // 文字行必须是 -line 后缀，且不能再出现 id="telx-cpu" / id="telx-mem" 这种裸 id
  const ids = idsIn(src);
  assert.ok(ids.includes('telx-cpu-line'), '应有文字行 id=telx-cpu-line');
  assert.ok(ids.includes('telx-mem-line'), '应有文字行 id=telx-mem-line');
  assert.ok(!ids.includes('telx-cpu'), '文字行不许再用裸 id=telx-cpu（会与进度条撞车）');
  assert.ok(!ids.includes('telx-mem'), '文字行不许再用裸 id=telx-mem（会与进度条撞车）');
  // 进度条填充是动态 id（telx-cpu / telx-mem / telx-state），静态块不能占用这些 id。
  for (const id of ['telx-cpu', 'telx-mem', 'telx-state']) {
    assert.ok(!ids.includes(id), `静态 id 不能和进度条 id=${id} 撞车`);
  }
  // 代码里 setBar 写入的 id 也必须落在进度条那一套上
  assert.ok(/byId\(`telx-\$\{id\}`\)/.test(src), 'setBar 应写 `telx-${id}` 这一套 id');
});
