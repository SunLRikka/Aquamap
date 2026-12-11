import './player-state.js';

const { TRADER_IDS, missingUnlocks, hasKnownTaskUnlock } = globalThis.AquaPlayerState;

export function unlockContext(context, modules = []) {
  const hideoutLevels = { ...context?.hideoutLevels };
  // Player progress stores normalized names. Recipes use upstream module IDs.
  for (const { id, normalizedName } of modules) {
    if (id && normalizedName && Object.hasOwn(hideoutLevels, normalizedName)) hideoutLevels[id] = hideoutLevels[normalizedName];
  }
  return { ...context, hideoutLevels, doneTaskIds: new Set(context?.doneTaskIds || []) };
}

export function traderIdFor(value) {
  return TRADER_IDS[String(value ?? '').toLowerCase()] || value;
}

export function offerMissingUnlocks(kind, row, context) {
  if (!context) return [{ type: 'progress-unknown' }];
  if (kind === 'craft') {
    const missing = missingUnlocks(row, context);
    if (!row.stationId || !Number.isInteger(row.level) || row.level < 1 || !hasKnownTaskUnlock(row)) {
      missing.unshift({ type: 'offer-unknown' });
    }
    return missing;
  }
  const traderId = traderIdFor(kind === 'barter' ? row.traderId || row.trader : row.t);
  const level = row.level;
  const validLevel = Number.isInteger(level) && level >= 1 && level <= 4;
  const missing = missingUnlocks({ traderId, level: validLevel ? level : undefined, taskUnlock: row.taskUnlock }, context);
  if (!traderId || !validLevel || !hasKnownTaskUnlock(row)) {
    missing.unshift({ type: 'offer-unknown' });
  }
  return missing;
}

// Only replace cash quotes belonging to the bundled economy snapshot. Normal
// refreshes already carry their own price and requirements together.
export function cashOfferSnapshotFor(snapshot, economy, mode) {
  if (!snapshot || snapshot.schemaVersion !== 1 || !snapshot.economyFetchedAt ||
      snapshot.economyFetchedAt !== economy?.fetchedAt || !Array.isArray(snapshot.traders) || !snapshot.byMode?.[mode]) return null;
  return { fetchedAt: snapshot.fetchedAt, traders: snapshot.traders, items: snapshot.byMode[mode] };
}

export function cashOffersFor(item, nativeOffers, snapshot) {
  if (!snapshot) return nativeOffers;
  return (snapshot.items[item.id] || []).map(row => {
    const offer = { t: snapshot.traders[row[0]], p: row[1], level: row[2] };
    if (row.length >= 4) offer.taskUnlock = row[3];
    return offer;
  });
}

export function selectCashOffer(buys, context, onlyUnlocked) {
  let best = null;
  for (const offer of buys || []) {
    if (!offer?.t || !Number.isFinite(offer.p) || offer.p <= 0) continue;
    if (best && offer.p > best.offer.p) continue;
    const missing = offerMissingUnlocks('cash', offer, context);
    if (onlyUnlocked && missing.length) continue;
    if (!best || offer.p < best.offer.p || missing.length < best.missing.length) best = { offer, missing };
  }
  return best;
}
