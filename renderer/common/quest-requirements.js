import { traderDisplayName } from './trader-order.js';

const LL_LABELS = [null, 'I', 'II', 'III', '👑'];
const stateLabels = { done: '已完成', active: '进行中', locked: '未解锁', met: '已满足', missing: '未满足' };
const hasTask = (ids, id) => ids instanceof Set ? ids.has(id) : ids?.includes(id) === true;

export function questRequirementModel(task, { tasksById, tradersById, checkedTaskIds, doneTaskIds, playerStatus,
  mode, communityNames } = {}) {
  const prerequisites = [];
  for (const id of new Set(task.requires || [])) {
    const prerequisite = tasksById?.get(id);
    if (!prerequisite) continue;
    const state = hasTask(doneTaskIds, id) ? 'done' : hasTask(checkedTaskIds, id) ? 'active' : 'locked';
    prerequisites.push({ id, label: prerequisite.name || prerequisite.nameEn || id, state });
  }
  const requirements = [];
  if (Number.isInteger(task.level) && task.level > 0) {
    const current = playerStatus?.pmcLevel;
    requirements.push({ label: `等级 ${current ?? '—'}/${task.level}`, state: current >= task.level ? 'met' : 'missing' });
  }
  for (const { traderId, level } of task.traderLevelsByMode?.[mode === 'pve' ? 'pve' : 'regular'] || []) {
    if (!LL_LABELS[level]) continue;
    const trader = tradersById?.get(traderId);
    const name = traderDisplayName(trader, communityNames) || globalThis.AquaDisplayNames.traderName(traderId, '未知商人', communityNames);
    const current = playerStatus?.traders?.[traderId]?.level;
    requirements.push({ traderId, label: `${name} ${LL_LABELS[current] ?? '—'}/${LL_LABELS[level]}`,
      title: `${name}，当前 ${LL_LABELS[current] ? `${current} 级` : '未录入'}，要求 ${level} 级`,
      state: current >= level ? 'met' : 'missing' });
  }
  return { prerequisites, requirements };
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
    section('任务要求', model.requirements, row => row.traderId && onTrader && (() => onTrader(row.traderId)));
  };
  return panel;
}
