'use strict';
// File-only old/new OCR replay. The caller selects the fixtures and an isolated output directory.
// Usage:
//   node tools/ocr-compare.js stash-log <old.log> <new.log>
//   node tools/ocr-compare.js backpack <old.exe> <new.exe> <scratch-dir> <image> ...
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { isDeepStrictEqual } = require('node:util');
const { END_MARK } = require('../src/ocr-protocol');

function readStashLog(file) {
  const bytes = fs.readFileSync(file);
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8';
  const samples = [];
  const merged = { rows: [], reviews: [], summary: null, shifts: [] };
  let sample;
  for (const line of bytes.toString(encoding).split(/\r?\n/)) {
    const timing = line.match(/\((\d+) crops, (\d+)ms\)$/);
    if (timing) {
      sample = { calls: Number(timing[1]), ms: Number(timing[2]), rows: [], reviews: [], slots: [], summary: null };
      samples.push(sample);
      continue;
    }
    const row = line.match(/^(MATCH|MERGED) (\S+) .*? (\d+) FIR (\d+)(?: |$)/);
    if (row) {
      (row[1] === 'MATCH' ? sample : merged).rows.push([row[2], Number(row[3]), Number(row[4])]);
      continue;
    }
    const summary = line.match(/^(SUMMARY|MERGED_SUMMARY) (\d+) items, (\d+) count, (\d+) FIR, (\d+) review$/);
    if (summary) (summary[1] === 'SUMMARY' ? sample : merged).summary = summary.slice(2).map(Number);
    if (line.startsWith('REVIEW ')) sample.reviews.push(line.slice(7));
    if (line.startsWith('SLOT ')) sample.slots.push(line.slice(5));
    if (line.startsWith('SHIFT ')) merged.shifts.push(line.slice(6));
  }
  assert(samples.length && samples.every(s => s.summary) && merged.summary, 'incomplete stash replay log');
  merged.reviews = samples.flatMap(s => s.reviews);
  return { samples, merged };
}

function difference(oldValues, newValues) {
  const oldEntries = oldValues.map(value => JSON.stringify(value));
  const newEntries = newValues.map(value => JSON.stringify(value));
  const unmatched = (from, against) => {
    const pool = new Map();
    for (const key of against) pool.set(key, (pool.get(key) ?? 0) + 1);
    return from.filter(key => {
      const count = pool.get(key) ?? 0;
      if (count) pool.set(key, count - 1);
      return count === 0;
    }).map(key => JSON.parse(key));
  };
  return { removed: unmatched(oldEntries, newEntries), added: unmatched(newEntries, oldEntries) };
}

function stashReport(oldFile, newFile) {
  const baseline = readStashLog(oldFile), candidate = readStashLog(newFile);
  assert.equal(candidate.samples.length, baseline.samples.length, 'stash replay sample count differs');
  const samples = baseline.samples.map((old, index) => {
    const next = candidate.samples[index];
    return {
      sample: index,
      summary: [old.summary, next.summary],
      calls: [old.calls, next.calls],
      ms: [old.ms, next.ms],
      items: difference(old.rows, next.rows),
      review: difference(old.reviews, next.reviews),
      slots: difference(old.slots, next.slots),
    };
  });
  const totalsMs = samples.reduce((totals, sample) => totals.map((ms, index) => ms + sample.ms[index]), [0, 0]);
  return { samples, totalsMs, merged: {
    summary: [baseline.merged.summary, candidate.merged.summary],
    items: difference(baseline.merged.rows, candidate.merged.rows),
    review: difference(baseline.merged.reviews, candidate.merged.reviews),
    shiftsEqual: isDeepStrictEqual(baseline.merged.shifts, candidate.merged.shifts),
  } };
}

async function startHelper(exe, scratch) {
  const env = { ...process.env, PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True',
    TMP: scratch, TEMP: scratch, TMPDIR: scratch, DOTNET_BUNDLE_EXTRACT_BASE_DIR: scratch };
  const start = performance.now();
  const helper = spawn(path.resolve(exe), [], { windowsHide: true, env });
  const stdout = createInterface({ input: helper.stdout });
  const stderr = createInterface({ input: helper.stderr });
  let lines = [], pending, failure, stderrTail = '';
  stdout.on('line', line => {
    if (line !== END_MARK) { if (pending) lines.push(line); return; }
    if (!pending) return;
    const respond = pending;
    pending = null;
    respond(lines.join('\n'));
    lines = [];
  });
  helper.stdin.on('error', () => {});
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => abort(new Error('OCR ready timeout')), 90_000);
    const abort = error => {
      clearTimeout(timeout);
      failure = error;
      if (pending) { pending(null, error); pending = null; }
      reject(error);
    };
    stderr.on('line', line => {
      if (line === 'ready') {
        clearTimeout(timeout);
        resolve();
      } else {
        stderrTail = line.slice(-400);
        if (line.startsWith('MODEL_LOAD_FAIL')) abort(new Error(stderrTail));
      }
    });
    helper.on('error', abort);
    helper.on('close', code => abort(new Error(`OCR closed (${code}) ${stderrTail}`)));
  }).catch(error => { helper.kill(); throw error; });
  return {
    bootMs: Math.round(performance.now() - start),
    close: () => helper.stdin.end('quit\n'),
    read: (file, { x, y, w, h }) => new Promise((resolve, reject) => {
      if (failure) { reject(failure); return; }
      const timeout = setTimeout(() => { helper.kill(); respond(null, new Error('OCR request timeout')); }, 60_000);
      const respond = (text, error) => {
        clearTimeout(timeout);
        if (error || text.startsWith('OCR_ERROR')) reject(error ?? new Error(text));
        else resolve(text);
      };
      assert(!pending, 'OCR replay only allows one pending request');
      pending = respond;
      helper.stdin.write(`f "${path.resolve(file)}" ${x} ${y} ${w} ${h}\n`, error => { if (error) respond(null, error); });
    }),
  };
}

function decode(file) {
  const { status, stdout, stderr, error } = spawnSync('python', ['-c',
    'from PIL import Image;import sys,struct;im=Image.open(sys.argv[1]).convert("RGBA");sys.stdout.buffer.write(struct.pack("<II",*im.size)+im.tobytes("raw","BGRA"))',
    file], { maxBuffer: 150 * 1024 * 1024, windowsHide: true });
  if (status !== 0) throw error ?? new Error(String(stderr));
  return { width: stdout.readUInt32LE(), height: stdout.readUInt32LE(4), pixels: stdout.subarray(8) };
}

async function backpackReplay(exe, scratch, files, byText) {
  const { detectBackpackRegions, analyzeBackpackImage } = require('../src/backpack-value');
  const helper = await startHelper(exe, scratch);
  const samples = [];
  try {
    for (const file of files) {
      const image = decode(file), detection = detectBackpackRegions(image);
      const start = performance.now();
      let calls = 0, errors = 0;
      const result = await analyzeBackpackImage({ ...image, detection, byText, mode: 'pve', getNeeds: () => ({ rows: [], more: 0 }),
        ocrBox: async box => {
          calls++;
          try { return await helper.read(file, box); }
          catch (error) { errors++; throw error; }
        },
      });
      const rows = result.rows.map(({ itemId, count, fir, source, container, width, height, advice, reasons }) =>
        ({ itemId, count, fir, source, container, width, height, advice, reasons }));
      const summary = [rows.filter(row => row.itemId).length, result.totals.unresolvedRows,
        rows.filter(row => row.fir === 'confirmed').length];
      samples.push({ status: result.status, calls, errors, ms: Math.round(performance.now() - start), summary, rows });
    }
    return { bootMs: helper.bootMs, samples };
  } finally { helper.close(); }
}

async function main([mode, oldFile, newFile, scratch, ...files]) {
  if (mode === 'stash-log' && oldFile && newFile && !scratch) return stashReport(oldFile, newFile);
  if (mode !== 'backpack' || !newFile || !scratch || !files.length) throw new Error('see usage at top of tools/ocr-compare.js');
  const { buildEconIndex } = require('../src/econ-index');
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  fs.mkdirSync(scratch, { recursive: true });
  const replayDir = fs.mkdtempSync(path.join(path.resolve(scratch), 'ocr-replay-'));
  const copies = [];
  let old, next;
  try {
    for (const [index, file] of files.entries()) {
      const copy = path.join(replayDir, `image-${index}${path.extname(file)}`);
      fs.copyFileSync(file, copy);
      copies.push(copy);
    }
    old = await backpackReplay(oldFile, replayDir, copies, byText);
    next = await backpackReplay(newFile, replayDir, copies, byText);
  } finally {
    for (const copy of copies) fs.unlinkSync(copy);
  }
  const samples = old.samples.map((baseline, index) => {
    const candidate = next.samples[index];
    return { sample: index, status: [baseline.status, candidate.status],
      summary: [baseline.summary, candidate.summary], calls: [baseline.calls, candidate.calls],
      errors: [baseline.errors, candidate.errors], ms: [baseline.ms, candidate.ms],
      changedRows: baseline.rows.flatMap((row, i) => isDeepStrictEqual(row, candidate.rows[i])
        ? [] : [{ index: i, old: row, next: candidate.rows[i] }]),
      appendedRows: candidate.rows.slice(baseline.rows.length),
    };
  });
  return { bootMs: [old.bootMs, next.bootMs], samples };
}

if (require.main === module) main(process.argv.slice(2)).then(report => {
  console.log(JSON.stringify(report, null, 2));
}).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { readStashLog, stashReport, startHelper };
