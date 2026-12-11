'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRadarRouteTracker, radarEdge, radarScreenPoint } = require('../renderer/common/radar-navigation.js');

const detail = { id: 'map', svgLayer: 'Ground', layers: [{ name: 'Second Level', svgLayer: 'Upper', extents: [{ height: [4, 8] }] }] };
const p = (x, y = 0) => ({ x, z: 0, y });

test('雷达按已同步计划顺序推进，同坐标不同楼层须先抵达目标层', () => {
  const tracker = createRadarRouteTracker();
  const route = { mapId: 'map', points: [p(0), { ...p(16, 6), floor: 'Upper' }, p(36, 6)] };
  const update = (position) => tracker.update({ mapId: 'map', route: structuredClone(route), position, detail });
  assert.equal(update(p(0)).meters, 16);
  assert.deepEqual(update(p(16)), { index: 1, point: route.points[1], meters: 0, floor: '二层' });
  assert.equal(update(p(16, 6)).index, 2);
  assert.equal(update(null), null);
  assert.equal(update(p(17, 6)).index, 2);
  assert.equal(update(p(36, 6)), null);
  assert.equal(update(p(16, 6)), null);
});

test('不同图和清除重置进度，替换计划从新首站开始', () => {
  const tracker = createRadarRouteTracker();
  const route = { mapId: 'map', points: [p(0), p(20)] };
  assert.equal(tracker.update({ mapId: 'map', route, position: p(0) }).index, 1);
  assert.equal(tracker.update({ mapId: 'other', route, position: p(0) }), null);
  assert.equal(tracker.update({ mapId: 'map', route, position: p(20) }).index, 0);
  assert.equal(tracker.update({ mapId: 'map', route: null, position: p(20) }), null);
  assert.equal(tracker.update({ mapId: 'map', route: { ...route, points: [p(40)] }, position: p(20) }).meters, 20);
});

test('圆形和方形箭头贴各自边缘，投影随缩放/朝向旋转', () => {
  const target = { x: 190, y: 190 };
  const round = radarEdge(target, 200, 200, false, 10);
  const square = radarEdge(target, 200, 200, true, 10);
  assert.equal(round.offscreen, true);
  assert.ok(Math.abs(Math.hypot(round.x-100, round.y-100) - 90) < 0.01);
  assert.deepEqual(square, { x: 190, y: 190, heading: 45, offscreen: false });
  assert.deepEqual(radarEdge({ x: 260, y: 260 }, 200, 200, true, 10), { ...square, offscreen: true });
  const projected = radarScreenPoint({ x: 14, z: 20 }, { project: (x, z) => ({ x, y: z }) }, { cx: 10, cy: 20, scale: 2, rot: Math.PI / 2 }, 200, 200);
  assert.deepEqual(projected, { x: 100, y: 108 });
});
