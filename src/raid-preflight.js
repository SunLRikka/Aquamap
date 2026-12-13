'use strict';

// MatchingCompleted 与加载地图的日志并不总相邻。只为本次有效匹配生成一次核对机会。
function createRaidPreflight(now = Date.now) {
  let matchedAt = 0, pending = null;
  function reset() { matchedAt = 0; pending = null; }
  function feed(event, mapId) {
    const time = now();
    if (pending && time >= pending.until) reset();
    if (!Number.isFinite(event.ts) || Math.abs(time - event.ts) > 60_000) return pending;
    if (['profile-selected', 'game-starting', 'game-started', 'reconnect', 'transit', 'matching-start'].includes(event.type)) reset();
    if (event.type === 'matching-completed' && !pending) matchedAt = event.ts;
    if (['scene-preset', 'network-game-create'].includes(event.type) && mapId) {
      if (pending && pending.mapId !== mapId) reset();
      if (matchedAt && time - matchedAt < 180_000) {
        pending = { mapId, id: matchedAt, until: time + 90_000 };
        matchedAt = 0;
      }
    }
    return pending;
  }
  return { reset, feed };
}
module.exports = { createRaidPreflight };
