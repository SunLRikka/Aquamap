'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectBackpackRegions, analyzeBackpackImage, valueBackpackRows, bestBackpackPrice } = require('../src/backpack-value');
const { DEFAULT_BACKPACK_VALUE_THRESHOLD } = require('../src/backpack-value-contract');
const { detectStashSlots } = require('../src/stash-shot-roi');

const plainItem = {
  id: 'x', name: '拾取物品', icon: 'x-icon.webp', w: 2, h: 1,
  p: { regular: { last: 30000 }, pve: { last: 11000, avg: 6000, sell: [{ t: 'a', p: 9000 }, { t: 'b', p: 12000 }] } },
};
const emptyNeeds = () => ({ rows: [], more: { tasks: 0, hideout: 0 } });
const rowOf = (options = {}, details = {}) => valueBackpackRows({
  occurrences: [{ source: 'backpack', box: { cols: 1, rows: 2 }, item: plainItem, count: 1, ...details }],
  mode: 'pve', getNeeds: emptyNeeds, ...options,
}).rows[0];

function gameFrame() {
  const width = 2560, height = 1440;
  const pixels = Buffer.alloc(width * height * 4);
  const pixel = (x, y, color = [84, 81, 73]) => {
    const index = (width * y + x) * 4;
    [pixels[index], pixels[index + 1], pixels[index + 2]] = color;
  };
  const h = (x, y, length) => { for (let pos = x; pos < x + length; pos++) pixel(pos, y); };
  const v = (x, y, length) => { for (let pos = y; pos < y + length; pos++) pixel(x, pos); };
  const rect = (x, y, w, height) => { h(x, y, w); h(x, y + height, w); v(x, y, height); v(x + w - 2, y, height); };
  const pockets = (x, y) => [0, 93, 187, 280].forEach(offset => rect(x + offset, y, 87, 84));
  const loot = () => {
    h(1686, 1264, 840);
    v(1855, 105, 170);
    v(1939, 105, 170);
    h(1939, 189, 86);
    v(2024, 156, 204);
  };
  const label = (x, y) => { for (let col = x + 52; col < x + 72; col++) pixel(col, y + 8, [222, 222, 222]); };
  return { image: { width, height, pixels }, h, v, rect, label, pockets, loot, pixel };
}

test('ROI separates ordinary view, stash, own sections, and positively identified right loot', () => {
  const { image, pockets, rect, h, loot } = gameFrame();
  assert.deepEqual(detectBackpackRegions(image), { status: 'none', regions: [] });
  pockets(875, 645);
  rect(1055, 230, 86, 168);
  rect(1051, 875, 170, 84);
  assert.deepEqual(detectBackpackRegions(image).regions.map(r => r.source), ['rig', 'pockets', 'pockets', 'pockets', 'pockets', 'backpack']);
  h(1686, 1264, 840);
  assert.deepEqual(detectBackpackRegions(image), { status: 'stash', regions: [] });
  loot();
  pockets(1686, 570);
  rect(1862, 800, 170, 84);
  const det = detectBackpackRegions(image);
  assert.equal(det.status, 'inventory');
  assert.deepEqual(det.regions.filter(r => r.source === 'right').map(r => r.container), ['pockets', 'pockets', 'pockets', 'pockets', 'backpack']);
});

test('a region cropped through its last item is not scanned, and the detector skips closed game view', async () => {
  const { image, h, v } = gameFrame();
  h(100, 100, 85); v(100, 100, 84); v(184, 100, 84);
  assert.deepEqual(detectStashSlots(image, { x: 100, y: 100, cols: 1, rows: 1, cell: 84, strictEdges: true }), []);
  const result = await analyzeBackpackImage({ ...image, ocrBox: () => assert.fail('OCR must not be called') });
  assert.equal(result.status, 'none');
  assert.deepEqual(result.rows, []);
});

test('quote uses current mode, rotates dimensions, counts stacks and applies a per-slot threshold', () => {
  assert.equal(bestBackpackPrice(plainItem, 'regular').unitPrice, 30000);
  assert.equal(bestBackpackPrice(plainItem, 'pve').traderId, 'b');
  assert.equal(bestBackpackPrice(plainItem, 'pvps').unitPrice, null);
  const result = rowOf();
  assert.deepEqual([result.width, result.height, result.totalPrice, result.perSlot, result.advice, result.iconUrl],
    [1, 2, 12000, 6000, 'low', 'app://data/item-icons/x-icon.webp']);
  assert.equal(rowOf({ threshold: 6000 }).advice, 'value');
  assert.equal(rowOf({ threshold: 0 }).advice, 'value');
  assert.equal(rowOf({ mode: 'pvps' }).advice, 'review');
  assert.equal(rowOf({}, { count: 2 }).perSlot, 12000);
  assert.equal(rowOf({}, { count: null }).advice, 'review');
  assert.equal(rowOf({}, { item: { ...plainItem, p: { pve: { base: 100, sell: [{ p: 50 }] } } } }).advice, 'review');
  assert.equal(rowOf({}, { item: { ...plainItem, types: ['noFlea'] } }).priceSource, 'trader');
  assert.equal(valueBackpackRows({ threshold: -1 }).threshold, DEFAULT_BACKPACK_VALUE_THRESHOLD);
});

test('keeps real needs, task-only items, and possible FIR; needs failures and ambiguous identity require review', () => {
  const getNeeds = () => ({ rows: [{ kind: 'task', fir: true }, { kind: 'hideout' }], inventory: { remaining: 1 } });
  assert.deepEqual(rowOf({ getNeeds }).reasons, ['任务缺口', '需要战局中获取（√未确认）', '藏身处缺口']);
  assert.equal(rowOf({ getNeeds }).advice, 'keep');
  assert.deepEqual(rowOf({ getNeeds }, { fir: 'confirmed' }).reasons, ['任务缺口', '藏身处缺口']);
  assert.equal(rowOf({ getNeeds: () => ({ ...getNeeds(), inventory: { remaining: 0, firRemaining: 0 } }) }).advice, 'low');
  assert.equal(rowOf({ getNeeds: () => ({ rows: [], inventoryUnavailable: true }) }).advice, 'review');
  assert.equal(rowOf({ getNeeds: () => { throw Error('missing'); } }).advice, 'review');
  assert.equal(rowOf({ getNeeds: undefined }).advice, 'review');
  assert.equal(rowOf({ getNeeds: undefined, protect: () => false }).advice, 'low');
  assert.deepEqual(rowOf({ protect: ({ itemId, fir }) => [itemId, fir] }).reasons, ['x', 'unknown']);
  assert.equal(rowOf({}, { item: { ...plainItem, questItem: true, p: null } }).advice, 'keep');
  assert.equal(rowOf({}, { item: null, reason: '物品重名' }).advice, 'review');
});

test('analyze scopes OCR to labelled grid cells, supports ammunition quantities and exposes ambiguous/unknown rows', async () => {
  const { image, rect, pockets, label } = gameFrame();
  pockets(875, 645);
  rect(1051, 875, 170, 84);
  label(875, 645);
  label(968, 645);
  label(1062, 645);
  label(1051, 875);
  const detection = detectBackpackRegions(image);
  const ammo = { ...plainItem, id: 'ammo', name: '子弹', w: 1, h: 1, types: ['ammo'] };
  const a = { ...plainItem, id: 'a', name: '重名', w: 1, h: 1 };
  const b = { ...a, id: 'b' };
  const result = await analyzeBackpackImage({ ...image, detection,
    economyItems: { items: [ammo, a, b, plainItem], keys: [plainItem] }, mode: 'pve', getNeeds: emptyNeeds,
    ocrBox: box => {
      if (box.y > 700 && box.y < 730) return '12';
      if (box.y > 800) return [{ text: '拾取物品' }];
      if (box.x < 920) return '子弹';
      if (box.x < 1000) return '重名';
      return '异常标签';
    } });
  assert.deepEqual(result.rows.map(({ itemId, count, advice, source }) => [itemId, count, advice, source]), [
    ['ammo', 12, 'value', 'pockets'], [null, null, 'review', 'pockets'],
    [null, null, 'review', 'pockets'], ['x', 1, 'low', 'backpack'],
  ]);
  assert.deepEqual(result.rows.slice(1, 3).map(row => row.reasons), [['物品重名'], ['物品未识别']]);
  assert.deepEqual(result.totals, { knownValue: 156000, pricedRows: 2, unresolvedRows: 2, keepRows: 0, lowRows: 1 });
});

test('背包估值只在当前模式比较有效跳蚤和玩家卖给商人的报价', () => {
  const price = (record, item = {}) => bestBackpackPrice({
    ...plainItem, ...item, p: { regular: plainItem.p.regular, pve: record },
  }, 'pve');
  const sell = [{ t: 'a', p: 9000 }, { t: 'b', p: 12000 }, { p: Infinity }, { p: 1.5 }, { p: '999999' }];
  const unrelated = { buy: [{ t: 'c', p: 999999 }], base: 999999 };
  const trader = { unitPrice: 12000, priceSource: 'trader', traderId: 'b' };
  assert.deepEqual(price({ ...unrelated, sell, last: 11000, avg: 19000, offers: 5 }), { ...trader, priceComplete: true });
  assert.deepEqual(price({ ...unrelated, sell, last: 16000, avg: 50000, offers: 5 }), {
    unitPrice: 16000, priceSource: 'flea', traderId: null, priceComplete: true,
  });
  assert.equal(price({ sell, last: 0, avg: 13000 }).unitPrice, 13000);
  assert.deepEqual(price({ ...unrelated, sell, last: 16000, avg: 19000, offers: 0 }), { ...trader, priceComplete: false });
  for (const item of [{ types: ['noFlea'] }, { fleaAllowed: false }]) {
    assert.deepEqual(price({ sell, last: 16000, avg: 19000, offers: 5 }, item), { ...trader, priceComplete: true });
  }
  for (const record of [unrelated, undefined, { ...unrelated, last: -1, avg: '999999', sell: [{ p: 0 }] }]) {
    assert.deepEqual(price(record), { unitPrice: null, priceSource: null, traderId: null, priceComplete: false });
  }
  assert.equal(price(unrelated, { nameEn: 'Roubles' }).unitPrice, null);
});
