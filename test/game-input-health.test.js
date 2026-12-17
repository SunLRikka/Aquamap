'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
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
