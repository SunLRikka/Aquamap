'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_PIXELS = 18_000_000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function readRaidPng(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size < 33 || size > MAX_BYTES) return null;
    const bytes = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== size || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    return width > 0 && height > 0 && width * height <= MAX_PIXELS ? bytes : null;
  } finally {
    await handle.close();
  }
}

/** The watcher and positioning callbacks never await this job. Deletion waits only for the input read. */
function createRaidScreenshotJob({ read = readRaidPng, eligible, analyze, publish, remove = fs.unlink }) {
  let job = null;
  function enqueue(dir, name, context) {
    if (job || typeof name !== 'string' || !/\.png$/i.test(name) || path.basename(name) !== name || !eligible(context)) return false;
    const file = path.join(dir, name);
    const readPromise = Promise.resolve().then(() => read(file)).catch(() => null);
    const current = { file, readPromise };
    job = current;
    void readPromise.then(async bytes => {
      if (!bytes || !eligible(context)) return;
      const result = await analyze(bytes, context);
      if (result && eligible(context)) publish(result);
    }).catch(() => {}).finally(() => { if (job === current) job = null; });
    return true;
  }
  function deleteFile(file) {
    const read = job?.file === file ? job.readPromise : undefined;
    return Promise.resolve(read).then(() => remove(file)).catch(() => {});
  }
  return { enqueue, deleteFile };
}

module.exports = { createRaidScreenshotJob, readRaidPng };
