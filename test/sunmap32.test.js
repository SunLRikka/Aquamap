'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { questInventoryFor } = require('../src/quest-inventory');
const { emptyQuestInventory } = require('../src/quest-inventory-contract');
const read = file => fs.readFileSync(path.resolve(__dirname, '..', file));

test('图钉强显不占位，优先模式覆盖缩放常显，取消后恢复避让', async () => {
  const { LabelGrid, markerPin, mapPriority } = await import('../renderer/common/label-grid.js');
  const grid = new LabelGrid();
  const pins = { lock: 1, wikiDoll: 2 };
  assert.equal(grid.reserve(48, 48, 28, 20, false, markerPin(pins, 'lock')), true);
  assert.equal(grid.reserve(48, 48, 18, 20), true);
  assert.equal(grid.reserve(48, 48, 12, 12), false);
  assert.equal(grid.reserve(48, 48, 12, 12, true), true);
  assert.equal(grid.rotated(48, 48, 80, 12, 90, 2), true);
  assert.equal(grid.reserve(48, 79, 10, 10, true), false);
  assert.equal(grid.reserve(48, 79, 10, 10, true, 1), true);
  assert.equal(grid.reserve(79, 48, 10, 10, true), true);
  assert.equal(markerPin({}, 'wikiDoll'), 0);
  assert.equal(markerPin({ lock: '2' }, 'lock'), 0);
  assert.ok(mapPriority({ group: 'wikiDoll' }, pins) < mapPriority({ group: 'transit' }, pins));
});

test('任务方框、刷新点和名称也参与优先避让，普通任务能标注自己的名称', async () => {
  const { LabelGrid } = await import('../renderer/common/label-grid.js');
  const grid = new LabelGrid();
  assert.ok(grid.quest(8, 8, 16, 0));
  assert.ok(grid.reserve(8, 20, 68, 18));
  assert.ok(grid.quest(8, 10, 24, 2));
  assert.ok(!grid.quest(10, 10, 13, 0));
  assert.ok(grid.quest(10, 10, 13, 1));
  assert.ok(!grid.reserve(10, 10, 13, 13, true));
});

test('街区地标、店名及自定义报点优先于中英文道路名称', async () => {
  const { mapPriority } = await import('../renderer/common/label-grid.js');
  const rank = label => mapPriority({ group: 'label', label });
  for (const road of ['Klimov 街', 'Primorsky 大道', 'NikitSkaya 街道', 'Klimov Street', 'Main Road']) {
    for (const landmark of ['红浪漫', '街角商店', '电影院']) assert.ok(rank(landmark) < rank(road));
    assert.ok(mapPriority({ group: 'callout', callout: {} }) < rank(road));
  }
});

test('新起点四个阶段按指定、勾选、未完成排序，定位与绘图共用多选条件', async () => {
  const { dollTask, dollMatches, missingDolls, dollCategoryForObjective } = await import('../renderer/common/doll-categories.js');
  const tasks = require('../data/quests-dump.json').tasks.filter(t => t.name === '新起点');
  assert.equal(tasks.length, 4);
  const done = new Set([tasks[0].id]), checked = new Set([tasks[2].id]);
  assert.equal(dollTask(tasks, null, checked, done), tasks[2]);
  assert.equal(dollTask(tasks, tasks[3].id, checked, done), tasks[3]);
  assert.equal(dollTask(tasks, null, null, done), tasks[1]);
  assert.equal(missingDolls(tasks[0], [], null, done).size, 0);
  const categories = tasks[0].objectives.map(dollCategoryForObjective).filter(Boolean);
  const selection = new Set(categories.slice(0, 2));
  const marker = { dollCategories: categories.slice(1, 3) };
  assert.ok(dollMatches(marker, selection));
  assert.ok(!dollMatches(marker, new Set([categories[0]])));
  assert.ok(!dollMatches(marker, new Set()));
  assert.ok(dollMatches(marker, null));
});

test('真实新起点任务库存按模式、替代品、已交数与战局内获得限制过滤', async () => {
  const { missingDolls, dollCategoryForObjective } = await import('../renderer/common/doll-categories.js');
  const tasks = require('../data/quests-dump.json').tasks;
  const dump = require('../data/requirements-dump.json');
  for (const task of tasks.filter(t => t.name === '新起点')) {
    const inventory = emptyQuestInventory(), submittedCounts = {};
    const rows = mode => questInventoryFor({ dump, tasks, mode, questId: task.id, inventory, submittedCounts }).items;
    const needed = (mode = 'regular') => missingDolls(task, rows(mode));
    assert.equal(needed().size, 4);
    const row = rows('regular')[0];
    const obj = task.objectives.find(o => o.id === row.objectiveId);
    const category = dollCategoryForObjective(obj);
    submittedCounts[obj.id] = row.questCount - 1;
    const other = obj.itemIds.find(id => id !== row.itemId);
    assert.ok(other);
    inventory.byMode.regular[other] = { total: 1, fir: 0 };
    assert.equal(needed().has(category), row.firOnly);
    inventory.byMode.regular[other].fir = 1;
    assert.equal(needed().size, 3);
    assert.equal(needed('pve').size, 4);
    assert.equal(missingDolls(task, [], new Set([obj.id])).size, 3);
    assert.equal(missingDolls(task, [{ ...row, submitted: true }]).size, 3);
  }
});

test('钥匙图例初次开启时全勾，取消最后一项可关组，显示全部恢复勾选', async t => {
  const { buildKeyMenu } = await import('../renderer/common/wiki-guides.js');
  const saved = globalThis.document;
  t.after(() => { if (saved) globalThis.document = saved; else delete globalThis.document; });
  globalThis.document = { createElement: () => ({
    value: '', textContent: '', children: [], setAttribute() {},
    append(...args) { this.children.push(...args); this.firstChild = this.children[0]; this.textContent = this.children.filter(v => typeof v === 'string').join(''); },
    addEventListener(type, handler) { this[type] = handler; },
  }) };
  const markers = ['A', 'B'].map(id => ({ keyItems: [{ id, name: id }] }));
  let result;
  const menu = buildKeyMenu(markers, null, ids => { result = ids; });
  const [title, search, all, list] = menu.children;
  const boxes = list.children.map(row => row.firstChild);
  assert.ok(boxes.every(box => box.checked));
  assert.equal(title.textContent, '全部 2 种钥匙');
  boxes[0].checked = false; boxes[0].change();
  assert.deepEqual(result, new Set(['B']));
  boxes[1].checked = false; boxes[1].change();
  assert.deepEqual(result, new Set());
  search.value = 'A'; search.input(); all.click();
  assert.equal(result, null);
  assert.ok(boxes.every(box => box.checked));
  assert.ok(list.children.every(row => !row.hidden));
  assert.ok(buildKeyMenu(markers, new Set(), () => {}).children[3].children.every(row => !row.firstChild.checked));
});

test('Boss 资料库和地图覆盖全部造型，特殊任务点不会误用其他 Boss', async () => {
  const { bossCostume } = await import('../renderer/common/boss-costume.js');
  const names = new Set(Object.values(require('../data/bosses-dump.json').modes).flat().map(b => b.normalizedName));
  for (const map of require('../data/maps-dump.json').maps) for (const b of map.detail.bosses || []) names.add(b.boss.normalizedName);
  const hashes = new Set();
  for (const name of names) {
    const filename = bossCostume(name);
    assert.equal(filename, `cos_${name}.png`);
    const png = read('data/icons/' + filename);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [160, 160, 6]);
    hashes.add(createHash('sha256').update(png).digest('hex'));
  }
  assert.equal(hashes.size, names.size);
  for (const { points } of Object.values(require('../data/boss-points.json').maps)) for (const p of points) {
    const art = bossCostume(p.name);
    assert.equal(art === 'cos_task.png', /猎人之路|挑衅/.test(p.name), p.name);
    assert.ok(read('data/icons/' + art).length > 500);
  }
});

test('桌面资源覆盖常用 Windows 缩放，标题栏与托盘使用内嵌头像', () => {
  const file = require('../package.json').build.win.icon;
  const ico = read(file);
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + i * 16, width = ico[entry] || 256, offset = ico.readUInt32LE(entry + 12);
    const bytes = ico.readUInt32LE(entry + 8);
    assert.ok(bytes > 0 && bytes <= 0xffff && offset + bytes <= ico.length, `${width}px 图标长度应能完整写入 Windows 图标组`);
    assert.deepEqual([ico.readUInt32BE(offset + 16), ico.readUInt32BE(offset + 20)], [width, width]);
    return width;
  });
  assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
  assert.match(read('main.js').toString(), /TRAY_ICON_PNG_B64\);[\s\S]{0,180}win\.setIcon\(windowIcon\)/);
});
