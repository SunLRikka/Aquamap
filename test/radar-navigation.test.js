'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRadarRouteTracker, createRadarStateReceiver, radarEdge, radarScreenPoint, routeFloorKey, radarZoomMultiplier } = require('../renderer/common/radar-navigation.js');

const detail = { id: 'map', svgLayer: 'Ground', layers: [{ name: 'Second Level', svgLayer: 'Upper', extents: [{ height: [4, 8] }] }] };
const p = (x, y = 0) => ({ x, z: 0, y });

test('雷达按已同步计划顺序推进，同坐标不同楼层须先抵达目标层', () => {
  const tracker = createRadarRouteTracker();
  const route = { mapId: 'map', points: [p(0), { ...p(16, 6), floor: 'Upper' }, p(36, 6)] };
  const update = (position) => tracker.update({ mapId: 'map', route: structuredClone(route), position, detail });
  assert.equal(update(p(0)).meters, 16);
  assert.deepEqual(update(p(16)), { index: 1, point: route.points[1], meters: 0, floor: '二层', vertical: 1 });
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


test('radar resolves legacy empty or display floor names without getting stuck on the route start', () => {
  assert.equal(routeFloorKey(detail, { ...p(0), floor: '' }), '__base__');
  assert.equal(routeFloorKey(detail, { ...p(0, 6), floor: '二层' }), 'Upper');
  assert.equal(routeFloorKey(detail, { ...p(0, 6), floor: 'unknown label' }), 'Upper');
  const route = { mapId: 'map', points: [{ ...p(0), floor: '' }, p(16)] };
  const tracker = createRadarRouteTracker();
  assert.equal(tracker.update({ mapId: 'map', route, position: p(0), detail }).index, 1);
});

test('late map load cannot repaint superseded radar positions and rotation inputs', async () => {
  const applied = [];
  const { promise, resolve } = Promise.withResolvers();
  const receive = createRadarStateReceiver(async (state, superseded) => {
    if (state.gameMode === 'Training') await promise;
    if (!superseded()) applied.push(state);
  }, assert.fail);
  const training = receive({ gameMode: 'Training', mapId: 'old', position: p(10), headingDeg: 40, config: { miniAutoCenter: true } });
  void receive({ gameMode: 'PVP', mapId: 'new', position: p(50), headingDeg: 90 });
  void receive({ gameMode: 'PVP', mapId: 'new', position: p(60), headingDeg: 180 });
  resolve();
  await training;
  assert.deepEqual(applied, [{ gameMode: 'PVP', mapId: 'new', position: p(60), headingDeg: 180, config: { miniAutoCenter: true } }]);
  await receive({ gameMode: 'Training', mapId: 'new', position: p(78), headingDeg: 275 });
  assert.equal(applied.at(-1).position.x, 78);
  assert.equal(applied.at(-1).headingDeg, 275);
});


test('手动路线抵达不消点，雷达只跟随大地图指定的下一站', () => {
  const tracker = createRadarRouteTracker({ manual: true });
  const route = { mapId: 'map', points: [p(0), p(7), p(70)] };
  const update = (route, position) => tracker.update({ mapId: 'map', route, position, detail });
  assert.equal(update(route, p(6)).point.x, 7);
  assert.equal(update(route, p(7)).point.x, 7);
  assert.equal(update({ ...route, points: [p(7), p(70)] }, p(7)).point.x, 70);
  assert.equal(update(null, p(7)), null);
});

test('自动缩放支持用户倍率、当前楼层和附近刷点群', () => {
  const base = { enabled: true, defaultZoom: '1.2', indoorZoom: 1.8, detail, position: p(10) };
  assert.equal(radarZoomMultiplier({ ...base, enabled: false }), null);
  assert.equal(radarZoomMultiplier(base), 1.2);
  assert.equal(radarZoomMultiplier({ ...base, position: p(10, 6) }), 1.8);
  assert.equal(radarZoomMultiplier({ ...base, nearbyPoints: [p(15), p(20)] }), 1.8);
  assert.equal(radarZoomMultiplier({ ...base, nearbyPoints: [p(15), p(15), p(20, 6)] }), 1.2);
  assert.equal(radarZoomMultiplier({ ...base, next: { meters: 18, vertical: 0 } }), 1.8);
  assert.equal(radarZoomMultiplier({ ...base, next: { meters: 18, vertical: 1 } }), 1.2);
  assert.equal(radarZoomMultiplier({ ...base, next: { meters: 18 }, indoorZoom: 400 }), 4);
});
