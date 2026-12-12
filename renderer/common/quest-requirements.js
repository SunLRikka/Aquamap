import { traderDisplayName } from './trader-order.js';
import * as playerStateModule from './player-state.js';

const { TRADER_IDS } = globalThis.AquaPlayerState || playerStateModule.default;
const crownIds = Object.entries(TRADER_IDS).filter(([name]) => !['ref', 'fence'].includes(name)).map(([, id]) => id);

const LL_LABELS = [null, 'I', 'II', 'III', '👑'];
const stateLabels = { done: '已完成', active: '进行中', locked: '未解锁', met: '已满足', missing: '未满足', unknown: '游戏内核对' };
const hasTask = (ids, id) => ids instanceof Set ? ids.has(id) : ids?.includes(id) === true;

export function questRequirementModel(task, { tasksById, tradersById, checkedTaskIds, doneTaskIds, playerStatus,
  mode, communityNames } = {}) {
  const wiki = task.wikiRequirements;
  const prerequisites = [];
  const requiredTasks = new Map((task.requires || []).map(id => [id, false]));
  for (const { id, accepted } of wiki?.prerequisites || []) requiredTasks.set(id, accepted);
  for (const [id, accepted] of requiredTasks) {
    const prerequisite = tasksById?.get(id);
    if (!prerequisite) continue;
    const state = hasTask(doneTaskIds, id) ? 'done' : hasTask(checkedTaskIds, id) ? 'active' : 'locked';
    const label = prerequisite.name || prerequisite.nameEn || id;
    prerequisites.push({ id, label: accepted ? '接取 ' + label : label, state,
      ...(accepted && state === 'active' ? { accepted: true } : {}) });
  }
  const requirements = [];
  const level = task.level > 0 ? task.level : wiki?.level;
  if (Number.isInteger(level) && level > 0) {
    const current = playerStatus?.pmcLevel;
    requirements.push({ label: `等级 ${current ?? '—'}/${level}`, state: current >= level ? 'met' : 'missing' });
  }
  const nameOf = id => traderDisplayName(tradersById?.get(id), communityNames)
    || globalThis.AquaDisplayNames.traderName(id, '未知商人', communityNames);
  const traderStatus = playerStatus?.traders;
  const levels = new Map();
  const modeLevels = task.traderLevelsByMode?.[mode === 'pve' ? 'pve' : 'regular'] || [];
  for (const { traderId, level } of [...modeLevels, ...wiki?.traderLevels || []]) {
    if (LL_LABELS[level]) levels.set(traderId, Math.max(level, levels.get(traderId) || 0));
  }
  if (wiki?.crown) {
    const missing = crownIds.filter(id => traderStatus?.[id]?.level !== 4);
    requirements.push({ label: '全商人 👑（除竞技场裁判）',
      title: missing.length ? `还需达到皇冠：${missing.map(nameOf).join('、')}` : crownIds.map(nameOf).join('、'),
      state: missing.length ? 'missing' : 'met' });
    for (const id of crownIds) levels.delete(id);
  }
  for (const [traderId, level] of levels) {
    const name = nameOf(traderId);
    const current = traderStatus?.[traderId]?.level;
    requirements.push({ traderId, label: `${name} ${LL_LABELS[current] ?? '—'}/${LL_LABELS[level]}`,
      title: `${name}，当前 ${LL_LABELS[current] ? `${current} 级` : '未录入'}，要求 ${level} 级`,
      state: current >= level ? 'met' : 'missing' });
  }
  if (wiki?.standing) {
    const { traderId, min, max } = wiki.standing;
    const current = traderStatus?.[traderId]?.standing;
    const target = min ?? max;
    const label = `${nameOf(traderId)}好感 ${min == null ? '≤' : '≥'} ${target.toFixed(1)}`;
    const met = Number.isFinite(current) && (min == null ? current <= max : current >= min);
    requirements.push({ traderId, label, title: `${label} · 当前 ${current ?? '—'}`, state: met ? 'met' : 'missing' });
  }
  if (wiki?.any) {
    const { traderId, options } = wiki.any;
    const done = [...doneTaskIds || []].map(id => tasksById?.get(id))
      .filter(candidate => candidate && candidate.id !== task.id && candidate.trader === traderId);
    for (const option of options) {
      const { tier, count, faction } = option;
      const completed = done.filter(candidate => candidate.wikiRequirements?.tier === tier).length;
      const state = completed >= count ? 'met' : 'missing';
      requirements.push({ traderId, tier, state, alternative: true, label:
        `${faction ? faction + '：' : ''}完成任意 ${count} 个${nameOf(traderId)} LL${tier} 任务（${completed}/${count}）` });
    }
  }
  for (const label of wiki?.notes || []) requirements.push({ label, state: 'unknown' });
  return { prerequisites, requirements };
}

export function isQuestAvailable(task, context) {
  if (hasTask(context.checkedTaskIds, task.id)) return true;
  const { prerequisites, requirements } = questRequirementModel(task, context);
  const alternatives = requirements.filter(row => row.alternative);
  return prerequisites.every(row => row.state === 'done' || row.accepted)
    && requirements.every(row => row.alternative || row.state === 'met' || row.state === 'unknown')
    && (!alternatives.length || alternatives.some(row => row.state === 'met'));
}

export function createQuestRequirementPanel(doc, task, { onTask, onTrader } = {}) {
  const panel = doc.createElement('div');
  panel.className = 'quest-requirements';
  let previous = '';
  function section(title, rows, actionFor) {
    if (!rows.length) return;
    const group = doc.createElement('section');
    const heading = doc.createElement('h5');
    heading.textContent = title;
    const list = doc.createElement('ul');
    for (const row of rows) {
      const item = doc.createElement('li');
      const action = actionFor(row);
      const label = doc.createElement(action ? 'button' : 'span');
      label.textContent = row.label;
      label.className = `qr-status qr-${row.state}`;
      label.title = `${row.title || row.label} · ${stateLabels[row.state]}`;
      label.setAttribute('aria-label', label.title);
      if (action) {
        label.type = 'button';
        label.addEventListener('click', event => {
          event.stopPropagation();
          action();
        });
      }
      item.append(label);
      list.append(item);
    }
    group.append(heading, list);
    panel.append(group);
  }
  panel.refreshRequirements = context => {
    const model = questRequirementModel(task, context);
    const signature = JSON.stringify(model);
    if (signature === previous) return;
    previous = signature;
    panel.replaceChildren();
    panel.hidden = !model.prerequisites.length && !model.requirements.length;
    section('前置任务', model.prerequisites, row => onTask && (() => onTask(row.id)));
    section('任务要求', model.requirements, row =>
      row.traderId && onTrader && (!row.tier || row.state === 'missing') && (() => onTrader(row.traderId, row.tier)));
  };
  return panel;
}
