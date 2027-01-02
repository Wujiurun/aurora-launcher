'use strict';

/**
 * 版本 id 校验。版本 id 同时是目录名（versions/<id>/）和 JSON 文件名。
 *
 * 官方版本清单里有带空格的名字（`3D Shareware v1.34`、`1.14.2 Pre-Release 4` 等），
 * 旧规则只允许 [A-Za-z0-9._-]，会把这些版本误判成「版本名不合法」。
 * 这里只挡真正会出问题的字符：路径分隔符、Windows 保留字符、控制字符、
 * 首尾空白、末尾的点/空格、以及 '..'。
 */
function isSafeVersionId(value) {
  const id = value == null ? '' : String(value);
  if (!id || id.length > 120) return false;
  if (id === '.' || id === '..' || id.includes('..')) return false;
  if (!id.trim() || id !== id.trim()) return false;
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(id)) return false;
  if (/[. ]$/.test(id)) return false;
  return true;
}

module.exports = { isSafeVersionId };
