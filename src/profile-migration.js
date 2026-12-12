'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// 只在首次启动迁入一份完整的用户档案。运行缓存、旧更新计划和进程锁不能跨版本复用。
const transient = /^(?:updates|cache|code cache|gpucache|dawn\w*cache|shadercache|grshadercache|crashpad|logs?|diagnostics|tmp|temp|singleton.*|lockfile|devtoolsactiveport|main-shown\.flag|.*\.log(?:\.\d+)?)$/i;
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function digest(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const block = Buffer.allocUnsafe(128 * 1024);
    let n;
    while ((n = fs.readSync(fd, block, 0, block.length, null))) hash.update(block.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function copyProfile(from, to, root = true) {
  for (const name of fs.readdirSync(from)) {
    if (root && transient.test(name)) continue;
    const src = path.join(from, name), dst = path.join(to, name);
    const stat = fs.lstatSync(src);
    if (stat.isDirectory()) {
      fs.mkdirSync(dst);
      copyProfile(src, dst, false);
    } else if (stat.isFile()) {
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      if (digest(src) !== digest(dst)) throw new Error(`文件校验失败：${src}`);
    } else {
      throw new Error(`旧目录包含链接或特殊文件：${src}`);
    }
  }
}

function importProfile(target, side, fallback, keep) {
  const parent = path.dirname(target), roaming = path.dirname(fallback);
  const candidates = [
    side, side && path.join(path.dirname(side), 'Aquamap_data'),
    side && path.join(path.dirname(side), 'tarkov-offline-map-temp'),
    fallback, path.join(roaming, 'Aquamap'), path.join(roaming, 'tarkov-offline-map'),
  ];
  let staging;
  try {
    const current = fs.lstatSync(target, { throwIfNoEntry: false });
    if (current) {
      if (!current.isDirectory()) throw new Error(`新存档路径不是普通目录：${target}`);
      return false;
    }
    for (const source of candidates) {
      if (!source || same(source, target)) continue;
      const stat = fs.lstatSync(source, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isDirectory()) throw new Error(`旧配置路径不是普通目录：${source}`);
      // 不要让 Electron 预建的空壳目录遮住真正的存档。
      const names = fs.readdirSync(source);
      if (![...keep, 'Local Storage', 'IndexedDB', 'custom-quest-progress.json', 'item-holdings.json'].some(n => names.includes(n))) continue;
      // 若用户把程序解压进旧存档，禁止把临时目录递归复制进自身。
      const rel = path.relative(source, parent);
      if (!rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))) {
        throw new Error(`请将安装目录移到旧存档之外：${source}`);
      }
      fs.mkdirSync(parent, { recursive: true });
      staging = fs.mkdtempSync(path.join(parent, `.${path.basename(target)}.import-`));
      copyProfile(source, staging);
      fs.renameSync(staging, target);
      return true;
    }
    return false;
  } catch (cause) {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
    throw new Error(`SunMap 无法迁移旧存档，原件未修改。请关闭旧版，检查磁盘空间与目录权限后重试。${cause.message}`, { cause });
  }
}

module.exports = { importProfile };
