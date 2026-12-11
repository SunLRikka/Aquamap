'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { questPurchaseGroups } = require('../src/quest-purchases');
const { questInventoryFor } = require('../src/quest-inventory');

test('任务采购价只看目标模式的购买报价，排除 FIR、已交和纯任务物品，并合并替代品', () => {
  const row = (itemId, overrides = {}) => ({ itemId, name: itemId, objectiveId: 'target', questCount: 2, ...overrides });
  const items = [row('trader'), row('flea'), row('noQuote'), row('locked', { firOnly: true }),
    row('handedIn', { submitted: true }), row('questItem'), row('unconfirmed', { objectiveId: null })];
  const quotes = new Map([
    ['trader', { p: { pve: { last: 500, buy: [{ p: 400 }], sell: [{ p: 10 }] } } }],
    ['flea', { p: { pve: { last: 200, buy: [{ p: 700 }] }, regular: { last: 50 } } }],
    ['noQuote', { p: { pve: { base: 1, avg: 100, sell: [{ p: 20 }] } } }],
    ['questItem', { types: ['questItem'] }],
  ]);
  assert.deepEqual(questPurchaseGroups(items, itemId => quotes.get(itemId), 'pve'), [{ count: 2, options: [
    { itemId: 'trader', name: 'trader', unitPrice: 400 },
    { itemId: 'flea', name: 'flea', unitPrice: 200 },
    { itemId: 'noQuote', name: 'noQuote', unitPrice: null },
  ] }]);
});

test('实库收藏家 44 项全部要求带出，且没有购买估计', () => {
  const questId = '5c51aac186f77432ea65c552';
  const options = { dump: require('../data/requirements-dump.json'), tasks: require('../data/quests-dump.json').tasks, questId, mode: 'pve' };
  const result = questInventoryFor(options);
  assert.equal(result.items.length, 44);
  assert.equal(new Set(result.items.map(row => row.objectiveId)).size, 44);
  assert.ok(result.items.every(row => row.firOnly));
  assert.deepEqual(questPurchaseGroups(result.items, () => null, 'pve'), []);
});
