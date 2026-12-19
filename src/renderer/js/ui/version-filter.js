/**
 * 下载中心版本分区/筛选（纯函数，无 DOM 依赖，供页面与测试共用）。
 *
 * 分区：全部 / 正式版 / 测试版(snapshot) / 远古版(old_alpha/old_beta) / 愚人节版。
 * Mojang 清单本身不带「愚人节」分类，这里按官方历史版本 id 固定列出（2026-12 清单核对）：
 *   15w14a / 1.RV-Pre1 / 3D Shareware v1.34 / 20w14infinite / 22w13oneblockatatime /
 *   23w13a_or_b / 24w14potato / 25w14craftmine / 26w14a
 * 注意：20w14a、23w13a、24w14a 这些是普通快照，不是愚人节版。
 */

export const APRIL_FOOLS = new Set([
  '15w14a',
  '1.RV-Pre1',
  '3D Shareware v1.34',
  '20w14infinite',
  '22w13oneblockatatime',
  '23w13a_or_b',
  '24w14potato',
  '25w14craftmine',
  '26w14a',
]);

export function categoryOf(v) {
  const id = String(v?.id || '');
  if (APRIL_FOOLS.has(id)) return 'aprilfools';
  if (v?.type === 'release') return 'release';
  if (v?.type === 'snapshot') return 'snapshot';
  if (String(v?.type || '').startsWith('old')) return 'old';
  return 'other';
}

/** 在完整清单上筛选（不是只筛已渲染的前几十行 —— 远古版排在清单最后，只筛 DOM 会永远是 0） */
export function filteredVersions(manifest, state = { type: 'all', year: '', query: '' }) {
  const q = String(state.query || '').trim().toLowerCase();
  return (manifest || []).filter((v) => {
    if (state.type && state.type !== 'all' && categoryOf(v) !== state.type) return false;
    if (state.year && !String(v.releaseTime || '').startsWith(state.year)) return false;
    if (q && !String(v.id || '').toLowerCase().includes(q)) return false;
    return true;
  });
}
