'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDoublePress, normalizeLocalRoute, normalizeTeamColor, normalizePeerColors } = require('../src/raid-experience-state');

test('双 O 必须实际松开再按，过期、组合键与换战局均不触发', () => {
  let at = 1000;
  let calls = 0;
  const tap = createDoublePress({ now: () => at, enabled: () => true, trigger: () => calls++ });
  tap.keydown();
  tap.keydown();
  assert.equal(calls, 0);
  tap.keyup();
  at += 200;
  tap.keydown();
  assert.equal(calls, 1);
  tap.keyup();
  tap.keydown();
  tap.keyup();
  at += 600;
  tap.keydown();
  tap.keyup();
  tap.keydown({ ctrlKey: true });
  tap.keyup();
  tap.keydown();
  tap.keyup();
  tap.reset();
  tap.keydown();
  assert.equal(calls, 1);
});

test('本机路线只接受同图有限世界坐标，队伍配色保留全队纯绿', () => {
  assert.equal(normalizeLocalRoute({ mapId: 'b', points: [] }, 'a'), null);
  const points = [{ x: -15, z: 30 }, { x: 5, z: 10, y: 12, floor: '2', label: '撤离', private: true }];
  assert.deepEqual(normalizeLocalRoute({ mapId: 'a', points }, 'a'), { mapId: 'a', points: [points[0], {
    x: 5, z: 10, y: 12, floor: '2', label: '撤离',
  }] });
  assert.equal(normalizeLocalRoute({ mapId: 'a', points: [points[0], { x: Infinity, z: 0 }] }, 'a'), null);
  assert.equal(normalizeTeamColor('#00FF00'), null);
  assert.deepEqual(normalizePeerColors({ user: '#FF7744', peer: 'url(x)', 'bad id': '#aabbcc' }), { user: '#ff7744' });
});
