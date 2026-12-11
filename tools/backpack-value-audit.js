'use strict';

// Optional offline replay. Prints aggregate counts only. Originals are read-only.
// BACKPACK_OCR_EXE and BACKPACK_SCRATCH allow using an existing helper/ASCII temp root.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { END_MARK, parsePaddleResponse } = require('../src/ocr-protocol');
const { detectBackpackRegions, analyzeBackpackImage } = require('../src/backpack-value');
const { detectStashSlots } = require('../src/stash-shot-roi');

function decode(file) {
  const decoded = spawnSync('python', ['-c', 'from PIL import Image;import sys,struct;im=Image.open(sys.argv[1]).convert("RGBA");sys.stdout.buffer.write(struct.pack("<II",*im.size)+im.tobytes("raw","BGRA"))', file],
    { maxBuffer: 150 * 1024 * 1024, windowsHide: true });
  if (decoded.status !== 0 || decoded.stdout.length < 8) throw new Error('无法用本地 Pillow 解码 PNG');
  const width = decoded.stdout.readUInt32LE(0), height = decoded.stdout.readUInt32LE(4);
  return { width, height, pixels: decoded.stdout.subarray(8) };
}

function startHelper(exe) {
  const child = spawn(exe, [], { windowsHide: true, env: { ...process.env, PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' } });
  let pending;
  const failure = () => new Error('本地 PaddleOCR 未启动、退出或响应超时');
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(failure()); }, 30000);
    const finish = error => { clearTimeout(timer); if (error) reject(error); else resolve(); };
    createInterface({ input: child.stderr }).on('line', line => {
      if (line.trim() === 'ready') finish();
      else if (line.includes('MODEL_LOAD_FAIL')) finish(failure());
    });
    child.on('error', () => finish(failure()));
    child.on('exit', () => {
      finish(failure());
      pending?.(failure());
    });
  });
  let output = [];
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.trim() !== END_MARK) { if (pending) output.push(line); return; }
    if (output.some(line => line.startsWith('OCR_ERROR'))) pending?.(new Error('本地 OCR 无法读取裁剪区域'));
    else pending?.(null, parsePaddleResponse(output.join('\n')));
    output = [];
  });
  child.stdin.on('error', () => pending?.(failure()));
  return {
    ready,
    close: () => child.stdin.end('quit\n'),
    read: (file, { x, y, w, h }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); pending?.(failure()); }, 10000);
      pending = (err, text) => { clearTimeout(timer); pending = null; if (err) reject(err); else resolve(text); };
      child.stdin.write(`f ${file} ${x} ${y} ${w} ${h}\n`);
    }),
  };
}

async function run(files, exe) {
  if (!files.length) throw new Error('用法：node tools/backpack-value-audit.js <PNG> ...');
  const root = process.env.BACKPACK_SCRATCH || os.tmpdir();
  const scratch = exe ? fs.mkdtempSync(path.join(root, 'aquamap-ocr-')) : null;
  if (scratch && /[^\x00-\x7f]/.test(scratch)) {
    fs.rmdirSync(scratch);
    throw new Error('请通过 BACKPACK_SCRATCH 指定现有 ASCII 临时目录');
  }
  const helper = exe ? startHelper(exe) : null;
  const economyItems = helper ? require('../data/economy-dump.json') : null;
  try {
    if (helper) await helper.ready;
    for (const [ordinal, file] of files.entries()) {
      const image = decode(file);
      const start = performance.now();
      const detection = detectBackpackRegions(image);
      const roiMs = Math.round((performance.now() - start) * 10) / 10;
      const coverage = {};
      for (const region of detection.regions) {
        const metrics = coverage[region.source] ??= { regions: 0, closedSlots: 0, matched: 0, review: 0, priced: 0, fir: 0 };
        metrics.regions++;
        metrics.closedSlots += detectStashSlots(image, region).length;
      }
      const stats = { sample: ordinal + 1, status: detection.status, roiMs, coverage };
      if (helper && detection.status === 'inventory') {
        const copy = path.join(scratch, `${ordinal}.png`);
        let calls = 0, errors = 0;
        try {
          fs.copyFileSync(file, copy);
          const startAnalysis = performance.now();
          const result = await analyzeBackpackImage({ ...image, detection, economyItems, mode: 'pve',
            ocrBox: async box => {
              calls++;
              try { return await helper.read(copy, box); }
              catch (error) { errors++; throw error; }
            } });
          for (const row of result.rows) {
            const metrics = coverage[row.source];
            if (row.itemId) metrics.matched++;
            else metrics.review++;
            if (row.totalPrice != null) metrics.priced++;
            if (row.fir === 'confirmed') metrics.fir++;
          }
          Object.assign(stats, { calls, errors, analysisMs: Math.round(performance.now() - startAnalysis) });
        } finally { if (fs.existsSync(copy)) fs.unlinkSync(copy); }
      }
      console.log(JSON.stringify(stats));
    }
  } finally {
    helper?.close();
    if (scratch) fs.rmdirSync(scratch);
  }
}

run(process.argv.slice(2), process.env.BACKPACK_OCR_EXE).catch(error => {
  console.error(error.code ? `回放失败 (${error.code})` : error.message);
  process.exitCode = 1;
});
