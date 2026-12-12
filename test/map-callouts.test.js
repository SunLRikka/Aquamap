'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const names = require('../renderer/common/display-names');
const { sanitizeCallout } = require('../server/protocol');
const common = import('../renderer/common/map-callouts.js');

const STREETS = '5714dc692459777137212e12';
const host = { id: 'player1' };
const room = { status: 'online', caps: ['callouts'], hostId: host.id, self: host, calloutScope: 'scope-1' };
const point = { id: 'abc', map: STREETS, name: '报点', x: 12, y: 3, z: -5, floor: 'Ground_Level' };

test('CommonJS and renderer global resolve exact trader IDs and keep unknown traders independent', () => {
  assert.equal(globalThis.AquaDisplayNames, names);
  const { traderName } = names;
  assert.equal(traderName('54cb57776803fa99248b456e', '医生'), '大妈');
  assert.equal(traderName('Therapist', '医生', false), 'Therapist');
  assert.equal(traderName('ref', 'Ref'), '竞技场裁判');
  assert.equal(traderName('lightkeeper', ''), '灯塔商人');
  assert.equal(traderName('btr-driver', ''), 'BTR 司机');
  assert.equal(traderName('radio-station-ref', '无线电台'), '无线电台');
});

test('街区覆盖层区分大小康科迪亚，以及同名药店、超市和银行', () => {
  const upstream = require('../data/maps-dump.json').maps.find(map => map.detail.id === STREETS).detail.labels;
  const overlay = names.landmarkLabels(STREETS, upstream);
  const display = overlay.map(label => label.displayName || label.text);
  for (const name of ['调解室', '4S店', '小黄楼', '大康科迪亚', '小康科迪亚', '松木酒店']) assert.ok(display.includes(name), name);
  for (const [prefix, count] of [['药店', 3], ['超市', 4], ['银行', 2]]) {
    const group = display.filter(name => name.startsWith(prefix));
    assert.equal(group.length, count);
    assert.equal(new Set(group).size, count);
  }
  assert.equal(names.landmarkLabels(STREETS, upstream, false), upstream);
  assert.equal(names.landmarkLabels('woods', upstream), upstream);
  assert.ok(upstream.some(label => label.text === 'Pinewood 酒店'));
});

test('报点按地图和房间过滤，偏好开关与本机别名独立，断线后的旧快照无法重新显示', async () => {
  const { visibleCallouts, roomCalloutScope } = await common;
  const target = 'label-abc';
  const local = [{ ...point, target }];
  const remote = [{ ...point, id: 'other', target, name: '房主改名' }, { ...point, id: 'another', name: '房主报点' }, { ...point, id: 'third', map: 'woods' }];
  const current = { ...room, callouts: remote };
  assert.equal(roomCalloutScope(current), 'scope-1');
  assert.deepEqual(visibleCallouts(local, current, STREETS).map(entry => entry.origin), ['local', 'host']);
  for (const state of [{ ...current, status: 'reconnecting' }, { ...current, caps: [] }, { ...current, hostId: null }]) {
    assert.equal(roomCalloutScope(state), null);
    assert.deepEqual(visibleCallouts(local, state, STREETS).map(entry => entry.origin), ['local']);
  }
  assert.deepEqual(visibleCallouts(local, current, STREETS, false).map(entry => entry.origin), ['local']);
});

test('本机存储只读取已验证字段，目标标识与显示名切换无关', async () => {
  const { readLocalCallouts, mapLandmarkKey, normalizeLocalCallout } = await common;
  const original = { text: 'Lexos 车行', position: [12, 13] };
  assert.equal(mapLandmarkKey(original), mapLandmarkKey({ ...original, displayName: '4S店' }));
  assert.notEqual(mapLandmarkKey(original), mapLandmarkKey({ ...original, position: [13, 12] }));
  const storage = { getItem: () => JSON.stringify([{ ...point, note: 'private' }, { ...point, id: 'broken', y: 'oops' }]) };
  assert.deepEqual(readLocalCallouts(storage), [point]);
  assert.deepEqual(normalizeLocalCallout({ ...point, target: 'label-abc' }), sanitizeCallout({ ...point, target: 'label-abc' }));
});

test('房主自动分享本地报点，只写当前房间，切换连接后立即停止', async () => {
  const { shareSavedHostCallouts } = await import('../renderer/common/map-callouts.js');
  const scope = 'room1';
  const room = { status: 'online', caps: ['callouts'], hostId: 'host', self: { id: 'host' }, calloutScope: scope,
    callouts: [{ id: 'already' }] };
  const messages = [];
  await shareSavedHostCallouts({ scope, ids: ['already', 'gone', 'new', 'next'], getRoom: () => room,
    findLocal: id => id === 'gone' ? null : { id },
    send: async (key, op) => { messages.push([key, op]); return true; },
    delay: async () => { room.calloutScope = 'room2'; } });
  assert.deepEqual(messages, [[scope, { op: 'set', callout: { id: 'new' } }]]);
});

test('街区同名地标的限定词、Wiki ID 与本地标识不随排序或交叉数据改变', async () => {
  const { mapLandmarkKey } = await common;
  const upstream = require('../data/maps-dump.json').maps.find(map => map.detail.id === STREETS).detail.labels;
  const extract = rows => Object.fromEntries(names.landmarkLabels(STREETS, rows)
    .filter(row => row.wikiMarkerId)
    .map(row => [row.wikiMarkerId, [row.displayName, mapLandmarkKey(row)]]));
  const registered = extract(upstream);
  assert.equal(Object.keys(registered).length, 21);
  assert.deepEqual(extract(upstream.slice().reverse()), registered);
  assert.equal(new Set(Object.values(registered).map(([, key]) => key)).size, 21);
  const repeatGroups = names.landmarkLabels(STREETS, upstream).filter(row => ['药店', '超市', '银行'].includes(row.wikiTitle));
  assert.equal(repeatGroups.length, 9);
  assert.equal(new Set(repeatGroups.map(row => row.displayName)).size, 9);
  assert.ok(names.landmarkLabels(STREETS, upstream).filter(row => row.wikiOnly).every(row => row.wikiFloorLayer === '__base__'));
  assert.equal(names.traderName('mr-kerman', '克尔曼'), '克尔曼');
  assert.equal(names.traderName('mr-kerman', '克尔曼', false), 'Mr. Kerman');
  assert.equal(names.traderName('radio-station', '无线电台', false), 'Radio Station');
});

test('报点拒绝非当前楼层区域，整图楼层与无楼层老报点兼容', async () => {
  const { mapCalloutPoint } = await import('../renderer/common/map-view.js');
  const { calloutFloor } = await common;
  const detail = { id: STREETS, bounds: [[-40, -30], [40, 30]] };
  const ground = 'Ground_Level';
  const upper = 'Second_Floor';
  const basement = 'Underground_Level';
  const layers = [
    { svgLayer: upper, extents: [{ bounds: [[[-5, -5], [5, 5]]], height: [3, 5] }] },
    { svgLayer: basement, extents: [{ height: [-5, -1] }] },
  ];
  assert.deepEqual(mapCalloutPoint(detail, ground, upper, layers, { x: 0, z: 3 }), { map: STREETS, x: 0, y: 4, z: 3, floor: upper });
  assert.equal(mapCalloutPoint(detail, ground, upper, layers, { x: 8, z: 3 }), null);
  assert.equal(mapCalloutPoint(detail, ground, ground, layers, { x: 41, z: 3 }), null);
  assert.equal(mapCalloutPoint(detail, ground, basement, layers, { x: 8, z: 3 }).y, -3);
  assert.equal(calloutFloor({ floor: upper }, ground, layers), upper);
  assert.equal(calloutFloor({ floor: '__base__' }, ground, layers), ground);
  assert.equal(calloutFloor({ floor: 'OldFloorName' }, ground, layers), null);
  assert.equal(calloutFloor({}, ground, layers), null);
});
