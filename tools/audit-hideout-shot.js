'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { recognizeHideoutBar, mergeHideoutCards } = require('../src/hideout-shot');
const [dir, exe, cache, verify] = process.argv.slice(2);
if (!dir || !exe || !cache) throw Error('Usage: node tools/audit-hideout-shot.js <samples> <paddle exe> <isolated model cache> [--verify-four|--verify-phase5]');
const cachePath = path.resolve(cache);
const bundledModels = path.resolve(__dirname, '../ocr-helper/models');
const relativeCache = path.relative(bundledModels, cachePath);
if (!relativeCache || (!relativeCache.startsWith('..' + path.sep) && relativeCache !== '..' && !path.isAbsolute(relativeCache))) {
  throw Error('Choose an isolated audit cache outside the bundled model directory');
}
const child = spawn(exe, [], { windowsHide: true, env: { ...process.env, PADDLE_PDX_CACHE_HOME: cachePath, PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' } });
child.stdout.setEncoding('utf8');
let buffer = '', resolveResponse, rejectResponse;
child.on('error', error => { if (rejectResponse) rejectResponse(error); });
child.on('exit', code => { if (rejectResponse) rejectResponse(new Error(`OCR exited ${code}`)); });
child.stdout.on('data', chunk => {
  buffer += chunk;
  const end = buffer.indexOf('__OCR_END__');
  if (end >= 0 && resolveResponse) {
    const text = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + '__OCR_END__'.length);
    const resolve = resolveResponse; resolveResponse = null; rejectResponse = null; resolve(text);
  }
});
const ocr = (file, box) => new Promise((resolve, reject) => {
  resolveResponse = resolve; rejectResponse = reject;
  child.stdin.write(`f ${file} ${box.x} ${box.y} ${box.w} ${box.h}\n`);
});
(async () => {
  const all = [];
  const perImage = [];
  const files = fs.readdirSync(dir).filter(f => /\.(?:png|jpe?g)$/i.test(f)).sort();
  for (const [index, name] of files.entries()) {
    const file = path.resolve(dir, name);
    const python = spawnSync('python', ['-c', 'from PIL import Image; import sys,struct; im=Image.open(sys.argv[1]).convert("RGBA"); sys.stdout.buffer.write(struct.pack("<II",*im.size)+im.tobytes())', file], { maxBuffer: 60 * 1024 * 1024 });
    if (python.status !== 0) throw Error('Pillow decode failed');
    const bitmap = python.stdout.subarray(8), width = python.stdout.readUInt32LE(0), height = python.stdout.readUInt32LE(4);
    const cards = await recognizeHideoutBar(width, height, bitmap, async box => {
      const text = await ocr(file, box);
      console.log('OCR', index + 1, 'chars', String(text ?? '').length);
      return text;
    });
    console.log('IMAGE', index + 1, 'cards', cards.length);
    perImage.push(cards);
    all.push(...cards);
  }
  const merged = mergeHideoutCards(all);
  console.log('MERGED', merged.length);
  if (verify === '--verify-four' || verify === '--verify-phase5') {
    const expected = { 'air-filtering-unit':0, 'booze-generator':0, 'scav-case':0, 'solar-power':0, 'bitcoin-farm':1, 'cultist-circle':1, 'gear-rack':1, gym:1, 'hall-of-fame':1, library:1, 'weapon-rack':1, generator:2, heating:2, 'intelligence-center':2, lavatory:2, 'shooting-range':2, stash:2, vents:2, 'water-collector':2, workbench:2, illumination:3, medstation:3, 'nutrition-unit':3, 'rest-space':3, security:3 };
    const assert = require('node:assert/strict');
    assert.deepEqual(Object.fromEntries(merged.map(c => [c.id, c.level])), expected);
    assert.equal(files.length, verify === '--verify-four' ? 4 : 10);
    if (verify === '--verify-phase5') {
      assert.deepEqual(perImage[0], [], 'the inventory screenshot must yield no hideout cards');
      for (const [index, cards] of perImage.entries()) {
        for (const card of cards) {
          assert.ok(Object.hasOwn(expected, card.id), `unexpected card in image ${index + 1}: ${card.id}`);
          if (card.level != null) assert.equal(card.level, expected[card.id], `image ${index + 1}: ${card.id}`);
        }
      }
    }
  }
  child.stdin.end('quit\n');
})().catch(e => { console.error('FAIL'); child.kill(); process.exitCode = 1; });
