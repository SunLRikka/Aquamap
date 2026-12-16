'use strict';

const { isMode, MODES } = require('./game-mode');
const isTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
const isLevel = value => Number.isSafeInteger(value) && value > 0;

function withActive(state, activeId) {
  const active = state.history.find(record => record.id === activeId);
  return { ...state, activeId: active?.id ?? null, prestigeLevel: active?.level ?? 0,
    cutoffTime: active?.cutoffTime ?? null };
}

function loadPrestigeByMode(saved, legacy) {
  return Object.fromEntries(MODES.map(mode => {
    const raw = saved?.[mode];
    const cutoff = Number(legacy?.[mode]);
    const activeId = raw ? raw.activeId : isTime(cutoff) ? 'legacy' : null;
    const history = Array.isArray(raw?.history)
      ? raw.history.filter(record => record && typeof record.id === 'string' && isTime(record.cutoffTime)
        && isTime(record.createdAt) && isLevel(record.level))
      : activeId === 'legacy' && isTime(cutoff) ? [{ id: 'legacy', level: 1, cutoffTime: cutoff, createdAt: cutoff }] : [];
    const state = { history, logPolicy: 'after-cutoff', storyNeedsRebuild: raw ? raw.storyNeedsRebuild === true : Boolean(activeId) };
    return [mode, withActive(state, activeId)];
  }));
}

function updatePrestige(state, request, now) {
  const { action, id } = request;
  const record = state.history.find(entry => entry.id === id);
  let next = state;
  if (action === 'create' || action === 'edit') {
    const { level, cutoffTime } = request;
    if (!isLevel(level)) throw new Error('请输入大于 0 的整数档位。');
    if (!isTime(cutoffTime)) throw new Error('请选择有效的转生时间。');
    const note = typeof request.note === 'string' ? request.note.trim().slice(0, 240) : '';
    if (action === 'create') {
      if (record || typeof id !== 'string' || !isTime(now)) throw new Error('无法创建转生记录。');
      next = withActive({ ...state, history: [...state.history, { id, level, cutoffTime, createdAt: now, note }] }, id);
    } else {
      if (!record) throw new Error('转生记录已不存在。');
      next = withActive({ ...state, history: state.history.map(entry =>
        entry === record ? { ...entry, level, cutoffTime, note } : entry) }, state.activeId);
    }
  } else if (action === 'activate') {
    if (id !== null && !record) throw new Error('转生记录已不存在。');
    next = withActive(state, id);
  } else if (action === 'remove') {
    if (!record) throw new Error('转生记录已不存在。');
    const history = state.history.filter(entry => entry !== record);
    const fallback = [...history].sort((a, b) => b.cutoffTime - a.cutoffTime || b.createdAt - a.createdAt)[0];
    next = withActive({ ...state, history }, state.activeId === id ? fallback?.id : state.activeId);
  } else if (action !== 'rebuild-story' || !state.storyNeedsRebuild || !state.cutoffTime) {
    throw new Error('该操作不可用。');
  }
  const resetQuests = state.cutoffTime !== next.cutoffTime;
  const resetStory = resetQuests || action === 'rebuild-story';
  if (resetStory) next = { ...next, storyNeedsRebuild: false };
  return { next, resetQuests, resetStory };
}

function resetPrestigeProgress(settings, mode, { resetQuests, resetStory }, currentMode) {
  if (!isMode(mode)) throw new Error('模式不合法。');
  if (resetQuests) {
    settings.quests = { ...settings.quests, byMode: {
      ...settings.quests?.byMode, [mode]: { hiddenObjectives: [] },
    } };
  }
  if (resetStory) {
    const story = settings.story || {};
    // 旧版单模式存档属于操作前的游戏模式。先迁移再重置，保住其他角色。
    const previous = story.byMode || { [currentMode]: { checked: story.checked, choices: story.choices } };
    const empty = { checked: [], choices: {} };
    settings.story = { ...story, ...(mode === currentMode ? empty : {}), byMode: { ...previous, [mode]: empty } };
  }
}

// 已打开的窗口可能正好把上一世的延迟写入送过来，其他模式和界面选项仍可保存。
function keepCurrentProgress(patch, current, knownEpochs, epochs) {
  if (!patch?.byMode) return patch;
  const byMode = { ...patch.byMode };
  for (const mode of MODES) {
    if ((knownEpochs?.[mode] || 0) === (epochs[mode] || 0)) continue;
    byMode[mode] = current?.byMode?.[mode] || {};
  }
  return { ...patch, byMode };
}

module.exports = { loadPrestigeByMode, updatePrestige, resetPrestigeProgress, keepCurrentProgress };
