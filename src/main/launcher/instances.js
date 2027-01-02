'use strict';

/**
 * 版本隔离 / 整合包实例。
 *
 * 默认所有版本共用一个游戏目录（config.gameDir）。若某个版本在
 * config.instanceGameDirs 里登记了独立目录，启动、Mod、存档、资源包
 * 都会落到那个目录，而 libraries / assets / versions 仍然共享，
 * 这样每个整合包可以有自己的一套 mods/config/存档，互不污染。
 */

const path = require('path');
const { isSafeVersionId } = require('../util/version-id');

function resolveGameDir(config, versionId) {
  const map = config.get('instanceGameDirs') || {};
  const id = versionId || config.get('selectedVersionId');
  const dir = id ? map[id] : '';
  if (dir && path.isAbsolute(dir)) return path.resolve(dir);
  return path.resolve(config.get('gameDir'));
}

function isIsolated(config, versionId) {
  const map = config.get('instanceGameDirs') || {};
  const id = versionId || config.get('selectedVersionId');
  return Boolean(id && map[id] && path.isAbsolute(map[id]));
}

function slugify(name) {
  const clean = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fa5._-]/g, '')
    .slice(0, 40);
  return clean || 'pack';
}

/** 整合包实例目录：<数据根>/instances/<slug> */
function instancePath(dataRoot, name) {
  return path.join(dataRoot, 'instances', slugify(name));
}

/** 自定义实例根目录下的实例目录：<instancesDir>/<slug> */
function instanceDir(instancesRoot, name) {
  return path.join(instancesRoot, slugify(name));
}

function setInstance(config, versionId, dir) {
  const id = String(versionId || '');
  if (!isSafeVersionId(id)) throw new Error('版本名不合法');
  if (!dir || !path.isAbsolute(String(dir))) throw new Error('实例目录必须是绝对路径');
  config.update((data) => {
    data.instanceGameDirs = { ...(data.instanceGameDirs || {}), [id]: path.resolve(dir) };
  });
  return path.resolve(dir);
}

function removeInstance(config, versionId) {
  config.update((data) => {
    const next = { ...(data.instanceGameDirs || {}) };
    delete next[String(versionId || '')];
    data.instanceGameDirs = next;
  });
  return true;
}

module.exports = { resolveGameDir, isIsolated, slugify, instancePath, instanceDir, setInstance, removeInstance };
