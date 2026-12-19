'use strict';
// 核对新包里是否包含：侧栏底部导航修复、组网标签不换行
const asar = require('@electron/asar');
const archive = 'release/win-unpacked/resources/app.asar';
const read = (p) => asar.extractFile(archive, p).toString('utf8');
const app = read('src\\renderer\\js\\app.js');
const css = read('src\\renderer\\css\\app.css');
const checks = [
  ['导航修复：全局点击不再排除侧栏底部 .nav-item', /!\s*routeEl\.closest\(['"]?#nav['"]?\)/.test(app)],
  ['组网标签 nowrap', /\.vpn-head \.badge\s*\{[^}]*white-space:\s*nowrap/.test(css)],
  ['组网卡片允许换行', /\.vpn-head\s*\{[^}]*flex-wrap:\s*wrap/.test(css)],
];
let bad = 0;
for (const [name, ok] of checks) {
  if (!ok) bad += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}`);
}
console.log(bad ? `\n${bad} 项不符` : '\n全部符合');
process.exit(bad ? 1 : 0);
