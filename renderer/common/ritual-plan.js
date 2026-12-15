'use strict';
(function (publish) {
  const api = publish();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.AquaRitualPlan = api;
})(function () {
  const MAX_ITEMS = 5;
  const INCOMPATIBLE_TYPES = new Set(['keys', 'poster', 'quest', 'currency']);
  const normalizeThreshold = value => Math.max(10000, Math.min(2000000, Math.round(Number(value) || 400000)));
  const normalizeLimit = value => Math.max(1, Math.min(MAX_ITEMS, Math.round(Number(value) || MAX_ITEMS)));

  function normalizeRitualPresets(value) {
    const presets = new Map();
    if (!Array.isArray(value)) return [];
    for (const row of value) {
      if (presets.size >= 50) break;
      if (typeof row?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id) || presets.has(row.id)) continue;
      const name = typeof row.name === 'string' ? row.name.trim().slice(0, 60) : '';
      if (!name || !Array.isArray(row.items) || !row.items.length || row.items.length > MAX_ITEMS) continue;
      const limit = normalizeLimit(row.limit);
      const items = new Map();
      let quantity = 0;
      for (const entry of row.items) {
        const { itemId, count } = entry || {};
        if (typeof itemId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(itemId)
          || !Number.isInteger(count) || count < 1 || items.has(itemId)) break;
        quantity += count;
        items.set(itemId, { itemId, count });
      }
      if (items.size !== row.items.length || quantity > limit) continue;
      presets.set(row.id, { id: row.id, name, threshold: normalizeThreshold(row.threshold), limit, items: [...items.values()] });
    }
    return [...presets.values()];
  }

  function quote(item, mode, pmcLevel) {
    if (!item) return { reason: '物品资料已缺失' };
    const record = item.p?.[mode];
    const base = Number(record?.base);
    const validPrice = n => Number.isSafeInteger(n) && n > 0;
    const cost = [record?.last, record?.avg].find(validPrice);
    const minFlea = item.minFlea;
    const row = { id: item.id, name: item.name || item.nameEn || item.id, icon: item.icon, base, cost,
      offers: record?.offers ?? null };
    if (item.canSacrifice === false || item.propsType === 'ItemPropertiesKey' || item.types?.some(type => INCOMPATIBLE_TYPES.has(type))) {
      return { ...row, base: 0, incompatible: true, reason: '不可用于仪式圈' };
    }
    if (!Number.isInteger(minFlea) || minFlea < 0) return { ...row, reason: '跳蚤解锁等级未知' };
    if (minFlea > 0 && !(pmcLevel >= minFlea)) return { ...row, reason: `跳蚤需要 PMC Lv ${minFlea}` };
    if (item.types?.includes('noFlea') || item.fleaAllowed === false || !validPrice(base) || !validPrice(cost)
      || (row.offers != null && !validPrice(row.offers))) {
      return { ...row, reason: '当前模式无跳蚤报价' };
    }
    return row;
  }

  function summarize(items, threshold) {
    const baseSum = items.reduce((sum, item) => sum + (Number.isFinite(item.base) ? item.base * item.count : 0), 0);
    const costSum = items.some(item => item.reason) ? null : items.reduce((sum, item) => sum + item.cost * item.count, 0);
    return { items, baseSum, costSum, over: baseSum - threshold, qty: items.reduce((sum, item) => sum + item.count, 0) };
  }

  function priceRitualPreset(preset, itemById, mode, pmcLevel) {
    return summarize(preset.items.map(({ itemId, count }) => ({ name: itemId, ...quote(itemById.get(itemId), mode, pmcLevel), id: itemId, count })), preset.threshold);
  }

  function planRitual({ items, mode, pmcLevel, threshold, limit, excluded = new Set() }) {
    threshold = normalizeThreshold(threshold);
    limit = normalizeLimit(limit);
    const candidates = [];
    for (const item of items) {
      if (!item?.id || excluded.has(item.id)) continue;
      const row = quote(item, mode, pmcLevel);
      if (row.reason || row.cost < row.base * .10 || (row.offers != null && row.offers < 5)) continue;
      candidates.push(row);
    }
    // Per count, keep only states that improve either cost or actual base value.
    // As each candidate is visited, ascending counts permit repeated copies.
    // There is no price rounding at the boundary (notably for 350,001 ₽).
    candidates.sort((a, b) => a.cost / a.base - b.cost / b.base);
    const fronts = Array.from({ length: limit + 1 }, () => []);
    fronts[0] = [{ base: 0, cost: 0 }];
    let best;
    for (const item of candidates) {
      for (let count = 1; count <= limit; count++) {
        const previous = fronts[count - 1];
        const existing = fronts[count];
        const next = [];
        let i = 0, j = 0, cheapest = best?.cost ?? Infinity;
        while (i < existing.length || j < previous.length) {
          const a = existing[i], b = previous[j];
          if (b && (!a || b.base + item.base > a.base || (b.base + item.base === a.base && b.cost + item.cost < a.cost))) {
            j++;
            const base = b.base + item.base, cost = b.cost + item.cost;
            if (cost >= cheapest) continue;
            const state = { base, cost, item, prior: b };
            cheapest = cost;
            if (base >= threshold) best = state;
            else if (count < limit) next.push(state);
          } else {
            i++;
            if (a.cost >= cheapest) continue;
            cheapest = a.cost;
            next.push(a);
          }
        }
        fronts[count] = next;
      }
    }
    if (!best) return null;
    const plan = new Map();
    for (let entry = best; entry?.item; entry = entry.prior) {
      const row = plan.get(entry.item.id) || { ...entry.item, count: 0 };
      row.count++;
      plan.set(row.id, row);
    }
    return summarize([...plan.values()].sort((a, b) => b.cost * b.count - a.cost * a.count), threshold);
  }

  return { MAX_ITEMS, normalizeLimit, normalizeThreshold, normalizeRitualPresets, planRitual, priceRitualPreset };
});
