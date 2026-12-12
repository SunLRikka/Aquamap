'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackpackPurchaseLookup } = require('../src/backpack-purchase');
const { bestBackpackPrice } = require('../src/backpack-value');
const { TRADER_IDS } = require('../renderer/common/player-state');

const prapor = TRADER_IDS.prapor;
const item = { id: 'sample', minFlea: 25, p: {
  regular: { last: 50000, offers: 1, buy: [{ t: prapor, p: 34000 }], sell: [{ t: 'other', p: 10000 }] },
  pve: { last: 66000, offers: 0, buy: [{ t: prapor, p: 49000, level: 1, taskUnlock: null }] },
} };
const snapshot = { schemaVersion: 1, economyFetchedAt: 'same', traders: [prapor],
  byMode: { regular: { sample: [[0, 34000, 3, 'unlock']] } } };

function quotes({ pmcLevel, level, doneTaskIds = [], mode = 'regular', fetchedAt = 'same' } = {}) {
  return createBackpackPurchaseLookup({ mode, fetchedAt, snapshot,
    context: { playerStatus: { pmcLevel, traders: { [prapor]: { level } } }, doneTaskIds },
    traderName: () => '俄商', taskName: () => '示例' })(item);
}

test('购买报价检查 PMC 等级、商人信任度和任务完成，估值继续使用实际回收与跳蚤价', () => {
  assert.equal(bestBackpackPrice(item, 'regular').unitPrice, 50000);
  assert.deepEqual(quotes({ pmcLevel: 23, level: 2 }).map(({ state, reason }) => [state, reason]),
    [['locked', '需 Lv25'], ['locked', '俄商 信任度 III · 任务「示例」']]);
  assert.deepEqual(quotes({ pmcLevel: 25, level: 3, doneTaskIds: ['unlock'] }).map(row => row.state),
    ['available', 'available']);
  assert.deepEqual(quotes({ doneTaskIds: ['unlock'] }).map(row => row.state), ['unknown', 'unknown']);
  assert.equal(quotes()[0].reason, 'Lv25 可购');
  assert.equal(quotes({ pmcLevel: 25 })[0].reason, '');
  const lookup = createBackpackPurchaseLookup({ mode: 'regular', context: {} });
  const price = { p: { regular: { last: 1 } } };
  assert.equal(lookup({ ...price, minFlea: 0 })[0].reason, 'Lv15 可购');
  assert.equal(lookup(price)[0].level, null);
});

test('价格刷新后不用旧购买门槛，PVE 使用自己报价且报价数为零时不展示跳蚤购入价', () => {
  assert.deepEqual(quotes({ pmcLevel: 40, level: 4, fetchedAt: 'refresh' }).map(row => row.state),
    ['available', 'unknown']);
  assert.deepEqual(quotes({ pmcLevel: 40, level: 4, mode: 'pve' }).map(row => [row.source, row.state, row.price]),
    [['trader', 'available', 49000]]);
});
