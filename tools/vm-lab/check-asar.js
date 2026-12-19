'use strict';
// 打包后核对：关键修复是否真的进了 asar
const asar = require('@electron/asar');

const archive = process.argv[2] || 'release/win-unpacked/resources/app.asar';
const rd = (p) => asar.extractFile(archive, p).toString('utf8');

const css = rd('src\\renderer\\css\\app.css');
const app = rd('src\\renderer\\js\\app.js');
const net = rd('src\\main\\util\\net.js');
const firewall = rd('src\\main\\launcher\\firewall.js');

const checks = [
  // 频闪只可能来自「给格子挂无限闪烁动画」，注释里出现 dl-blink 不算
  ['CSS 没有 animation: dl-blink', !/animation:\s*dl-blink/.test(css)],
  ['CSS 边格子是静态高亮', /\.dl-cell\.on\.edge\s*\{[^}]*box-shadow/.test(css) && !/\.dl-cell\.on\.edge\s*\{[^}]*animation/.test(css)],
  ['app.js 矩阵单调填充 dlLitCells', /dlLitCells/.test(app)],
  ['app.js 百分比高水位 dlPctHigh', /dlPctHigh/.test(app)],
  ['net.js 累计统计 batchDone', /batchDone/.test(net)],
  ['net.js 无半成品分片调度', !/downloadSegment|rangeRequest/.test(net)],
  ['firewall 提权参数自行加引号', /winQuoteArg/.test(firewall) && /buildElevatedScript/.test(firewall)],
];

let bad = 0;
for (const [name, ok] of checks) {
  if (!ok) bad += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}`);
}
console.log(bad ? `\n${bad} 项不符合预期` : '\n全部符合预期');
process.exit(bad ? 1 : 0);
