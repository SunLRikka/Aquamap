'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createRaidExtractCapture } = require('../src/raid-extracts-capture');
const { ScreenshotWatcher } = require('../src/screenshot-watcher');

const row = (text, left) => ({ text, confidence: 0.99, box: [[left, 20], [left + 120, 20], [left + 120, 40], [left, 40]] });
const shotPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/uZkAAAAASUVORK5CYII=', 'base64');

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aquamap-extract-test-'));
  const directory = path.join(root, 'shots');
  await fs.mkdir(directory);
  const tempRoot = path.join(root, 'ocr');
  const commands = [], published = [], logged = [];
  let context = { mapId: 'customs', session: 'one', startedAt: 1, directory };
  let clock = 1_000;
  let timer;
  let empty = false;
  const controller = createRaidExtractCapture({
    getContext: () => context,
    getExtracts: id => id === 'customs' ? [{ id: 'gate', name: '3号门' }] : [],
    isForeground: async () => true,
    ensureReady: async () => true,
    now: () => clock,
    schedule: fn => (timer = fn), cancel: fn => { if (timer === fn) timer = null; },
    async request(wire, _timeout, valid) {
      if (!valid()) return null;
      const cmd = JSON.parse(wire);
      commands.push(cmd);
      if (cmd.raidScreen) {
        await fs.writeFile(cmd.captureFile, 'live-crop');
        return JSON.stringify({ lines: empty ? [] : [row('撤离点01 3号门 已开放', 10)] });
      }
      assert.deepEqual(await fs.readFile(cmd.file), shotPng);
      return JSON.stringify({ lines: empty ? [] : [row('撤离点01 3号门 已开放', 710)] });
    },
    decodeImage: bytes => bytes.toString() === 'live-crop' ? { width: 320, height: 312 } : { width: 1000, height: 600 },
    tempRoot, publish: value => published.push(value), log: line => logged.push(line),
    ...options,
  });
  // Drive the same dispatch callback as main: onAny precedes onPosition.
  const watcher = new ScreenshotWatcher(directory, () => {}, () => {}, controller.queueScreenshot);
  watcher.start();
  t.after(async () => {
    watcher.stop();
    controller.invalidate();
    const children = await fs.readdir(tempRoot).catch(() => []);
    for (const name of children) {
      const dir = path.join(tempRoot, name);
      for (const file of await fs.readdir(dir).catch(() => [])) await fs.unlink(path.join(dir, file)).catch(() => {});
      await fs.rmdir(dir).catch(() => {});
    }
    for (const file of await fs.readdir(directory)) await fs.unlink(path.join(directory, file));
    await fs.rmdir(directory);
    await fs.rmdir(tempRoot).catch(() => {});
    await fs.rmdir(root);
  });
  return { commands, published, logged, tempRoot, directory, controller,
    advance: ms => { clock += ms; }, rescan: () => watcher.rescan(false), live: () => timer?.(),
    empty: () => { empty = true; }, changeRaid: () => { context = { ...context, session: 'two' }; },
    press: () => { controller.hotkey.keydown(); controller.hotkey.keyup(); clock += 100; controller.hotkey.keydown(); controller.hotkey.keyup(); },
  };
}

async function until(condition) {
  for (let n = 0; n < 200; n++) {
    if (await condition()) return;
    await delay(5);
  }
  assert.fail('timed out waiting for capture result');
}

const gate = { mapId: 'customs', entries: [{ id: 'gate', status: 'available' }] };

test('OO hotkey and watcher accept a late complete screenshot while the live fallback is awaiting readiness', async t => {
  let resumeLive;
  let readinessCalls = 0;
  const f = await fixture(t, { ensureReady: () => ++readinessCalls === 1 ? new Promise(resolve => { resumeLive = resolve; }) : true });
  f.press();
  f.advance(350);
  f.live();
  await until(() => !!resumeLive);
  const file = path.join(f.directory, 'new.png');
  await fs.writeFile(file, shotPng.subarray(0, 40));
  f.rescan();
  await fs.appendFile(file, shotPng.subarray(40));
  await f.controller.waitForRead(file);
  await until(() => f.published.length === 1);
  resumeLive(true);
  assert.deepEqual(f.published, [gate]);
  assert.deepEqual(f.commands.map(cmd => cmd.box), [[680, 0, 320, 312]]);
  await until(async () => (await fs.readdir(f.tempRoot)).length === 0);
});

test('OO falls back to cropped coordinates and zero results preserve the last valid list', async t => {
  const f = await fixture(t);
  f.press();
  f.live();
  await until(() => f.published.length === 1);
  f.empty();
  f.press();
  f.live();
  await until(() => f.logged.some(line => line.startsWith('0 个点')));
  assert.deepEqual(f.published, [gate]);
  assert.deepEqual(f.commands.map(cmd => cmd.raidScreen), Array(3).fill([6800, 0, 3200, 5200]));
  await until(async () => (await fs.readdir(f.tempRoot)).length === 0);
});

test('raid session changes during readiness cancel dispatch and publication', async t => {
  let ready;
  const f = await fixture(t, { ensureReady: () => new Promise(resolve => { ready = resolve; }) });
  f.press();
  f.live();
  await until(() => !!ready);
  f.changeRaid();
  ready(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.commands, []);
  assert.deepEqual(f.published, []);
});

test('a timely live capture can complete after the dispatch deadline', async t => {
  let captured, sendReply;
  const f = await fixture(t, { async request(wire, _timeout, valid) {
    assert.equal(valid(), true);
    const cmd = JSON.parse(wire);
    await fs.writeFile(cmd.captureFile, 'live-crop');
    return new Promise(resolve => {
      captured = true;
      sendReply = () => resolve(JSON.stringify({ lines: [row('撤离点01 3号门 已开放', 10)] }));
    });
  } });
  f.press();
  f.advance(350);
  f.live();
  await until(() => captured);
  f.advance(2_000);
  sendReply();
  await until(() => f.published.length === 1);
  assert.deepEqual(f.published, [gate]);
  await until(async () => (await fs.readdir(f.tempRoot)).length === 0);
});

test('OO retries a blank live frame and accepts a known HUD on the same crop-local coordinates', async t => {
  let captures = 0;
  const f = await fixture(t, { async request(wire, _timeout, valid) {
    assert.equal(valid(), true);
    const cmd = JSON.parse(wire);
    assert.deepEqual(cmd.raidScreen, [6800, 0, 3200, 5200]);
    await fs.writeFile(cmd.captureFile, 'live-crop');
    return JSON.stringify({ lines: ++captures === 1 ? [] : [row('撤离点01 3号门 已开放', 10)] });
  }, decodeImage: () => ({ width: 820, height: 748 }) });
  f.press();
  f.advance(350);
  f.live();
  await until(() => f.published.length === 1);
  assert.equal(captures, 2);
  assert.deepEqual(f.published, [gate]);
});

test('OO associates a late game PNG after two blank live frames', async t => {
  const f = await fixture(t, { async request(wire) {
    const cmd = JSON.parse(wire);
    if (cmd.raidScreen) {
      await fs.writeFile(cmd.captureFile, 'live-crop');
      return JSON.stringify({ lines: [] });
    }
    assert.deepEqual(cmd.box, [1740, 0, 820, 748]);
    return JSON.stringify({ lines: [row('撤离点01 3号门 已开放', 1810)] });
  }, decodeImage: bytes => bytes.toString() === 'live-crop'
    ? { width: 820, height: 748 } : { width: 2560, height: 1440 } });
  f.press();
  f.advance(350);
  f.live();
  await until(() => f.logged.some(line => line.includes('2 次采集')));
  f.advance(2090);
  const file = path.join(f.directory, 'late.png');
  await fs.writeFile(file, shotPng);
  f.rescan();
  await until(() => f.published.length === 1);
  assert.deepEqual(f.published, [gate]);
});
