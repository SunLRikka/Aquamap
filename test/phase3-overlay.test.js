'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCustomQuestProgressStore } = require('../src/custom-quest-progress');
const { applyQuestsOverlay } = require('../src/quests-data');
const { applyOverlay } = require('../src/maps-data');
const { MODES, QUEST_LIST_KEYS } = require('../src/game-mode');
const root = path.join(__dirname, '..');
const data = path.join(root, 'data');
const base = require('../data/quests-dump.json');
const overlay = require('../data/quests-overlay.json');
const markers = require('../data/custom_markers.json');
const normal = '6761f28a022f60bb320f3e95';
const custom = '68d3eabc22a258476b064851';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-phase3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingsFile = path.join(dir, 'settings.json');
  const byMode = Object.fromEntries(MODES.map(mode => [mode, Object.fromEntries(QUEST_LIST_KEYS.map(key => [key, []]))]));
  byMode.regular.checked = [normal, custom];
  byMode.regular.done = [custom];
  byMode.pve.doneSkip = [custom];
  byMode.pvps.ignored = [custom];
  const settings = { quests: { byMode }, other: { keep: true } };
  const original = JSON.stringify(settings);
  fs.writeFileSync(settingsFile, original);
  return { dir, settingsFile, settings, original };
}

test('转生任务按 ID 合并，六个阶段都可主动搜索，保留一转原有目标', async () => {
  const dump = structuredClone(base);
  applyQuestsOverlay(dump, data);
  const prestige = dump.tasks.filter(t => t.name === '新起点');
  assert.equal(prestige.length, 6);
  assert.equal(new Set(prestige.map(t => t.id)).size, 6);
  const { filterTasks } = await import('../renderer/common/quest-filter.js');
  const opts = { query: '一转新起点', mapId: 'unrelated', mapOnly: true, locationOnly: true };
  assert.deepEqual(filterTasks(prestige, new Map(), opts).map(t => t.id), [normal]);
  assert.deepEqual(filterTasks(prestige, new Map(), { ...opts, query: '六转' }).map(t => t.prestigeStage), [6]);
  assert.equal(filterTasks(prestige, new Map(), { ...opts, doneIds: new Set([normal]) }).length, 0);
  assert.equal(prestige.find(t => t.id === normal).objectives.length, 6);
  assert.equal(applyQuestsOverlay(dump, data).applied, 0);
  for (const stage of [5, 6]) {
    const task = prestige.find(t => t.prestigeStage === stage);
    assert.equal(task.objectives.filter(o => o.type === 'giveItem' && o.itemIds.length === 1).length, 10);
  }
  const maze = dump.tasks.find(t => t.id === '67a0975992ad467b1906d468');
  assert.equal(maze.objectives[0].type, 'shoot');
  assert.equal(maze.objectives[0].count, 24);
  assert.deepEqual(maze.requires, ['67a0970744893b9f3f0d9b68']);
});

test('地图补录按稳定 ID 判重，同名的密集刷点保留，坐标与楼层校验通过', () => {
  const maps = structuredClone(require('../data/maps-dump.json').maps);
  const first = applyOverlay(maps, data, 'custom_markers.json');
  const all = Object.values(markers.maps).flatMap(m => m.lootLoose);
  assert.equal(first.applied, all.length);
  assert.equal(applyOverlay(maps, data, 'custom_markers.json').applied, 0);
  assert.equal(new Set(all.map(m => m.id)).size, all.length);
  for (const [id, entry] of Object.entries(markers.maps)) {
    const detail = maps.find(m => m.detail.id === id).detail;
    assert.ok(entry._calibration.validation.length >= 3);
    assert.ok(entry._calibration.validation.every(a => a.error <= 3));
    for (const m of entry.lootLoose) {
      const [[ax, az], [bx, bz]] = detail.bounds;
      assert.ok(m.position.x >= Math.min(ax, bx) && m.position.x <= Math.max(ax, bx));
      assert.ok(m.position.z >= Math.min(az, bz) && m.position.z <= Math.max(az, bz));
      assert.ok(['__base__', detail.svgLayer, ...(detail.layers || []).map(l => l.svgLayer || l.name)].includes(m.wikiFloorLayer));
    }
  }
  const gz = maps.find(m => m.detail.id === '653e6760052c01c1c805532f').detail;
  assert.equal(gz.lootLoose.filter(p => p.name === '玩偶刷新点').length, 34);
});

test('任务进度迁移先备份，三模式与四类状态分别保存，房间仅发送原版 ID', t => {
  const { dir, settingsFile, settings, original } = fixture(t);
  let store = createCustomQuestProgressStore(settingsFile, data);
  store.initialize(settings);
  assert.deepEqual(store.sharedChecked([normal, custom, 'unknown']), [normal]);
  const persisted = store.forDisk(settings);
  assert.equal(fs.readFileSync(path.join(dir, 'custom-quest-progress-pre-migration.settings.json'), 'utf8'), original);
  assert.deepEqual(persisted.quests.byMode.regular.checked, [normal]);
  assert.equal(persisted.quests.byMode.regular.done.length, 0);
  assert.deepEqual(persisted.other, settings.other);
  const local = JSON.parse(fs.readFileSync(path.join(dir, 'custom-quest-progress.json'), 'utf8'));
  assert.deepEqual(local.byMode.regular.checked, [custom]);
  assert.deepEqual(local.byMode.regular.done, [custom]);
  assert.deepEqual(local.byMode.pve.doneSkip, [custom]);
  assert.deepEqual(local.byMode.pvps.ignored, [custom]);
  const reloaded = structuredClone(persisted);
  store = createCustomQuestProgressStore(settingsFile, data);
  store.initialize(reloaded);
  assert.deepEqual(reloaded, settings);
  reloaded.quests.byMode.regular.checked = [normal];
  store.forDisk(reloaded);
  // Even if the previous settings.json write was interrupted, migrated entries cannot resurrect.
  const stale = JSON.parse(original);
  store = createCustomQuestProgressStore(settingsFile, data);
  store.initialize(stale);
  assert.deepEqual(stale.quests.byMode.regular.checked, [normal]);
  assert.deepEqual(stale.quests.byMode.pve.doneSkip, [custom]);
});

test('损坏独立进度文件时保留原文件并阻止未经验证的广播', t => {
  const { dir, settingsFile, settings, original } = fixture(t);
  const local = path.join(dir, 'custom-quest-progress.json');
  fs.writeFileSync(local, '{broken');
  const store = createCustomQuestProgressStore(settingsFile, data);
  assert.throws(() => store.initialize(settings));
  assert.throws(() => store.forDisk(settings));
  assert.deepEqual(store.sharedChecked([normal, custom]), []);
  assert.equal(fs.readFileSync(local, 'utf8'), '{broken');
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), original);
});


test('中心区坐标换算复现三处锁点留一校验，坐标异常时拒绝写入', () => {
  const { calibrate, convert } = require('../tools/fetch-wiki-markers');
  const detail = require('../data/maps-dump.json').maps.find(m => m.detail.id === '653e6760052c01c1c805532f').detail;
  const anchor = (key_item_id, x, y) => ({ key_item_id, x, y, category_path: '可互动 - 钥匙' });
  const config = {
    mapId: detail.id, floors: [{ key: '1', width: 800, height: 1100 }],
    markers: [
      anchor('658199aa38c79576a2569e13', 641.968, 416.112),
      anchor('6581998038c79576a2569e11', 484.656, 641.267),
      anchor('658199972dc4e60f6d556a2f', 384.322, 400.080),
      { id: '6b1658233240077704e4eb01', category_path: '物品刷新点 - 塔科夫玩偶', title: '玩偶刷新点', marker_type: 'point', floor_key: '1', x: 391.556, y: 395.813, item_id: '655c673673a43e23e857aebd' },
    ],
  };
  const result = convert(detail, config);
  assert.equal(result.lootLoose.length, 1);
  assert.ok(result.validation.every(a => a.error <= 3));
  assert.ok(result.validation.some(a => a.error > 2.7));
  // A newly discovered source marker inside the showroom uses the region by
  // geometry, irrespective of its ID. Changing floors restores the lock fit.
  const newConfig = structuredClone(config);
  const newMarker = { ...config.markers[3], id: 'new-source-marker', x: 412, y: 745 };
  newConfig.markers.push(newMarker);
  const newPoint = convert(detail, newConfig).lootLoose.find(p => p.id === 'wiki:new-source-marker');
  const { projectWikiPoint } = require('../tools/calibrate-wiki-markers');
  const predicted = projectWikiPoint(detail, calibrate(detail, config).transform, '1', newMarker.x, newMarker.y);
  assert.equal(newPoint.wikiCalibrationRegion, 'car-showroom');
  assert.equal(newPoint.position.x, +predicted.x.toFixed(3));
  assert.equal(newPoint.position.z, +predicted.z.toFixed(3));
  newMarker.floor_key = '2';
  assert.equal(convert(detail, newConfig).lootLoose.find(p => p.id === 'wiki:new-source-marker').wikiCalibrationRegion, undefined);
  newConfig.floors[0].width++;
  assert.throws(() => convert(detail, newConfig), /source dimensions changed/);
  const broken = structuredClone(config);
  broken.markers[1].x += 100;
  assert.throws(() => calibrate(detail, broken), /Calibration rejected/);
});


test('七张新增地图完整覆盖来源刷点，按来源像素复算坐标及留一误差', () => {
  const { mapAxisFit, floorMappings } = require('../tools/fetch-wiki-markers');
  const maps = require('../data/maps-dump.json').maps;
  const expected = {
    factory: [30, 0, {'-1': 2, '1': 15, '2': 7, '3': 6}],
    woods: [60, 0, {'-1': 4, '1': 56}],
    lighthouse: [49, 5, {'-1': 3, '1': 39, '2': 11, '3': 1}],
    shoreline: [17, 9, {'1': 21, '2': 4, '3': 1}],
    terminal: [0, 10, {'1': 10}],
    'the-labyrinth': [15, 32, {'1': 47}],
    icebreaker: [0, 15, {'1': 2, '3': 8, '4': 2, '9': 3}],
  };
  for (const [key, [dolls, keys, floors]] of Object.entries(expected)) {
    const detail = maps.find(m => m.detail.key === key && !m.detail.id.startsWith('halloween')).detail;
    const entry = markers.maps[detail.id];
    const { validation, candidateCount, rejected } = entry._calibration;
    assert.equal(validation.length + rejected.length, candidateCount, key);
    assert.equal(new Set(validation.map(p => p.id)).size, validation.length);
    for (const [index, anchor] of validation.entries()) {
      const position = mapAxisFit(validation.filter((_, i) => i !== index), detail.id)(anchor.px, anchor.py);
      const error = Math.hypot(position.x - anchor.x, position.z - anchor.z);
      assert.ok(Math.abs(error - anchor.error) < 1e-8 && error <= 3, key);
    }
    const transform = mapAxisFit(validation, detail.id);
    const actualFloors = {};
    let dollCount = 0;
    let keyCount = 0;
    for (const marker of entry.lootLoose) {
      const { wikiSourcePosition: p, wikiSourceFloor: floor, wikiSourceCategory: category } = marker;
      const predicted = transform(p.x, p.y);
      assert.ok(Math.abs(predicted.x - marker.position.x) <= 0.00051, marker.id);
      assert.ok(Math.abs(predicted.z - marker.position.z) <= 0.00051, marker.id);
      assert.equal(marker.wikiFloorLayer, floorMappings[detail.id][floor].layer, marker.id);
      assert.ok(Number.isFinite(marker.position.y), marker.id);
      assert.ok(marker.items.length > 0, marker.id);
      actualFloors[floor] = (actualFloors[floor] || 0) + 1;
      if (category.includes('塔科夫玩偶') || category.startsWith('限定玩偶刷点')) dollCount++;
      else if (category.startsWith('钥匙刷新点') || category.endsWith('钥匙刷点')) keyCount++;
    }
    assert.equal(dollCount, dolls, key);
    assert.equal(keyCount, keys, key);
    assert.equal(entry.lootLoose.length, dolls + keys, key);
    assert.deepEqual(actualFloors, floors, key);
  }
});


test('独立自定义任务进度 v1 仍仅分区任务级字段，目标 ID 不参与分区', t => {
  const {dir, settingsFile, settings} = fixture(t);
  settings.quests.byMode.regular.completedObjectives = ['submit-id'];
  settings.quests.byMode.regular.hiddenObjectives = ['hide-id'];
  const store = createCustomQuestProgressStore(settingsFile, data);
  store.initialize(settings);
  const persisted = store.forDisk(settings);
  const local = JSON.parse(fs.readFileSync(path.join(dir, 'custom-quest-progress.json'),'utf8'));
  assert.deepEqual(Object.keys(local.byMode.regular).sort(), [...QUEST_LIST_KEYS].sort());
  assert.deepEqual(persisted.quests.byMode.regular.completedObjectives, ['submit-id']);
  assert.deepEqual(persisted.quests.byMode.regular.hiddenObjectives, ['hide-id']);
  const reloaded = structuredClone(persisted);
  createCustomQuestProgressStore(settingsFile, data).initialize(reloaded);
  assert.deepEqual(reloaded, settings);
});
