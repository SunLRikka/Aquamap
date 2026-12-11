'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applyQuestsOverlay } = require('../src/quests-data');
const { guideMarkers } = require('../tools/build-task-spawn-images');
const quests = require('../data/quests-dump.json');
const guides = require('../data/task-guides.json').guides;
const sidecar = require('../data/task-items.json');
const spawns = require('../data/task-spawn-images.json');
const dataDir = path.resolve(__dirname, '../data');
const customsTask = '66aa74571e5e199ecd094f18';
const toolkit = '66b22630a6b4e5ec7c02cdb7';

function assertWebp(folder, file) {
  assert.match(file, /^[a-zA-Z0-9_-]+\.webp$/);
  const data = fs.readFileSync(path.join(dataDir, folder, file));
  assert.equal(data.toString('ascii', 0, 4), 'RIFF', file);
  assert.equal(data.toString('ascii', 8, 12), 'WEBP', file);
}

test('Wiki 任务物品补齐所有缺名目标，已有名称优先，图片走包内 WebP', async () => {
  const { applyTaskWikiData, loadTaskWikiData, taskWikiItemIcon } = await import('../renderer/common/task-wiki-data.js');
  const dump = structuredClone(quests);
  applyQuestsOverlay(dump, dataDir);
  const routes = new Map([
    ['app://data/task-items.json', sidecar],
    ['app://data/task-spawn-images.json', spawns],
  ]);
  const offline = await loadTaskWikiData(async url => {
    assert.ok(routes.has(url), url);
    return { ok: true, json: async () => routes.get(url) };
  });
  assert.equal(dump.items[toolkit], undefined);
  assert.equal(applyTaskWikiData(dump, offline).items[toolkit], '精密工具盒');
  assert.equal(dump.wikiItems[toolkit].description, undefined);
  assert.equal(taskWikiItemIcon(dump.wikiItems[toolkit]), `app://data/item-icons/${toolkit}.webp`);
  assert.equal(taskWikiItemIcon({ icon: '../item.webp' }), null);
  for (const [id, item] of Object.entries(offline.items)) {
    assert.ok(item.name);
    assert.equal(item.wikiUrl, `https://www.eftarkov.com/item/${id}`);
    assertWebp('item-icons', item.icon);
  }
  for (const task of dump.tasks) {
    for (const objective of task.objectives || []) {
      const ids = [objective.item, ...(objective.itemIds || []), ...(objective.requiredKeys || [])];
      for (const id of ids) {
        if (typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) assert.ok(dump.items[id], `${task.name} ${id}`);
      }
    }
  }
  dump.items[toolkit] = '现有上游名称';
  applyTaskWikiData(dump, offline);
  assert.equal(dump.items[toolkit], '现有上游名称');
  assert.deepEqual(await loadTaskWikiData(async () => { throw new Error('unavailable'); }), { items: {}, points: {} });
});

test('刷点照片由点位键定位，海关六张按 Wiki 标记逐点绑定', async () => {
  const { applyTaskWikiData } = await import('../renderer/common/task-wiki-data.js');
  const { taskSpawnKey } = await import('../renderer/common/fieldfix-contract.js');
  const dump = structuredClone(quests);
  applyQuestsOverlay(dump, dataDir);
  const sourcePoints = new Set(dump.tasks.flatMap(task => task.objectives.flatMap(objective =>
    (objective.spots || []).map(point => taskSpawnKey(point.map, task.id, objective.id, point)))));
  for (const [key, point] of Object.entries(spawns.points)) {
    const [mapId, taskId] = JSON.parse(key);
    assert.ok(sourcePoints.has(key), key);
    assert.ok(guideMarkers(guides[taskId]?.guideHtml).some(link => link.mapId === mapId && link.markerId === point.markerId), key);
    for (const filename of point.images) assertWebp('task-shots', filename);
  }
  applyTaskWikiData(dump, spawns);
  const spots = dump.tasks.find(task => task.id === customsTask).objectives.find(objective => objective.item === toolkit && objective.spots.length).spots;
  // The dump orders spots differently from the Wiki guide, which is why an index-based match is wrong.
  assert.deepEqual(spots.map(spot => spot.imageUrl?.split('/').pop()), [
    '202609160345165374.webp', '202609160345192144.webp', '202609160345185971.webp',
    '202609160345241575.webp', '202609160345217473.webp', '202609160345224629.webp',
  ]);
  assert.equal(new Set(spots.map(spot => spot.markerId)).size, 6);
});

test('攻略截图均已补齐，新增资源沿用 ASAR 内 data 路径', () => {
  for (const guide of Object.values(guides)) {
    for (const shot of guide.shots) assertWebp('task-shots', `${shot}.webp`);
  }
  const build = require('../package.json').build;
  assert.ok(build.files.includes('data/**/*'));
  assert.ok(build.asarUnpack.every(pattern => !pattern.startsWith('data/')));
});

test('《新起点》四转均能判定四类玩偶，点位只返回自身掉落池包含的分类', async () => {
  const { DOLL_CATEGORIES } = await import('../renderer/common/fieldfix-contract.js');
  const { DOLL_CATEGORY_BY_ITEM_ID, dollCategoryForObjective, dollCategoriesForPoint } = await import('../renderer/common/doll-categories.js');
  const tasks = quests.tasks.filter(task => task.name === '新起点');
  assert.equal(tasks.length, 4);
  for (const task of tasks) {
    assert.deepEqual(task.objectives.filter(objective => /玩偶/.test(objective.text)).map(dollCategoryForObjective), DOLL_CATEGORIES);
  }
  const den = '66572b8d80b1cd4b6a67847f';
  const wedge = '6ad9cf0b5394c084310cac90';
  const leader = '6ad9cce9e1f879d17605ca33';
  assert.equal(DOLL_CATEGORY_BY_ITEM_ID[den], 'PMC');
  assert.equal(dollCategoryForObjective({ item: wedge }), null);
  assert.deepEqual(dollCategoriesForPoint({ items: [{ id: wedge }, { id: den }, { id: leader }] }), ['PMC', 'Boss']);
  assert.deepEqual(dollCategoriesForPoint({ items: [{ id: leader }] }), []);
  const points = Object.values(require('../data/custom_markers.json').maps).flatMap(map =>
    (map.lootLoose || []).filter(point => point.name === '玩偶刷新点'));
  for (const point of points) assert.ok(dollCategoriesForPoint(point).length, point.id);
});
