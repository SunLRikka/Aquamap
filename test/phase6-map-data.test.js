'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mapsData = require('../src/maps-data');
const { wikiDetails, extentHeight } = require('../tools/fetch-wiki-markers');
const overlay = require('../data/custom_markers.json');
const dump = require('../data/maps-dump.json');
const data = path.join(__dirname, '../data');

const mapByKey = key => dump.maps.find(m => m.detail.key === key && !m.detail.id.startsWith('halloween')).detail;
const all = Object.values(overlay.maps).flatMap(m => m.lootLoose);

function roomsFor(key) {
  const detail = mapByKey(key);
  return overlay.maps[detail.id].roomLabels;
}

test('13 张地图的 Wiki 刷点有实际来源详情，链接仅使用 HTTPS', () => {
  assert.equal(Object.keys(overlay.maps).length, 13);
  assert.equal(all.length, 505);
  assert.equal(new Set(all.map(p => p.id)).size, 505);
  assert.equal(all.filter(p => p.wikiDetails.description).length, 485);
  assert.equal(all.filter(p => p.wikiDetails.imageUrl).length, 502);
  assert.equal(all.filter(p => p.wikiDetails.wikiZh).length, 505);
  assert.equal(all.filter(p => p.wikiDetails.wikiEn).length, 130);
  for (const marker of all) {
    assert.ok(marker.wikiSourceFloor && Number.isFinite(marker.wikiSourcePosition.x));
    for (const key of ['imageUrl', 'wikiZh', 'wikiEn']) {
      if (!marker.wikiDetails[key]) continue;
      assert.equal(new URL(marker.wikiDetails[key]).protocol, 'https:');
    }
    if (marker.items.length > 1) {
      assert.match(marker.wikiDetails.wikiZh, /^https:\/\/www\.eftarkov\.com\/map\//);
      assert.equal(marker.wikiDetails.wikiEn, undefined);
    }
  }
  assert.deepEqual(wikiDetails({ map_id: 'test', description: '  ', image_url: 'javascript:alert(1)' }, []), {
    wikiZh: 'https://www.eftarkov.com/map/test',
  });
  assert.equal(wikiDetails({ image_url: '/uploads/infoImg/example.webp' }, []).imageUrl, 'https://www.eftarkov.com/uploads/infoImg/example.webp');
});

test('区域仿射从墙体控制点复算原有刷点，房号使用独立登记', () => {
  const crypto = require('node:crypto');
  const { regions, roomRegions, roomRegionFor, regionFor, calibrateRegion, projectWikiPoint, projectRoomPoint, updateSnapshot } = require('../tools/calibrate-wiki-markers');
  const expected = { 'car-showroom': [4, 1], 'old-interior': [11, 5], 'insight-capital': [16, 5], 'customs-dorms': [10, 3] };
  assert.equal(all.filter(p => p.wikiPositionCorrection).length, 0);
  assert.equal(all.filter(p => p.wikiCalibrationRegion).length, 14);
  assert.ok(overlay._phase6Audit.historicalScreenshotCorrection);
  for (const region of regions) {
    const detail = dump.maps.find(m => m.detail.id === region.mapId).detail;
    const entry = overlay.maps[region.mapId];
    const [controls, markers] = expected[region.id];
    const actualBaseHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(data, 'maps', region.baseSvg))).digest('hex');
    assert.equal(actualBaseHash, region.baseSha256, region.id);
    const { transform, leaveOneOut } = calibrateRegion(detail, region);
    assert.equal(leaveOneOut.count, controls);
    assert.ok(leaveOneOut.max <= 1, region.id);
    let markerCount = 0;
    for (const marker of entry.lootLoose) {
      const { x: px, y: py } = marker.wikiSourcePosition;
      const actualRegion = regionFor(detail, marker.wikiSourceFloor, px, py);
      assert.equal(marker.wikiCalibrationRegion, actualRegion?.id);
      if (actualRegion !== region) continue;
      const predicted = transform(px, py);
      assert.ok(Math.abs(predicted.x - marker.position.x) <= .00051, marker.id);
      assert.ok(Math.abs(predicted.z - marker.position.z) <= .00051, marker.id);
      markerCount++;
    }
    assert.equal(markerCount, markers, region.id);
    const fallback = () => ({ x: 12, z: 34 });
    assert.deepEqual(projectWikiPoint(detail, fallback, '2', region.bounds[0], region.bounds[1]), fallback());
    assert.deepEqual(projectWikiPoint(detail, fallback, '1', 0, 0), fallback());
  }
  for (const region of roomRegions) {
    const detail = dump.maps.find(m => m.detail.id === region.mapId).detail;
    const { leaveOneOut } = calibrateRegion(detail, region);
    assert.ok(leaveOneOut.max <= 1, region.id);
    for (const room of overlay.maps[region.mapId].roomLabels) {
      const [, , floor, , px, py] = room.id.split(':');
      assert.equal(roomRegionFor(detail, floor, +px, +py), region);
      const predicted = projectRoomPoint(detail, () => { throw new Error('unregistered room'); }, floor, +px, +py, room.wikiLabelLayout);
      assert.equal(room.wikiCalibrationRegion, region.id);
      assert.ok(Math.abs(predicted.x - room.position.x) <= .00051, room.id);
      assert.ok(Math.abs(predicted.z - room.position.z) <= .00051, room.id);
      assert.equal(room.labelAngle, predicted.labelAngle);
      assert.equal(room.labelWidth, predicted.labelWidth);
      assert.ok(room.labelWidth > 0 && Math.abs(room.labelAngle) <= 90);
    }
  }
  assert.deepEqual(updateSnapshot(structuredClone(overlay), dump.maps), overlay);
});

test('立交桥和储备站刷点代表高度落入匹配楼层范围', () => {
  for (const key of ['interchange', 'reserve']) {
    const detail = mapByKey(key);
    for (const marker of overlay.maps[detail.id].lootLoose) {
      const { x, y, z } = marker.position;
      const layer = detail.layers.find(l => (l.svgLayer || l.name) === marker.wikiFloorLayer);
      if (!layer) {
        assert.equal(marker.wikiFloorLayer, detail.svgLayer);
        assert.ok(Number.isFinite(y));
        if (key === 'interchange') assert.ok(y >= 18 && y < 25);
        continue;
      }
      assert.ok(layer.extents.some(e => y >= e.height[0] && y <= e.height[1] && e.bounds.some(([a,b]) => x >= Math.min(a[0],b[0]) && x <= Math.max(a[0],b[0]) && z >= Math.min(a[1],b[1]) && z <= Math.max(a[1],b[1]))), marker.id);
    }
  }
  assert.equal(extentHeight({ layers: [{ name: 'test', extents: [{ height: [-2, 2] }] }] }, { layer: 'test', y: 8 }, 0, 0), 0);
});

test('海关和海岸线房号按实际地图和楼层加载，一样的房号保留不同房间', () => {
  const maps = structuredClone(dump.maps);
  const first = mapsData.applyOverlay(maps, data, 'custom_markers.json');
  assert.equal(first.applied, 505);
  assert.equal(first.roomLabelsApplied, 235);
  assert.equal(first.roomLabelsSkipped, 0);
  const second = mapsData.applyOverlay(maps, data, 'custom_markers.json');
  assert.equal(second.applied, 0);
  assert.equal(second.roomLabelsApplied, 0);
  assert.equal(second.roomLabelsSkipped, 235);
  mapsData.load(path.join(data, 'maps-dump.json'));
  for (const [key, counts] of [['customs', [36, 44, 17]], ['shoreline', [31, 54, 53]]]) {
    const rooms = roomsFor(key);
    assert.deepEqual(mapsData.getByKey(key).roomLabels, rooms);
    assert.equal(new Set(rooms.map(p => p.id)).size, rooms.length);
    for (const [index, floor] of ['Ground_Level', 'Second_Floor', 'Third_Floor'].entries()) {
      const labels = rooms.filter(p => p.wikiFloorLayer === floor);
      assert.equal(labels.length, counts[index]);
      assert.ok(labels.every(p => ['WC', '\u7ba1\u7406\u5458'].includes(p.name) || p.name[0] === String(index + 1)));
    }
  }
  assert.equal(roomsFor('customs').filter(p => p.name === '101').length, 2);
  assert.equal(roomsFor('customs').filter(p => p.name === '\u7ba1\u7406\u5458' && p.wikiFloorLayer === 'Second_Floor').length, 1);
  assert.deepEqual(['Ground_Level', 'Second_Floor', 'Third_Floor'].map(f => roomsFor('customs').filter(p => p.name === 'WC' && p.wikiFloorLayer === f).length), [3, 3, 2]);
  assert.equal(mapsData.getByKey('ground-zero').roomLabels?.length || 0, 0);
  assert.ok(mapsData.getByKey('customs').lootLoose.some(p => p.wikiDetails?.imageUrl));
});

test('楼层房号拒绝无效坐标、无效楼层、空名、重复 ID 或串图', t => {
  const folder = fs.mkdtempSync(path.join(__dirname, '.phase6-rooms-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const valid = { id: 'room:a', name: '101', position: { x: 10, y: 1, z: 10 }, wikiFloorLayer: 'Ground_Level' };
  const map = { detail: { id: 'a', svgLayer: 'Ground_Level', bounds: [[0,0],[20,20]], layers: [{ name: 'Second_Floor' }] } };
  const invalid = [
    { ...valid, id: 'bad1', wikiFloorLayer: 'Roof' },
    { ...valid, id: 'bad2', position: { x: '10', y: 1, z: 10 } },
    { ...valid, id: 'bad3', position: { x: 40, y: 1, z: 10 } },
    { ...valid, id: 'bad4', name: '' },
    valid,
  ];
  fs.writeFileSync(path.join(folder, 'custom_markers.json'), JSON.stringify({ maps: { a: { roomLabels: [valid, ...invalid] }, b: { roomLabels: [{ ...valid, id: 'other' }] } } }));
  const stat = mapsData.applyOverlay([map], folder, 'custom_markers.json');
  assert.equal(stat.roomLabelsApplied, 1);
  assert.equal(stat.roomLabelsSkipped, 5);
  assert.deepEqual(map.detail.roomLabels, [valid]);
});
