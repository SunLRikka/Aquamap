'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRaidScreenshotJob } = require('../src/raid-screenshot-job');
const { normalizeBackpackThreshold } = require('../src/backpack-value-contract');

const tick = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('raid screenshot deletion waits for bytes but does not wait for OCR', async () => {
  const reading = deferred();
  const analyzing = deferred();
  const events = [];
  const job = createRaidScreenshotJob({
    read: () => reading.promise,
    eligible: () => true,
    analyze: bytes => { events.push(bytes.toString()); return analyzing.promise; },
    publish: result => events.push(result),
    remove: () => events.push('delete'),
  });
  assert.equal(job.enqueue('screens', 'backpack.png', {}), true);
  assert.equal(job.enqueue('screens', 'second.png', {}), false);
  const deletion = job.deleteFile(path.join('screens', 'backpack.png'));
  await tick();
  assert.deepEqual(events, []);
  reading.resolve(Buffer.from('input'));
  await deletion;
  assert.deepEqual(events, ['input', 'delete']);
  analyzing.resolve('result');
  await tick();
  assert.deepEqual(events, ['input', 'delete', 'result']);
});

test('识别失败时从已读取的字节保留截图，即使游戏原图已经清理', async () => {
  const analyzing = deferred();
  const outcomes = [];
  const job = createRaidScreenshotJob({
    read: () => Buffer.from('screenshot'), eligible: () => true,
    analyze: () => analyzing.promise, publish: () => assert.fail('unexpected publish'),
    retainFailure: (file, bytes, reason) => outcomes.push([path.basename(file), bytes.toString(), reason]),
    remove: () => {},
  });
  job.enqueue('screens', 'raid.png', {});
  await job.deleteFile(path.join('screens', 'raid.png'));
  analyzing.resolve({ reason: '图片解码失败', failed: true });
  await tick();
  assert.deepEqual(outcomes, [['raid.png', 'screenshot', '图片解码失败']]);
});

test('late raid screenshot work cannot show a result after leaving the raid', async () => {
  const analyzing = deferred();
  let active = true;
  let published = false;
  const job = createRaidScreenshotJob({
    read: () => Buffer.from('input'), eligible: () => active,
    analyze: () => analyzing.promise, publish: () => { published = true; },
  });
  assert.equal(job.enqueue('screens', '../backpack.png', {}), false);
  assert.equal(job.enqueue('screens', 'backpack.png', {}), true);
  await tick();
  active = false;
  analyzing.resolve('stale');
  await tick();
  assert.equal(published, false);
  active = true;
  assert.equal(job.enqueue('screens', 'new.png', {}), true);
});

test('backpack threshold keeps a zero setting and bounds corrupt settings', () => {
  assert.equal(normalizeBackpackThreshold(0), 0);
  assert.equal(normalizeBackpackThreshold(2e7), 1e6);
  assert.equal(normalizeBackpackThreshold(-99), 0);
  assert.equal(normalizeBackpackThreshold(null), 10000);
});

test('scan job logs analyze reason, elapsed time, and successful handoff', async () => {
  const entries = [];
  const job = createRaidScreenshotJob({
    read: () => Buffer.from('input'), eligible: () => true,
    analyze: (_bytes, context) => context.result, publish: result => entries.push(result),
    log: message => entries.push(message),
  });
  const skip = { reason: '未检测到背包' };
  const found = { payload: { rows: [{}] } };
  assert.equal(job.enqueue('screens', 'backpack.png', { result: skip }), true);
  assert.equal(job.enqueue('screens', 'another.png', { result: found }), false);
  await tick();
  assert.match(entries[0], /跳过：上张截图仍在分析 · \d+ms/);
  assert.match(entries[1], /跳过：未检测到背包 · \d+ms · 截图 "backpack\.png"$/);
  assert.equal(entries.length, 2);
  assert.equal(job.enqueue('screens', 'another.png', { result: found }), true);
  await tick();
  assert.equal(entries[2], found);
  assert.match(entries[3], /已交付估值 · 1 项 · \d+ms/);

  const health = { payload: { status: 'health', alerts: [{ art: 'heavy' }, { art: 'relief' }] } };
  assert.equal(job.enqueue('screens', 'health.png', { result: health }), true);
  await tick();
  assert.equal(entries[4], health);
  assert.match(entries[5], /已交付健康提示 · 2 项 · \d+ms · 截图 "health\.png"$/);
});

test('新截图在估值忙碌时排队，非背包关闭 HUD 且旧结果不会重新弹出', async () => {
  const old = deferred();
  const events = [];
  const job = createRaidScreenshotJob({
    read: file => { events.push(['read', path.basename(file)]); return Buffer.from('image'); },
    eligible: () => true,
    analyze: (_bytes, context) => context.backpack ? old.promise : { nonBackpack: true, reason: '未检测到背包' },
    publish: result => events.push(['publish', result]),
    onNonBackpack: () => events.push(['close']),
  });
  assert.equal(job.enqueue('screens', 'bag.png', { backpack: true }), true);
  await tick();
  assert.equal(job.enqueue('screens', 'outside.png', { backpack: false }), true);
  await tick();
  old.resolve({ payload: {} });
  await tick();
  assert.deepEqual(events, [['read', 'bag.png'], ['read', 'outside.png'], ['close']]);
});
