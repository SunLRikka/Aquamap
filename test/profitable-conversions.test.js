'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConversionIndex, bestConversionHint, withBackpackConversionHints, fleaListingFee } = require('../src/profitable-conversions');
const amount = (item, count = 1) => ({ item, count });
const vendor = p => ({ sell: [{ t: 'vendor', p }] });
const noFlea = (id, p) => ({ id, name: id, types: ['noFlea'], p: { regular: vendor(p) } });
const flea = (id, last, base, sell = 1, extra = {}) => ({ id, p: { regular: { ...vendor(sell), last, base, offers: 1, ...extra } } });
const craft = (overrides = {}) => ({ id: 'craft', mode: 'regular', stationId: 'bench-id', level: 2, taskUnlock: null,
  require: [amount('input', 2), amount('cost')], reward: [amount('reward', 2)], ...overrides });
const barter = (overrides = {}) => ({ id: 'barter', mode: 'regular', traderId: 'trader-id', trader: 'mechanic', level: 2, taskUnlock: null,
  require: [amount('input', 2), amount('cost')], reward: [amount('reward', 2)], ...overrides });
function fixture({ recipes = { crafts: [craft()] }, items = [noFlea('input', 10000), flea('cost', 5000, 5000), noFlea('reward', 25000)], ...overrides } = {}) {
  return { index: buildConversionIndex({ ...recipes, hideout: { modules: [{ id: 'bench-id', normalizedName: 'workbench' }] } }),
    itemsById: new Map(items.map(item => [item.id, item])), itemId: 'input', slots: 2, mode: 'regular',
    context: { hideoutLevels: { workbench: 2 }, playerStatus: { pmcLevel: 25, traders: { 'trader-id': { level: 2 } } }, doneTaskIds: ['done'] },
    nameStation: key => key === 'workbench' ? '工作台' : '', nameTrader: (_id, slug) => slug === 'mechanic' ? '机械师' : '', ...overrides };
}

test('F3 normalizes one input over its footprint and uses gross acquisition cost for the other material', () => {
  assert.deepEqual(bestConversionHint(fixture()), {
    kind: 'craft', recipeId: 'craft', inputCount: 2, batches: null, ownerName: '工作台', level: 2,
    outputs: [{ itemId: 'reward', name: 'reward', count: 2 }], perSlot: 11250, extraPerSlot: 6250,
    materials: [{ name: 'input', count: 2, focus: true }, { name: 'cost', count: 1, unitCost: 5000, owned: false }],
    tools: [], otherCost: 5000, proceeds: 50000, batchGain: 25000,
  });
});

test('backpack counts whole batches and values leftovers at direct sale, preserving baseline totals', () => {
  const options = fixture();
  const totals = { knownValue: 50000 };
  const row = { itemId: 'input', count: 5, width: 1, height: 2, perSlot: 25000, advice: 'keep' };
  const payload = { status: 'inventory', phase: 'final', mode: 'regular', totals, rows: [row, { ...row, count: null }, { ...row, count: 1 }] };
  const result = withBackpackConversionHints(payload, (itemId, count, slots) =>
    bestConversionHint({ ...options, itemId, count, slots }));
  assert.equal(result.totals, totals);
  assert.equal(result.rows[0].perSlot, row.perSlot);
  assert.equal(result.rows[0].advice, row.advice);
  assert.equal(result.rows[0].conversionHint.batches, 2);
  assert.equal(result.rows[0].conversionHint.perSlot, 50000);
  assert.equal(result.rows[0].conversionHint.extraPerSlot, 25000);
  assert.deepEqual(result.rows.slice(1), payload.rows.slice(1));
  assert.deepEqual(withBackpackConversionHints(payload, () => null), payload);
});

test('checks station, trader and all quest unlocks in live context and enables by default', () => {
  const options = fixture({ recipes: { crafts: [craft({ taskUnlock: ['done', 'later'] })], barters: [barter({ taskUnlock: 'done' })] } });
  assert.equal(bestConversionHint(options).ownerName, '机械师');
  assert.equal(bestConversionHint({ ...options, enabled: false }), null);
  const context = { ...options.context, playerStatus: {}, doneTaskIds: new Set(['done', 'later']) };
  assert.equal(bestConversionHint({ ...options, context }).kind, 'craft');
  assert.equal(bestConversionHint({ ...options, context: { ...context, hideoutLevels: { workbench: 1 } } }), null);
});

test('charges the non-linear flea fee, with known Intelligence Center discount and vendor fallback', () => {
  assert.equal(fleaListingFee(10000, 10000, 2), 1200);
  assert.equal(fleaListingFee(10000, 10000, 2, 3), 840);
  assert.ok(fleaListingFee(1000, 500000) > 500000);
  assert.equal(fleaListingFee(null, 10000), null);
  const items = [flea('input', 11000, 100, 10000), noFlea('cost', 1000), flea('reward', 35000, 35000, 30000)];
  const options = fixture({ items });
  const hint = bestConversionHint(options);
  assert.equal(hint.perSlot, 16200);
  assert.equal(hint.extraPerSlot, 11200);
});

test('current price mode only, with separate PVPS prices and regular recipe rules', () => {
  const options = fixture();
  assert.equal(bestConversionHint({ ...options, mode: 'pve' }), null);
  assert.equal(bestConversionHint({ ...options, mode: 'pvps' }), null);
  const pvps = new Map([...options.itemsById].map(([id, item]) => [id, { ...item, p: { pvps: item.p.regular } }]));
  assert.equal(bestConversionHint({ ...options, mode: 'pvps', itemsById: pvps }).recipeId, 'craft');
});

test('drops incomplete quotes, disabled listing data and recipes with unknown or small gain', () => {
  const options = fixture();
  for (const item of [flea('input', 10000, null), flea('cost', 5000, 5000, 5000, { offers: 0 }), flea('reward', 25000, null), noFlea('reward', 14500)]) {
    assert.equal(bestConversionHint({ ...options, itemsById: new Map([...options.itemsById, [item.id, item]]) }), null);
  }
  assert.equal(bestConversionHint({ ...options, itemsById: new Map([['input', noFlea('input', 10000)], ['reward', noFlea('reward', 25000)]]) }), null);
});

test('picks one highest per-slot gain, sums duplicate inputs and ignores reusable tools', () => {
  const best = craft({ id: 'better', require: [amount('input'), amount('input'), { ...amount('tool'), tool: true }], reward: [amount('reward', 3)] });
  const options = fixture({ recipes: { crafts: [craft(), best, craft({ ...best, id: 'tie' })] } });
  const hint = bestConversionHint(options);
  assert.equal(hint.recipeId, 'better');
  assert.equal(hint.inputCount, 2);
  assert.equal(hint.perSlot, 18750);
  assert.equal(bestConversionHint({ ...options, itemId: 'tool' }), null);
});

test('price gates handle low or unknown PMC level without assuming flea proceeds', () => {
  const items = [noFlea('input', 10000), noFlea('cost', 1000), { ...flea('reward', 30000, 30000, 10000), minFlea: 20 }];
  assert.ok(bestConversionHint(fixture({ items })));
  for (const pmcLevel of [19, null]) {
    assert.equal(bestConversionHint(fixture({ items, context: { playerStatus: { pmcLevel }, hideoutLevels: { workbench: 2 } } })), null);
  }
});

const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function element() {
  return { children: [], append(...children) { this.children.push(...children); }, replaceChildren() { this.children = []; } };
}

test('shared renderer replaces one hint safely and hides it on an empty or disabled refresh', () => {
  const code = readFileSync(path.join(__dirname, '../renderer/common/profitable-conversion-view.js'), 'utf8');
  const context = vm.createContext({ document: { createElement: element } });
  vm.runInContext(code, context);
  const host = element();
  const hint = { ...bestConversionHint(fixture()), outputs: [{ name: '<img src=x>', count: 1 }] };
  context.AquaConversionHint.render(host, hint);
  assert.equal(host.hidden, false);
  assert.equal(host.children.length, 2);
  assert.match(host.children[0].textContent, /工作台 Lv2 制作.*<img src=x>/);
  assert.match(host.children[1].textContent, /₽11,250\/格 · \+₽6,250/);
  context.AquaConversionHint.render(host, null);
  assert.equal(host.hidden, true);
  assert.equal(host.title, '');
  assert.equal(host.children.length, 0);
});

test('incomplete recipe metadata and unconfirmed ancillary flea access suppress conversion hints', () => {
  const stale = craft();
  delete stale.taskUnlock;
  assert.equal(bestConversionHint(fixture({ recipes: { crafts: [stale, craft({ taskUnlock: [null] })] } })), null);
  const cost = { ...flea('cost', 5000, 5000), minFlea: 25 };
  const items = [noFlea('input', 10000), cost, noFlea('reward', 25000)];
  const context = { hideoutLevels: { workbench: 2 }, playerStatus: { pmcLevel: 25 } };
  assert.ok(bestConversionHint(fixture({ items, context })));
  assert.equal(bestConversionHint(fixture({ items, context: { ...context, playerStatus: { pmcLevel: 24 } } })), null);
});

test('unknown direct-sale flea access does not create a saving relative to an artificially low baseline', () => {
  const items = [{ ...flea('input', 20000, 20000, 1000), minFlea: 25 }, noFlea('cost', 1000), noFlea('reward', 14000)];
  const context = { hideoutLevels: { workbench: 2 }, playerStatus: { pmcLevel: null } };
  assert.equal(bestConversionHint(fixture({ items, context })), null);
  assert.ok(bestConversionHint(fixture({ items, context: { ...context, playerStatus: { pmcLevel: 24 } } })));
});

test('eligible barter hints display Roman loyalty in the shared payload', () => {
  const options = fixture({ recipes: { barters: [barter()] }, nameTrader: () => 'Mechanic',
    context: { playerStatus: { traders: { 'trader-id': { level: 2 } } } } });
  assert.equal(bestConversionHint(options).levelLabel, 'LL II');
});
