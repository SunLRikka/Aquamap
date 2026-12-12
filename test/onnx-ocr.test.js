'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { createInterface } = require('node:readline');
const { END_MARK, hasEndMark, parsePaddleResponse } = require('../src/ocr-protocol');

const executable = process.env.AQUAMAP_OCR_TEST_EXE;

test('OCR 哨兵必须独占一整行，分片送达时等待最后一个换行', () => {
  assert.equal(hasEndMark(`正文 ${END_MARK}\n`), false);
  assert.equal(hasEndMark(`正文\n${END_MARK}\r`), false);
  assert.equal(hasEndMark(`正文\n${END_MARK}\r\n`), true);
  assert.equal(parsePaddleResponse(`正文 ${END_MARK}\n${END_MARK}\n`), `正文 ${END_MARK}`);
});

test('ONNX helper 常驻文件模式保留旧 wire、中文路径和结构化框', {
  skip: !executable && 'set AQUAMAP_OCR_TEST_EXE to a published helper', timeout: 45_000,
}, async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'aquamap-wire-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const file = path.join(scratch, '测试 图.ppm');
  fs.writeFileSync(file, Buffer.concat([Buffer.from('P6\n20 16\n255\n'), Buffer.alloc(20 * 16 * 3)]));
  const helper = spawn(path.resolve(executable), [], { windowsHide: true });
  const closed = once(helper, 'close');
  t.after(() => helper.kill());
  const stdout = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  const stderr = createInterface({ input: helper.stderr })[Symbol.asyncIterator]();
  assert.deepEqual(await stderr.next(), { value: 'ready', done: false });

  async function request(command) {
    helper.stdin.write(`${command}\n`);
    const lines = [];
    while (true) {
      const { value, done } = await stdout.next();
      assert.equal(done, false, 'helper closed before sending the end marker');
      if (value === END_MARK) return lines.join('\n');
      lines.push(value);
    }
  }

  assert.match(await request('f "no-such-ocr-file.png"'), /^OCR_ERROR:/);
  assert.equal(await request(`f "${file}" 2 3 11 9`), '');
  await wait(500);
  assert.equal(helper.exitCode, null);
  assert.deepEqual(JSON.parse(await request(JSON.stringify({ file, box: [2, 3, 11, 9] }))), { text: '', lines: [] });
  assert.match(JSON.parse(await request(JSON.stringify({ file, box: [0, 0] }))).error, /box must be/);

  const cropOutput = path.join(scratch, 'raid-crop.png');
  const invalidRaid = JSON.parse(await request(JSON.stringify({ raidScreen: [6000, 0, 5000, 3400], captureFile: cropOutput })));
  assert.match(invalidRaid.error, /Invalid raid screen region/);
  assert.equal(fs.existsSync(cropOutput), false);

  // Optional field checks read originals supplied locally. No screenshot bytes
  // or player-specific paths are part of the fixtures or test output.
  const raidImage = process.env.AQUAMAP_OCR_TEST_CUSTOMS;
  const rigImage = process.env.AQUAMAP_OCR_TEST_RIG;
  if (raidImage || rigImage) {
    const decode = file => {
      const png = spawnSync('python', ['-c', 'import struct,sys;from PIL import Image;i=Image.open(sys.argv[1]).convert("RGBA");sys.stdout.buffer.write(struct.pack("<II",*i.size)+i.tobytes("raw","BGRA"))',
        file], { maxBuffer: 48 * 1024 * 1024, windowsHide: true });
      assert.equal(png.status, 0, 'Pillow must decode the field PNG');
      return { width: png.stdout.readUInt32LE(), height: png.stdout.readUInt32LE(4), pixels: png.stdout.subarray(8) };
    };
    const read = async (file, box) => JSON.parse(await request(JSON.stringify({ file,
      box: box ? [box.x, box.y, box.w, box.h] : undefined })));
    if (raidImage) {
      const { getRaidExtractBox, recognizeRaidExtracts } = require('../src/raid-extracts');
      const maps = require('../src/maps-data');
      maps.load(require.resolve('../data/maps-dump.json'));
      const { extracts } = maps.getByKey('customs');
      const file = path.resolve(raidImage);
      const source = decode(file);
      const roi = getRaidExtractBox(source.width, source.height);
      assert.deepEqual(roi, { x: 1740, y: 0, w: 820, h: 748 });
      const crop = path.join(scratch, 'raid-replay.png');
      const saved = spawnSync('python', ['-c', 'import sys;from PIL import Image;i=Image.open(sys.argv[1]);i.crop(tuple(map(int,sys.argv[3:]))).save(sys.argv[2])',
        file, crop, roi.x, roi.y, roi.x + roi.w, roi.y + roi.h], { windowsHide: true });
      assert.equal(saved.status, 0, 'Pillow must create the live-sized crop');
      const full = await recognizeRaidExtracts({ ...source, extracts, ocrBox: box => read(file, box) });
      const live = await recognizeRaidExtracts({ ...decode(crop), extracts, origin: { x: 0, y: 0 }, ocrBox: () => read(crop) });
      assert.deepEqual(live, full);
      assert.deepEqual(live.map(({ id, status }) => [extracts.find(point => point.id === id).name, status]), [
        ['宿舍载具撤离点', 'conditional'], ['ZB-013', 'conditional'], ['ZB-1011', 'available'],
        ['老加油站', 'conditional'], ['通往军事基地的铁路', 'available'],
        ['铁路通道（信号弹）', 'conditional'], ['地下室锅炉房（合作撤离）', 'conditional'],
      ]);
    }
    if (rigImage) {
      const { analyzeBackpackImage, detectBackpackRegions } = require('../src/backpack-value');
      const items = require('../data/economy-dump.json').items;
      const file = path.resolve(rigImage);
      const image = decode(file);
      const { regions } = detectBackpackRegions(image);
      const rig = regions.find(region => region.source === 'equipment' && region.container === 'rig');
      assert.ok(rig);
      const result = await analyzeBackpackImage({ ...image, economyItems: items,
        detection: { status: 'inventory', regions: [rig] }, ocrBox: async box => (await read(file, box)).lines });
      assert.deepEqual(result.rows.map(row => row.name), ['6B45 防弹胸挂（医疗型，数码丛林迷彩）']);
    }
  }

  const fixture = process.env.AQUAMAP_OCR_TEST_IMAGE;
  if (fixture) {
    const text = await request(`f "${path.resolve(fixture)}"`);
    const reply = JSON.parse(await request(JSON.stringify({ file: path.resolve(fixture) })));
    assert.ok(reply.lines.length > 1);
    assert.equal(reply.text, text);
    assert.equal(reply.text, reply.lines.map(line => line.text).join('\n'));
    for (const line of reply.lines) {
      assert.ok(line.confidence >= 0 && line.confidence <= 1);
      assert.equal(line.box.length, 4);
      assert.ok(line.box.every(point => point.length === 2 && point.every(n => Number.isInteger(n) && n >= 0)));
    }
  }

  helper.stdin.end('quit\n');
  assert.deepEqual(await closed, [0, null]);
});
