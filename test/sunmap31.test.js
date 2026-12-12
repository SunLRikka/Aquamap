'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const q = require('../src/quests-data');
const dump = require('../data/quests-dump.json');
q.applyQuestsOverlay(dump, path.resolve(__dirname, '../data'));
const catalog = q.createQuestCatalog(dump.tasks);
const filter = import('../renderer/common/quest-filter.js');
const progress = import('../renderer/common/quest-progress.js');
const pveIds = ['6aad73ddedf6e9696e0f60d4', '68341846186efa3c5b07f989'];

test('不同模式的任务与前置在主进程、地图和雷达保持一致', async () => {
  const { tasksForMode } = await filter;
  for (const mode of ['regular', 'pve', 'pvps']) {
    const tasks = catalog.forMode(mode);
    const relations = list => list.map(t => [t.id, t.requires]);
    assert.deepEqual(relations(tasks), relations(tasksForMode(dump.tasks, mode)));
    const ids = new Set(tasks.map(t => t.id));
    assert.equal(ids.size, tasks.length);
    for (const id of pveIds) assert.equal(ids.has(id), mode === 'pve');
  }
  for (const questId of pveIds) assert.equal(catalog.eventMode({ questId }), 'pve');
});

test('平衡之力在任意地图只显示一项总进度，保留原始地图索引', async () => {
  const { compactObjectiveModel, taskSummary } = await filter;
  const { questObjectiveModel } = await import('../renderer/common/phase6-map-ui.js');
  const task = catalog.find(pveIds[1]);
  const o = task.objectives[0];
  assert.equal(o.count, 5);
  assert.ok(o.maps.length > 1);
  const original = questObjectiveModel(task, o.maps[0]);
  const model = compactObjectiveModel(original, o.maps[0]);
  assert.equal(model.maps.length, 0);
  assert.equal(model.current.length, 1);
  assert.equal(model.current[0].shared, true);
  assert.match(taskSummary(task, o.maps[0]), /任意地图/);
  assert.ok(original.maps.length > 1);
});

test('部分数量、完成和取消共用进度，越界和保存失败不改档', async () => {
  const { objectiveCount, saveObjectiveCount, progressOf } = await progress;
  const p = progressOf({}, 'pve');
  const o = catalog.find(pveIds[1]).objectives[0];
  const save = value => saveObjectiveCount(p, o, value, async () => {});
  await save(2);
  await assert.rejects(saveObjectiveCount(p, o, true, async () => { throw Error('失败'); }), /失败/);
  for (const invalid of [-1, 2.3, NaN, 6, '2']) await assert.rejects(save(invalid), RangeError);
  assert.equal(objectiveCount(p, o), 2);
  await save(5);
  assert.ok(p.completedObjectives.has(o.id));
  assert.equal(p.objectiveSubmittedCounts.has(o.id), false);
  await save(3);
  assert.equal(p.completedObjectives.has(o.id), false);
  await save(false);
  assert.equal(objectiveCount(p, o), 0);
});

test('旧档保留不想做，失败单独保存，设置迁移保留其他字段', async () => {
  const { progressOf } = await progress;
  const p = progressOf({ byMode: { pve: { checked: ['a', 'b'], ignored: ['c'], failed: ['b', 'c'] } } }, 'pve');
  assert.deepEqual([...p.ignored], ['c']);
  assert.deepEqual([...p.failed], ['b']);
  assert.deepEqual([...p.checked], ['a']);
  const { stripRetiredSettings } = require('../src/settings-migration');
  const old = { autoShot: true, fitnessMacroEnabled: true, fitnessMacroDelays: [1], level: 12 };
  assert.deepEqual(stripRetiredSettings(old), { level: 12 });
  assert.equal(old.autoShot, true);
});

test('屏幕避让覆盖跨网格与旋转文字，高优先级图标仍为后续文字占位', async () => {
  const { LabelGrid, mapPriority } = await import('../renderer/common/label-grid.js');
  const grid = new LabelGrid();
  assert.ok(grid.rotated(47, 0, 120, 12, 90));
  assert.equal(grid.reserve(50, -54, 8, 8), false);
  assert.ok(grid.reserve(50, -54, 32, 32, true));
  assert.equal(grid.reserve(62, -67, 6, 6), false);
  assert.ok(grid.reserve(80, 0, 8, 8));
  assert.ok(mapPriority({ group: 'cultist' }) < mapPriority({ group: 'loose' }));
});

test('钥匙选项按物品聚合，多选取并集，任务点拒绝跨层与歧义匹配', async () => {
  const { keyChoices, keyMatches, nearestTaskGuide } = await import('../renderer/common/wiki-guides.js');
  const a = { id: 'A', name: 'A' }, b = { id: 'B', name: 'B' };
  const markers = [{ keyItems: [a, b] }, { keyItems: [a] }];
  assert.deepEqual(keyChoices(markers).map(o => o.count), [2, 1]);
  assert.deepEqual(markers.filter(m => keyMatches(m, new Set(['B']))), [markers[0]]);
  assert.ok(keyMatches(markers[1], new Set(['A','B'])));
  assert.ok(keyMatches(markers[1], new Set()));
  const point = { x: 0, y: 1, z: 0 };
  const guide = (x, y) => ({ kind: 'task', taskIds: ['T'], position: { x, y, z: 0 } });
  const target = guide(2, 1);
  assert.equal(nearestTaskGuide([target, guide(0, 5)], 'T', point), target);
  assert.equal(nearestTaskGuide([target, guide(2.4, 1)], 'T', point), null);
  assert.equal(nearestTaskGuide([target], 'other', point), null);
});

test('固定、自动和仅任务终点按选择工作，识别后排除不可用点', async () => {
  const { planRoute, extractForFaction } = await import('../renderer/common/route-planner.js');
  const exit = x => ({ x, z: 0, faction: 'pmc' });
  const near = exit(4), far = exit(21);
  const data = { start: {x:0,z:0}, tasks: [{x:3,z:0}], extracts: [near, far] };
  assert.equal(planRoute(data).end, near);
  assert.equal(planRoute({ ...data, end: far }).end, far);
  assert.equal(planRoute({ ...data, end: null }).end, null);
  assert.equal(extractForFaction(far, 'scav'), false);
  near.status = 'unavailable';
  assert.equal(planRoute(data).end, far);
});

test('仪式圈复制移除不可见字符和默认后缀，非原名子串的简称不参与替换', async () => {
  globalThis.AquaRitualPlan = require('../renderer/common/ritual-plan.js');
  const { fleaSearchTerm } = await import('../renderer/common/ritual-ui.js');
  assert.equal(fleaSearchTerm({ name: '  铜\u200b线  默认 ' }), '铜线');
  assert.equal(fleaSearchTerm({ name: 'Example item for testing Default', short: 'item' }), 'item');
  assert.equal(fleaSearchTerm({ name: 'Example item for testing', short: 'other' }), 'Example item for testing');
});

test('桌面、提示与托盘使用方形 PNG，尺寸与生成约定一致', () => {
  const read = file => fs.readFileSync(path.resolve(__dirname, '..', file));
  const tray = Buffer.from(require('../src/tray-icon').TRAY_ICON_PNG_B64, 'base64');
  const ui = read('renderer/map.html') + '\n' + read('renderer/map.css');
  const images = ['camera', 'gear', 'pack', 'room', 'story', 'success', 'tasks'].map(name => {
    const file = `guides/${name}.png`;
    assert.ok(ui.includes('./' + file), file);
    return [read('renderer/' + file), 256];
  });
  assert.equal(new Set(images.map(([png]) => png.toString('base64'))).size, images.length);
  for (const [png, size] of [[read('build/icon.png'), 512], [read('renderer/guide.png'), 160], [tray, 64], ...images]) {
    assert.equal(png[25], 6, '使用带透明通道的 RGBA 插图');
    assert.equal(png.toString('ascii',1,4), 'PNG');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size,size]);
  }
});
