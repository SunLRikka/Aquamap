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

test('Chinese Wiki unlocks track standing, exact same-trader tier and accepted prerequisite status', async () => {
  const { questRequirementModel, isQuestAvailable } = await import('../renderer/common/quest-requirements.js');
  const dump = require('../data/quests-dump.json');
  const { applyQuestsOverlay } = require('../src/quests-data');
  applyQuestsOverlay(dump, require('node:path').join(__dirname, '../data'));
  const tasksById = new Map(dump.tasks.map(task => [task.id, task]));
  const collector = tasksById.get('5c51aac186f77432ea65c552');
  const sewing = tasksById.get('5ae4495086f77443c122bc40');
  const completed = ['638fcd23dc65553116701d33', sewing.id]; // 审计：服装商 LL2
  const traders = Object.fromEntries(Object.values(TRADER_IDS).map(id => [id, { level: 4 }]));
  delete traders[TRADER_IDS.ref];
  traders[TRADER_IDS.fence] = { standing: 2.99 };
  const ctx = { tasksById, doneTaskIds: completed, playerStatus: { pmcLevel: 52, traders } };
  const requirements = questRequirementModel(collector, ctx).requirements;
  const crown = requirements.filter(row => row.label.endsWith('/👑'));
  const standing = requirements.find(row => row.label.includes('好感 ≥ 3.0'));
  assert.deepEqual(crown.map(row => row.traderId), Object.keys(traders).filter(id => id !== TRADER_IDS.fence));
  assert.ok(crown.every(row => row.state === 'met'));
  traders[prapor].level = 2;
  const missing = questRequirementModel(collector, ctx).requirements.find(row => row.traderId === prapor);
  assert.equal(missing.state, 'missing');
  assert.match(missing.label, / II\/👑$/u);
  assert.equal(standing?.state, 'missing');
  traders[TRADER_IDS.fence].standing = 3;
  assert.equal(questRequirementModel(collector, ctx).requirements.find(row => row.label === standing.label).state, 'met');
  const tier = questRequirementModel(sewing, ctx).requirements.find(row => row.tier);
  assert.match(tier.label, /LL2 .*（1\/1）$/);
  assert.equal(tier.state, 'met');
  assert.equal(questRequirementModel(sewing, { ...ctx, doneTaskIds: [sewing.id] }).requirements.find(row => row.tier).state, 'missing');

  const next = { id: 'next', wikiRequirements: { prerequisites: [{ id: sewing.id, accepted: true }] } };
  assert.equal(isQuestAvailable(next, { ...ctx, doneTaskIds: [], checkedTaskIds: [sewing.id] }), true);
  assert.equal(isQuestAvailable(next, { ...ctx, doneTaskIds: [], checkedTaskIds: [] }), false);
});

test('reward categories keep local item links and resolve every bundled bare ID', async () => {
  const { questRewardsHtml } = await import('../renderer/common/quest-rewards.js');
  const snapshot = require('../data/quest-wiki-requirements.json');
  const guides = require('../data/task-guides.json').guides;
  let bareLinks = 0;
  for (const guide of Object.values(guides)) {
    const html = guide.rewardsHtml || '';
    for (const [, id] of html.matchAll(/<a data-item="([a-f0-9]{24})"[^>]*>\1<\/a>/g)) {
      const reward = questRewardsHtml(html, snapshot.rewardNames);
      assert.ok(snapshot.rewardNames[id], id);
      assert.ok(!reward.includes('>' + id + '</a>'));
      assert.ok(reward.includes('/item-icons/' + id + '-icon.webp'));
      bareLinks++;
    }
  }
  assert.ok(bareLinks >= 8);
  const html = questRewardsHtml(guides['5ae4495086f77443c122bc40'].rewardsHtml, snapshot.rewardNames);
  assert.match(html, /6B13 突击甲（丛林迷彩）<\/a>/);
  assert.equal((html.match(/class="qg-reward-row"/g) || []).length, 4);
});
