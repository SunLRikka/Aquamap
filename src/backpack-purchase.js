'use strict';

const { TRADER_IDS, hasKnownTaskUnlock, missingUnlocks } = require('../renderer/common/player-state');
const { formatTraderLevel } = require('../renderer/common/trader-level');

const positive = price => Number.isSafeInteger(price) && price > 0;

function createBackpackPurchaseLookup({ mode, fetchedAt, snapshot, context, traderName, taskName }) {
  const matchingSnapshot = fetchedAt && snapshot?.schemaVersion === 1
    && Array.isArray(snapshot.traders) && snapshot.economyFetchedAt === fetchedAt ? snapshot.byMode?.[mode] : null;
  const { playerStatus } = context;
  const progress = { ...context, doneTaskIds: new Set(context.doneTaskIds) };
  const describe = ({ type, id, level }) => type === 'trader'
    ? traderName(id) + ' 信任度 ' + formatTraderLevel(level) : '任务「' + (taskName(id) || '待确认任务') + '」';

  return item => {
    if (!item) return [];
    const record = item.p?.[mode];
    if (!record) return [];
    const result = [];
    const fleaPrice = record.last;
    const fleaAllowed = !item.types?.includes('noFlea') && item.fleaAllowed !== false;
    if (fleaAllowed && positive(fleaPrice) && (record.offers == null || positive(record.offers))) {
      // 快照的 0 表示无额外物品限制，仍需达到跳蚤市场的基础等级。
      const level = item.minFlea === 0 ? 15 : positive(item.minFlea) ? item.minFlea : null;
      const state = !level || !positive(playerStatus?.pmcLevel) ? 'unknown'
        : playerStatus.pmcLevel < level ? 'locked' : 'available';
      const reason = state === 'locked' ? `需 Lv${level}` : state === 'unknown' && level ? `Lv${level} 可购` : '';
      result.push({ source: 'flea', name: '跳蚤购入', price: fleaPrice, level, state, reason });
    }

    const cash = matchingSnapshot ? (matchingSnapshot[item.id] || []).map(row => ({
      t: snapshot.traders[row[0]], p: row[1], level: row[2], taskUnlock: row[3],
    })) : record.buy || [];
    let cheapest;
    for (const offer of cash) {
      if (!offer?.t || !positive(offer.p) || offer.p > (cheapest?.price ?? Infinity)) continue;
      const traderId = TRADER_IDS[String(offer.t).toLowerCase()] || offer.t;
      const level = offer.level;
      const knownLevel = Number.isInteger(level) && level >= 1 && level <= 4;
      const missing = missingUnlocks({ traderId, level: knownLevel ? level : undefined, taskUnlock: offer.taskUnlock }, progress);
      const known = knownLevel && hasKnownTaskUnlock(offer) && playerStatus?.traders?.[traderId]?.level != null;
      const unmet = missing.filter(gate => gate.type === 'task' || playerStatus?.traders?.[traderId]?.level != null);
      const state = unmet.length ? 'locked' : known ? 'available' : 'unknown';
      if (offer.p === cheapest?.price && (cheapest.state === 'available'
        || (cheapest.state === 'unknown' && state === 'locked'))) continue;
      const reason = unmet.length ? unmet.map(describe).join(' · ') : known ? '' : '购买条件待确认';
      cheapest = { source: 'trader', name: traderName(traderId) + '购入', price: offer.p, state, reason };
    }
    if (cheapest) result.push(cheapest);
    return result;
  };
}

module.exports = { createBackpackPurchaseLookup };
