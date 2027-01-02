'use strict';

/**
 * 游戏语言：Minecraft 第一次进世界前会把语言写进 <gameDir>/options.txt 的 lang 行，
 * 全新安装默认 en_us —— 用户看到的就是英文界面。
 *
 * 这里在每次启动前检查一次：
 *   - 没有 options.txt        → 建一个，直接写 lang:zh_cn
 *   - 有 lang 行且是 en_us    → 改成 zh_cn
 *   - 已经是别的语言（用户自己选的 ja_jp 之类）→ 不动
 * 只改 lang 一行，其它键原样保留（options.txt 里每行一个键，顺序无所谓）。
 */

const fsp = require('fs').promises;
const path = require('path');

const DEFAULT_LANG = 'zh_cn';
const LANG_LINE = /^lang:(.*)$/m;

/** 读出 options.txt 里的语言代码，没有就返回 null */
function parseLang(text) {
  const m = LANG_LINE.exec(String(text || ''));
  if (!m) return null;
  const value = m[1].trim();
  return value || null;
}

/** 把 lang 行写进文本：有就替换，没有就补一行 */
function withLang(text, lang) {
  const src = String(text || '');
  if (!src.trim()) return `lang:${lang}\n`;
  if (LANG_LINE.test(src)) return src.replace(LANG_LINE, `lang:${lang}`);
  const sep = src.endsWith('\n') ? '' : '\n';
  return `${src}${sep}lang:${lang}\n`;
}

/**
 * 保证这个游戏目录的语言是 `lang`（默认中文）。
 * 返回 { changed, lang, current, reason }：
 *   reason: created（新建 options.txt）/ flipped（把 en_us 改掉）/ already / user-choice / no-game-dir
 */
async function ensureGameLanguage(gameDir, lang = DEFAULT_LANG) {
  if (!gameDir) return { changed: false, lang: null, current: null, reason: 'no-game-dir' };
  const file = path.join(gameDir, 'options.txt');
  let text = '';
  let existed = true;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    existed = false;
  }
  const current = existed ? parseLang(text) : null;

  // 已经是目标语言（用户自己选的也是中文）就直接认，不重复写
  if (existed && current === lang) {
    return { changed: false, lang, current, reason: 'already' };
  }
  // 用户自己挑过的其它语言（ja_jp 之类）不覆盖；游戏默认的 en_us 不算「用户挑的」
  if (existed && current && current !== 'en_us') {
    return { changed: false, lang: current, current, reason: 'user-choice' };
  }

  await fsp.mkdir(gameDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, withLang(text, lang), 'utf8');
  await fsp.rename(tmp, file);
  return { changed: true, lang, current, reason: existed ? 'flipped' : 'created' };
}

module.exports = { DEFAULT_LANG, parseLang, withLang, ensureGameLanguage };
