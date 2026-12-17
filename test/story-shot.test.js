'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { storyShotEvidence } = require('../src/story-shot');
const { storylines } = require('../data/storylines.json');
const { variants } = require('../data/storylines-branches.json');
const logic = import('../renderer/common/story-progress.js');
const journey = storylines.find(s => s.name === '塔科夫之旅');
const goal = n => journey.steps[n - 1].title;
const key = n => `${journey.id}:${journey.steps[n - 1].objId}`;
const evidence = (main, optional = [], titles = [journey.name]) => ({ main, optional, titles });
const context = (overrides = {}) => ({
  storylines, visibleSteps: s => s.steps, checked: new Set(), choices: {}, mode: 'pve', ...overrides,
});

test('剧情 OCR 按坐标分栏，排除仓库、说明和相关物品，保留未匹配目标', () => {
  const row = (text, y, x = 100, h = 20) => ({ text, box: [[x,y],[x+90,y],[x+90,y+h],[x,y+h]] });
  const lines = [row('章节', 12), row(journey.name, 32), row('主要目标', 84),
    row(`□${goal(25)}`, 145), row('目标待核对', 110), row('右边的物品', 140, 800),
    row('可选目标', 187), row('1在街区探索', 220), row('这是一条说明', 244, 130, 13),
    row('相关物品', 278), row('其他物品', 310), row('0.1.2.3IPvE', 560)];
  assert.deepEqual(storyShotEvidence(JSON.stringify({ lines }), 1000, 600), {
    mode: 'pve', titles: [journey.name], main: ['目标待核对', goal(25)], optional: ['在街区探索'],
  });
});

test('纯文字回退识别可选目标及模式，只有可选目标不会推进', async () => {
  const { buildStoryShotPlan } = await logic;
  const shot = storyShotEvidence(`章节：${journey.name}\n可选目标\n${goal(12)}\n相关物品\n0.1.2.3 | PVPS`);
  assert.equal(shot.mode, 'pvps');
  assert.deepEqual(shot.optional, [goal(12)]);
  assert.deepEqual(buildStoryShotPlan([shot], context({mode: 'pvps'})).groups[0].candidates, []);
  assert.deepEqual(storyShotEvidence(null).main, []);
});

test('并行主要目标乱序出现，只提出最早目标之前的可见前置，保留目标和可选项', async () => {
  const { buildStoryShotPlan } = await logic;
  const shot = evidence(['尚未收录的目标', goal(25), `□ ${goal(24)} 0/1`], [goal(16)]);
  const checked = new Set([key(1)]);
  const { groups: [g] } = buildStoryShotPlan([shot, shot], context({checked}));
  assert.deepEqual(g.targets, [null, 25, 24]);
  assert.deepEqual(g.candidates.map(x => x.number), journey.steps.slice(1, 23).map(s => s.index).filter(n => n !== 16));
  assert.deepEqual([...checked], [key(1)]);
});

test('跨图只合并同章，缺标题、模式冲突和章节歧义均隔离', async () => {
  const { buildStoryShotPlan } = await logic;
  const other = storylines.find(s => s.name === '无名者');
  const shots = [evidence([goal(24)]), evidence([goal(18)]), evidence([goal(12)], [], []),
    { ...evidence([goal(4)]), mode: 'regular' }, evidence([goal(3)], [], [journey.name, other.name]),
    evidence([other.steps[2].title], [], [other.name])];
  const { groups, skipped } = buildStoryShotPlan(shots, context());
  assert.equal(groups.length, 2);
  assert.equal(skipped.length, 3);
  assert.equal(groups[0].candidates.at(-1).number, 17);
  assert.ok(groups[1].candidates.every(c => c.key.startsWith(`${other.id}:`)));
});

test('重复名、错误章名、旧图和未匹配目标均不能自行推进', async () => {
  const { buildStoryShotPlan } = await logic;
  const checked = new Set([key(25)]);
  const plan = buildStoryShotPlan([evidence([goal(24)])], context({checked}));
  assert.equal(plan.groups[0].candidates.length, 0);
  assert.equal(buildStoryShotPlan([evidence([goal(7)])], context()).groups[0].candidates.length, 0);
  assert.equal(buildStoryShotPlan([evidence(['无匹配正文'])], context()).groups[0].candidates.length, 0);
  assert.equal(buildStoryShotPlan([evidence([goal(25)], [], ['塔科'])], context()).groups.length, 0);
});

test('未选择路线、隐藏步骤、分支数据缺失均不越过抉择；已选择也不写 choice', async () => {
  const { buildStoryShotPlan } = await logic;
  const original = storylines.find(s => s.name === '神秘蓝焰');
  const sl = { ...original, variants: variants[original.id] };
  const route = sl.variants.find(v => Object.keys(v.when).length);
  const shot = evidence([route.steps[3].title], [], [sl.name]);
  const view = context({storylines:[sl], visibleSteps: () => route.steps});
  assert.deepEqual(buildStoryShotPlan([shot], view).groups[0].candidates, []);
  const chosen = { ...view, choices: route.when };
  assert.deepEqual(buildStoryShotPlan([shot], chosen).groups[0].candidates.map(c => c.number), [1, 2]);
  const missing = { ...chosen, storylines:[original] };
  assert.deepEqual(buildStoryShotPlan([shot], missing).groups[0].candidates, []);
  const hidden = { ...chosen, visibleSteps: () => route.steps.slice(0, 3).concat(route.steps.slice(4)) };
  const conflict = evidence([...shot.main, route.steps[1].title], [], [sl.name]);
  assert.deepEqual(buildStoryShotPlan([conflict], hidden).groups[0].candidates, []);
});

test('核对只允许选中的候选，伪造键、改分支、换角色和进度变化不能覆盖原存档', async () => {
  const { buildStoryShotPlan, storyShotAdditions } = await logic;
  const ctx = context({checked: new Set([key(1)])});
  const plan = buildStoryShotPlan([evidence([goal(18)])], ctx);
  const selected = new Set([key(1), key(3), key(18), key(26), 'fake:choice:test']);
  const state = { ...ctx, progressMode: ctx.mode };
  assert.deepEqual(storyShotAdditions(plan, selected, state), [key(3)]);
  assert.deepEqual(storyShotAdditions(plan, new Set(), state), []);
  for (const progressMode of ['pvps', 'regular']) {
    assert.throws(() => storyShotAdditions(plan, selected, { ...state, progressMode }), /模式/);
  }
  assert.throws(() => storyShotAdditions(plan, selected, { ...state, choices:{ route:'x' } }), /变化/);
  assert.throws(() => storyShotAdditions(plan, selected, { ...state, checked:new Set() }), /变化/);
  assert.deepEqual([...ctx.checked], [key(1)]);
});

test('遍历实际章节与路线，补记集合只能来自当前目标之前的同路线普通步骤', async () => {
  const { buildStoryShotPlan } = await logic;
  for (const original of storylines) {
    const sl = { ...original, variants: variants[original.id] || [] };
    const routes = sl.variants.length ? sl.variants : [{ steps: sl.steps, when: {} }];
    for (const route of routes) {
      const ctx = context({ storylines: [sl], visibleSteps: () => route.steps, choices: route.when });
      const previous = new Set();
      for (const step of route.steps) {
        if (step.kind === 'choice') continue;
        const shot = evidence([step.title], [], [sl.name]);
        const { groups: [g] } = buildStoryShotPlan([shot], ctx);
        for (const item of g.candidates) assert.ok(previous.has(item.key), `${sl.name} / ${step.index} 越过当前目标或路线`);
        previous.add(`${sl.id}:${step.objId}`);
      }
    }
  }
});

test('剧情补记保存与撤销仅影响本轮勾选项，保存失败、分支或模式变化时保护旧进度', async () => {
  const { buildStoryShotPlan, applyStoryShot, undoStoryShot } = await logic;
  const state = context({ progressMode: 'pve', checked: new Set([key(1)]) });
  const plan = buildStoryShotPlan([evidence([goal(6)])], state);
  const selected = new Set([key(1), key(2), key(6)]);
  const fail = async () => { throw new Error('写入失败'); };
  const save = async () => {};
  assert.equal(await applyStoryShot(plan, new Set(), state, fail), null);
  await assert.rejects(applyStoryShot(plan, selected, state, fail), /写入失败/);
  assert.deepEqual([...state.checked], [key(1)]);
  const change = await applyStoryShot(plan, selected, state, save);
  assert.deepEqual(change.keys, [key(2)]);
  await assert.rejects(undoStoryShot(change, state, fail), /写入失败/);
  assert.deepEqual([...state.checked], [key(1), key(2)]);
  for (const patch of [{ progressMode: 'regular' }, { choices: { newBranch: 1 } }, { checked: new Set([...state.checked, key(4)]) }]) {
    await assert.rejects(undoStoryShot(change, { ...state, ...patch }, save), /模式|变化/);
  }
  await undoStoryShot(change, state, save);
  assert.deepEqual([...state.checked], [key(1)]);
});

test('实拍塔科夫之旅按像素判定七个框，只补记第 1 至 4 步', async () => {
  const { inflateSync } = require('node:zlib');
  const { recognizeStoryImage } = require('../src/story-shot');
  const fixture = require('./fixtures/story-journey-checkboxes.json');
  const width = 2560, height = 1440;
  const pixels = Buffer.alloc(width * height * 4);
  const [left, top] = fixture.origin;
  const [w, h] = fixture.size;
  const gray = inflateSync(Buffer.from(fixture.grayDeflate, 'base64'));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const offset = ((top + y) * width + left + x) * 4;
      pixels.fill(gray[y * w + x], offset, offset + 3);
    }
  }
  const textByY = new Map([
    [0, ['章节', '塔科夫之旅']], [1332, ['1.3.5.1.49322 | PvE']], [300, ['主要目标']],
    [546, ['以"幸存"状态撤离立交桥,或前往立交桥3次']], [590, ['和Ragman 交谈']],
    [633, ['和Therapist 交谈']], [677, ['把现金交给', 'Therapist', '250', '000/250', '000']],
    [721, ['逃离中心区']], [756, ['可选目标']], [839, ['前往立交桥', '0/3']],
    [882, ['搜集足够数量的卢布', '250 000/250 000']],
  ]);
  const shot = await recognizeStoryImage({ width, height, pixels, ocr: async box => {
    if (box.x > left) assert.ok(box.x >= 285);
    assert.ok(textByY.has(box.y), '未收录的截图裁剪位置 ' + box.y);
    return JSON.stringify({ lines: textByY.get(box.y).map(text => ({ text })) });
  }});
  assert.equal(shot.mode, 'pve');
  assert.deepEqual(shot.rows.map(r => r.status), ['unchecked', 'checked', 'checked', 'checked', 'checked', 'unchecked', 'checked']);
  assert.ok(shot.rows.every(r => !r.text.includes('回和')));
  const { buildStoryShotPlan, applyStoryShot } = await logic;
  const ctx = context();
  const plan = buildStoryShotPlan([shot], ctx);
  assert.deepEqual(plan.groups[0].rows.map(row => row.matches.map(match => match.number)), [[6], [4], [2], [3], [1], [], []]);
  assert.equal(plan.groups[0].reason, '');
  const selected = new Set(plan.groups[0].candidates.map(row => row.key));
  const state = { progressMode: 'pve', checked: new Set(), choices: {} };
  const changes = await applyStoryShot(plan, selected, state, async () => {});
  assert.deepEqual(changes.keys, [1, 2, 3, 4].map(key));
  assert.equal(state.checked.has(key(6)), false);
});
