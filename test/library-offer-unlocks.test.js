const assert = require('node:assert/strict');
const test = require('node:test');
const { TRADER_IDS } = globalThis.AquaPlayerState = require('../renderer/common/player-state');
globalThis.AquaTraderLevel = require('../renderer/common/trader-level');
const load = () => import('../renderer/common/offer-unlocks.js');

const mechanic = TRADER_IDS.mechanic;
const rawProgress = {
  hideoutLevels: { workbench: 2 }, doneTaskIds: ['done'],
  playerStatus: { pmcLevel: 42, traders: { [mechanic]: { level: 2, standing: 0.3 } } },
};

test('crafts resolve normalized hideout progress against their upstream station IDs', async () => {
  const { offerMissingUnlocks, unlockContext } = await load();
  const context = unlockContext(rawProgress, [{ id: 'stationId', normalizedName: 'workbench' }]);
  assert.deepEqual(offerMissingUnlocks('craft', { stationId: 'stationId', level: 2, taskUnlock: 'done' }, context), []);
  assert.deepEqual(offerMissingUnlocks('craft', { stationId: 'stationId', level: 3, taskUnlock: 'needed' }, context), [
    { type: 'station', id: 'stationId', level: 3 }, { type: 'task', id: 'needed' },
  ]);
  assert.deepEqual(rawProgress.hideoutLevels, { workbench: 2 });
});

test('barters use the selected mode’s recorded loyalty and completed tasks', async () => {
  const { offerMissingUnlocks, unlockContext } = await load();
  const row = { trader: 'mechanic', level: 2, taskUnlock: ['done', 'required', 'required'] };
  assert.deepEqual(offerMissingUnlocks('barter', row, unlockContext(rawProgress)), [{ type: 'task', id: 'required' }]);
  assert.deepEqual(offerMissingUnlocks('barter', row, unlockContext({ doneTaskIds: ['done', 'required'] })), [
    { type: 'trader', id: mechanic, level: 2 },
  ]);
});

test('cash offer selection considers all offers when the cheapest is locked', async () => {
  const { selectCashOffer, unlockContext } = await load();
  const context = unlockContext(rawProgress);
  const legacy = { t: mechanic, p: 7 };
  const locked = { t: mechanic, p: 10, level: 3, taskUnlock: 'done' };
  const unlocked = { t: mechanic, p: 20, level: 2, taskUnlock: null };
  assert.deepEqual(selectCashOffer([legacy, locked, unlocked], context, false), { offer: legacy, missing: [{ type: 'offer-unknown' }] });
  assert.deepEqual(selectCashOffer([legacy, locked, unlocked], context, true), { offer: unlocked, missing: [] });
  assert.equal(selectCashOffer([legacy, locked], context, true), null);
  assert.equal(selectCashOffer([unlocked], null, true), null);
});

test('商人总览全选和全不选覆盖所有截图及 PMC，不自动保存', async () => {
  const { mountTraderStatusScan } = await import('../renderer/common/player-status-editor.js');
  const scan = { id: 'trader-shot-run' }, message = {}, inputs = [{}, {}, {}];
  const buttons = ['all', 'none'].map(select => ({ dataset: { select }, addEventListener(type, fn) { this[type] = fn; } }));
  const review = { replaceChildren() {}, querySelector() { return { addEventListener() {} }; },
    querySelectorAll(sel) { return ({ '[data-select]': buttons, '[name="apply"]': inputs })[sel] || []; } };
  const panel = { querySelector(sel) { return ({ '#trader-shot-run': scan, '[role="status"]': message,
    '.player-status-review': review })[sel] || {}; } };
  let saved = false;
  const recognize = mountTraderStatusScan(panel, { mode: 'regular', traderName: id => id, onBusy() {}, api: {
    recognizeTraderStatus: async () => ({ screenshots: [{ pmcLevel: 26, traders: [{ level: 2 }] }, { traders: [{ level: 1 }] }] }),
    applyTraderStatusScan() { saved = true; },
  } });
  await recognize();
  assert.equal(message.textContent, '');
  assert.equal(review.innerHTML.match(/name="apply"/g).length, inputs.length);
  for (const button of buttons) {
    assert.ok(review.innerHTML.includes(`type="button" data-select="${button.dataset.select}"`));
    button.click();
    assert.ok(inputs.every(input => input.checked === (button.dataset.select === 'all')));
    assert.equal(saved, false);
  }
});

test('OCR review applies only supplied fields and rejects conflicts and unassigned traders', async () => {
  const { mergePlayerStatusReview } = await import('../renderer/common/player-status-editor.js');
  const draft = rawProgress.playerStatus;
  const rows = [{ pmcLevel: 45 }, { traderId: mechanic, level: 3 }, { traderId: mechanic, standing: null }];
  assert.deepEqual(mergePlayerStatusReview(draft, rows), {
    pmcLevel: 45, traders: { [mechanic]: { level: 3, standing: 0.3 } },
  });
  assert.equal(draft.pmcLevel, 42);
  assert.throws(() => mergePlayerStatusReview(draft, [...rows, { traderId: mechanic, level: 4 }]), /冲突/);
  assert.throws(() => mergePlayerStatusReview(draft, [{ traderId: null, standing: 0 }]), /指定商人/);
});

test('offline cash prices and unlocks are read from the same source in all three modes', async () => {
  const { cashOfferSnapshotFor, cashOffersFor, selectCashOffer, unlockContext } = await load();
  const snapshot = require('../data/cash-offer-unlocks.json');
  const economy = require('../data/economy-dump.json');
  const knownItems = new Set(economy.items.map(item => item.id));
  for (const mode of ['regular', 'pve', 'pvps']) {
    const overlay = cashOfferSnapshotFor(snapshot, economy, mode);
    assert.ok(overlay);
    const entries = Object.entries(overlay.items);
    assert.ok(entries.length > 1000);
    const context = unlockContext({ playerStatus: { traders: Object.fromEntries(snapshot.traders.map(id => [id, { level: 4 }])) } });
    let unlocked = 0;
    for (const [id] of entries) {
      assert.ok(knownItems.has(id));
      if (selectCashOffer(cashOffersFor({ id }, [], overlay), context, true)) unlocked++;
    }
    assert.ok(unlocked > 1000, `${mode}: only ${unlocked} offers unlocked by saved loyalty alone`);
  }
  const newer = { ...economy, fetchedAt: '2027-01-01T00:00:00Z' };
  assert.equal(cashOfferSnapshotFor(snapshot, newer, 'pve'), null);
  const refreshed = [{ t: mechanic, p: 300, level: 2, taskUnlock: 'done' }];
  assert.equal(cashOffersFor({ id: 'any' }, refreshed, null), refreshed);
});

test('cash overlay generator preserves multiple same-trader quotes and unknown task metadata', () => {
  const { collectCashOffers } = require('../tools/fetch-cash-offer-unlocks');
  const economy = { items: [{ id: 'item', p: { pve: { buy: [{ t: mechanic, p: 99 }] } } }] };
  const pve = { items: { item: { id: 'item', buyFor: [
    { trader: mechanic, priceRUB: 100, minTraderLevel: 2, taskUnlock: null },
    { trader: mechanic, priceRUB: 100, minTraderLevel: 3, taskUnlock: 'quest' },
    { trader: mechanic, priceRUB: 120, minTraderLevel: 2 },
  ] } } };
  assert.deepEqual(collectCashOffers(economy, { pve }), {
    traders: [mechanic], byMode: { regular: {}, pve: { item: [[0, 100, 2, null], [0, 100, 3, 'quest'], [0, 120, 2]] }, pvps: {} },
  });
});

test('known task metadata distinguishes no gate from incomplete or malformed data', async () => {
  const { offerMissingUnlocks, unlockContext } = await load();
  const context = unlockContext(rawProgress, [{ id: 'stationId', normalizedName: 'workbench' }]);
  const station = { stationId: 'stationId', level: 2 };
  assert.deepEqual(offerMissingUnlocks('craft', station, context), [{ type: 'offer-unknown' }]);
  assert.deepEqual(offerMissingUnlocks('craft', { ...station, taskUnlock: [null] }, context), [{ type: 'offer-unknown' }]);
  assert.deepEqual(offerMissingUnlocks('craft', { ...station, taskUnlock: null }, context), []);
});
