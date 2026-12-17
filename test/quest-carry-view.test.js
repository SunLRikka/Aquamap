'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

test('the full carry view groups shared keys and consumables by their requirements and owners', async () => {
  const { carryDetailGroups } = await import('../renderer/common/quest-carry-view.js');
  const { memberCarryForMap } = await import('../renderer/common/phase6-map-ui.js');
  const members = Array.from({ length: 4 }, (_, index) => ({
    id: `peer:${index}`, name: `队友${index}`, options: { checked: new Set([`task-${index}`]) },
  }));
  const tasks = members.map((_, index) => ({
    id: `task-${index}`, maps: ['customs'], name: `任务${index}`,
    objectives: [{ type: 'plantItem', maps: ['customs'], count: index + 1, item: `item-${index}`, requiredKeys: [['key-b', 'key-a']] }],
  }));
  const bring = memberCarryForMap(tasks, 'customs', members, { itemName: id => id });
  const groups = carryDetailGroups(bring, new Map([['peer:2', new Set(['k:key-a|key-b', 'i:item-2'])]]));
  assert.equal(groups.length, 5);
  assert.deepEqual(groups[0].rows[0].neededBy, members.map(member => member.name));
  assert.deepEqual(groups[0].rows[0].owners, ['队友2']);
  assert.equal(groups[3].rows[0].name, 'item-2 ×3');
  assert.deepEqual(groups[3].rows[0].owners, ['队友2']);
  assert.deepEqual(groups[4].rows[0].owners, []);
});

test('stored carry-only state initializes the panel and can be reversed', async () => {
  const { setCarryOnly } = await import('../renderer/common/quest-carry-view.js');
  const classes = new Set();
  const panel = { classList: { toggle: (name, value) => value ? classes.add(name) : classes.delete(name) } };
  const button = { setAttribute: (name, value) => { button[name] = value; } };
  setCarryOnly(panel, button, true);
  assert.ok(classes.has('quest-carry-only'));
  assert.equal(button['aria-expanded'], 'false');
  assert.equal(button.textContent, '展开任务列表');
  setCarryOnly(panel, button, false);
  assert.equal(classes.size, 0);
  assert.equal(button['aria-expanded'], 'true');
});

test('position heartbeats and ordering cannot dirty a task render, but plans and selection changes can', async () => {
  const { roomQuestRenderSignature, questListRenderSignature } = await import('../renderer/common/quest-render-state.js');
  const peers = [{ id: 'a', pos: { x: 0 }, plan: { map: 'customs', hidden: ['a1', 'a2'] } }, { id: 'b' }];
  const room = { status: 'online', caps: ['quests'], quests: { a: ['one'], b: ['two'] } };
  const baseline = roomQuestRenderSignature(room, peers);
  assert.equal(roomQuestRenderSignature(room, [peers[1], { ...peers[0], pos: { x: 100 } }]), baseline);
  assert.notEqual(roomQuestRenderSignature({ ...room, quests: { a: ['one'] } }, peers), baseline);
  assert.notEqual(roomQuestRenderSignature(room, [{ ...peers[0], plan: { hidden: ['a1'] } }, peers[1]]), baseline);
  assert.equal(questListRenderSignature(['customs'], [true], new Set(['a', 'b'])),
    questListRenderSignature(['customs'], [true], new Set(['b', 'a'])));
  assert.notEqual(questListRenderSignature(['customs'], [true], new Set(['a'])),
    questListRenderSignature(['customs'], [false], new Set(['a'])));
});
