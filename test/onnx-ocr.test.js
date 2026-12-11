'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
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
