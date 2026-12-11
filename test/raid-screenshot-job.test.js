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
