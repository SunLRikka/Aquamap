'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const helper = import('../renderer/common/library-collection.js');

function fixture() {
  return {
    mode: 'regular',
    inventory: { version: 2, byMode: {
      regular: { part: { total: 9, fir: 2 }, bolts: { total: 2, fir: 0 } },
      pve: { part: { total: 100, fir: 100 } },
      pvps: { part: { total: 1, fir: 1 } },
    } },
    hideoutLevels: { regular: { heating: 1 }, pve: { heating: 2 }, pvps: {} },
    // Main sends the already resolved, uncompleted requirements of only the current mode.
    taskNeeds: { part: [
      { name: '提交 FIR', trader: '商人', count: 3, fir: true, questId: 'q1' },
      { name: '任意物品', trader: '商人', count: 2, fir: false, questId: 'q2' },
    ], empty: [] },
    modules: [{ normalizedName: 'heating', levels: [
      { level: 1, requirements: [{ item: 'built', count: 10 }] },
      { level: 2, requirements: [
        { item: 'part', count: 4, fir: true }, { item: 'bolts', count: 2 },
        { item: '5449016a4bdc2d6f028b456f', count: 50 },
      ] },
      { level: 3, requirements: [{ item: 'part', count: 1 }] },
    ] }],
    priceById: id => id === '5449016a4bdc2d6f028b456f' ? 1 : 10,
  };
}

test('收集聚合在当前模式合并任务和未建等级，全部需求共享库存且严格保留 FIR', async () => {
  const { aggregateCollection } = await helper;
  const input = fixture();
  const before = structuredClone({ ...input, priceById: undefined });
  const entries = aggregateCollection(input);
  const part = entries.get('part');
  assert.deepEqual([part.taskCount, part.hideoutCount, part.total, part.firRequired], [5, 5, 10, 7]);
  assert.deepEqual([part.held, part.firHeld, part.remaining, part.firRemaining], [9, 2, 5, 5]);
  assert.equal(part.remainingValue, 50);
  assert.equal(part.subtotal, 100);
  assert.equal(part.collected, false);
  assert.equal(entries.get('bolts').collected, true);
  assert.equal(entries.has('built'), false);
  assert.equal(entries.has('empty'), false);
  assert.equal(entries.has('5449016a4bdc2d6f028b456f'), false);
  assert.deepEqual({ ...input, priceById: undefined }, before);
});

test('库存数量和 FIR 数量分别约束缺口，手动勾选独立于实际缺口', async () => {
  const { aggregateCollection } = await helper;
  const input = fixture();
  input.inventory.byMode.regular.part = { total: 100, fir: 6 };
  let part = aggregateCollection(input).get('part');
  assert.deepEqual([part.remaining, part.firRemaining, part.autoCollected], [1, 1, false]);
  input.overrides = { part: true };
  part = aggregateCollection(input).get('part');
  assert.deepEqual([part.collected, part.remaining, part.remainingValue, part.override], [true, 1, 10, true]);
  input.inventory.byMode.regular.part = { total: 8, fir: 7 };
  part = aggregateCollection(input).get('part');
  assert.deepEqual([part.remaining, part.firRemaining], [2, 0]);
  input.inventory.byMode.regular.part = { total: 10, fir: 7 };
  input.overrides = { part: false };
  part = aggregateCollection(input).get('part');
  assert.deepEqual([part.collected, part.autoCollected, part.remaining], [false, true, 0]);
  delete input.overrides.part;
  assert.equal(aggregateCollection(input).get('part').collected, true);
});

test('PVPS 独立库存和设施等级，读取切换模式后的任务需求快照', async () => {
  const { aggregateCollection } = await helper;
  const input = fixture();
  input.mode = 'pvps';
  input.taskNeeds = {};
  let rows = aggregateCollection(input);
  assert.deepEqual([rows.get('part').held, rows.get('part').firHeld, rows.get('part').remaining], [1, 1, 4]);
  assert.equal(rows.get('built').hideoutCount, 10);
  input.mode = 'pve';
  rows = aggregateCollection(input);
  assert.equal(rows.get('part').hideoutCount, 1);
  assert.equal(rows.get('part').remaining, 0);
  assert.equal(rows.has('built'), false);
  assert.equal(rows.has('bolts'), false);
});

test('藏身处剩余造价只按未建设的等级计算，卢布仍属于造价', async () => {
  const { unfinishedLevels, remainingHideoutCost } = await helper;
  const input = fixture();
  const mod = input.modules[0];
  const levels = input.hideoutLevels.regular;
  assert.deepEqual(unfinishedLevels(mod, levels).map(lv => lv.level), [2, 3]);
  assert.equal(remainingHideoutCost(mod, levels, input.priceById), 120);
  assert.equal(remainingHideoutCost(mod, { heating: 3 }, input.priceById), 0);
  assert.deepEqual(unfinishedLevels(mod, {}).map(lv => lv.level), [1, 2, 3]);
});

test('只监听该模式的 done/ completedObjectives，地点隐藏或勾选变化不改变收集进度', async () => {
  const { collectionProgress } = await helper;
  const quests = { hiddenObjectives: ['legacy'], byMode: {
    regular: { done: ['b', 'a'], checked: ['x'], completedObjectives: ['y', 'z'], hiddenObjectives: ['hidden'] },
    pvps: { done: ['c'], completedObjectives: ['v'] },
  } };
  const expected = { done: ['a', 'b'], completedObjectives: ['y', 'z'] };
  assert.deepEqual(collectionProgress(quests, 'regular'), expected);
  quests.byMode.regular.hiddenObjectives.push('another');
  quests.byMode.regular.checked.push('other');
  quests.byMode.regular.done.reverse();
  assert.deepEqual(collectionProgress(quests, 'regular'), expected);
  assert.deepEqual(collectionProgress(quests, 'pvps'), { done: ['c'], completedObjectives: ['v'] });
  assert.deepEqual(collectionProgress(quests, 'pve'), { done: [], completedObjectives: [] });
});

test('缺少主进程已解析需求时拒绝显示不完整收集结果', async () => {
  const { aggregateCollection } = await helper;
  const input = fixture();
  delete input.taskNeeds;
  assert.throws(() => aggregateCollection(input), /Missing resolved task needs/);
});

test('资料库入口消费同一主进程快照，并接线实时刷新、库存编辑和识图入口', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/library.js'), 'utf8');
  assert.match(src, /api\.libraryCollectionState\(\)/);
  assert.match(src, /aggregateCollection\(\{ \.\.\.state\.collection,/);
  assert.match(src, /api\.onState\(collectionStateChanged\)/);
  assert.match(src, /api\.onQuestInventoryChanged\(invalidateCollection\)/);
  assert.match(src, /api\.onLibraryCollectionChanged\(invalidateCollection\)/);
  assert.match(src, /api\.libraryCollectionAdjust\(\{ mode, itemId:/);
  assert.match(src, /collectionTools\('stash'/);
  assert.match(src, /collectionTools\('hideout'/);
  assert.match(src, /api\.openCollectionShot\(el\.getAttribute\('data-tab'\)\)/);
  assert.match(src, /api\.updateHideoutLevels\(mode,/);
});

test('CJS 解析完成任务及已提交子目标后，资料库聚合只接受剩余任务需求', async () => {
  const { aggregateCollection } = await helper;
  const { taskNeedSummaryFor } = require('../src/quest-inventory.js');
  const itemId = 'part';
  const mode = 'regular';
  const requirements = { modes: { regular: { [itemId]: [
    { name: '已完成任务', taskId: 'done', count: 2, foundInRaid: true },
    { name: '部分提交', taskId: 'partial', count: 5, foundInRaid: true },
    { name: '仅隐藏地点', taskId: 'hidden', count: 3, foundInRaid: false },
  ] } } };
  const tasks = [
    { id: 'done', name: '已完成任务', objectives: [] },
    { id: 'partial', name: '部分提交', objectives: [
      { id: 'submit1', type: 'giveItem', itemIds: [itemId], count: 2 },
      { id: 'submit2', type: 'giveItem', itemIds: [itemId], count: 3 },
    ] },
    { id: 'hidden', name: '仅隐藏地点', objectives: [{ id: 'hidden1', type: 'giveItem', itemIds: [itemId], count: 3 }] },
  ];
  const inventory = { version: 2, byMode: { regular: { part: { total: 6, fir: 3 } }, pve: {}, pvps: {} } };
  const summary = taskNeedSummaryFor({ dump: requirements, tasks, mode, itemId, inventory,
    doneIds: ['done'], completedObjectives: ['submit1'] });
  const row = aggregateCollection({ mode, inventory, taskNeeds: { [itemId]: summary.rows }, modules: [] }).get(itemId);
  assert.deepEqual(row.tasks.map(t => [t.name, t.count]).sort(), [['仅隐藏地点', 3], ['部分提交', 3]].sort());
  assert.deepEqual([row.taskCount, row.firRequired, row.remaining, row.firRemaining, row.collected], [6, 3, 0, 0, true]);
});
