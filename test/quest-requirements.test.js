'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { indexTraderLevelGates, traderLevelGatesFor, TRADER_LEVEL_SOURCES } = require('../tools/fetch-quests');
const { TRADER_IDS } = require('../renderer/common/player-state');
const therapist = TRADER_IDS.therapist;
const prapor = TRADER_IDS.prapor;

const gate = (trader, value, requirementType = 'level', compareMethod = '>=') => ({ trader, value, requirementType, compareMethod });

test('extracts only upstream minimum loyalty gates and preserves mode differences', () => {
  const regular = indexTraderLevelGates({ tasks: { task: { id: 'task', trader: therapist, traderRequirements: [
    gate(prapor, 2), gate(prapor, 3), gate(therapist, 4, 'reputation'), gate(therapist, 2, 'level', '<'), gate(therapist, 5),
  ] } } });
  const pve = indexTraderLevelGates({ task: { id: 'task', traderRequirements: [gate(therapist, 1)] } });
  assert.deepEqual(traderLevelGatesFor('task', regular, pve), {
    regular: [{ traderId: prapor, level: 3 }], pve: [{ traderId: therapist, level: 1 }],
  });
  assert.equal(traderLevelGatesFor('unknown', regular, pve), undefined);
});

test('bundled quests retain verified minimum loyalty gates from both published mode snapshots', () => {
  const dump = require('../data/quests-dump.json');
  assert.deepEqual(dump.traderLevelSources, TRADER_LEVEL_SOURCES);
  const pvp = dump.tasks.filter(task => task.traderLevelsByMode?.regular.length);
  const pve = dump.tasks.filter(task => task.traderLevelsByMode?.pve.length);
  assert.ok(pvp.length >= 90 && pve.length >= 90);
  assert.ok(pvp.some(task => !task.traderLevelsByMode.pve.length));
  const documented = dump.tasks.find(task => task.id === '59c9392986f7742f6923add2');
  assert.ok(documented.traderLevelsByMode.regular.some(gate => gate.traderId === therapist && gate.level === 2));
  assert.ok(documented.traderLevelsByMode.pve.some(gate => gate.traderId === therapist && gate.level === 2));
});

const task = { id: 'task', level: 42, requires: ['done', 'active', 'locked', 'active', 'missing'], trader: prapor, traderLevelsByMode: {
  regular: [{ traderId: therapist, level: 4 }], pve: [{ traderId: prapor, level: 2 }],
} };
const context = {
  mode: 'regular', tasksById: new Map(['done', 'active', 'locked'].map(id => [id, { id, name: `<${id}>` }])),
  tradersById: new Map([[therapist, { id: therapist, slug: 'therapist' }], [prapor, { id: prapor, slug: 'prapor' }]]),
  doneTaskIds: new Set(['done']), checkedTaskIds: new Set(['done', 'active']), playerStatus: { pmcLevel: 26, traders: {
    [therapist]: { level: 2 }, [prapor]: { level: 3 },
  } },
};

test('quest details show checked and completed states and evaluate actual mode progress', async () => {
  const { questRequirementModel } = await import('../renderer/common/quest-requirements.js');
  const pvp = questRequirementModel(task, context);
  assert.deepEqual(pvp.prerequisites.map(row => row.state), ['done', 'active', 'locked']);
  assert.deepEqual(pvp.requirements[0], { label: '等级 26/42', state: 'missing' });
  assert.match(pvp.requirements[1].label, / II\/👑$/u);
  assert.equal(pvp.requirements[1].state, 'missing');
  const pve = questRequirementModel(task, { ...context, mode: 'pve' });
  assert.match(pve.requirements[1].label, / III\/II$/u);
  assert.equal(pve.requirements[1].state, 'met');
  assert.equal(questRequirementModel(task, { ...context, playerStatus: null }).requirements[0].label, '等级 —/42');
  assert.deepEqual(questRequirementModel({ trader: prapor }, context).requirements, []);
});

function element(tagName) {
  return { tagName, children: [], listeners: {}, append(...children) { this.children.push(...children); },
    replaceChildren() { this.children.length = 0; }, setAttribute() {},
    addEventListener(name, fn) { this.listeners[name] = fn; } };
}

test('requirements UI exposes text buttons to task jump and trader filter handlers', async () => {
  const { createQuestRequirementPanel } = await import('../renderer/common/quest-requirements.js');
  const actions = [];
  const panel = createQuestRequirementPanel({ createElement: element }, task, {
    onTask: id => actions.push(['task', id]), onTrader: id => actions.push(['trader', id]),
  });
  panel.refreshRequirements(context);
  const [prerequisites, requirements] = panel.children;
  const [done] = prerequisites.children[1].children[0].children;
  const [loyalty] = requirements.children[1].children[1].children;
  assert.equal(done.textContent, '<done>');
  assert.equal(done.className, 'qr-status qr-done');
  assert.equal(loyalty.tagName, 'button');
  let stopped = 0;
  const event = { stopPropagation: () => stopped++ };
  done.listeners.click(event);
  loyalty.listeners.click(event);
  assert.deepEqual(actions, [['task', 'done'], ['trader', therapist]]);
  assert.equal(stopped, 2);
  panel.refreshRequirements(context);
  assert.equal(panel.children[0], prerequisites);
});
