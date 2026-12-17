'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { directoryHealth, createInputActivity, normalizeGameInputSettings } = require('../src/game-input-health');
const { createScreenshotTrigger, screenshotInterval, virtualKey } = require('../src/game-screenshot-trigger');

test('health distinguishes an unconfigured path, missing directory and denied access', async () => {
  const deny = code => async () => { throw Object.assign(new Error(code), { code }); };
  assert.deepEqual(await directoryHealth(''), { path: '', status: 'unset' });
  assert.equal((await directoryHealth('logs', deny('ENOENT'))).status, 'missing');
  assert.equal((await directoryHealth('logs', deny('ENOTDIR'))).status, 'missing');
  assert.equal((await directoryHealth('logs', deny('EACCES'))).status, 'unreadable');
  let closed = false;
  const accessible = await directoryHealth('shots', async () => ({ close() { closed = true; } }));
  assert.equal(accessible.status, 'ok');
  assert.equal(closed, true);
});

test('activity diagnostics require sustained mismatches and cool down across raids', () => {
  const tracker = createInputActivity();
  const observe = (now, raidId, rest = {}) => tracker.observe({ now, raidId, healthy: true, sourceId: 'a', ...rest });
  assert.equal(observe(1000, 'one'), null);
  assert.equal(observe(120_999, 'one'), null);
  assert.equal(observe(121_000, 'one'), 'no-shots');
  assert.equal(observe(125_000, 'two'), null);
  assert.equal(observe(245_000, 'two'), null);
  assert.equal(observe(800_000, 'three'), null);
  assert.equal(observe(805_000, 'three', { shotAt: 805_000 }), null);
  assert.equal(observe(925_001, 'three'), null);
  for (const time of [930_000, 990_000]) {
    assert.equal(observe(time, null, { shotAt: time, coordinate: true }), null);
  }
  assert.equal(observe(1_050_000, null, { shotAt: 1_050_000, coordinate: true }), 'no-raid');
});

test('recognition and unrelated screenshots cannot build a missing raid streak', () => {
  const tracker = createInputActivity();
  const shot = (now, coordinate, recognizing = false) => tracker.observe({
    now, raidId: null, sourceId: 'paths', healthy: true, shotAt: now, coordinate, recognizing,
  });
  assert.equal(shot(1000, true), null);
  assert.equal(shot(61_000, true), null);
  assert.equal(shot(121_000, true, true), null);
  assert.equal(shot(181_000, false), null);
  assert.equal(shot(241_000, true), null);
  assert.equal(shot(301_000, true), null);
  assert.equal(shot(361_000, true), 'no-raid');
});

test('only a confirmed automatic keypress claims a newly written shot from its own directory', () => {
  let now = 100_000;
  let sent, tick;
  const context = { key: 'PrintScreen', directory: 'shots' };
  const trigger = createScreenshotTrigger({
    getContext: () => context, now: () => now,
    makeWorker: callback => { sent = callback; return { press() {}, stop() {} }; },
    schedule: callback => (tick = callback), cancel() {},
  });
  const take = (fileCreatedAt, dir = 'shots') => trigger.takeAutomaticShot({ fileCreatedAt, dir });
  trigger.sync();
  tick();
  assert.equal(take(now + 100), false);
  sent(now);
  assert.equal(take(now - 1), false);
  assert.equal(take(now + 10, 'another-directory'), false);
  assert.equal(take(now + 8000), false);
  assert.equal(take(now + 120), true);
  assert.equal(take(now + 200), false);
});

test('watcher dispatch keeps automatic, manual and recognition screenshots on their own paths', () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = main.indexOf('function handleWatchedScreenshot(');
  let automatic = true;
  const calls = [];
  const context = vm.createContext({
    path, screenshotTrigger: { takeAutomaticShot: () => automatic },
    observeGameInput: (_info, pos) => calls.push(['health', pos]),
    appLog() {}, questShot: null, questShotTakeFile: () => calls.push('recognition'),
    raidExtractCapture: { queueScreenshot: () => calls.push('extract') },
    currentGameMode: () => 'pve', state: {}, settings: {}, raidSession: 'test', raidSeenAt: 10,
    backpackHud: { revision: () => 0, gridRevision: () => 0 }, backpackShotRevision: 0,
    backpackSkipReason: () => null, raidScreenshotJob: { enqueue: () => calls.push('backpack') },
  });
  vm.runInContext(main.slice(start, main.indexOf('\n}', start) + 2), context);
  const directory = path.resolve('shots');
  const shot = { dir: directory, file: 'screen.png', fileCreatedAt: 50 };
  const position = { x: 2 };
  assert.notEqual(context.handleWatchedScreenshot(shot, position), false);
  assert.deepEqual(calls.splice(0), [['health', null]]);
  automatic = false;
  assert.notEqual(context.handleWatchedScreenshot(shot, position), false);
  assert.deepEqual(calls.splice(0), [['health', position], 'extract', 'backpack']);
  context.questShot = { originalDir: directory };
  assert.equal(context.handleWatchedScreenshot(shot, position), false);
  assert.deepEqual(calls.splice(0), [['health', position], 'recognition']);
});

test('experimental trigger cancels stale raid and key changes, with a strictly bounded interval', () => {
  assert.deepEqual(screenshotInterval(1, 1), [3, 4]);
  assert.deepEqual(screenshotInterval(undefined, undefined), [6, 10]);
  assert.equal(virtualKey('PrintScreen'), 0x2c);
  assert.equal(virtualKey('KeyP'), 0x50);
  assert.equal(virtualKey('Alt+P'), null);
  assert.equal(normalizeGameInputSettings({ experimentalScreenshot: true }).experimentalScreenshot, false);
  let context = null;
  let pending;
  const pressed = [];
  let stopped = 0;
  const trigger = createScreenshotTrigger({
    getContext: () => context,
    random: () => 0.5,
    now: () => 80_000,
    makeWorker: () => ({ press: (...args) => pressed.push(args), stop: () => stopped++ }),
    schedule: (callback, delay) => (pending = { callback, delay }),
    cancel: () => { pending = null; },
  });
  trigger.sync();
  assert.equal(pending, undefined);
  context = { raid: 'A', key: 'PrintScreen', min: 6, max: 10 };
  trigger.sync();
  assert.equal(pending.delay, 8000);
  pending.callback();
  assert.deepEqual(pressed, [[0x2c, 80_350]]);
  context = null;
  pending.callback();
  assert.equal(pressed.length, 1);
  assert.equal(stopped, 1);
});
