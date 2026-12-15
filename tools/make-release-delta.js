'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readZipEntries, extractEntry, isProtected } = require('../src/update-apply');
const { digest, restoreZip } = require('../src/update-delta');

// Index individual ASAR members so a header change or shifted files do not
// invalidate hundreds of MB of identical maps, icons and offline references.
function asarRanges(bytes) {
  const start = 8 + bytes.readUInt32LE(4);
  const root = JSON.parse(bytes.toString('utf8', 16, 16 + bytes.readUInt32LE(12)));
  const ranges = [];
  function visit(node) {
    if (node.files) Object.values(node.files).forEach(visit);
    else if (node.offset != null && node.size && !node.unpacked) {
      const offset = start + Number(node.offset);
      ranges.push({ offset, count: node.size, sha: digest(bytes.subarray(offset, offset + node.size)) });
    }
  }
  visit(root);
  return ranges.sort((a, b) => a.offset - b.offset);
}

function buildDelta(root, zip, from, to, dest) {
  const bytes = fs.readFileSync(zip);
  const entries = readZipEntries(bytes);
  const files = [], ops = [], chunks = [];
  let cursor = 0, payload = 0;
  function add(index, offset, count) {
    if (!count) return;
    const prev = ops.at(-1);
    if (prev && prev[0] === index && prev[1] + prev[2] === offset) prev[2] += count;
    else ops.push([index, offset, count]);
  }
  function copy(pos, index, offset, count) {
    if (pos < cursor || pos + count > bytes.length) throw new Error('overlapping ranges');
    if (pos > cursor) {
      chunks.push(bytes.subarray(cursor, pos));
      add(-1, payload, pos - cursor);
      payload += pos - cursor;
    }
    add(index, offset, count);
    cursor = pos + count;
  }
  for (const entry of entries) {
    const { name } = entry;
    if (isProtected(name)) throw new Error('protected path');
    // manifest 记录本机已启动后的来源名。目标 ZIP 的文件名由原 ZIP 头保留。
    const sourceName = name === 'resources/app.pak' ? 'resources/app.asar' : name;
    const file = path.join(root, sourceName);
    const src = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const target = extractEntry(bytes, entry);
    const before = src && digest(src), after = digest(target);
    const index = files.push({ name: sourceName, before, after }) - 1;
    // The bundled license is plain text outside the application archive.
    const appFile = /^resources\/app(?:\.asar(?:\.unpacked\/.*)?|\/(?:boot\.cjs|package\.json))$/i.test(sourceName);
    const licenseFile = sourceName === 'resources/LICENSE-SunMap.txt';
    if (before !== after && !appFile && !licenseFile && !/^[^/]+\.exe$/i.test(name)) return null;
    if (entry.method !== 0 || !src) continue;
    const pos = target.byteOffset - bytes.byteOffset;
    if (before === after) copy(pos, index, 0, src.length);
    else if (sourceName === 'resources/app.asar') {
      const previous = new Map(asarRanges(src).map(r => [r.sha, r.offset]));
      for (const r of asarRanges(target)) {
        if (previous.has(r.sha)) copy(pos + r.offset, index, previous.get(r.sha), r.count);
      }
    } else if (!licenseFile) {
      // The Windows version resource changes on every release. Compare all
      // blocks and decline the delta if this is a different Electron runtime.
      let changed = 0;
      for (let i = 0; i < target.length; i += 65536) {
        const block = target.subarray(i, i + 65536);
        // 换图标会平移尾部资源。只复用逐字节相同的块，仍对实际变动保留原有上限。
        const shifted = i + src.length - target.length;
        if (block.equals(src.subarray(i, i + 65536))) copy(pos + i, index, i, block.length);
        else if (name.endsWith('.exe') && shifted >= 0 && shifted !== i &&
                 block.equals(src.subarray(shifted, shifted + block.length))) {
          copy(pos + i, index, shifted, block.length);
        } else changed += block.length;
      }
      if (name.endsWith('.exe') && changed > 1024 * 1024) return null;
    }
  }
  copy(bytes.length, -1, 0, 0);
  const manifest = { format: 1, from, to, size: bytes.length, sha256: digest(bytes), files, ops };
  const header = Buffer.from(JSON.stringify(manifest));
  if (header.length + payload >= bytes.length || header.length > 4 * 1024 * 1024) return null;
  const len = Buffer.alloc(4);
  len.writeUInt32LE(header.length);
  fs.writeFileSync(dest, Buffer.concat([len, header, ...chunks]));
  return manifest;
}

async function main() {
  const [root, from, to] = process.argv.slice(2);
  const zip = `dist/SunMap-${to}-win-x64.zip`;
  const delta = `dist/SunMap-${from}-to-${to}-win-x64.delta`;
  const manifest = buildDelta(root, zip, from, to, delta);
  if (!manifest) return console.log('Runtime changed or no savings. Full ZIP only.');
  const dest = `${delta}.check`;
  await restoreZip({ root, delta, dest, from, to, sha256: manifest.sha256, size: manifest.size });
  fs.unlinkSync(dest);
  console.log('Delta reconstruction verified', delta, fs.statSync(delta).size);
}
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { buildDelta };
