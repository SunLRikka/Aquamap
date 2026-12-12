'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validPoint } = require('../src/wiki-guide-schema');
const { imagesOf, makeItemResolver, exportMap } = require('../tools/export-wiki-guides');
const { floorMappings } = require('../tools/fetch-wiki-markers');
const snapshot = require('../data/wiki-guides.json');
const details = require('../data/maps-dump.json').maps.map(m => m.detail);
const all = Object.values(snapshot.maps).flat();
const center = details.find(d => d.key === 'ground-zero');
const idPattern = /^[a-f0-9]{24}$/;

test('全图 Wiki 快照仅含已校准地图、有效楼层、安全图片和可链接的物品与任务', () => {
  assert.deepEqual(Object.keys(snapshot), ['maps']);
  assert.deepEqual(Object.keys(snapshot.maps).sort(), Object.keys(floorMappings).sort());
  assert.equal(new Set(all.map(g => g.id)).size, all.length);
  const kinds = Object.groupBy(all, g => g.kind);
  assert.deepEqual(Object.keys(kinds).sort(), ['cultist', 'doll', 'extract', 'key', 'other', 'sniperScav', 'task']);
  for (const [key, min] of Object.entries({ sniperScav: 15, cultist: 7, extract: 151, key: 116, doll: 348, task: 695 })) {
    assert.ok(kinds[key].length >= min, key);
  }
  for (const [id, rows] of Object.entries(snapshot.maps)) {
    const detail = details.find(d => d.id === id);
    const layers = new Set(['__base__', detail.svgLayer, ...(detail.layers || []).map(l => l.svgLayer || l.name)]);
    assert.ok(rows.length, id);
    for (const guide of rows) {
      assert.ok(validPoint(guide), guide.id);
      assert.match(guide.id, idPattern);
      assert.ok(guide.wikiFloorLayer && layers.has(guide.wikiFloorLayer));
      assert.ok(Math.abs(guide.position.y) < 100, '楼层判定边界值不能当作海拔');
      if (guide.images) {
        assert.equal(guide.images.length, new Set(guide.images).size);
        for (const url of guide.images) assert.match(url, /^https:\/\/www\.eftarkov\.com\/uploads\/infoImg\/[\w-]+\.(?:webp|jpe?g|png)$/i);
      }
      if (['key', 'doll'].includes(guide.kind)) assert.ok(guide.items?.length);
      for (const item of guide.items || []) {
        assert.deepEqual(Object.keys(item).sort(), ['id', 'name']);
        assert.match(item.id, idPattern);
        assert.ok(item.name.trim());
      }
      if (guide.kind === 'task') assert.ok(guide.taskIds?.length);
      for (const taskId of guide.taskIds || []) assert.match(taskId, idPattern);
    }
  }
});

test('中心区 Tartowers 同址撤离合并，保留两张不同截图、撤离条件、纸条和现有触发区坐标', () => {
  const name = 'Tartowers销售办公室';
  const guides = snapshot.maps[center.id].filter(g => g.kind === 'extract' && g.name === name);
  assert.equal(guides.length, 1);
  const [office] = guides;
  assert.equal(new Set(office.images).size, 2);
  assert.match(office.description, /撤离纸条/);
  const note = require('../data/economy-dump.json').items.find(i => i.name.includes('Adaptation') && i.name.includes('纸条'));
  assert.deepEqual(office.items, [{ id: note.id, name: note.name }]);
  assert.deepEqual(office.position, center.extracts.find(e => e.name === name).position);
});

test('旧 Wiki 图钉复算平面坐标不变，任务截图沿用对应地图、任务和标记的世界坐标', () => {
  for (const [id, map] of Object.entries(require('../data/custom_markers.json').maps)) {
    const current = new Map(snapshot.maps[id].map(g => ['wiki:' + g.id, g]));
    for (const marker of map.lootLoose) {
      const guide = current.get(marker.id);
      assert.ok(guide, marker.id);
      assert.equal(guide.position.x, marker.position.x);
      assert.equal(guide.position.z, marker.position.z);
      assert.equal(guide.wikiFloorLayer, marker.wikiFloorLayer);
    }
  }
  for (const [key, shot] of Object.entries(require('../data/task-spawn-images.json').points)) {
    const [id, taskId, , x, y, z] = JSON.parse(key);
    const guide = snapshot.maps[id].find(g => g.id === shot.markerId);
    assert.ok(guide?.taskIds.includes(taskId));
    assert.deepEqual(guide.position, { x, y, z });
    assert.ok(shot.images.some(file => guide.images.some(url => url.endsWith('/' + file))));
  }
});

test('仅接受本站截图路径，保留多图原序，去重后补单图字段', () => {
  const site = 'https://www.eftarkov.com', first = '/uploads/infoImg/123.webp', second = '/uploads/infoImg/456.jpg';
  const invalid = ['javascript:alert(1)', '//example.org' + first, 'http://www.eftarkov.com' + first,
    site + '.example.org' + first, site + '@example.org' + first, 'https://user@www.eftarkov.com' + first,
    first + '?url=evil', first + '#x', '/uploads/infoImg/../a.png', '/uploads/infoImg/a.svg', null, {}];
  assert.deepEqual(imagesOf({ image_urls: [first, site + first, ...invalid], image_url: second }), [site + first, site + second]);
  assert.deepEqual(imagesOf({ image_urls: invalid }), []);
});

test('物品绑定按上游 ID 合并多物品和钥匙，仅对唯一的缺失名称回填', () => {
  const [a, b] = ['a', 'b'].map(c => c.repeat(24));
  const itemsOf = makeItemResolver([{ id: a, name: '甲' }, { id: b, name: '乙' }]);
  const category_path = '钥匙刷新点 - 甲';
  assert.deepEqual(itemsOf({ category_path, item_ids_json: JSON.stringify([a, a]), item_id: a, key_item_id: b }),
    [{ id: a, name: '甲' }, { id: b, name: '乙' }]);
  assert.deepEqual(itemsOf({ category_path }), [{ id: a, name: '甲' }]);
  assert.throws(() => itemsOf({ category_path, key_item_id: '../x' }), /Unresolved/);
});

// Synthetic anchors exercise the offline pipeline independently of network/cache.
function fixture() {
  const locks = center.locks.filter(l => center.locks.filter(o => o.key.id === l.key.id).length === 1);
  const markers = locks.map(({ key, position }) => ({ id: key.id, map_id: center.id, title: key.name,
    floor_key: '1', marker_type: 'point', category_path: '可互动 - 钥匙', key_item_id: key.id,
    x: 500 - position.x, y: 500 + position.z }));
  const config = { mapId: center.id, floors: [{ key: '1', width: 800, height: 1100 }], markers };
  const indexes = { tasks: new Map(), shots: new Map(), itemsOf: () => [] };
  const sample = { id: 'a'.repeat(24), map_id: center.id, floor_key: '1', marker_type: 'area', title: '邪教徒',
    category_path: '出生点 - 邪教徒', x: 400, y: 550 };
  return { config, indexes, sample };
}

test('无可靠配准时拒绝导出，未知楼层、空坐标和越界点不回退到默认位置', () => {
  const { config, indexes, sample } = fixture();
  const run = patch => exportMap(center, { ...config, ...patch }, indexes);
  assert.throws(() => run({ mapId: 'unknown' }), /Unregistered/);
  assert.throws(() => run({ markers: [sample] }), /Insufficient/);
  assert.throws(() => run({ floors: [{ key: '1', width: 900, height: 1100 }] }), /calibration changed/);
  for (const patch of [{ floor_key: '99' }, { x: null }, { y: ' ' }, { x: 1 }, { y: 5000 }]) {
    const result = run({ markers: [...config.markers, { ...sample, ...patch }] });
    assert.equal(result.stats.skipped.length, 1);
    assert.ok(!result.guides.some(g => g.id === sample.id));
  }
  const { guides } = run({ markers: [...config.markers, sample] });
  const area = guides.find(g => g.id === sample.id);
  assert.equal(area.kind, 'cultist');
  assert.match(area.description, /区域/);
  assert.deepEqual(area.position, { x: 100, y: 24.5, z: 50 });
});

test('旧截图配对在图片变更、任务变更或点位偏移后失效', () => {
  const { config, indexes, sample } = fixture();
  const taskId = 'b'.repeat(24);
  config.markers.push({ ...sample, marker_type: 'point', task_id: taskId, category_path: '任务相关 - 任务地点', image_url: '/uploads/infoImg/123.webp' });
  const run = patch => {
    indexes.shots.set(`${center.id}:${sample.id}`, { x: 101, y: 24, z: 50, taskId, images: ['123.webp'], ...patch });
    return exportMap(center, config, indexes).guides.find(g => g.id === sample.id).position.x;
  };
  assert.equal(run({}), 101);
  for (const patch of [{ taskId: 'c'.repeat(24) }, { images: ['other.webp'] }, { x: 104 }]) assert.equal(run(patch), 100);
});
