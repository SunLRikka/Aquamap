'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const mapsData = require('../src/maps-data');

test('海关、海岸线的 235 个房间号按实际楼层显示且图例独立', async () => {
  const { roomLabelMarkers, roomLabelOnFloor, pickFloorLayer, legendGroupIdOf, isLabelGroup, MARKER_GROUPS } = await import('../renderer/common/map-view.js');
  mapsData.load(path.resolve(__dirname, '../data/maps-dump.json'));
  for (const [key, expected] of [['customs', [36, 44, 17]], ['shoreline', [31, 54, 53]]]) {
    const detail = mapsData.getByKey(key);
    const rooms = roomLabelMarkers(detail.roomLabels);
    const layerIds = [detail.svgLayer, ...detail.layers.slice(0, 2).map(l => l.svgLayer)];
    assert.deepEqual(layerIds.map(floor => rooms.filter(r => roomLabelOnFloor(r, pickFloorLayer({ floor, baseLayer: detail.svgLayer, layers: detail.layers, player: null }), detail.svgLayer)).length), expected);
    assert.equal(rooms.length, expected.reduce((a, b) => a + b, 0));
  }
  assert.equal(legendGroupIdOf('roomLabel'), 'g-room-label');
  assert.equal(MARKER_GROUPS.roomLabel.label, '房间号');
  assert.ok(isLabelGroup('roomLabel'));
});

test('房间号缩放门槛和字号，独立渲染/图例接线', async () => {
  const { roomLabelAtZoom, roomLabelFontSize, roomLabelLayout, ROOM_LABEL_MIN_ZOOM } = await import('../renderer/common/map-view.js');
  assert.equal(roomLabelAtZoom(2, 1), false);
  assert.equal(roomLabelAtZoom(ROOM_LABEL_MIN_ZOOM, 1), true);
  assert.equal(roomLabelAtZoom(6, 1), true);
  assert.ok(roomLabelFontSize(6, 1) > roomLabelFontSize(2.5, 1));
  assert.equal(roomLabelFontSize(2.5, 1), 7);
  assert.ok(roomLabelFontSize(60, 1) <= 13);
  const normal = roomLabelLayout(7, '103');
  assert.equal(normal.size, 7);
  assert.ok(normal.strokeWidth < 1);
  const narrow = roomLabelLayout(13, '103', 82, 10, 15);
  assert.ok(narrow.size * 3 * .65 <= 10);
  assert.equal(narrow.angle, -83);
  assert.ok(narrow.strokeWidth < normal.strokeWidth);
  const view = fs.readFileSync(path.resolve(__dirname, '../renderer/common/map-view.js'), 'utf8');
  assert.match(view, /push\('roomLabel', room\.x, room\.z, room\.y/);
  assert.match(view, /if \(m\.roomLabel && !markerPin\(this\.markerPins, m\.group\) && !roomLabelAtZoom\(this\.view\.scale, this\.refScale\)\) continue;/);
  assert.match(view, /roomLabelFontSize\(this\.view\.scale, this\.refScale, this\.mini\)[\s\S]{0,140}\* gScale/);
  assert.match(view, /entry\('roomLabel'\)[\s\S]{0,100}id: 'g-room-label'/);
});
