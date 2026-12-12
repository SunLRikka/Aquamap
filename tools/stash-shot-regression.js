'use strict';
// Offline regression. Pillow and the installed ONNX helper read screenshots in place.
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { buildEconIndex } = require('../src/econ-index');
const current = require('../src/stash-shot');
const { iconScore, loadStashItemIcon } = require('../src/stash-shot-icons');
const fs = require('node:fs');
const path = require('node:path');
const { byText } = buildEconIndex(require('../data/economy-dump.json'));
const modes = require('../data/requirements-dump.json').modes;
const taskItems = { ...modes.pve };
const { buildHideoutIndex } = require('../src/ocr-needs');
for (const itemId of buildHideoutIndex(require('../data/market-dump.json').hideout.modules).keys()) {
  if (!Object.hasOwn(taskItems, itemId)) taskItems[itemId] = [];
}

function readImplementation(revision) {
  if (!/^[a-f0-9]{7,40}$/i.test(revision)) throw new Error('Baseline must be a Git commit hash');
  // Resolve the stash modules from the same revision to compare geometry as well as recognition.
  const loaded = new Map();
  function load(filename) {
    if (loaded.has(filename)) return loaded.get(filename).exports;
    const module = new Module(require.resolve(`../src/${filename}`));
    module.paths = require.main.paths;
    const source = execFileSync('git', ['show', `${revision}:src/${filename}`], { cwd: __dirname, encoding: 'utf8' });
    const requireLocal = Module.createRequire(module.id);
    module.require = name => /^\.\/stash-shot(?:-[a-z]+)?(?:\.js)?$/.test(name)
      ? load(name.slice(2).replace(/(?:\.js)?$/, '.js')) : requireLocal(name);
    loaded.set(filename, module);
    module._compile(source, module.id);
    return module.exports;
  }
  return load('stash-shot.js');
}

function startHelper(exe) {
  const child = spawn(exe, [], { windowsHide: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  let waiter, failure, ready = false, lines = [];
  const fail = error => {
    failure = error;
    waiter?.(error);
  };
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.on('exit', code => fail(new Error(`OCR exited (${code})`)));
  createInterface({ input: child.stderr }).on('line', line => {
    if (line.trim() === 'ready' && !ready) {
      ready = true;
      waiter?.(null);
    }
    if (line.includes('MODEL_LOAD_FAIL')) fail(new Error('OCR model could not load'));
  });
  createInterface({ input: child.stdout }).on('line', line => {
    if (line !== '__OCR_END__') { lines.push(line); return; }
    const text = lines.join('\n');
    lines = [];
    try {
      if (text.startsWith('OCR_ERROR')) throw new Error('OCR rejected screenshot crop');
      const response = JSON.parse(text);
      waiter?.(null, response);
    } catch (error) { fail(error); }
  });
  function waitForReply(send) {
    if (failure) throw failure;
    assert.equal(waiter, undefined);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        fail(new Error('OCR request timed out'));
        child.kill();
      }, 30_000);
      waiter = (error, value) => {
        clearTimeout(timeout);
        waiter = undefined;
        if (error) reject(error); else resolve(value);
      };
      send?.();
    });
  }
  return {
    ready: waitForReply(),
    read(file, { x, y, w, h }) {
      return waitForReply(() => child.stdin.write(JSON.stringify({ file, box: [x, y, w, h] }) + '\n'));
    },
    async close() { child.stdin.end('quit\n'); await closed; },
  };
}

function decode(file) {
  const program = 'from PIL import Image;import sys,struct;im=Image.open(sys.argv[1]).convert("RGBA");sys.stdout.buffer.write(struct.pack("<II",*im.size)+im.tobytes("raw","BGRA"))';
  const decoded = spawnSync('python', ['-c', program, file], { maxBuffer: 150 * 1024 * 1024, windowsHide: true });
  if (decoded.status !== 0 || decoded.stdout?.length < 8) throw new Error('Pillow could not read screenshot');
  return { width: decoded.stdout.readUInt32LE(), height: decoded.stdout.readUInt32LE(4), pixels: decoded.stdout.subarray(8) };
}

// node tools/stash-shot-regression.js --write-icon-index
// A worn item can share its square card with items of different grid sizes.
// Collect all folded OCR collisions before filtering by slot or quest needs.
function generateIconIndex() {
  const items = new Map();
  for (const candidates of byText.values()) {
    if (new Set(candidates.map(item => item.id)).size < 2) continue;
    for (const item of candidates) items.set(item.id, item);
  }
  const lists = [...items].sort(([a], [b]) => a.localeCompare(b)).map(([id, item]) => {
    const files = shape => [item[shape], `${id}_${shape}.webp`, `${id}-${shape}.webp`]
      .filter(name => typeof name === 'string' && /^[\w-]+\.webp$/i.test(name));
    return [id, files('grid'), files('icon'), item.w === 1 && item.h === 1];
  });
  const program = `
import base64, json, pathlib, sys, zlib
from PIL import Image
root = pathlib.Path(sys.argv[1])
index = {}
def encode(candidates):
    for name in candidates:
        if not (root / name).is_file():
            continue
        with Image.open(root / name) as asset:
            image = asset.convert("RGB")
        # Preserve aspect ratio for rotations, including long, narrow cards.
        w, h = image.size
        size = [max(4, round(v * 20 / max(w, h))) for v in (w, h)]
        small = image.resize(size, Image.Resampling.BOX)
        data = zlib.compress(small.tobytes("raw", "BGR"), 9)
        return [*size, base64.b64encode(data).decode("ascii")]
for item_id, grid, icon, single in json.load(sys.stdin):
    card = encode(grid)
    square = encode(icon) if not card or not single else None
    if card or square:
        index[item_id] = [card, square] if square else [card]
print(json.dumps(index, indent=None, separators=(",", ":")))
`;
  const assets = path.join(__dirname, '..', 'data', 'item-icons');
  const generated = spawnSync('python', ['-c', program, assets], {
    input: JSON.stringify(lists), encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, windowsHide: true,
  });
  if (generated.status !== 0) throw new Error((generated.stderr || 'Could not generate icon index').trim());
  const index = JSON.parse(generated.stdout);
  const rows = Object.entries(index).map(([id, value]) => `  ${JSON.stringify(id)}: ${JSON.stringify(value)}`);
  const content = `{\n${rows.join(',\n')}\n}\n`;
  fs.writeFileSync(path.join(__dirname, '..', 'src', 'stash-shot-icon-index.json'), content);
  console.log('ICON_INDEX', rows.length, 'of', items.size, 'items;', Buffer.byteLength(content), 'bytes');
}

function totals(result) {
  return [result.matched.length, result.matched.reduce((n, row) => n + row.count, 0),
    result.matched.reduce((n, row) => n + row.foundInRaidCount, 0), result.unresolved.length];
}

async function main() {
  const [exe, ...args] = process.argv.slice(2);
  if (exe === '--write-icon-index') { generateIconIndex(); return; }
  const files = args.filter(arg => !arg.startsWith('--'));
  if (!exe || !files.length) throw new Error('Usage: node tools/stash-shot-regression.js <AquamapOcr.exe> <screenshots...> [--baseline=commit] [--expect=types,count,fir,review] [--details] [--positioned]');
  const baseline = args.find(arg => arg.startsWith('--baseline='))?.slice(11);
  const expect = args.find(arg => arg.startsWith('--expect='))?.slice(9);
  if (expect && !/^\d+,\d+,\d+,\d+$/.test(expect)) throw new Error('Expected four comma-separated counts');
  const implementations = baseline ? [[baseline, readImplementation(baseline)], ['current', current]] : [['current', current]];
  const helper = startHelper(exe);
  try {
    await helper.ready;
    for (const [name, { recognizeStashImage, mergeStashResults }] of implementations) {
      const results = [];
      for (const [index, file] of files.entries()) {
        const image = decode(file);
        const start = performance.now();
        let calls = 0;
        const result = await recognizeStashImage({ ...image, byText, taskItems, ocrBox: async crop => {
          calls++;
          const reply = await helper.read(file, crop);
          if (process.env.STASH_OCR_TRACE) console.log('CROP', name, index + 1, crop, reply.text);
          return args.includes('--positioned') ? reply.lines : reply.text;
        } });
        results.push(result);
        console.log('SHOT', name, index + 1, JSON.stringify({ counts: totals(result), calls, ms: Math.round(performance.now() - start) }));
        if (args.includes('--details')) {
          for (const row of result.occurrences || []) console.log('SLOT', name, index + 1, row.name, row.box, row.foundInRaid);
          for (const row of result.unresolved) {
            console.log('REVIEW', name, index + 1, row.text, row.reason, row.box);
            if (!row.box) continue;
            const candidates = require('../src/stash-shot').itemsForLabel(byText, row.text);
            if (candidates.length) console.log('SCORES', candidates.map(item => [item.name, iconScore(image, row.box, loadStashItemIcon(item))]));
          }
        }
      }
      const merged = mergeStashResults(results);
      console.log('MERGED', name, JSON.stringify(totals(merged)));
      if (name === 'current' && expect) assert.deepEqual(totals(merged), expect.split(',').map(Number));
    }
  } finally { await helper.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
