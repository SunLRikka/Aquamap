import { DOLL_CATEGORIES } from './fieldfix-contract.js';

// The four accepted item pools in 新起点 (6761f28a022f60bb320f3e95).
// The later prestige variants use a subset of these four pools.
const ITEM_GROUPS = [
  [
    '655c652d60d0ac437100fed7',
    '6841b6b674a3c16f5e03d653',
    '68f11224197b61ffe703b16f',
    '68f26161b84c6e1f8a09d001',
    '68f26124b84c6e1f8a09cfff',
    '655c663a6689c676ce57af85',
    '66572b8d80b1cd4b6a67847f',
    '697cddb414e932098005748d',
  ],
  [
    '655c66e40b2de553b618d4b8',
    '655c673673a43e23e857aebd',
    '690c70a2a1461a01d605a1bd',
    '68f260d7b84c6e1f8a09cffd',
    '68f261f6928cd23ddf0471fd',
    '655c67782a1356436041c9c5',
  ],
  [
    '66572c82ad599021091c6118',
    '655c67ab0d37ca5135388f4b',
    '655c669103999d3c810c025b',
    '66572be36a723f7f005a066e',
    '66572cbdad599021091c611a',
  ],
  [
    '68f2608301fb9de974058be6',
    '68f25da3b84c6e1f8a09cffb',
    '68f25faa22c8979ee308f4da',
    '68f25fdf928cd23ddf0471fb',
    '68f25f1201fb9de974058be4',
    '68f25eef19a2b503d70dc291',
    '68f25c64b2b53abd200b954f',
    '68f25f3a5d977110860c3350',
    '68f26063b2b53abd200b9553',
    '68f25eba19a2b503d70dc28f',
    '68f25ce9b2b53abd200b9551',
  ],
];

const OBJECTIVE_ITEM_CATEGORIES = Object.fromEntries(
  ITEM_GROUPS.flatMap((ids, index) => ids.map(id => [id, DOLL_CATEGORIES[index]])),
);

export const DOLL_CATEGORY_BY_ITEM_ID = Object.freeze({
  ...OBJECTIVE_ITEM_CATEGORIES,
  // The Wiki item depicts Wedge. The Icebreaker map and bosses snapshot identify him as a boss.
  '6ad9cf0b5394c084310cac90': 'Boss',
});

export function dollCategoryForObjective(objective) {
  const ids = objective?.itemIds?.length ? objective.itemIds : [objective?.item];
  const category = OBJECTIVE_ITEM_CATEGORIES[ids[0]];
  return DOLL_CATEGORIES.includes(category) && ids.every(id => OBJECTIVE_ITEM_CATEGORIES[id] === category) ? category : null;
}

export function dollCategoriesForPoint(point) {
  const categories = new Set((point?.items || []).map(item => DOLL_CATEGORY_BY_ITEM_ID[item.id]));
  return DOLL_CATEGORIES.filter(category => categories.has(category));
}

// null 是全部，空集合表示已经凑齐或手动全关。地图和图例的定位箭头共用。
export function dollMatches(marker, selection) {
  return selection == null || Boolean(marker.dollCategories?.some(category => selection.has(category)));
}

// 四个声望阶段同名。正在追踪和已接取的任务优先，不跨模式复用进度。
export function dollTask(tasks, requested, checked, done) {
  const candidates = (tasks || []).filter(t => t.name === '新起点' && t.objectives?.some(dollCategoryForObjective));
  return candidates.find(t => t.id === requested) || candidates.find(t => checked?.has(t.id) && !done?.has(t.id))
    || candidates.find(t => !done?.has(t.id)) || candidates.at(-1);
}

export function missingDolls(task, inventory, completed, done) {
  const needed = new Set();
  if (!task || done?.has(task.id)) return needed;
  for (const objective of task.objectives || []) {
    const category = dollCategoryForObjective(objective);
    if (!category || completed?.has(objective.id)) continue;
    // ready 已按本目标汇总所有替代品、战局内获得和已上交数；remaining 是全任务合计，不能用在这里。
    if (!inventory?.some(row => row.objectiveId === objective.id && (row.submitted || row.ready))) needed.add(category);
  }
  return needed;
}
