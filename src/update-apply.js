'use strict';

/**
 * 自动更新：把下载好的 zip 铺到程序目录（2026-12-01）。
 *
 * ## 为什么这一步不能由主进程自己完成
 *
 * 实测（本机 Node 22 + Windows 11）对一个**正在运行**的 exe：
 *
 *   1. rename 到 `xxx.old`        → 成功
 *   2. 把新文件 rename 到原路径    → 成功
 *   3. 删掉 `xxx.old`             → **EPERM**（旧进程还占着句柄）
 *
 * 也就是说"换文件"本身可以做到，但"清理旧文件"必须等旧进程退出。
 * 更麻烦的是主进程退出瞬间可能还要写配置/日志，自己替换自己容易把进程搞崩。
 *
 * 所以这里只做**纯计算**：比对目录、算出要写哪些文件、要保护哪些用户数据，
 * 产出一个替换计划（JSON）。真正动手的是 `updater/Program.cs` 的 `--plan` 模式 ——
 * 它在主进程退出后接管，按计划铺文件、清旧文件、启动新版。
 *
 * ## 用户数据必须活着
 *
 * 用户的配置、标注、任务进度都在**程序目录下的 `SunMap_data`**（见 main.js 的
 * `USER_DATA_DIR_NAME`）。如果更新时把新包整目录覆盖上去，这些会被清空 ——
 * 那是比不更新严重得多的事故。所以替换计划里显式列出"保护清单"，
 * 保护清单里的内容既不覆盖，也不删除。
 *
 * ## 边界
 *
 * - 只碰程序目录内部；不写注册表、不到 Program Files 以外的地方动文件。
 * - 不解压到程序目录再移动（先解到 `<用户数据>/updates/staging`，验证完整后再逐文件铺）。
 * - 解包和计划失败都返回 `{ok:false}`。切换后的故障处理取决于运行计划的更新器版本。
 */

// 安装器处理的是归档的原始字节。Electron 的 fs 会把 app.asar 当作虚拟目录。
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const runFile = promisify(execFile);
const path = require('path');
const zlib = require('zlib');

/** 更新时绝不覆盖/删除的目录名与文件名（相对程序根目录） */
const PROTECTED = [
  'Aquamap_data',         // 跨品牌升级后保留原始存档
  'SunMap_data',          // 用户配置 / 标注 / 任务进度 / 日志
  'tarkov-offline-map-temp', // 2026-11-15 之前的旧数据目录名，老用户还在用
];
const protectedKeys = new Set(PROTECTED.map((name) => name.toLowerCase()));
const ROLLBACK_PREFIX = '.sunmap-update-rollback-';
const OCR_ROOTS = ['resources/paddle_ocr', 'resources/paddle_ocr_models'];
const isOcrPath = (key) => OCR_ROOTS.some((root) => key === root || key.startsWith(root + '/'));
const ONNX_OCR_ROOT = 'resources/ocr_onnx';
const ONNX_OCR_FILES = ['sunmapocr.exe', 'det.onnx', 'rec.onnx', 'ppocrv5_dict.txt', 'onnxruntime.dll', 'opencvsharpextern.dll'];

/**
 * 判断某个相对路径是否受保护（等于保护项，或在其内部）。
 *
 * 凡是"看起来不正常"的路径一律当受保护处理（拒绝写入）：空、绝对路径、盘符开头、
 * 带 `..` 穿越的，都不该出现在替换计划里。宁可少铺一个文件，也不能写错地方。
 *
 * @param {string} rel 以 `/` 分隔的相对路径
 * @returns {boolean}
 */
function isProtected(rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/');
  // Win32 会折叠尾部点/空格，且 ADS 与设备名不指向普通文件。
  const invalid = parts.some((part) => !part || /[. ]$/.test(part) ||
    /[<>:"|?*\u0000-\u001f]/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)|~[0-9]+(?:\.|$)/i.test(part));
  const top = parts[0].toLowerCase();
  return invalid || protectedKeys.has(top) || top.startsWith(ROLLBACK_PREFIX) || top.startsWith('.aquamap-update-rollback-') || top.startsWith('.sunmap_data.import-');
}

/**
 * 最小 zip 读取器：只支持本项目自己产出的 zip（deflate / store，无 zip64、无加密）。
 *
 * 用它而不是第三方库：解压逻辑必须和 `tools/make-release-zip.js` 的写入逻辑配对，
 * 两边都是本项目的一部分，格式边界完全可控，也便于单测。
 *
 * @param {string} zipPath
 * @returns {Array<{name:string, method:number, compSize:number, size:number,
 *                  localOffset:number, crc:number}>}
 */
function readZipEntries(zipPath) {
  const buf = Buffer.isBuffer(zipPath) ? zipPath : fs.readFileSync(zipPath);
  // 从尾部找 EOCD（签名 0x06054b50），最多回退 64KB（zip 注释最长 65535）
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到中央目录）');

  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length) throw new Error('中央目录已损坏');
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('中央目录签名不正确');
    const method = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const compSize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOffset = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compSize, size, localOffset, crc });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * 从 zip 里取出某个条目的原始内容。
 *
 * @param {Buffer} buf 整个 zip 的 buffer
 * @param {object} entry readZipEntries 返回的条目
 * @returns {Buffer}
 */
function extractEntry(buf, entry) {
  const lo = entry.localOffset;
  if (buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('本地文件头签名不正确');
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const body = buf.slice(start, start + entry.compSize);
  let out;
  if (entry.method === 0) out = body;
  else if (entry.method === 8) out = zlib.inflateRawSync(body);
  else throw new Error('不支持的压缩方式：' + entry.method);
  if (zlib.crc32) {
    const crc = zlib.crc32(out) >>> 0;
    if (crc !== entry.crc) throw new Error('CRC 校验失败：' + entry.name);
  }
  return out;
}

/**
 * 把 zip 解到暂存目录，返回解出的文件清单。
 *
 * 安全约束：拒绝绝对路径、`..` 穿越和受保护路径 —— 即使 zip 被替换成恶意内容，
 * 也不能写到程序目录之外或用户数据里。
 *
 * @param {string} zipPath
 * @param {string} stagingDir
 * @returns {{ok:boolean, error?:string, files?:Array<{rel:string, size:number}>}}
 */
function extractTo(zipPath, stagingDir) {
  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });
    const buf = fs.readFileSync(zipPath);
    const entries = readZipEntries(buf);
    const files = [];
    const seen = new Set();
    for (const ent of entries) {
      const rel = ent.name.replace(/\\/g, '/');
      if (rel.endsWith('/')) continue;                        // 目录条目，跳过（按文件自动建）
      if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new Error('zip-absolute-path');
      if (rel.split('/').some((part) => part === '..')) throw new Error('zip-path-traversal');
      if (isProtected(rel)) continue;
      const key = rel.toLowerCase();
      if (seen.has(key)) throw new Error('duplicate-incoming-path');
      seen.add(key);
      const dest = path.join(stagingDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, extractEntry(buf, ent));
      files.push({ rel, size: ent.size });
    }
    return { ok: true, files };
  } catch (e) {
    // 失败时**必须**把暂存区清干净：留着半成品，下次 apply 会因为目录里混着旧文件
    // 算出一份错误的替换计划（宁可让用户重下一遍）。
    // 这里用 throw + 统一 catch 而不是 for 里 return：return 会把"已经写进去的那几个文件"留下。
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    return { ok: false, error: (e && e.message) || 'extract-failed' };
  }
}

/**
 * 生成替换计划：哪些文件要铺、哪些目录要清、哪些必须保留。
 *
 * 之所以要"清理清单"：新版本可能删除了某些文件（比如弃用的 dll、改名后的资源）。
 * 只做覆盖不动删除的话，旧文件会一直留着，偶发地被程序加载 —— 那是很难查的玄学 bug。
 *
 * @param {string} stagingDir 已解压的新版本
 * @param {string} targetDir  程序目录（exe 所在目录）
 * @param {{retireLegacyOcr?: boolean}} options 完整 ONNX 候选自动退役旧 OCR，也可显式指定
 * @returns {{ok:boolean, error?:string, plan?:object}}
 */
function buildPlan(stagingDir, targetDir, { retireLegacyOcr = false } = {}) {
  try {
    const targetRoot = fs.realpathSync(targetDir);
    const stagingRoot = fs.realpathSync(stagingDir);
    const stageRel = path.relative(targetRoot, stagingRoot).split(path.sep).join('/');
    // 正常暂存区在 SunMap_data/updates 下。避免误把目标目录或未保护的暂存文件写进计划。
    const isChild = (rel) => rel && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel);
    const targetRel = path.relative(stagingRoot, targetRoot).split(path.sep).join('/');
    if (!stageRel || isChild(targetRel) ||
        (isChild(stageRel) && !protectedKeys.has(stageRel.split('/')[0].toLowerCase()))) {
      return { ok: false, error: 'staging-overlaps-target' };
    }
    const incoming = [];
    const walk = (dir, base) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        const rel = path.relative(base, abs).split(path.sep).join('/');
        if (isProtected(rel)) continue;
        if (ent.isDirectory()) walk(abs, base);
        else if (ent.isFile()) incoming.push(rel);
      }
    };
    walk(stagingRoot, stagingRoot);
    if (!incoming.length) return { ok: false, error: 'staging-empty' };

    const incomingSet = new Set();
    const incomingDirs = new Set();
    for (const rel of incoming) {
      const key = rel.toLowerCase();
      if (incomingSet.has(key)) return { ok: false, error: 'duplicate-incoming-path' };
      incomingSet.add(key);
      for (let dir = path.posix.dirname(key); dir !== '.'; dir = path.posix.dirname(dir)) incomingDirs.add(dir);
    }

    const hasOnnx = incomingDirs.has(ONNX_OCR_ROOT);
    if (hasOnnx && ONNX_OCR_FILES.some(name => !incomingSet.has(`${ONNX_OCR_ROOT}/${name}`))) {
      return { ok: false, error: 'onnx-ocr-incomplete' };
    }
    const retireOcr = retireLegacyOcr === true || hasOnnx;
    if (retireOcr && [...incomingSet].some(isOcrPath)) return { ok: false, error: 'retired-ocr-still-shipped' };

    const stale = [];
    const removeDirs = [];
    const scan = (dir) => {
      let empties = true;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        const rel = path.relative(targetRoot, abs).split(path.sep).join('/');
        const key = rel.toLowerCase();
        if (isProtected(rel)) {
          empties = false;
        } else if (ent.isSymbolicLink() && (incomingSet.has(key) || incomingDirs.has(key))) {
          throw new Error('target-contains-link: ' + rel);
        } else if (!retireOcr && isOcrPath(key) && !incomingDirs.has(key)) {
          empties = false;
        } else if (ent.isDirectory()) {
          const childEmpties = scan(abs) && !incomingDirs.has(key);
          // 只清理发布资源子目录。按子目录先行排列，执行器仍须重新检查为空。
          if (childEmpties && key.startsWith('resources/')) removeDirs.push(rel);
          else empties = false;
        } else if (ent.isFile() && !incomingSet.has(key)) {
          stale.push(rel);
        } else {
          // 保留现有文件及链接，不能把它们所在的树视为空目录。
          empties = false;
        }
      }
      return empties;
    };
    scan(targetRoot);

    return {
      ok: true,
      plan: {
        version: null,          // 由调用方填
        stagingDir,
        targetDir,
        // 执行器在事务内替换文件，成功后才能清理 removeDirs 和暂存目录。
        write: incoming,
        remove: stale,
        removeDirs,
        keep: PROTECTED.slice(),
        createdAt: new Date().toISOString(),
      },
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'plan-failed' };
  }
}

/**
 * 2.6.8 执行器只删文件。新版启动时只清理明确退役的资源空目录，允许重复运行。
 * 保留含文件或链接的分支；如果 resources 自身或检测路径发生重定向则跳过。
 */
async function pruneLegacyEmptyDirs(resourcesDir, { retireLegacyOcr = false } = {}) {
  const root = path.resolve(resourcesDir);
  const roots = ['app.asar.unpacked/data'];
  if (retireLegacyOcr === true) roots.push(...OCR_ROOTS.map((rel) => path.posix.basename(rel)));
  try {
    const locations = await Promise.all(roots.map((rel) => fs.promises.lstat(path.join(root, rel))
      .catch((err) => { if (err.code !== 'ENOENT') throw err; })));
    if (locations.every((location) => !location)) return { removed: [], errors: [] };
    // Node 只把常见的 symlink/junction 暴露为链接，其他 Windows 重解析点由 .NET 检查。
    const runner = path.join(root, 'updater', 'sunmap-updater.exe');
    const current = await fs.promises.realpath(runner);
    const key = (name) => process.platform === 'win32' ? name.toLowerCase() : name;
    if (key(current) !== key(runner)) throw new Error('旧资源清理跳过重定向的更新器路径');
    const args = ['--prune-legacy-empty-dirs', root];
    if (retireLegacyOcr === true) args.push('--retire-ocr');
    const { stdout } = await runFile(runner, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    return JSON.parse(stdout);
  } catch (error) {
    return { removed: [], errors: [error.message] };
  }
}

module.exports = {
  PROTECTED, isProtected, readZipEntries, extractEntry,
  extractTo, buildPlan, pruneLegacyEmptyDirs,
};
