'use strict';

// The game can write loading and matching lines again before publishing the
// network identity. Hold those lines while a raid is active.
function createRaidContinuity() {
  let active = false;
  let identity = {};
  let sessionChanged = false;
  let reconnectAt = null;
  let reconnectConfirmed = false;
  let pendingMatch = null;
  let pendingScene = null;
  let startedAt = null;

  function clear() {
    active = false;
    identity = {};
    sessionChanged = false;
    reconnectAt = null;
    reconnectConfirmed = false;
    pendingMatch = null;
    pendingScene = null;
    startedAt = null;
  }

  function nextRaid(event) {
    const match = pendingMatch;
    const scene = pendingScene;
    clear();
    return [{ type: 'profile-selected', ts: event.ts }, match, scene, event].filter(Boolean);
  }

  return {
    sessionChanged() {
      sessionChanged = active;
      return active;
    },

    feed(event) {
      const { type, ts, raidIdentity } = event;
      const reconnecting = reconnectAt !== null && (!Number.isFinite(ts) || ts - reconnectAt <= 90_000);
      const connection = type === 'network-game-create' || type === 'reconnect';
      if (active && Number.isFinite(startedAt) && Number.isFinite(ts) && ts < startedAt) return [];

      if (active && connection) {
        const field = ['sid', 'shortId'].find(key => identity[key] && raidIdentity?.[key]);
        const same = field && identity[field] === raidIdentity[field];
        if (same || (!field && (type === 'reconnect' || reconnecting))) {
          identity = { ...identity, ...raidIdentity };
          if (type === 'reconnect') reconnectAt = Number.isFinite(ts) ? ts : Date.now();
          if (type === 'reconnect' && (field || raidIdentity)) reconnectConfirmed = true;
          if (field || raidIdentity) sessionChanged = false;
          pendingMatch = pendingScene = null;
          return [];
        }
        if (field || pendingMatch || pendingScene) {
          const events = nextRaid(event);
          identity = raidIdentity || {};
          return events;
        }
        identity = { ...identity, ...raidIdentity };
        return [];
      }

      if (active && (type === 'matching-start' || type === 'matching-completed')) {
        if (!pendingMatch || type === 'matching-completed') pendingMatch = event;
        return [];
      }
      if (active && type === 'scene-preset') {
        pendingScene = event;
        return [];
      }
      if (active && (sessionChanged || reconnecting) && type === 'session-mode') return [];
      if (active && type === 'profile-selected' && (sessionChanged || (reconnecting && !reconnectConfirmed))) return [];
      const enteredRaid = type === 'game-spawned' || type === 'game-started';
      if (active && enteredRaid && !reconnecting && (pendingMatch || pendingScene)) {
        const events = nextRaid(event);
        active = true;
        startedAt = ts;
        return events;
      }
      if (active && reconnecting && type === 'game-spawned') return [];
      if (type === 'game-started') {
        reconnectAt = null;
        reconnectConfirmed = false;
        sessionChanged = false;
        pendingMatch = pendingScene = null;
      }
      if (enteredRaid) {
        if (!active) startedAt = ts;
        active = true;
      }
      if (connection && raidIdentity) identity = { ...identity, ...raidIdentity };
      if (type === 'profile-selected' || type === 'transit') clear();
      return [event];
    },
  };
}

module.exports = { createRaidContinuity };
