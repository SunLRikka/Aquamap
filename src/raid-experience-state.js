'use strict';

const ROOM_COLOR = /^#[0-9a-f]{6}$/;
function normalizeTeamColor(value) {
  const color = typeof value === 'string' ? value.toLowerCase() : '';
  return color !== '#00ff00' && ROOM_COLOR.test(color) ? color : null;
}

function normalizePeerColors(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value).slice(0, 256);
  return Object.fromEntries(entries.flatMap(([id, raw]) => {
    const color = normalizeTeamColor(raw);
    return /^[\w.:-]{1,104}$/.test(id) && color ? [[id, color]] : [];
  }));
}

function normalizeLocalRoute(route, mapId) {
  if (!route || !mapId || route.mapId !== mapId || !Array.isArray(route.points)
      || route.points.length < 2 || route.points.length > 128) return null;
  const points = [];
  const worldCoordinate = value => Number.isFinite(value) && Math.abs(value) <= 100_000;
  for (const point of route.points) {
    if (!point || !worldCoordinate(point.x) || !worldCoordinate(point.z)) return null;
    points.push({ x: point.x, z: point.z,
      ...(worldCoordinate(point.y) ? { y: point.y } : {}),
      ...((typeof point.floor === 'string' && point.floor.length <= 24) || Number.isInteger(point.floor) ? { floor: point.floor } : {}),
      ...(typeof point.label === 'string' ? { label: point.label.slice(0, 120) } : {}),
    });
  }
  return { mapId, points };
}

function createDoublePress({ now = Date.now, windowMs = 500, enabled, trigger }) {
  let held = false;
  let first = null;
  return {
    keydown(event = {}) {
      if (held) return;
      held = true;
      if (event.altKey || event.ctrlKey || event.metaKey || !enabled()) { first = null; return; }
      const at = now();
      if (first !== null && at - first <= windowMs) { first = null; trigger(); }
      else first = at;
    },
    keyup() { held = false; },
    reset() { first = null; held = false; },
  };
}

module.exports = { normalizeLocalRoute, normalizeTeamColor, normalizePeerColors, createDoublePress };
