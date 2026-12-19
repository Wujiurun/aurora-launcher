/**
 * 拼音 / 中文 / 英文三模搜索内核。
 *
 * 数据来源：`pinyin-data.js` 里的字符→拼音表，生成自 Unicode Unihan 的 kMandarin / kHanyuPinlu
 * （逐字、无声调、最多 3 个读音），所以运行期不需要联网、也不需要第三方依赖。
 *
 * 支持的输入形态（用「启动」这一项举例）：
 *   中文     启动 / 联机 / 设置        —— 直接子串匹配
 *   英文     Versions / memory / lan   —— 大小写不敏感的子串匹配
 *   全拼     qidong                    —— 连写匹配
 *   拼音分词 qi dong                   —— 每段各占一个音节（空格按音节切，是这个界面约定的输入法）
 *   首字母   qd                        —— 首字母连写
 */

import { PINYIN } from './pinyin-data.js';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/** 归一化：小写、半角空格、去掉首尾空白。 */
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u3000\t\r\n]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

function readingsOf(ch) {
  return PINYIN[ch] || null;
}

/**
 * 把一段文本切成音节：汉字 → 该字的读音数组；连续 ASCII 字母数字 → 一个原样音节。
 * 返回 [{ text, readings: string[] }]
 */
export function syllables(text) {
  const out = [];
  const src = String(text ?? '');
  let ascii = '';
  const flush = () => {
    if (ascii) {
      out.push({ text: ascii, readings: [ascii.toLowerCase()] });
      ascii = '';
    }
  };
  for (const ch of src) {
    if (CJK.test(ch)) {
      flush();
      const readings = readingsOf(ch);
      out.push({ text: ch, readings: readings && readings.length ? readings : [] });
    } else if (/[a-z0-9]/i.test(ch)) {
      ascii += ch;
    } else {
      flush();
    }
  }
  flush();
  return out;
}

/** 全拼（取第一读音；查不到的字按原字跳过）——"启动" → "qidong"。 */
export function pinyinOf(text) {
  return syllables(text)
    .map((s) => (s.readings[0] ?? (/[a-z0-9]/i.test(s.text) ? s.text.toLowerCase() : '')))
    .join('');
}

/** 首字母 —— "启动" → "qd"，"Versions" → "versions"（英文整词保留，方便 "v" 也能中）。 */
export function initialsOf(text) {
  return syllables(text)
    .map((s) => {
      const first = s.readings[0] ?? '';
      if (!first) return '';
      return /^[a-z0-9]/i.test(s.text) ? first.toLowerCase() : first.slice(0, 1);
    })
    .join('');
}

/** 所有可能的连写拼音（多音字取前 2 个读音做组合，最多 8 种，避免爆炸）。 */
export function pinyinVariants(text, limit = 8) {
  const parts = syllables(text).map((s) => (s.readings.length ? s.readings.slice(0, 2) : ['']));
  let acc = [''];
  for (const options of parts) {
    const next = [];
    for (const prefix of acc) {
      for (const opt of options) {
        next.push(prefix + opt);
        if (next.length >= limit * 4) break;
      }
    }
    acc = next.slice(0, limit * 4);
  }
  return [...new Set(acc)].filter(Boolean).slice(0, limit);
}

/**
 * 空格分词的拼音匹配：每个 token 依次吃掉一个音节的前缀（允许跳过音节，跳过扣分）。
 * "qi dong" vs 启动 → true；"qi qi" vs 启动器 → true（qi 命中第一个 qi）。
 */
export function matchTokens(text, tokens) {
  if (!tokens.length) return false;
  const syl = syllables(text).filter((s) => s.readings.length);
  let idx = 0;
  let skipped = 0;
  for (const token of tokens) {
    let found = -1;
    for (let i = idx; i < syl.length; i += 1) {
      const hit = syl[i].readings.some((r) => r.startsWith(token) || token.startsWith(r));
      if (hit) {
        found = i;
        break;
      }
    }
    if (found < 0) return false;
    skipped += found - idx;
    idx = found + 1;
  }
  return skipped <= 2;
}

/** 子序列模糊命中（"qdg" 命中 "qidongge"）——只用于兜底，分数最低。 */
function subsequence(haystack, needle) {
  let i = 0;
  for (const ch of haystack) {
    if (ch === needle[i]) i += 1;
    if (i >= needle.length) return true;
  }
  return needle.length === 0;
}

function fieldScore(field, q, tokens, { isLabel = false } = {}) {
  if (!field) return 0;
  const f = normalize(field);
  const squeeze = q.replace(/ /g, '');
  if (!q) return 0;

  // 中文 / 英文直接命中
  if (f === q) return isLabel ? 1000 : 900;
  if (f.startsWith(q)) return isLabel ? 940 : 840;
  if (f.includes(q)) return isLabel ? 880 : 780;

  // 全拼 / 首字母
  const variants = pinyinVariants(field);
  const initials = initialsOf(field);
  if (squeeze && variants.some((v) => v === squeeze)) return isLabel ? 760 : 700;
  if (squeeze && variants.some((v) => v.startsWith(squeeze))) return isLabel ? 720 : 660;
  if (squeeze && variants.some((v) => v.includes(squeeze))) return isLabel ? 640 : 580;
  if (squeeze && initials.startsWith(squeeze)) return isLabel ? 600 : 540;

  // 拼音分词：qi dong
  if (tokens.length > 1 && matchTokens(field, tokens)) return isLabel ? 560 : 500;

  // 兜底模糊
  if (squeeze.length >= 3 && variants.some((v) => subsequence(v, squeeze))) return isLabel ? 260 : 220;
  return 0;
}

/**
 * 给一条注册表条目打分。
 * @returns {{item:object, score:number, field:string}|null}
 */
export function scoreItem(item, query) {
  const q = normalize(query);
  if (!q) return null;
  const tokens = q.split(' ').filter(Boolean);
  if (!tokens.length) return null;

  const candidates = [
    { field: item.label, isLabel: true, tag: 'label' },
    { field: item.en, isLabel: false, tag: 'en' },
    ...(item.keywords || []).map((k) => ({ field: k, isLabel: false, tag: 'keyword' })),
  ];

  let best = null;
  for (const cand of candidates) {
    const score = fieldScore(cand.field, q, tokens, { isLabel: cand.isLabel });
    if (!score) continue;
    if (!best || score > best.score) best = { score, field: cand.tag };
  }
  if (!best) return null;
  // 设置类条目（同一页里滚到某一行）比整页条目略靠后，避免搜 "内存" 先给出「设置」整页
  const penalty = item.focus ? 40 : 0;
  return { item, score: best.score - penalty, field: best.field };
}

/** 排序后的搜索结果（同分保持注册表顺序）。 */
export function searchItems(query, items) {
  const hits = [];
  items.forEach((item, index) => {
    const hit = scoreItem(item, query);
    if (hit) hits.push({ ...hit, index });
  });
  hits.sort((a, b) => b.score - a.score || a.index - b.index);
  return hits;
}
