'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createScanJobs, wireScanStatus } = require('../renderer/common/ocr-scan-jobs');

const finish = () => new Promise(resolve => setImmediate(resolve));

test('a non-Error rejection releases its scan entry and does not interfere with another entry', async () => {
  let serial = 0;
  const jobs = createScanJobs({ makeId: () => String(++serial) });
  assert.equal(jobs.start('stash', 'pve', async () => { throw null; }), true);
  assert.equal(jobs.start('task', 'regular', async () => ({ items: [] })), true);
  await finish();
  assert.equal(jobs.get('task').phase, 'ready');
  assert.equal(jobs.get('stash').phase, 'error');
  assert.equal(jobs.get('stash').error, '识别失败');
  assert.equal(jobs.start('stash', 'pve', async () => null), true);
  await finish();
  assert.equal(jobs.get('stash'), undefined);
  assert.equal(jobs.get('task').phase, 'ready');
});


test('opening review prevents discarding that result while other entries stay independent', async t => {
  function element() {
    const events = new Map();
    return { children: [], append(...children) { this.children.push(...children); },
      setAttribute() {}, addEventListener(type, listener) { events.set(type, listener); },
      click() { if (!this.disabled) return events.get('click')?.(); } };
  }
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: element, body: element() };
  t.after(() => { globalThis.document = originalDocument; });
  const jobs = createScanJobs({ makeId: () => 'scan' });
  let finishReview, reviews = 0;
  const panel = wireScanStatus(jobs, () => {
    reviews++;
    return new Promise(resolve => { finishReview = resolve; });
  });
  jobs.start('stash', 'pve', async () => ({ items: [] }));
  jobs.start('task', 'pve', async () => ({ items: [] }));
  await finish();
  const [,, discardTask] = panel.children[0].children;
  const [, review, discard] = panel.children[2].children;
  const opening = review.click();
  assert.equal(review.disabled, true);
  assert.equal(discard.disabled, true);
  review.click();
  discard.click();
  assert.equal(reviews, 1);
  assert.equal(jobs.get('stash').phase, 'ready');
  discardTask.click();
  assert.equal(jobs.get('task'), undefined);
  finishReview();
  await opening;
  discard.click();
  assert.equal(jobs.get('stash'), undefined);
});
