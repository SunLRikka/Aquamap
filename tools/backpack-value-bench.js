'use strict';

// electron tools/backpack-value-bench.js <helper.exe> <样本目录> [重复次数] [基线 ref]
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { promises: io } = fs;
const Module = require('node:module');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { app, nativeImage } = require('electron');
const { readRaidPng } = require('../src/raid-screenshot-job');
const { END_MARK, parsePaddleResponse } = require('../src/ocr-protocol');
const { createBackpackCropReader } = require('../src/backpack-value-crops');
const { buildEconIndex } = require('../src/econ-index');
const { analyzeBackpackImage, detectBackpackRegions } = require('../src/backpack-value');
const root = path.resolve(__dirname, '..');

function loadBaseline(ref) {
  const filename = require.resolve('../src/backpack-value');
  const readGit = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 24 * 1024 * 1024 });
  const rev = readGit('rev-parse', '--verify', `${ref}^{commit}`).trim();
  for (const dep of ['src/backpack-value-contract.js', 'src/backpack-value-roi.js', 'src/stash-shot-roi.js',
    'src/stash-shot.js', 'src/econ-index.js', 'data/economy-dump.json']) {
    assert.equal(readGit('show', `${rev}:${dep}`).replaceAll('\r\n', '\n'),
      fs.readFileSync(path.join(root, dep), 'utf8').replaceAll('\r\n', '\n'), `${dep} 与基线不同`);
  }
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = module.paths;
  mod._compile(readGit('show', `${rev}:src/backpack-value.js`), filename);
  return mod.exports.analyzeBackpackImage;
}

function decode(bytes) {
  const image = nativeImage.createFromBuffer(bytes);
  assert.ok(!image.isEmpty(), 'Electron 无法解码 PNG');
  return { ...image.getSize(), pixels: image.toBitmap() };
}

function helper(exe) {
  const child = spawn(exe, [], { windowsHide: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  let receiving, exited;
  function failure(err) { receiving?.(err instanceof Error ? err : new Error('OCR 助手提前退出')); }
  child.on('error', error => { exited = error; failure(error); });
  child.on('close', () => { exited ??= new Error('OCR 助手已退出'); failure(exited); });
  child.stdin.on('error', failure);
  function expect(timeout, send) {
    if (exited) return Promise.reject(exited);
    assert.equal(receiving, undefined);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); failure(new Error('OCR 超时')); }, timeout);
      receiving = (error, value) => {
        receiving = undefined;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      send?.();
    });
  }
  const ready = expect(30000);
  createInterface({ input: child.stderr }).on('line', line => {
    if (line.trim() === 'ready') receiving?.(null);
    else if (line.includes('MODEL_LOAD_FAIL')) failure(new Error(line));
  });
  let output = [];
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.trim() !== END_MARK) { output.push(line); return; }
    if (output.some(row => row.startsWith('OCR_ERROR'))) failure(new Error(output.join('\n')));
    else receiving?.(null, parsePaddleResponse(output.join('\n')));
    output = [];
  });
  return {
    ready,
    async close() { if (!exited) child.stdin.end('quit\n'); await closed; },
    read(file, box) {
      const suffix = box ? ` ${box.x} ${box.y} ${box.w} ${box.h}` : '';
      return expect(15000, () => child.stdin.write(`f "${file}"${suffix}\n`));
    },
  };
}

const elapsed = start => Math.round((performance.now() - start) * 10) / 10;
async function run({ engine, file, analyze, baseline, byText }) {
  const start = performance.now();
  const bytes = await readRaidPng(file);
  assert.ok(bytes, '截图没有通过生产路径的 PNG 校验');
  const image = decode(bytes);
  const detection = detectBackpackRegions(image);
  assert.equal(detection.status, 'inventory', '未识别出背包');
  const imageMs = elapsed(start);
  const scratch = await io.mkdtemp(path.join(profile, 'bag-'));
  let result;
  try {
    const input = path.join(scratch, 'inventory.png');
    if (baseline) await io.writeFile(input, bytes, { flag: 'wx' });
    const read = baseline ? box => engine.read(input, box)
      : createBackpackCropReader({ image, scratch, readFile: cropped => engine.read(cropped) });
    const trace = [];
    const payload = await analyze({ ...image, detection, byText, mode: 'pve', getNeeds: () => null, ocrBox: async box => {
      const text = await read(box);
      trace.push({ box, text });
      return text;
    } });
    assert.equal(payload.status, 'inventory', `${path.basename(file)} 未识别出背包`);
    assert.ok(trace.length > 0, '没有 OCR 样本');
    assert.ok(!payload.rows.some(row => row.reasons.includes('OCR 暂不可用')), '存在 OCR 错误');
    result = { imageMs, trace, payload };
  } finally {
    for (const entry of await io.readdir(scratch)) await io.unlink(path.join(scratch, entry));
    await io.rmdir(scratch);
  }
  return { ...result, ms: elapsed(start) };
}

async function main() {
  const [exe, directory, repeatArg = '5', ref = 'a6dc772'] = process.argv.slice(2);
  const repeat = Number(repeatArg);
  if (!exe || !directory || !Number.isSafeInteger(repeat) || repeat < 1) {
    throw new Error('用法：electron tools/backpack-value-bench.js <helper.exe> <样本目录> [重复次数] [基线 ref]');
  }
  const baseline = loadBaseline(ref);
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  const files = (await io.readdir(directory, { withFileTypes: true }))
    .filter(file => file.isFile() && /\.png$/i.test(file.name)).map(file => path.resolve(directory, file.name)).sort();
  assert.ok(files.length, '样本目录没有 PNG');
  const start = performance.now();
  const engine = helper(exe);
  try {
    await engine.ready;
    console.log(JSON.stringify({ helperStartupMs: elapsed(start), ref, repeat }));
    for (const [ordinal, file] of files.entries()) {
      const times = { baselineMs: [], candidateMs: [], candidateReadDecodeRoiMs: [] };
      let result;
      for (let n = 0; n < repeat; n++) {
        const opts = { engine, file, byText };
        const before = () => run({ ...opts, baseline: true, analyze: baseline });
        const after = () => run({ ...opts, analyze: analyzeBackpackImage });
        const [old, next] = n % 2 === 0 ? [await before(), await after()] : [await after(), await before()].reverse();
        assert.deepEqual(next.trace, old.trace, `样本 ${ordinal + 1} OCR 框或原文不同`);
        assert.deepEqual(next.payload, old.payload, `样本 ${ordinal + 1} 最终结果不同`);
        times.baselineMs.push(old.ms);
        times.candidateMs.push(next.ms);
        times.candidateReadDecodeRoiMs.push(next.imageMs);
        result = next;
      }
      let cold, coldMs, coldStartupMs;
      try {
        const lazyEngine = { async read(file, box) {
          if (!cold) {
            const startup = performance.now();
            cold = helper(exe);
            await cold.ready;
            coldStartupMs = elapsed(startup);
          }
          return cold.read(file, box);
        } };
        const first = await run({ engine: lazyEngine, file, byText, analyze: analyzeBackpackImage });
        coldMs = first.ms;
        assert.deepEqual(first.trace, result.trace);
        assert.deepEqual(first.payload, result.payload);
      } finally { await cold?.close(); }
      console.log(JSON.stringify({ sample: ordinal + 1, coldMs, coldStartupMs,
        ...times, candidateMaxMs: Math.max(...times.candidateMs), within1500: times.candidateMs.filter(ms => ms <= 1500).length,
        ocrCalls: result.trace.length, rows: result.payload.rows.length,
        matched: result.payload.rows.filter(row => row.itemId).length, exactOcrAndPayload: true }));
    }
  } finally { await engine.close(); }
}

// 无窗口运行，临时 Electron 配置和裁剪文件都留在本工作树。
if (!app) throw new Error('请使用 Electron CLI 运行，以使用生产 nativeImage 解码路径');
const profile = fs.mkdtempSync(path.join(root, 'tmp-backpack-bench-'));
app.setPath('userData', profile);
app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error(error.message);
  app.exit(1);
});
