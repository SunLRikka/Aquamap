'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { questSlice } = require('../src/game-mode');
const { tasks } = require('../data/quests-dump.json');
const dependencyModule = import('../renderer/common/quest-item-dependencies.mjs');
const filterModule = import('../renderer/common/quest-filter.js');

test('切图重置房间计划时用存档进度同步跨图拾取和放置', async () => {
  const { blockedQuestObjectives } = await dependencyModule;
  const task = tasks.find(value => value.id === '669fa38fad7f1eac2607ed46');
  const [pickup, plant] = task.objectives;
  const savedProgress = { checked: [task.id], completedObjectives: [] };
  const settings = { quests: { byMode: { pve: savedProgress } } };
  const state = { mapId: 'old-map', questEpoch: 0, questSkipped: ['old-objective'] };
  const sent = [];
  const main = readFileSync(join(__dirname, '..', 'main.js'), 'utf8');
  const functions = ['resetQuestPlan', 'pushQuests'].map(name =>
    main.match(new RegExp(`^function ${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))[0]);
  const resetQuestPlan = runInNewContext([...functions, 'resetQuestPlan'].join('\n'), {
    state, settings, questSlice, blockedQuestObjectives,
    questPlan: { hidden: [pickup.id] },
    room: { sendQuests: (ids, { hidden }) => sent.push([ids, [...hidden]]) },
    currentGameMode: () => 'pve',
    customQuestProgress: { sharedChecked: checked => checked },
    ensureQuestTasks: () => [task],
  });
  resetQuestPlan();
  savedProgress.completedObjectives = [pickup.id];
  resetQuestPlan();
  assert.equal(state.questEpoch, 2);
  assert.deepEqual(sent, [[[task.id], [plant.id]], [[task.id], [pickup.id]]]);
});

for (const [id, pickupMap, plantMap] of [
  ['669fa38fad7f1eac2607ed46', '55f2d3fd4bdc2d5f408b4567', '5704e3c2d2720bac5b8b4567'],
  ['59674eb386f774539f14813a', '56f40101d2720b2a4d8b45d6', '55f2d3fd4bdc2d5f408b4567'],
]) {
  const task = tasks.find(value => value.id === id);
  test(`${task.name}在拾取后才显示目标地图的列表和标点`, async () => {
    const { blockedQuestObjectives, questItemDependencies } = await dependencyModule;
    const { filterTasks, questLocationGroups } = await filterModule;
    const [[plant, [pickup]]] = questItemDependencies(task);
    const completed = new Set();
    const visible = mapId => {
      const blockedObjectives = blockedQuestObjectives([task], completed);
      const opts = { mapId, checkedOnly: true, checked: new Set([task.id]), blockedObjectives, completedObjectives: completed };
      const markers = questLocationGroups(task, mapId, ['self'],
        new Map([['self', new Set([...completed, ...blockedObjectives])]]), false);
      return [filterTasks([task], new Map(), opts).length, markers.length];
    };
    assert.deepEqual([...blockedQuestObjectives([task], completed)], [plant]);
    assert.deepEqual(visible(pickupMap), [1, 1]);
    assert.deepEqual(visible(plantMap), [0, 0]);
    completed.add(pickup.id);
    assert.deepEqual(visible(plantMap), [1, 1]);
  });
}

test('同图拿放、不同物品及任务内另一个就绪目标', async () => {
  const { questItemDependencies, blockedQuestObjectives } = await dependencyModule;
  const { filterTasks } = await filterModule;
  const questItem = { id: 'document' };
  const pickup = { id: 'pickup', type: 'findQuestItem', questItem, maps: ['a'] };
  const plant = { id: 'plant', type: 'plantItem', questItem, maps: ['b'] };
  assert.equal(questItemDependencies({ objectives: [pickup, { ...plant, maps: ['a', 'b'] }] }).size, 0);
  assert.equal(questItemDependencies({ objectives: [pickup, { ...plant, questItem: { id: 'other' } }] }).size, 0);
  const task = { id: 'task', name: '任务', maps: ['a', 'b'], objectives: [
    pickup, plant, { id: 'visit', type: 'visit', maps: ['b'], zones: [{ map: 'b', x: 0, z: 0 }] },
  ] };
  const blockedObjectives = blockedQuestObjectives([task], new Set());
  assert.deepEqual([...blockedObjectives], ['plant']);
  assert.deepEqual(filterTasks([task], new Map(), { mapId: 'b', blockedObjectives }), [task]);
});

test('手动完成放置时一次保存前置拾取，保存失败同时回退', async () => {
  const { pendingQuestItemPickups } = await dependencyModule;
  const { saveObjectiveCount } = await import('../renderer/common/quest-progress.js');
  const task = tasks.find(value => value.id === '669fa38fad7f1eac2607ed46');
  const [pickup, plant] = task.objectives;
  const progress = { completedObjectives: new Set(), objectiveSubmittedCounts: new Map() };
  const prerequisites = pendingQuestItemPickups(task, plant.id, progress.completedObjectives);
  await assert.rejects(saveObjectiveCount(progress, plant, true, async () => { throw new Error('写入失败'); }, prerequisites));
  assert.equal(progress.completedObjectives.size, 0);
  await saveObjectiveCount(progress, plant, true, async () => {
    assert.deepEqual(progress.completedObjectives, new Set([plant.id, pickup.id]));
  }, prerequisites);
  assert.deepEqual(pendingQuestItemPickups(task, plant.id, progress.completedObjectives), []);
});
