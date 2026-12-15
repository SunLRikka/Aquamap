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
function createRaidScreenshotJob({ read = readRaidPng, eligible, analyze, publish, onNonBackpack, retainFailure, remove = fs.unlink, log }) {
  let job = null;
  let pending = null;
  function enqueue(dir, name, context) {
    if (typeof name !== 'string' || !/\.png$/i.test(name) || path.basename(name) !== name) return false;
    const start = performance.now();
    function report(message) {
      try { log?.(`${message} · ${Math.round(performance.now() - start)}ms · 截图 ${JSON.stringify(name)}`); } catch {}
    }
    if (!eligible(context)) { report('跳过：当前不可估值'); return false; }
    if (job && !onNonBackpack) { report('跳过：上张截图仍在分析'); return false; }
    const file = path.join(dir, name);
    const readPromise = Promise.resolve().then(() => read(file)).catch(() => {
      report('跳过：读取截图失败');
      return undefined;
    });
    const current = { file, readPromise, context, report };
    if (job) {
      pending?.report('跳过：待处理截图已被更新截图替换');
      pending = current;
    } else run(current);
    return true;
  }
  function run(current) {
    job = current;
    const { readPromise, context, report } = current;
    let input;
    void readPromise.then(async bytes => {
      input = bytes;
      if (bytes === undefined) return;
      if (!bytes) { report('跳过：截图格式或大小无效'); return; }
      if (!eligible(context)) { report('跳过：估值条件已变化'); return; }
      const result = await analyze(bytes, context);
      if (result?.failed) await retainFailure?.(current.file, bytes, result.reason);
      if (!eligible(context)) { report('跳过：估值结果已过期'); return; }
      if (result?.nonBackpack) onNonBackpack?.();
      if (typeof result?.reason === 'string') { report(`跳过：${result.reason}`); return; }
      if (!result) { report('跳过：估值无结果'); return; }
      if (pending) { report('跳过：已有更新截图'); return; }
      publish(result);
      const rows = result.payload?.rows?.length;
      if (result.payload?.status === 'health') {
        const alerts = result.payload.healthTargets || result.payload.alerts || [];
        report(`已交付健康提示 · ${alerts.length} 项`);
      } else report(Number.isSafeInteger(rows) ? `已交付估值 · ${rows} 项` : '已交付估值');
    }).catch(async () => {
      report('跳过：背包估值失败');
      if (input) await retainFailure?.(current.file, input, '背包估值失败');
    }).finally(() => {
      const next = pending;
      pending = null;
      job = null;
      if (next) run(next);
    });
  }
  function deleteFile(file) {
    const read = job?.file === file ? job.readPromise : pending?.file === file ? pending.readPromise : undefined;
    return Promise.resolve(read).then(() => remove(file)).catch(() => {});
  }
  return { enqueue, deleteFile };
}

module.exports = { createRaidScreenshotJob, readRaidPng };
