'use strict';

const os = require('os');

const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
const ARCH = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'arm64' : process.arch;

function osMatches(ruleOs) {
  if (!ruleOs) return true;
  if (ruleOs.name && ruleOs.name !== OS_NAME) return false;
  if (ruleOs.arch) {
    if (ruleOs.arch === 'x86' && ARCH !== 'x86') return false;
    if (ruleOs.arch === 'x86_64' && ARCH !== 'x86_64') return false;
    if (ruleOs.arch === 'arm64' && ARCH !== 'arm64') return false;
  }
  if (ruleOs.version) {
    try {
      if (!new RegExp(ruleOs.version).test(os.release())) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function featureMatches(ruleFeatures, features) {
  if (!ruleFeatures) return true;
  for (const [key, wanted] of Object.entries(ruleFeatures)) {
    if (Boolean(features?.[key]) !== Boolean(wanted)) return false;
  }
  return true;
}

/** 按 Mojang 的规则列表判断某个库/参数是否启用。 */
function evaluateRules(rules, features = {}) {
  if (!Array.isArray(rules) || rules.length === 0) return true;
  let allowed = false;
  let matched = false;
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    if (!osMatches(rule.os)) continue;
    if (!featureMatches(rule.features, features)) continue;
    matched = true;
    allowed = rule.action === 'allow';
    if (rule.action === 'disallow') allowed = false;
  }
  return matched ? allowed : false;
}

/** 把带 rules 的参数列表展开成字符串数组。 */
function flattenArguments(list, features = {}) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (typeof item === 'string') {
      out.push(item);
    } else if (item && typeof item === 'object') {
      if (!evaluateRules(item.rules, features)) continue;
      const value = item.value;
      if (Array.isArray(value)) out.push(...value.map(String));
      else if (typeof value === 'string') out.push(value);
    }
  }
  return out;
}

function substitute(value, vars) {
  return String(value).replace(/\$\{([^}]+)\}/g, (whole, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      const v = vars[key];
      return v == null ? '' : String(v);
    }
    return whole;
  });
}

/** 1.12 及更早版本使用 minecraftArguments 单字符串，需要按 shell 规则切分。 */
function splitLegacyArguments(str) {
  const out = [];
  let cur = '';
  let quote = null;
  let escaped = false;
  for (const ch of String(str || '')) {
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** 把 JVM 参数字符串按空白拆开，保留引号内的空格。 */
function parseUserArgs(str) {
  return splitLegacyArguments(str);
}

module.exports = {
  OS_NAME,
  ARCH,
  evaluateRules,
  flattenArguments,
  substitute,
  splitLegacyArguments,
  parseUserArgs,
};
