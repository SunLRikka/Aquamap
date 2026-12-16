'use strict';

/**
 * 任务进度按游戏模式分开存（PVP / PVE / PVPS 是三份独立存档）。
 *
 * 用户原话（2026-11-12）："还有，PVPS，PVP，PVE的任务和藏身处等级分开处理"。
 *
 * **为什么必须分开**：三套模式是三个角色。赛季角色的任务勾选和常规角色毫无关系；
 * PVE 的角色更是另一套进度。混在一起的表现是：
 *   - 在 PVE 里勾了/做完了任务，切回 PVP 也画成"已勾选 / 已完成"；
 *   - 在 PVP 里取消勾选，PVE 那边也一起没了；
 *   - 藏身处等级同理（PVE 的藏身处是另起炉灶的）。
 *
 * 存储形状（settings.quests.byMode）：
 *   { regular: { checked, done, doneSkip, ignored, failed?, hiddenObjectives, completedObjectives, objectiveSubmittedCounts? }, pve: {...}, pvps: {...} }
 * UI 偏好（面板开合、筛选、透明度、任务线视图…）**不**在这里 —— 那些跟进度无关，共用一份。
 *
 * 这个文件是纯函数：渲染层拿它把配置读成 Set、把 Set 写回配置；主进程那边对应的
 * 是 src/game-mode.js 的 questSlice()/hideoutSlice()（CJS，只读）。
 */

/** 三个模式键（顺序 = 界面按钮顺序，和 src/game-mode.js 的 MODES 一致） */
export const QUEST_MODES = ['regular', 'pve', 'pvps'];

/** 认不出的模式一律当 regular（和 modeLabel() 的兜底一致） */
export function normMode(mode) {
  return QUEST_MODES.includes(String(mode)) ? String(mode) : 'regular';
}

/** 一份空的进度（六个集合都是数组，方便直接序列化） */
export function emptyProgress() {
  return { checked: [], done: [], doneSkip: [], ignored: [], completedObjectives: [], hiddenObjectives: [] };
}

/** 某个模式的进度 -> Set（渲染层用 Set 做增删查） */
export function progressOf(questsCfg, mode) {
  const byMode = (questsCfg && questsCfg.byMode) || {};
  const raw = (byMode[normMode(mode)] && typeof byMode[normMode(mode)] === 'object') ? byMode[normMode(mode)] : {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  // 旧版 ignored 混有手动放弃和失败，无法可靠区分。保留原清单及顺序，不猜测失败。
  const ignored = new Set(arr(raw.ignored));
  const done = new Set(arr(raw.done));
  const failed = new Set(arr(raw.failed).filter(id => typeof id === 'string' && id && !ignored.has(id) && !done.has(id)));
  return {
    checked: new Set(arr(raw.checked).filter(id => !failed.has(id))),
    done,
    doneSkip: new Set(arr(raw.doneSkip)),
    conflictFailed: new Set(arr(raw.conflictFailed)),
    ignored, failed,
    completedObjectives: new Set(arr(raw.completedObjectives)),
    objectiveSubmittedCounts: new Map(Object.entries(raw.objectiveSubmittedCounts || {})
      .filter(([id, count]) => id && Number.isSafeInteger(count) && count > 0)),
    hiddenObjectives: new Set(arr(Array.isArray(raw.hiddenObjectives) ? raw.hiddenObjectives : questsCfg?.hiddenObjectives)),
  };
}

/** 三个模式各读一份（initQuests 用） */
export function loadProgressByMode(questsCfg) {
  const out = {};
  for (const m of QUEST_MODES) out[m] = progressOf(questsCfg, m);
  return out;
}

/** Set 们 -> 配置里的数组形状（存盘用；三个模式都要带上，否则主进程那份会被整体替换掉） */
export function serializeByMode(byMode) {
  const out = {};
  for (const m of QUEST_MODES) {
    const p = (byMode && byMode[m]) || {};
    const arr = (s) => (s && typeof s.forEach === 'function' ? [...s] : []);
    out[m] = { checked: arr(p.checked), done: arr(p.done), doneSkip: arr(p.doneSkip), ignored: arr(p.ignored), completedObjectives: arr(p.completedObjectives), hiddenObjectives: arr(p.hiddenObjectives) };
    if (p.failed?.size) out[m].failed = arr(p.failed);
    if (p.conflictFailed?.size) out[m].conflictFailed = arr(p.conflictFailed);
    if (p.objectiveSubmittedCounts?.size) {
      out[m].objectiveSubmittedCounts = Object.fromEntries(p.objectiveSubmittedCounts);
    }
  }
  return out;
}

export function reconcileQuestConflicts(progress, conflicts, known) {
  const { done, checked, failed, ignored, conflictFailed } = progress;
  const blocked = new Set();
  for (const id of done) {
    if (!known.has(id)) continue;
    for (const peer of conflicts[id] || []) {
      if (known.has(peer) && !done.has(peer) && !ignored.has(peer)) blocked.add(peer);
    }
  }
  let changed = false;
  for (const id of conflictFailed) {
    if (blocked.has(id)) continue;
    failed.delete(id);
    conflictFailed.delete(id);
    changed = true;
  }
  for (const id of blocked) {
    changed = checked.delete(id) || changed;
    if (!failed.has(id)) {
      failed.add(id);
      conflictFailed.add(id);
      changed = true;
    }
  }
  return changed;
}

/** 雷达/主地图只关心"这个模式下勾了哪些任务" */
export function checkedOf(questsCfg, mode) {
  const byMode = (questsCfg && questsCfg.byMode) || {};
  const raw = byMode[normMode(mode)];
  return Array.isArray(raw && raw.checked) ? raw.checked : [];
}

/** 地图与携带聚合共用：完成目标与隐藏点都退出地点显示。 */
export function suppressedObjectives(progress) {
  return new Set([...(progress?.hiddenObjectives || []), ...(progress?.completedObjectives || [])]);
}

/** 旧版只存了整项目标的勾选。整项完成优先，部分数量只接受目标范围内的整数。 */
export function objectiveCount(progress, objective) {
  const { id, count = 1 } = objective;
  if (progress.completedObjectives.has(id)) return count;
  const n = progress.objectiveSubmittedCounts.get(id);
  return Number.isSafeInteger(n) && n > 0 && n < count ? n : 0;
}

/** 数量和整项勾选共用一份状态，供地图目标与收集面板串行保存，失败时两者一起回退。 */
export async function saveObjectiveCount(progress, objective, value, persist, prerequisites = []) {
  const { id, count: total = 1 } = objective;
  const n = typeof value === 'boolean' ? (value ? total : 0) : value;
  if (!id || !Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(n) || n < 0 || n > total) {
    throw new RangeError('无效的目标数量');
  }
  const { completedObjectives: done, objectiveSubmittedCounts: counts } = progress;
  const completedIds = n === total ? [id, ...prerequisites.map(pickup => pickup.id)] : [];
  const changed = new Set([id, ...completedIds]);
  const previous = [...changed].map(key => ({ key, completed: done.has(key), partial: counts.get(key) }));
  done.delete(id);
  for (const key of completedIds) {
    done.add(key);
    counts.delete(key);
  }
  if (n > 0 && n < total) counts.set(id, n);
  else counts.delete(id);
  try {
    await persist();
  } catch (error) {
    for (const { key, completed, partial } of previous) {
      if (completed) done.add(key);
      else done.delete(key);
      if (partial !== undefined) counts.set(key, partial);
      else counts.delete(key);
    }
    throw error;
  }
}
