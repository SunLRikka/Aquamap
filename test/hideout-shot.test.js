'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parseHideoutCard, parseHideoutRegion, mergeHideoutCards } = require('../src/hideout-shot');
const { createHideoutLevelStore } = require('../src/hideout-level-store');
const { filterHideoutNeeds } = require('../src/ocr-needs');

test('底栏 OCR 映射建设状态、锁定分组和独立角标，拒绝水印数字', () => {
  const parse = (text, box = {}) => parseHideoutCard(text, box);
  assert.equal(parse('图书馆\n建造中(17:04:21)').level, 1);
  assert.equal(parse('靶场\n升级中(23:55:51)\n01').level, 2);
  assert.equal(parse('仪式圈').level, 1);
  assert.equal(parse('健身区').level, 1);
  assert.equal(parse('仓库\n02').level, 2);
  assert.equal(parse('装备架\nDJL4101\nPVE', { leftmost: true }).level, null);
  assert.deepEqual(parseHideoutRegion('Scav宝箱\n太阳能\n空气过滤单元\n酿酒处\n锁定中\n锁定中\n锁定中\n锁定中', {}).map(x => x.level), [0, 0, 0, 0]);
  assert.deepEqual(parseHideoutRegion('Scav宝箱\n太阳能\n锁定中', {}), []);
  assert.equal(mergeHideoutCards([parse('装备架\n02', { leftmost: true }), parse('装备架\n01')])[0].level, 1);
  assert.equal(mergeHideoutCards([parse('装备架\n01'), parse('装备架\n02')])[0].level, null);
});

test('独立等级存储备份原配置，三模式隔离，显式零和撤销可持久化，并联动需求', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hideout-levels-'));
  try {
    const settings = path.join(dir, 'settings.json');
    const legacy = { regular: { library: 1 }, pve: { workbench: 1 }, pvps: { gym: 1 } };
    fs.writeFileSync(settings, JSON.stringify({ hideoutLevelsByMode: legacy, quests: { byMode: {} } }));
    const original = fs.readFileSync(settings);
    let store = createHideoutLevelStore(dir);
    assert.deepEqual(store.read(legacy).byMode, legacy);
    assert.equal(fs.existsSync(path.join(dir, 'hideout-levels.json')), false);
    store.update('pve', { workbench: 2, gym: 1, library: 0 }, legacy);
    assert.deepEqual(fs.readFileSync(settings), original);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'hideout-levels-pre-migration.settings.json')), original);
    store = createHideoutLevelStore(dir);
    const saved = store.read(legacy).byMode;
    assert.deepEqual(saved.regular, legacy.regular);
    assert.deepEqual(saved.pvps, legacy.pvps);
    assert.equal(saved.pve.library, 0);
    const needs = [1, 2, 3].map(level => ({ module: 'workbench', level, count: 1 }));
    assert.deepEqual(filterHideoutNeeds(needs, saved.pve).map(x => x.level), [3]);
    assert.equal(filterHideoutNeeds(needs, saved.pvps).length, 3);
    store.update('pve', { workbench: 1, gym: null, library: null }, legacy);
    assert.deepEqual(store.read(legacy).byMode.pve, legacy.pve);
    assert.throws(() => store.update('pve', { gym: 2 }, legacy));
    assert.throws(() => store.update('other', { gym: 1 }, legacy));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// An isolated badge must not turn the watermark or an out-of-range OCR number
// into a saved level, even when the name itself was recognized correctly.
test('等级角标独立补识别、超范围拒绝及低清锁定分组', () => {
  assert.equal(parseHideoutCard('卫生间\n48902\nPVE', { leftmost: true }).level, null);
  assert.equal(parseHideoutCard('卫生间\n48902\nPVE', { leftmost: true, badge: 2 }).level, 2);
  assert.equal(parseHideoutCard('照明\n07').level, null);
  assert.equal(parseHideoutCard('靶场\n升级中(21:14:44)\n03').level, null);
  assert.equal(parseHideoutCard('仓库\n04').level, 4);
  const names = '太阳能\n空气过滤单元\n酿酒处';
  assert.equal(parseHideoutRegion(`${names}\n锁定中\n筑定中\n铁定中`, {}).length, 3);
  assert.deepEqual(parseHideoutRegion(`${names}\n筑定中\n铁定中\n筑定中`, {}), []);
  assert.deepEqual(parseHideoutRegion(`${names}\n锁定中\n锁定中`, {}), []);
});

test('底栏角标裁剪保持截图尺度，且空白或暗水印无法匹配数字', () => {
  const { badgeBox, readBadge } = require('../src/hideout-ocr-preprocess');
  assert.deepEqual(badgeBox(2560, 1440, 111), { x: 119, y: 1357, w: 48, h: 23 });
  assert.deepEqual(badgeBox(1024, 576, 80), { x: 83, y: 543, w: 19, h: 9 });
  const bitmap = Buffer.alloc(2560 * 1440 * 4, 100);
  assert.equal(readBadge(2560, 1440, bitmap, 111), null);
  assert.equal(readBadge(1024, 576, Buffer.alloc(1024 * 576 * 4), 80), null);
});
