'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRaidContinuity } = require('../src/raid-continuity');
const { createAutoShow } = require('../src/auto-show');

const original = { sid: 'server-raid-001', shortId: 'ABC123' };
const next = { sid: 'server-raid-002', shortId: 'DEF456' };

function raid() {
  const continuity = createRaidContinuity();
  let now = 10_000;
  const autoShow = createAutoShow({ enabled: true, now: () => now });
  function feed(type, raidIdentity) {
    now += 1000;
    const events = continuity.feed({ type, ts: now, raidIdentity });
    return { types: events.map(event => event.type), window: events.map(event => autoShow.feed(event)).filter(Boolean) };
  }
  feed('matching-completed');
  feed('network-game-create', original);
  feed('game-spawned');
  feed('game-started');
  return { continuity, feed };
}

test('客户端重启后回到同一局，读档、匹配重放和重连均不触发清理或小地图开关', () => {
  const { continuity, feed } = raid();
  assert.equal(continuity.sessionChanged(), true);
  assert.deepEqual(feed('profile-selected'), { types: [], window: [] });
  assert.deepEqual(feed('session-mode').types, []);
  assert.deepEqual(feed('matching-completed').types, []);
  assert.deepEqual(feed('scene-preset').types, []);
  assert.deepEqual(feed('reconnect'), { types: [], window: [] });
  assert.deepEqual(feed('reconnect', { shortId: original.shortId }), { types: [], window: [] });
  assert.deepEqual(feed('network-game-create', original).types, []);
  assert.deepEqual(feed('game-spawned').types, []);
  assert.deepEqual(feed('game-started').window, []);
  assert.deepEqual(feed('profile-selected').window, ['minimize']);
});

test('同图开始不同战局，由完整 Sid 优先判定，并重新应用匹配和加载事件', () => {
  const { feed } = raid();
  feed('scene-preset');
  feed('matching-completed');
  assert.deepEqual(feed('network-game-create', { ...next, shortId: original.shortId }), {
    types: ['profile-selected', 'matching-completed', 'scene-preset', 'network-game-create'],
    window: ['minimize', 'show'],
  });
});

test('缺少战局编号时，旧局之后的新匹配仍可在进场时清理旧状态', () => {
  const { feed } = raid();
  feed('matching-completed');
  assert.deepEqual(feed('game-spawned').types, ['profile-selected', 'matching-completed', 'game-spawned']);
});

test('首次观察到重连时，仍允许自动开图', () => {
  const continuity = createRaidContinuity();
  assert.deepEqual(continuity.feed({ type: 'reconnect', ts: 100, raidIdentity: original }),
    [{ type: 'reconnect', ts: 100, raidIdentity: original }]);
});

test('快速重连确认后即使没有新的 GameStarted，仍可正常结束战局', () => {
  const { feed } = raid();
  feed('reconnect', original);
  assert.deepEqual(feed('profile-selected').window, ['minimize']);
});
