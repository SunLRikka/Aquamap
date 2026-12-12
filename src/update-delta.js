'use strict';

// Electron treats app.asar as a directory. Hash the actual installed bytes.
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { isProtected } = require('./update-apply');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const validLength = n => Number.isSafeInteger(n) && n >= 0 && n <= 2 ** 31;

async function hashFile(file, signal) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal, highWaterMark: 1024 * 1024 })) hash.update(chunk);
  return hash.digest('hex');
}

// The delta only constructs a ZIP in the updates directory. The independently
// published full-ZIP hash must match before the normal installer can see it.
async function restoreZip({ delta, dest, root, from, to, sha256, size, signal }) {
  const input = await fs.promises.open(delta, 'r');
  const part = dest + '.rebuilding';
  let output;
  try {
    async function read(file, pos, length) {
      const buf = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const n = (await file.read(buf, got, length - got, pos + got)).bytesRead;
        if (!n) throw new Error('delta-truncated');
        got += n;
      }
      return buf;
    }
    const len = (await read(input, 0, 4)).readUInt32LE();
    if (len > 4 * 1024 * 1024) throw new Error('delta-header');
    const m = JSON.parse((await read(input, 4, len)).toString());
    if (m.format !== 1 || m.from !== from || m.to !== to || m.sha256 !== sha256 || !sha256 ||
        !validLength(size) || m.size !== size || !Array.isArray(m.files) || m.files.length > 500 ||
        !Array.isArray(m.ops) || m.ops.length > 60000) throw new Error('delta-version');
    // realpath expands Windows short names and junctions. Compare both sides
    // in the same namespace, including when the installation root is an alias.
    const realRoot = await fs.promises.realpath(root);
    const sources = [];
    for (const { name, before } of m.files) {
      signal?.throwIfAborted();
      if (typeof name !== 'string' || isProtected(name)) throw new Error('delta-path');
      const source = path.join(realRoot, name);
      if (before) {
        const actual = await fs.promises.realpath(source);
        const rel = path.relative(realRoot, actual);
        if (rel.startsWith('..') || path.isAbsolute(rel) || await hashFile(actual, signal) !== before) throw new Error('delta-base');
        sources.push(actual);
      } else sources.push(null);
    }
    output = await fs.promises.open(part, 'wx');
    const hash = crypto.createHash('sha256');
    let written = 0;
    for (const [index, offset, count] of m.ops) {
      if (!validLength(count) || !validLength(offset) || written + count > size ||
          !Number.isInteger(index) || (index !== -1 && !sources[index])) throw new Error('delta-range');
      const src = index === -1 ? input : await fs.promises.open(sources[index], 'r');
      try {
        for (let n = 0; n < count;) {
          signal?.throwIfAborted();
          const buf = await read(src, offset + n + (index === -1 ? 4 + len : 0), Math.min(count - n, 1024 * 1024));
          await output.writeFile(buf);
          hash.update(buf);
          written += buf.length;
          n += buf.length;
        }
      } finally { if (src !== input) await src.close(); }
    }
    if (written !== size || hash.digest('hex') !== sha256) throw new Error('delta-integrity');
    await output.close();
    signal?.throwIfAborted();
    await fs.promises.rename(part, dest);
    output = null;
  } finally {
    await input.close();
    if (output) {
      await output.close().catch(() => {});
      await fs.promises.unlink(part).catch(() => {});
    }
  }
}

module.exports = { digest, restoreZip, hashFile };
