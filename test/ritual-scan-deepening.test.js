'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRitualPresets, planRitual, priceRitualPreset } = require('../renderer/common/ritual-plan');
const { createScanJobs, progressText } = require('../renderer/common/ocr-scan-jobs');
const { resolveFlashDrivePair } = require('../src/stash-shot-icons');

const item = (id, base, last, minFlea = 0, offers = 8) => ({ id, name: id, minFlea, p: { regular: { base, last, offers } } });
const plan = (items, options = {}) => planRitual({ items, mode: 'regular', threshold: 350001, limit: 5, ...options });

test('ritual enforces exact threshold and at most five total units even with repeated items', () => {
  const lots = [item('below-boundary', 70000, 7000), item('one-more', 70001, 8000), item('over', 400000, 52000)];
  const result = plan(lots, { limit: 50 });
  assert.equal(result.qty, 5);
  assert.equal(result.baseSum, 350001);
  assert.equal(result.costSum, 36000);
  assert.deepEqual(Object.fromEntries(result.items.map(row => [row.id, row.count])), { 'below-boundary': 4, 'one-more': 1 });
  assert.equal(plan(lots, { limit: 4 }).items[0].id, 'over');
  assert.equal(plan([lots[0]]), null);
});

test('ritual excludes locked, unavailable and ignored offers, with mode-scoped live prices', () => {
  const normal = item('normal', 430000, 70000);
  const gated = item('gated', 430000, 53000, 20);
  gated.p.pve = { base: 420000, last: 62000, offers: 14 };
  const items = [normal, gated, item('thin', 440000, 47000, 0, 4), item('anomaly', 500000, 1)];
  for (const pmcLevel of [undefined, 19]) assert.equal(plan(items, { pmcLevel }).items[0].id, 'normal');
  assert.equal(plan(items, { pmcLevel: 20 }).items[0].id, 'gated');
  const excluded = new Set(['gated']);
  assert.equal(plan(items, { pmcLevel: 20, excluded }).items[0].id, 'normal');
  excluded.clear();
  assert.equal(plan(items, { pmcLevel: 20, excluded }).items[0].id, 'gated');
  const raw = { id: 'plan-1', name: ' 重用 ', threshold: 350001, limit: 50, items: [{ itemId: 'gated', count: 1 }] };
  const [preset] = normalizeRitualPresets([raw, raw, { ...raw, id: 'too-many', items: [{ itemId: 'normal', count: 6 }] }]);
  assert.deepEqual(preset, { ...raw, name: '重用', limit: 5 });
  const index = new Map(items.map(row => [row.id, row]));
  assert.equal(priceRitualPreset(preset, index, 'regular', 20).costSum, 53000);
  assert.equal(priceRitualPreset(preset, index, 'pve', 20).costSum, 62000);
  assert.equal(priceRitualPreset(preset, index, 'pve', 19).costSum, null);
  assert.equal(priceRitualPreset(preset, index, 'pvps', 20).costSum, null);
});

test('ritual excludes keys and access cards from suggestions and reprices old presets as incompatible', () => {
  const economy = require('../data/economy-dump.json').items;
  const card = economy.find(row => row.id === '5c1d0dc586f7744baf2e7b79');
  const mechanicalKey = economy.find(row => row.id === '5780cf942459777df90dcb72');
  const compatible = { ...item('suppressor', 80000, 12000), types: ['mods', 'suppressor'] };
  const candidates = [card, mechanicalKey].map(row => ({ ...row, ...item(row.id, 360000, 36000) }));
  const typedOnly = { ...candidates[1], propsType: null };
  const propertyOnly = { ...candidates[0], types: [] };
  const result = plan([compatible, typedOnly, propertyOnly], { pmcLevel: 70 });
  assert.deepEqual(result.items.map(row => [row.id, row.count]), [['suppressor', 5]]);
  const preset = { threshold: 350001, items: [{ itemId: propertyOnly.id, count: 1 }, { itemId: compatible.id, count: 1 }] };
  const priced = priceRitualPreset(preset, new Map([propertyOnly, compatible].map(row => [row.id, row])), 'regular', 70);
  assert.equal(priced.baseSum, 80000);
  assert.equal(priced.costSum, null);
  assert.equal(priced.items[0].incompatible, true);
});

test('ritual solver agrees with exhaustive search over small catalogs', () => {
  let seed = 847991;
  function next(max) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; }
  for (let trial = 0; trial < 70; trial++) {
    const items = Array.from({ length: 7 }, (_, i) => {
      const base = 4000 + next(41000);
      return item(`id${i}`, base, Math.ceil(base * .1) + next(10000));
    });
    const threshold = 10000 + next(120000), limit = 1 + next(5);
    function brute(start, qty, base, cost) {
      if (base >= threshold) return cost;
      if (!qty) return Infinity;
      let best = Infinity;
      for (let i = start; i < items.length; i++) {
        const q = items[i].p.regular;
        best = Math.min(best, brute(i, qty - 1, base + q.base, cost + q.last));
      }
      return best;
    }
    assert.equal(plan(items, { threshold, limit })?.costSum ?? Infinity, brute(0, limit, 0, 0));
  }
});

test('OCR jobs gate independently and keep results pending for explicit review', async () => {
  let emit, serial = 0;
  const jobs = createScanJobs({ subscribe: fn => { emit = fn; }, makeId: () => String(++serial) });
  const pending = new Map();
  const run = request => new Promise(resolve => pending.set(request.entry, { request, resolve }));
  for (const entry of ['task', 'hideout', 'stash']) assert.equal(jobs.start(entry, 'pve', run), true);
  assert.equal(jobs.start('task', 'regular', run), false);
  assert.equal(jobs.clear('task'), false);
  emit({ ...pending.get('task').request, requestId: 'unrelated', phase: 'image' });
  assert.equal(jobs.get('task').progress, undefined);
  emit({ ...pending.get('task').request, phase: 'queued' });
  assert.equal(progressText(jobs.get('task').progress), '等待 OCR');
  emit({ ...pending.get('hideout').request, phase: 'row', done: 0, total: 3, row: 1, rows: 9 });
  assert.match(progressText(jobs.get('hideout').progress), /1\/3.*1\/9/);
  pending.get('stash').resolve({ rows: [{ itemId: 'flash' }] });
  pending.get('hideout').resolve({ ok: false, error: 'test error' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs.get('stash').phase, 'ready');
  assert.equal(jobs.get('stash').mode, 'pve');
  assert.equal(jobs.get('task').phase, 'running');
  assert.equal(jobs.get('hideout').phase, 'error');
  assert.equal(jobs.start('stash', 'pve', run), false);
  assert.equal(jobs.clear('stash'), true);
  assert.equal(jobs.start('stash', 'pve', async () => null), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs.get('stash'), undefined);
});

test('1×1 flash drive defaults on inconclusive art and keeps a confident encrypted match', async () => {
  const secure = { id: '590c621186f774138d11ea29' }, encrypted = { id: '660bbc47c38b837877075e47' };
  const slot = { x: 0, y: 0, w: 48, h: 48, cols: 1, rows: 1 };
  function patterned(reverse) {
    const pixels = Buffer.alloc(48 * 48 * 4);
    for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
      const light = reverse ? (Math.floor(x / 9) + Math.floor(y / 7)) % 2 : x > y;
      pixels.set(light ? [130, 210, 250, 255] : [55, 28, 12, 255], (y * 48 + x) * 4);
    }
    return { width: 48, height: 48, pixels };
  }
  const art = patterned(false), other = patterned(true);
  assert.equal(await resolveFlashDrivePair(art, slot, [encrypted, secure], () => art), secure);
  assert.equal(await resolveFlashDrivePair(art, slot, [secure, encrypted], i => i === encrypted ? art : other), encrypted);
  assert.equal(await resolveFlashDrivePair(art, { ...slot, cols: 2 }, [secure, encrypted], () => art), null);
  assert.equal(await resolveFlashDrivePair(art, slot, [encrypted], () => art), null);
});

test('ritual plans and saved quotes reject unknown eligibility and unusable market data', () => {
  const unknown = { ...item('unknown', 420000, 55000), minFlea: undefined };
  const noOffer = item('no-offer', 420000, 0, 0, 0);
  noOffer.p.regular.avg = 60000;
  const fallback = item('fallback', 420000, 0);
  fallback.p.regular.avg = 65000;
  assert.equal(plan([unknown, noOffer, fallback]).items[0].id, fallback.id);
  const preset = { threshold: 350001, items: [{ itemId: unknown.id, count: 1 }] };
  assert.equal(priceRitualPreset(preset, new Map([[unknown.id, unknown]]), 'regular', 60).costSum, null);
});
