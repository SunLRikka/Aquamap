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
  assert.deepEqual(detectBackpackRegions(image).regions.filter(r => r.source !== 'equipment').map(r => r.source), ['rig', 'pockets', 'pockets', 'pockets', 'pockets', 'backpack']);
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

test('空口袋只有外框时仍能识别本局背包', () => {
  const { image, rect } = gameFrame();
  for (const x of [875, 968, 1062]) rect(x, 470, 87, 84);
  rect(1155, 470, 88, 86);
  rect(1055, 230, 86, 168);
  const detection = detectBackpackRegions(image);
  assert.equal(detection.status, 'inventory');
  assert.equal(detection.regions.filter(region => region.source === 'pockets').length, 4);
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

// Project grid art into a different size, with a slight tint and HUD marks.
function projectCard(pixel, box, item, pad = 0) {
  const { width, height, pixels } = require('../src/stash-shot-icons').loadStashItemIcon(item, 'grid');
  for (let y = pad; y < box.h - pad; y++) for (let x = pad; x < box.w - pad; x++) {
    const col = Math.floor((x - pad) * width / (box.w - 2 * pad));
    const row = Math.floor((y - pad) * height / (box.h - 2 * pad));
    const i = (row * width + col) * 4;
    const mark = (y === 8 && x > box.w * .65) || (y > box.h * .82 && x > box.w * .76);
    pixel(box.x + x, box.y + y, mark ? [222, 222, 222] : [pixels[i] * .9, pixels[i + 1] * .9 + 3, pixels[i + 2] * .9]);
  }
}

test('同简称 M856A1 两格散装各读取一次数量，包装按件估值，耐久数字不冒充堆叠', async () => {
  const { image, pockets, rect, pixel, label } = gameFrame();
  pockets(875, 645);
  rect(1051, 875, 170, 84);
  const detection = detectBackpackRegions(image);
  const regions = detection.regions.filter(r => r.source === 'pockets');
  const boxes = regions.map(region => detectStashSlots(image, region)[0]);
  const items = require('../data/economy-dump.json').items.filter(item => item.short === 'M856A1');
  const loose = items.find(item => item.types.includes('ammo'));
  const packs = items.filter(item => item !== loose);
  assert.equal(packs.length, 2);
  const expected = [loose, loose, ...packs];
  const counts = [80, 37, 1, 1];
  const reads = [];
  const analyze = (counter, loadItemIcon) => analyzeBackpackImage({ ...image, detection: { ...detection, regions },
    economyItems: items.slice().reverse(), getNeeds: emptyNeeds, loadItemIcon, ocrBox: crop => {
      if (crop.y < 690) return 'M856A1';
      const index = boxes.findIndex(b => crop.x >= b.x && crop.x < b.x + b.w);
      reads.push(index);
      return counter ?? String(counts[index]);
    } });
  // Second cell: no usable art; the unambiguous numeric counter is sufficient.
  expected.forEach((item, i) => i === 1 ? label(boxes[i].x, boxes[i].y) : projectCard(pixel, boxes[i], item, 2));
  const result = await analyze();
  const totals = expected.map((item, i) => bestBackpackPrice(item, 'regular').unitPrice * counts[i]);
  assert.deepEqual(result.rows.map(r => [r.itemId, r.count, r.totalPrice]), expected.map((item, i) => [item.id, counts[i], totals[i]]));
  assert.deepEqual(reads, [0, 1]);
  assert.equal(result.totals.knownValue, totals.reduce((a, b) => a + b));
  const invalid = await analyze('3/3', () => null);
  assert.equal(invalid.totals.unresolvedRows, boxes.length);
  assert.equal(invalid.totals.knownValue, 0);
});

test('头部按方形装备卡分辨浪人面罩全部四种配色，模糊或缺图不猜原版', async () => {
  const { image, pockets, rect, pixel } = gameFrame();
  pockets(875, 645);
  rect(1051, 875, 170, 84);
  const detection = detectBackpackRegions(image);
  const head = detection.regions.find(r => r.container === 'headwear');
  const items = require('../data/economy-dump.json').items.filter(item => item.short === '浪人面罩').reverse();
  assert.deepEqual(items.map(i => i.name).sort(), ['', '（实验室安保）', '（永恒之绿）', '（野兽）'].map(s => `DevTac 浪人面罩${s}`).sort());
  const scan = async loadItemIcon => (await analyzeBackpackImage({ ...image, detection: { ...detection, regions: [head] },
    economyItems: items, getNeeds: emptyNeeds, ocrBox: () => '浪人面罩', loadItemIcon })).rows[0];
  for (const item of items) {
    projectCard(pixel, head, item, 4);
    const row = await scan();
    assert.equal(row.itemId, item.id, item.name);
    assert.equal(row.totalPrice, bestBackpackPrice(item, 'regular').unitPrice);
    assert.equal(row.perSlot, row.totalPrice / 4);
  }
  assert.equal((await scan(() => null)).advice, 'review');
  for (let y = 16; y < head.h; y++) for (let x = 0; x < head.w; x++) pixel(head.x + x, head.y + y);
  assert.deepEqual((await scan()).reasons, ['面罩配色待确认']);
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

test('背包开关与阈值共享保存和恢复规则，保留零、旧版字符串数值和独立显示选项', () => {
  const { normalizeBackpackSettings, DEFAULT_BACKPACK_SETTINGS } = require('../src/backpack-value-contract');
  assert.deepEqual(normalizeBackpackSettings(), DEFAULT_BACKPACK_SETTINGS);
  const initial = normalizeBackpackSettings({ backpackValueThreshold: '12543', backpackValueEnabled: false });
  const saved = normalizeBackpackSettings({ backpackCloseOnTab: false, backpackHudEnabled: false, backpackGridEnabled: true,
    backpackHudShowUnitPrice: false, backpackHudScale: '1.25' }, initial);
  const restored = normalizeBackpackSettings(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(restored, saved);
  assert.equal(restored.backpackValueThreshold, 12543);
  assert.equal(restored.backpackValueEnabled, false);
  assert.equal(restored.backpackHudScale, 1.25);
  for (const bad of ['', '   ', null, false, 'bad', Infinity]) {
    assert.equal(normalizeBackpackSettings({ backpackValueThreshold: bad }, restored).backpackValueThreshold, 12543);
  }
  assert.equal(normalizeBackpackSettings({ backpackValueThreshold: 0 }, restored).backpackValueThreshold, 0);
  assert.deepEqual(restored.excludedEquipment, { dogtag: true });
  assert.equal(restored.backpackIgnoreInsured, false);
  const custom = normalizeBackpackSettings({ excludedEquipment: { dogtag: false, special1: true, special3: true },
    backpackIgnoreInsured: true });
  assert.deepEqual(normalizeBackpackSettings(JSON.parse(JSON.stringify(custom))), custom);
  assert.deepEqual(custom.excludedEquipment, { dogtag: false, special1: true, special3: true });
  assert.equal(restored.protectFirNeeds, true);
  assert.equal(restored.protectNonFirNeeds, true);
  const equipped = normalizeBackpackSettings({ excludedEquipment: { primary: true, holster: true },
    protectFirNeeds: false }, restored);
  const sparsePatch = normalizeBackpackSettings({ excludedEquipment: { primary: false, holster: 'false', rig: true },
    protectFirNeeds: 'true', protectNonFirNeeds: false }, equipped);
  assert.deepEqual(sparsePatch.excludedEquipment, { dogtag: true, holster: true, rig: true });
  assert.equal(sparsePatch.protectFirNeeds, false);
  assert.equal(sparsePatch.protectNonFirNeeds, false);
  assert.deepEqual(normalizeBackpackSettings(JSON.parse(JSON.stringify(sparsePatch))), sparsePatch);
});

test('先交付价格和带数量的任务需求，再根据 √ 释放或保持保护', async () => {
  const { image, rect, pockets, label } = gameFrame();
  pockets(875, 645);
  rect(1051, 875, 170, 84);
  label(1051, 875);
  const calls = [];
  const final = await analyzeBackpackImage({ ...image, economyItems: [plainItem], mode: 'pve',
    getNeeds: () => ({ rows: [{ kind: 'task', text: '需要带出', count: 2, fir: true },
      { kind: 'hideout', text: '不缺的模块', count: 1, fir: false }], inventory: { remaining: 2, firRemaining: 2 } }),
    ocrBox: () => '拾取物品', onProvisional: payload => calls.push(payload) });
  assert.equal(calls.length, 1);
  const [before] = calls[0].rows;
  const [after] = final.rows;
  assert.equal(calls[0].phase, 'provisional');
  assert.equal(final.phase, 'final');
  assert.equal(before.totalPrice, after.totalPrice);
  assert.deepEqual(before.bounds, after.bounds);
  assert.equal(before.advice, 'keep');
  assert.equal(before.firPending, true);
  assert.deepEqual(before.requirements, [{ kind: 'task', text: '需要带出', count: 2, fir: true }]);
  assert.equal(after.advice, 'low');
  assert.equal(after.fir, 'absent');
  assert.deepEqual(after.requirements, []);
  const confirmed = rowOf({ getNeeds: () => ({ rows: before.requirements }) }, { fir: 'confirmed' });
  assert.equal(confirmed.advice, 'keep');
  assert.deepEqual(confirmed.requirements, before.requirements);
});

test('FIR 与非 FIR 缺口独立保护，未知需求仍待核对', () => {
  const task = { kind: 'task', text: '带√任务', count: 2, fir: true };
  const hideout = { kind: 'hideout', text: '普通藏身处', count: 1, fir: false };
  const getNeeds = () => ({ rows: [task, hideout], inventory: { remaining: 3, firRemaining: 2 } });
  const noFir = rowOf({ getNeeds, protectFirNeeds: false }, { fir: 'pending' });
  assert.equal(noFir.advice, 'keep');
  assert.equal(noFir.fir, 'pending');
  assert.equal(noFir.firPending, false);
  assert.deepEqual(noFir.requirements, [hideout]);
  const firOnly = { getNeeds, protectNonFirNeeds: false };
  const pending = rowOf(firOnly, { fir: 'pending' });
  assert.equal(pending.advice, 'keep');
  assert.equal(pending.firPending, true);
  assert.deepEqual(pending.requirements, [task]);
  const noBadge = rowOf(firOnly, { fir: 'absent' });
  assert.equal(noBadge.advice, 'low');
  assert.deepEqual(noBadge.requirements, []);
  assert.equal(rowOf(firOnly, { fir: 'confirmed' }).advice, 'keep');
  const disabled = { protectFirNeeds: false, protectNonFirNeeds: false };
  assert.equal(rowOf({ ...disabled, getNeeds }, { fir: 'confirmed' }).advice, 'low');
  assert.equal(rowOf({ ...disabled, getNeeds: () => null }).advice, 'review');
  assert.equal(rowOf({ ...disabled, getNeeds }, { item: { ...plainItem, nameEn: 'Euros' } }).advice, 'keep');
});

test('弹层画面可选估值装备，医疗耐久尾字与截断短名单独处理', async () => {
  const { image, rect, pockets, label, pixel } = gameFrame();
  pockets(875, 645);
  rect(1051, 875, 170, 84);
  label(875, 645);
  label(1051, 875);
  for (let x = 404; x < 470; x++) pixel(x, 678, [222, 222, 222]);
  const gun = { ...plainItem, id: 'gun', name: '步枪', short: 'M4A1', w: 5, h: 2, types: ['gun'] };
  const med = { ...plainItem, id: 'med', name: '止血剂', w: 1, h: 1, types: ['meds'] };
  const mag = { ...plainItem, id: 'mag', name: '弹鼓', short: 'PMAG D-60', w: 1, h: 2 };
  const { BACKPACK_EQUIPMENT_SLOTS } = require('../src/backpack-value-contract');
  assert.deepEqual(detectBackpackRegions(image).regions.filter(r => r.source === 'equipment').map(r => r.container).sort(),
    BACKPACK_EQUIPMENT_SLOTS.filter(key => !['rig', 'dogtag'].includes(key)).sort());
  assert.deepEqual(detectBackpackRegions(image, { excludedEquipment: { primary: true, scabbard: true, earpiece: true } })
    .regions.filter(r => r.source === 'equipment').map(r => r.container).sort(),
    BACKPACK_EQUIPMENT_SLOTS.filter(key => !['primary', 'scabbard', 'earpiece', 'rig', 'dogtag'].includes(key)).sort());
  const result = await analyzeBackpackImage({ ...image, includeEquipment: true, economyItems: [gun, med, mag],
    getNeeds: emptyNeeds, ocrBox: box => box.x < 875 ? 'M4A1 Custom' : box.y < 700 ? '止血剂 5' : 'PMAG D-6' });
  assert.deepEqual(result.rows.map(r => [r.itemId, r.count]), [['med', 1], ['mag', 1], ['gun', 1]]);
  assert.deepEqual(result.rows[2].bounds, { x: 87, y: 668, w: 421, h: 167 });
  assert.equal(result.rows[2].container, 'primary');
  assert.equal(result.rows[2].width, 5);
  const excluded = await analyzeBackpackImage({ ...image, includeEquipment: true, excludedEquipment: { primary: true },
    economyItems: [gun, med, mag], getNeeds: emptyNeeds, ocrBox: box => {
      assert.ok(box.x >= 875, 'excluded equipment should never reach OCR');
      return box.y < 700 ? '止血剂 5' : 'PMAG D-6';
    } });
  assert.deepEqual(excluded.rows.map(row => row.itemId), ['med', 'mag']);
});

test('6B45 通用、医疗和突击胸挂使用同名方形图标分别匹配，护甲槽按装备类型匹配', async () => {
  const { inflateSync } = require('node:zlib');
  const templates = require('./backpack-6b45-icons.json');
  const items = require('../data/economy-dump.json').items.filter(item => Object.hasOwn(templates, item.id));
  const { image, pockets, rect, pixel } = gameFrame();
  pockets(875, 645);
  rect(1055, 223, 86, 337);
  const detection = detectBackpackRegions(image);
  const rig = detection.regions.find(r => r.source === 'equipment' && r.container === 'rig');
  const armor = detection.regions.find(r => r.source === 'equipment' && r.container === 'armor');
  assert.deepEqual([rig.x, rig.y, rig.w, rig.h], [874, 221, 172, 172]);
  assert.equal(detectBackpackRegions(image, { excludedEquipment: { rig: true } }).regions
    .some(r => r.source === 'equipment' && r.container === 'rig'), false);

  const paintIcon = (box, template) => {
    const [w, h, base64] = template;
    const icon = inflateSync(Buffer.from(base64, 'base64'));
    for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {
      const i = (Math.round(y * (h - 1) / (box.h - 1)) * w + Math.round(x * (w - 1) / (box.w - 1))) * 4;
      pixel(box.x + x, box.y + y, icon.subarray(i, i + 3));
    }
    for (let x = 108; x < 156; x++) pixel(box.x + x, box.y + 8, [222, 222, 222]);
  };
  const body = items.find(item => item.types.includes('armor'));
  paintIcon(armor, templates[body.id].icon);
  for (const item of items.filter(item => item.types.includes('rig'))) {
    paintIcon(rig, templates[item.id].icon);
    const result = await analyzeBackpackImage({ ...image, economyItems: items, detection: { ...detection, regions: [armor, rig] },
      getNeeds: emptyNeeds, ocrBox: () => '6B45' });
    assert.deepEqual(result.rows.map(row => [row.container, row.itemId]), [['armor', body.id], ['rig', item.id]]);
    assert.equal(result.rows[1].perSlot, result.rows[1].totalPrice / 12);
  }
});

test('穿戴背包和特殊格按本地占格估值，排除不影响内容区或其他特殊格', async () => {
  const { image, pockets, rect, pixel } = gameFrame();
  pockets(875, 645);
  rect(1051, 875, 170, 84);
  const detection = detectBackpackRegions(image, { excludedEquipment: { special2: true, dogtag: false } });
  const slots = detection.regions.filter(r => r.source === 'equipment');
  assert.ok(slots.some(r => r.container === 'dogtag'));
  assert.deepEqual(slots.filter(r => r.container.startsWith('special')).map(r => r.container), ['special1', 'special3']);
  const labels = { backpack: 'Trooper 35', special1: 'Surv12', special3: '千扰器', armband: 'Evaslon' };
  const regions = slots.filter(r => labels[r.container]);
  for (const r of regions) for (let j = 10; j < 35; j++) pixel(r.x + r.w - j, r.y + 8, [225, 225, 225]);
  const result = await analyzeBackpackImage({ ...image, detection: { ...detection, regions }, getNeeds: emptyNeeds,
    economyItems: require('../data/economy-dump.json').items,
    ocrBox: box => labels[regions.find(r => box.x >= r.x && box.x < r.x + r.w && Math.abs(box.y - r.y) < 10).container] });
  assert.deepEqual(result.rows.map(r => [r.container, r.width, r.height, !!r.itemId]), [
    ['backpack', 5, 7, true], ['special1', 3, 1, true], ['special3', 1, 1, true], ['armband', 1, 1, true],
  ]);
  for (const row of result.rows) assert.equal(row.perSlot, row.totalPrice / (row.width * row.height));
  const excluded = detectBackpackRegions(image, { excludedEquipment: { backpack: true, special1: true } });
  assert.ok(excluded.regions.some(r => r.source === 'backpack'));
  assert.ok(!excluded.regions.some(r => ['backpack', 'special1', 'dogtag'].includes(r.container)));
});

test('保险识别区分邻边、完整橙框和空心盾牌；开启后保留报价并取消低价提示', () => {
  const { isInsuredSlot } = require('../src/backpack-value-roi');
  const { image, pixel } = gameFrame();
  const orange = [54, 129, 193];
  const box = { x: 100, y: 100, w: 84, h: 84 };
  const check = () => isInsuredSlot(image, box, 84);
  for (let i = 100; i < 184; i++) pixel(100, i, orange);
  assert.equal(check(), false);
  for (let i = 100; i < 184; i++) { pixel(i, 100, orange); pixel(i, 183, orange); }
  assert.equal(check(), true);
  image.pixels.fill(0);
  for (let y = 0; y < 15; y++) for (let x = -6; x <= 6; x++) {
    if (y < 2 || Math.abs(Math.abs(x) - Math.min(6, 14 - y)) <= 1) pixel(169 + x, 161 + y, orange);
  }
  assert.equal(check(), true);
  assert.equal(rowOf({}, { insured: true }).advice, 'low');
  const kept = rowOf({ backpackIgnoreInsured: true }, { insured: true });
  assert.equal(kept.advice, 'value');
  assert.equal(kept.perSlot, 6000);
  assert.equal(rowOf({ backpackIgnoreInsured: true }).advice, 'low');
});
