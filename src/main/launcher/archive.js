'use strict';

/**
 * 完整整合包（zip）的创建和解压。
 *
 * Windows 10/11 自带 bsdtar，用它流式压缩/解压，避免把几 GB 的数据一次性读进内存。
 * 其它平台优先用 zip/unzip 命令，不存在时回退到项目已有的 adm-zip。
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const AdmZip = require('adm-zip');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const MAX_ARCHIVE_ENTRIES = 200000;
const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024 * 1024;
const EXEC_MAX_BUFFER = 64 * 1024 * 1024;

function windowsTar() {
  if (process.platform !== 'win32') return '';
  const explicit = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(explicit) ? explicit : 'tar.exe';
}

function validateArchiveEntry(rawName) {
  const name = String(rawName || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '');
  if (!name) return;
  if (
    name.startsWith('/') ||
    /^[A-Za-z]:/.test(name) ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    throw new Error(`压缩包里有非法路径：${rawName}`);
  }
  const parts = name.split('/').filter(Boolean);
  for (const part of parts) {
    if (
      part === '.' ||
      part === '..' ||
      /[<>:"|?*]/.test(part) ||
      /[ .]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    ) {
      throw new Error(`压缩包里有非法路径：${rawName}`);
    }
  }
}

async function maybeRun(command, args, options) {
  try {
    return await execFileAsync(command, args, {
      windowsHide: true,
      maxBuffer: EXEC_MAX_BUFFER,
      ...options,
    });
  } catch (e) {
    if (/非法路径/.test(String(e.message || ''))) throw e;
    return null;
  }
}

async function zipDirectory(sourceDir, zipFile) {
  const src = path.resolve(String(sourceDir || ''));
  const out = path.resolve(String(zipFile || ''));
  await fsp.mkdir(path.dirname(out), { recursive: true });
  await fsp.rm(out, { force: true }).catch(() => {});

  const tar = windowsTar();
  if (tar) {
    const result = await maybeRun(tar, ['--format=zip', '-c', '-f', out, '-C', src, '.'], {});
    if (result) {
      // bsdtar 的 -a 按扩展名猜格式且大小写敏感；显式指定 zip 后再核对 PK 文件头。
      let valid = false;
      try {
        const handle = await fsp.open(out, 'r');
        try {
          const header = Buffer.alloc(4);
          await handle.read(header, 0, 4, 0);
          valid = header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
        } finally {
          await handle.close();
        }
      } catch {
        valid = false;
      }
      if (valid) return out;
      await fsp.rm(out, { force: true }).catch(() => {});
    }
    await fsp.rm(out, { force: true }).catch(() => {});
  }

  if (process.platform !== 'win32') {
    const result = await maybeRun('zip', ['-r', '-q', out, '.'], { cwd: src });
    if (result) return out;
    await fsp.rm(out, { force: true }).catch(() => {});
  }

  const zip = new AdmZip();
  zip.addLocalFolder(src);
  zip.writeZip(out);
  return out;
}

async function unzipDirectory(zipFile, destDir) {
  const archive = path.resolve(String(zipFile || ''));
  const dest = path.resolve(String(destDir || ''));
  await fsp.mkdir(dest, { recursive: true });

  const tar = windowsTar();
  if (tar) {
    const listed = await maybeRun(tar, ['-tf', archive], {});
    if (listed) {
      const lines = String(listed.stdout || '').split(/\r?\n/);
      for (const line of lines) {
        if (line) validateArchiveEntry(line);
      }
      const result = await maybeRun(tar, ['-xf', archive, '-C', dest], {});
      if (result) return dest;
      await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(dest, { recursive: true });
    }
  }

  if (process.platform !== 'win32') {
    const listed = await maybeRun('unzip', ['-Z1', archive], {});
    if (listed) {
      const lines = String(listed.stdout || '').split(/\r?\n/);
      for (const line of lines) {
        if (line) validateArchiveEntry(line);
      }
      // unzip 对「local/central 文件名编码不一致」等告警会以退出码 1 结束，但文件其实全部解出来了。
      // 之前只看成功=null 判失败，回退到 AdmZip，而 AdmZip 读 >2GiB 的包会触发 Node
      // ERR_FS_FILE_TOO_LARGE（File size ... is greater than 2 GiB）—— 完整包就导不进去。
      let unzipOk = false;
      try {
        await execFileAsync('unzip', ['-q', '-o', archive, '-d', dest], {
          windowsHide: true,
          maxBuffer: EXEC_MAX_BUFFER,
        });
        unzipOk = true;
      } catch (e) {
        if (Number(e && e.code) === 1) unzipOk = true; // 1 = 有警告，内容已解出
      }
      if (unzipOk) {
        const entries = await fsp.readdir(dest).catch(() => []);
        if (entries.length > 0) return dest;
      }
      await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(dest, { recursive: true });
    }
  }

  const zip = new AdmZip(archive);
  let count = 0;
  let total = 0;
  for (const entry of zip.getEntries()) {
    validateArchiveEntry(entry.entryName);
    count += 1;
    if (count > MAX_ARCHIVE_ENTRIES) throw new Error('压缩包条目太多，不像是完整整合包');
    total += Number(entry.header?.size || 0);
    if (total > MAX_ARCHIVE_BYTES) throw new Error('压缩包解压后太大，超出上限');
  }
  zip.extractAllTo(dest, true);
  return dest;
}

module.exports = { zipDirectory, unzipDirectory, validateArchiveEntry };
