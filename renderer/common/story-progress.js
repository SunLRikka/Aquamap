'use strict';

/**
 * 剧情步骤勾选的**级联规则**（纯函数，方便单测）。
 *
 * 用户 2026-11-20：
 *   「剧情中序号高的点击了完成，那么前面的也要自动完成，前面的取消完成那么后面的也要取消」
 * 举例（塔科夫之旅）：勾上 18「使用对讲机联系港口守军」，
 *   17「想办法与港口终点站的守军联系」、16「找到港口终点站的入口」要一起勾上；
 *   反过来取消 17，18 也要取消。
 *
 * 为什么按「位置」而不是 `step.index`：界面渲染的是 `storyVisibleSteps()` 的结果
 * （剧情有分支变体，会藏掉一部分步骤）。用原始 index 比大小会跳过用户眼前那几行，
 * 也可能把已经藏起来的步骤算进去。调用方传进来的 pos 就是渲染时的下标。
 *
 * @param {number} stepCount 当前可见步骤总数
 * @param {number} pos 被点的那一步在可见列表里的下标
 * @param {boolean} on true = 勾选（往前全部完成）；false = 取消（往后全部取消）
 * @returns {number[]} 需要跟着改的下标（不含 pos 自己）
 */
export function storyCascadeTargets(stepCount, pos, on) {
  const n = Number(stepCount);
  const p = Number(pos);
  const out = [];
  if (!Number.isInteger(n) || !Number.isInteger(p) || p < 0 || p >= n) return out;
  if (on) {
    for (let i = 0; i < p; i++) out.push(i);
  } else {
    for (let i = p + 1; i < n; i++) out.push(i);
  }
  return out;
}

/**
 * 把一步剧情的地图点位**按地图分组**（纯函数）。
 *
 * 用户 2026-11-20：「如果某个剧情任务是同个物品多个刷新点，直接显示全部的刷新点，
 * 而不是一个点一个定位」。所以一个按钮 = 一张图 + 这张图上的全部点位。
 *
 * 数据里两种情况都有：一步最多 7 个点（Boreas 交液压油），也可能跨 4 张图
 * （「了解在塔科夫四处留下奇特符号的神秘人士」是 海关/森林/海岸线/储备站）。
 *
 * @param {Array<object>} maps 步骤的 maps 数组（每项至少带 mapId）
 * @returns {Array<[string, object[]]>} [[mapId, points], ...]，按首次出现顺序
 */
export function storyPointGroups(maps) {
  const byMap = new Map();
  for (const m of Array.isArray(maps) ? maps : []) {
    if (!m || !m.mapId) continue;
    if (!byMap.has(m.mapId)) byMap.set(m.mapId, []);
    byMap.get(m.mapId).push(m);
  }
  return [...byMap.entries()];
}

// 截图是“当前正在做”的证据。只匹配本章可见步骤的完整标题，不沿用手动勾选的级联写法。
function storyShotText(text) {
  return String(text || '').normalize('NFKC').toLowerCase()
    .replace(/\s*\(?\d+\s*\/\s*\d+\)?\s*$/, '').replace(/[^\p{L}\p{N}]/gu, '');
}

function storyShotChapter(group, sl, steps, checked, choices) {
  const positions = text => steps.flatMap((s, i) => storyShotText(s.title) === storyShotText(text) ? [i] : []);
  const hits = group.main.map(positions);
  group.targets = hits.map(p => p.length === 1 ? p[0] + 1 : null);
  group.candidates = [];
  if (!hits.some(p => p.length === 1)) return '没有唯一匹配的主要目标，请手动核对剧情页。';
  // 多图或并行目标只推到最早一条之前。即使某个标题重复，也不能越过它的第一次出现。
  const boundary = Math.min(...hits.flat());
  const variants = sl.variants || [];
  if (group.main.some((text, i) => !hits[i].length && variants.some(v =>
    v.steps.some(s => storyShotText(s.title) === storyShotText(text))))) return '目标与当前路线冲突，请核对分支。';
  // 部分路线还依赖其他章节的选择，例如「门票」。只要还有兼容但未确定的分支，就不跨过分岔点。
  const pending = variants.filter(v => Object.entries(v.when || {}).every(([k, value]) =>
    !choices[k] || choices[k] === value) && Object.keys(v.when || {}).some(k => !choices[k]));
  for (let i = 0; i <= boundary; i++) {
    const step = steps[i];
    const choice = choices[`${step.sourceStoryId || sl.id}:${step.objId}`];
    if (step.kind === 'choice' && (!variants.length || !step.options?.some(o => o.value === choice))) {
      return '请先在剧情页确认分支，再识别后续目标。';
    }
    if (pending.some(v => v.steps[i]?.objId !== step.objId)) return '前置路线尚未确定，请先核对关联章节的选择。';
  }
  if (steps.slice(boundary).some(s => checked.has(`${sl.id}:${s.objId}`))) {
    return '已有进度达到或超过截图目标，保留现状。';
  }
  const optional = new Set(group.optional.flatMap(positions));
  for (const [i, step] of steps.slice(0, boundary).entries()) {
    const key = `${sl.id}:${step.objId}`;
    if (step.kind === 'choice' || step.kind === 'optional' || step.optional || optional.has(i) ||
        !/^[a-f0-9]{24}$/i.test(step.objId) || checked.has(key)) continue;
    group.candidates.push({ key, number: i + 1, title: step.title });
  }
  return group.candidates.length ? '' : '没有需要补记的前置步骤。';
}

function goalSignature(text) {
  const value = storyShotText(text).replace(/^[回口](?=和|与|把)/, '');
  const talk = value.match(/^(?:和|与)([a-z]+)(?:对话|交谈)$/);
  if (talk) return 'talk:' + talk[1];
  const cash = value.match(/^把现金交给([a-z]+)(?:\d+卢布)?$/);
  if (cash) return 'cash:' + cash[1];
  const exit = value.match(/^(?:以幸存状态撤离|幸存并从)(.+?)(?:撤离)?或(?:前往|进入)\1(\d+)次$/);
  if (exit) return 'survive:' + exit[1] + ':' + exit[2];
  return 'text:' + value;
}

function explicitStoryShotChapter(group, sl, steps, checked) {
  const suggestions = new Map();
  const protectedSteps = new Set();
  const matchable = row => {
    const signature = goalSignature(row.text);
    return row.text ? steps.flatMap((step, i) => goalSignature(step.title) === signature
      ? [{ number: i + 1, title: step.title }] : []) : [];
  };
  for (const row of group.rows) {
    row.matches = matchable(row);
    if (row.type !== 'main' || row.status !== 'checked') {
      for (const match of row.matches) protectedSteps.add(match.number);
      continue;
    }
    if (row.matches.length !== 1) continue;
    const { number, title } = row.matches[0];
    const step = steps[number - 1];
    const key = `${sl.id}:${step.objId}`;
    if (step.kind === 'choice' || step.kind === 'optional' || step.optional ||
        !/^[a-f0-9]{24}$/i.test(step.objId) || checked.has(key)) continue;
    suggestions.set(number, { number, title, key });
  }
  group.candidates = [...suggestions.values()].filter(row => !protectedSteps.has(row.number))
    .sort((a, b) => a.number - b.number);
  return group.candidates.length ? '' : '没有需要补记的已勾选主要目标。';
}

/** 由调用方传入与剧情页完全相同的可见步骤。跨图只合并同章证据，绝不借用另一张图的章名。 */
export function buildStoryShotPlan(shots, { storylines, visibleSteps, checked, choices, mode }) {
  const chapters = new Map(), skipped = [];
  for (const [i, shot] of shots.entries()) {
    const titles = new Set(shot.titles.map(storyShotText));
    const matches = storylines.filter(s => titles.has(storyShotText(s.name)));
    if (shot.mode && shot.mode !== mode) { skipped.push(`第 ${i + 1} 张模式不符`); continue; }
    if (matches.length !== 1) { skipped.push(`第 ${i + 1} 张无法确定章节`); continue; }
    const sl = matches[0];
    if (!chapters.has(sl)) chapters.set(sl, { name: sl.name, main: [], optional: [] });
    const group = chapters.get(sl);
    if (Array.isArray(shot.rows)) {
      group.rows ||= [];
      for (const row of shot.rows) {
        if (!group.rows.some(existing => existing.type === row.type && existing.status === row.status &&
            existing.text === row.text)) group.rows.push({ ...row });
      }
    }
    for (const type of ['main', 'optional']) {
      for (const text of shot[type]) if (!group[type].includes(text)) group[type].push(text);
    }
  }
  for (const [sl, group] of chapters) {
    const steps = visibleSteps(sl);
    group.reason = group.rows ? explicitStoryShotChapter(group, sl, steps, checked)
      : storyShotChapter(group, sl, steps, checked, choices);
  }
  return { mode, groups: [...chapters.values()], skipped, choices: { ...choices }, checked: new Set(checked) };
}

/** 只返回用户勾选且仍可新增的键。核对期间切线、清档、改进度都需要重新核对。 */
function checkStorySnapshot(plan, { progressMode, checked, choices }) {
  if (plan.mode !== progressMode || !['regular', 'pve', 'pvps'].includes(progressMode)) throw new Error('游戏模式已改变');
  if (plan.checked.size !== checked.size || [...plan.checked].some(k => !checked.has(k)) ||
      Object.keys(choices).length !== Object.keys(plan.choices).length ||
      Object.keys(plan.choices).some(k => plan.choices[k] !== choices[k])) {
    throw new Error('剧情进度或分支已变化，请取消后重新识别');
  }
}

export function storyShotAdditions(plan, selected, state) {
  checkStorySnapshot(plan, state);
  return plan.groups.flatMap(g => g.candidates.map(c => c.key)).filter(k => selected.has(k) && !state.checked.has(k));
}

// 始终操作发起保存时那份集合，等待 IPC 期间切换角色也不会改到新角色。
async function writeStoryKeys(checked, keys, add, persist) {
  const update = on => { for (const key of keys) on ? checked.add(key) : checked.delete(key); };
  update(add);
  try { await persist(); }
  catch (error) { update(!add); throw error; }
}

export async function applyStoryShot(plan, selected, state, persist) {
  const keys = [...new Set(storyShotAdditions(plan, selected, state))];
  if (!keys.length) return null;
  const change = { mode: plan.mode, keys, checked: new Set([...plan.checked, ...keys]), choices: { ...plan.choices } };
  await writeStoryKeys(state.checked, keys, true, persist);
  return change;
}

export async function undoStoryShot(change, state, persist) {
  checkStorySnapshot(change, state);
  await writeStoryKeys(state.checked, change.keys, false, persist);
}
