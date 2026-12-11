'use strict';
// Real screenshot regression, requires locally installed Pillow and the existing
// offline ONNX or PaddleOCR helper. No fixture images or generated data are committed.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { buildEconIndex } = require('../src/econ-index');
const { recognizeStashImage, mergeStashResults } = require('../src/stash-shot');
const { detectStashSlots, detectFoundInRaid } = require('../src/stash-shot-roi');
const { byText } = buildEconIndex(require('../data/economy-dump.json'));
const taskItems = { ...require('../data/requirements-dump.json').modes.pve };
const { buildHideoutIndex } = require('../src/ocr-needs');
const hideout = require('../data/market-dump.json').hideout;
for (const itemId of buildHideoutIndex(hideout.modules).keys()) if (!Object.hasOwn(taskItems, itemId)) taskItems[itemId] = [];
const [exe, ...files] = process.argv.slice(2);
if (!exe || !files.length) throw new Error('Usage: node tools/stash-shot-regression.js <ocr-helper.exe> <screenshot> ...');
const helper = spawn(exe, [], { windowsHide: true, env: { ...process.env, PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' } });
const lines = createInterface({ input: helper.stdout });
let handle, ready = false, failure;
const initialize = new Promise((resolve, reject) => {
  const err = createInterface({ input: helper.stderr });
  err.on('line', line => {
    if (line.trim() === 'ready') { ready = true; resolve(); }
    if (line.includes('MODEL_LOAD_FAIL')) reject(new Error(line));
  });
  helper.on('error', reject);
  helper.on('exit', code => { failure = new Error('OCR exited ' + code); if (!ready) reject(failure); if (handle) handle(failure); });
});
let output = [];
lines.on('line', line => {
  if (line === '__OCR_END__') { const text = output.join('\n'); output = []; const done = handle; handle = null; if (done) done(null, text); }
  else output.push(line);
});
function ocr(file, box) {
  if (failure) throw failure;
  return new Promise((resolve, reject) => {
    handle = (err, text) => err ? reject(err) : text.startsWith('OCR_ERROR') ? reject(new Error(text)) : resolve(text);
    helper.stdin.write(`f "${file}" ${box.x} ${box.y} ${box.w} ${box.h}\n`);
  });
}
async function run() {
  await initialize;
  const artifacts = path.join(__dirname, '..', 'test-artifacts');
  fs.mkdirSync(artifacts, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(artifacts, 'stash-regression-'));
  try {
    const results = [];
    for (const [index, original] of files.entries()) {
      const file = path.join(scratch, `shot-${index}${path.extname(original)}`);
      fs.copyFileSync(original, file);
      try {
        results.push(await analyze(file, original));
      } finally { fs.unlinkSync(file); }
    }
    const merged = mergeStashResults(results);
    for (const row of merged.matched) console.log('MERGED', row.itemId, row.name, row.count, 'FIR', row.foundInRaidCount);
    for (const row of merged.unresolved) console.log('MERGED_REVIEW', row.text, row.reason);
    console.log(`MERGED_SUMMARY ${merged.matched.length} items, ${merged.matched.reduce((n, row) => n + row.count, 0)} count, ${merged.matched.reduce((n, row) => n + row.foundInRaidCount, 0)} FIR, ${merged.unresolved.length} review`);
    const { scrollShift } = require('../src/stash-shot-scroll');
    for (let i = 1; i < results.length; i++) console.log('SHIFT', i - 1, i, scrollShift(results[i - 1].scroll, results[i].scroll));
  } finally { fs.rmdirSync(scratch); }
}
async function analyze(file, original) {
    const decoded = spawnSync('python', ['-c', 'from PIL import Image;import sys,struct;im=Image.open(sys.argv[1]).convert("RGBA");sys.stdout.buffer.write(struct.pack("<II",*im.size)+im.tobytes("raw","BGRA"))', file], { maxBuffer: 150 * 1024 * 1024, windowsHide: true });
    if (decoded.status !== 0) throw new Error(String(decoded.stderr));
    const width = decoded.stdout.readUInt32LE(), height = decoded.stdout.readUInt32LE(4), pixels = decoded.stdout.subarray(8);
    let calls = 0;
    const start = Date.now();
    const result = await recognizeStashImage({ width, height, pixels, byText, taskItems, ocrBox: async box => { calls++; const text = await ocr(file, box); if (process.env.STASH_OCR_TRACE) console.log('CROP', box.x, box.y, box.w, box.h, text.trim()); return text; } });
    console.log(original, `(${calls} crops, ${Date.now() - start}ms)`);
    for (const region of result.regions) {
      console.log('ROI', region.kind, region.x, region.y, region.w, region.h, `${region.cols}x${region.rows}`);
      const image = { width, height, pixels };
      const slots = detectStashSlots(image, region);
      for (const slot of slots) console.log('BADGE', slot.x, slot.y, slot.cols, slot.rows, detectFoundInRaid(image, slot, region.cell) ? 'FIR' : 'NO_FIR');
    }
    for (const row of result.matched) console.log('MATCH', row.itemId, row.name, row.count, 'FIR', row.foundInRaidCount, [...new Set(row.labels)].join('/'));
    for (const occurrence of result.occurrences || []) console.log('SLOT', occurrence.box.x, occurrence.box.y, occurrence.box.cols, occurrence.box.rows, occurrence.name, occurrence.count, occurrence.foundInRaid ? 'FIR' : 'NO_FIR');
    for (const row of result.unresolved) console.log('REVIEW', row.text, row.reason);
    console.log(`SUMMARY ${result.matched.length} items, ${result.matched.reduce((n,r)=>n+r.count,0)} count, ${result.matched.reduce((n,r)=>n+r.foundInRaidCount,0)} FIR, ${result.unresolved.length} review`);
    return result;
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { helper.stdin.end('quit\n'); });
