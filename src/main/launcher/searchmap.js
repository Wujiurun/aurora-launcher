'use strict';

/**
 * 中文 → 英文关键词映射。
 *
 * Modrinth 的搜索索引里只有英文标题和简介，直接拿「连锁挖矿」去搜基本是 0 结果。
 * 这里维护一张常用中文叫法的对照表，搜索前先把中文换成英文关键词。
 *
 * 规则很简单，故意不做模糊匹配：
 *   - 命中哪个词条就整串替换（长的优先，「连锁挖矿」不会被「连锁」拆走）
 *   - 换完还剩中文（说明这张表没覆盖）就退回原文，不硬凑，免得搜出一堆无关结果
 */

const ENTRIES = [
  { cn: ['连锁挖矿', '连锁采集', '连锁挖掘', '连锁破坏'], en: 'vein mining' },
  { cn: ['一键砍树', '砍树', '树木砍伐'], en: 'timber' },
  { cn: ['小地图'], en: "xaero's minimap" },
  { cn: ['墓地', '墓碑', '死亡点'], en: 'gravestone' },
  { cn: ['尸体', '死亡不掉落'], en: 'corpse' },
  { cn: ['背包整理', '物品整理', '一键整理'], en: 'inventory sorting' },
  { cn: ['更多箱子', '铁箱子'], en: 'iron chests' },
  { cn: ['存储', '仓库', '存储网络'], en: 'refined storage' },
  { cn: ['传送', '传送石', '传送点'], en: 'waystones' },
  { cn: ['等价交换'], en: 'projecte' },
  { cn: ['拔刀剑'], en: 'slashblade' },
  { cn: ['饰品', '饰品栏'], en: 'curios' },
  { cn: ['农夫乐事', '农业', '种田'], en: "farmer's delight" },
  { cn: ['钓鱼'], en: 'fishing' },
  { cn: ['地牢'], en: 'dungeons' },
  { cn: ['任务', '任务书'], en: 'ftb quests' },
  { cn: ['建筑', '建筑模板'], en: 'building' },
  { cn: ['魔法'], en: 'ars nouveau' },
  { cn: ['枪械', '枪'], en: 'guns' },
  { cn: ['飞机'], en: 'aircraft' },
  { cn: ['恐龙'], en: 'dinosaurs' },
  { cn: ['宠物'], en: 'pets' },
  { cn: ['血月'], en: 'blood moon' },
  { cn: ['附魔'], en: 'enchantment' },
  { cn: ['村庄'], en: 'villages' },
  { cn: ['优化', '性能优化'], en: 'sodium' },
  { cn: ['光影', '着色器'], en: 'shaders' },
  { cn: ['高清修复'], en: 'optifine' },
  { cn: ['工业', '工业时代'], en: 'industrial craft' },
  { cn: ['机械动力'], en: 'create' },
];

// 长词优先，避免「连锁」把「连锁挖矿」拆开
const ALIASES = ENTRIES.flatMap((e) => e.cn.map((cn) => ({ cn, en: e.en }))).sort(
  (a, b) => b.cn.length - a.cn.length
);

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

/** 有没有中文（用来决定要不要翻译、要不要给用户提示） */
function hasChinese(text) {
  return CJK.test(String(text || ''));
}

/**
 * 把一句中文搜索词换成英文关键词。
 * 返回 { original, used, translated }：
 *   - used 是真正要发给 Modrinth 的 query
 *   - translated=false 表示没翻（本来就是英文、或表里没有）
 */
function translateQuery(raw) {
  const original = String(raw || '').trim();
  if (!original) return { original, used: '', translated: false };
  if (!hasChinese(original)) return { original, used: original, translated: false };

  let out = original;
  for (const alias of ALIASES) {
    if (out.includes(alias.cn)) out = out.split(alias.cn).join(alias.en);
  }
  // 没被占位词吃掉的中文（表里没收录）直接去掉，保留能用的英文部分
  out = out
    .replace(/[\u3400-\u4dbf\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!out) return { original, used: original, translated: false };
  return { original, used: out, translated: out.toLowerCase() !== original.toLowerCase() };
}

module.exports = { ENTRIES, translateQuery, hasChinese };
