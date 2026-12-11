'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { TRADER_IDS, normalizePlayerStatus, missingUnlocks } = require('../renderer/common/player-state');

test('玩家状态保留已知字段和录入的 0 好感，其余留空', () => {
  const result = normalizePlayerStatus({ pmcLevel: '25', traders: {
    [TRADER_IDS.therapist]: { level: 3, standing: 0 },
    [TRADER_IDS.fence]: { level: 5, standing: -0.15 },
    [TRADER_IDS.skier]: { level: 1, standing: Infinity }, junk: { level: 4 },
  } });
  assert.deepEqual(result, { pmcLevel: null, traders: {
    [TRADER_IDS.therapist]: { level: 3, standing: 0 },
    [TRADER_IDS.fence]: { level: null, standing: -0.15 },
    [TRADER_IDS.skier]: { level: 1, standing: null },
  } });
  assert.equal(normalizePlayerStatus({ pmcLevel: 25 }).pmcLevel, 25);
});

test('任务解锁须同时满足设施或商人等级，未知情况按未解锁处理', () => {
  const recipe = { traderId: TRADER_IDS.therapist, level: 3, taskUnlock: ['privacy-2', 'privacy-2'] };
  assert.deepEqual(missingUnlocks(recipe, {}), [
    { type: 'trader', id: TRADER_IDS.therapist, level: 3 }, { type: 'task', id: 'privacy-2' },
  ]);
  const playerStatus = normalizePlayerStatus({ traders: { [TRADER_IDS.therapist]: { level: 3 } } });
  assert.deepEqual(missingUnlocks(recipe, { playerStatus, doneTaskIds: ['privacy-2'] }), []);
  const craft = { stationId: 'workbench', level: 2, taskUnlock: 'bench-task' };
  assert.deepEqual(missingUnlocks(craft, { hideoutLevels: { workbench: 1 }, doneTaskIds: new Set(['bench-task']) }),
    [{ type: 'station', id: 'workbench', level: 2 }]);
  assert.deepEqual(missingUnlocks(craft, { hideoutLevels: { workbench: 2 }, doneTaskIds: ['bench-task'] }), []);
});
