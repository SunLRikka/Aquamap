// 两个地图窗同源。存储变更只刷新显示，绝不会触发房间分享。
export const CALLOUT_STORAGE = 'aquamap:map-callouts:v1';
export const LOCAL_CALLOUT_MAX = 240;
export const ROOM_CALLOUT_MAX = 48;

// Labels have no upstream ID, so scope their identity to the raw label and its original position.
export function mapLandmarkKey(label) {
  let hash = 2166136261;
  for (const ch of JSON.stringify([label.text, label.position, label.bottom, label.top])) {
    hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  }
  return `label-${(hash >>> 0).toString(36)}`;
}

export function calloutFloor(callout, baseLayer, layers) {
  const floor = callout?.floor;
  if (floor === '__base__') return baseLayer;
  if (floor && (floor === baseLayer || layers.some(layer => (layer.svgLayer || layer.name) === floor))) return floor;
  return null;
}

export function normalizeLocalCallout(raw) {
  if (!raw || typeof raw.name !== 'string' || ![raw.x, raw.y, raw.z].every(n => Number.isFinite(n) && Math.abs(n) <= 100000)) return null;
  if (typeof raw.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(raw.id) ||
      typeof raw.map !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.map)) return null;
  const name = raw.name.trim().replace(/\s+/gu, ' ');
  if (!name || Array.from(name).length > 32 || /[\p{Cc}\p{Cf}]/u.test(raw.name)) return null;
  if (raw.floor != null && (typeof raw.floor !== 'string' || !/^[A-Za-z0-9_ -]{1,64}$/.test(raw.floor))) return null;
  if (raw.target != null && (typeof raw.target !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(raw.target))) return null;
  return {
    id: raw.id, map: raw.map, name, x: raw.x, y: raw.y, z: raw.z,
    ...(raw.floor ? { floor: raw.floor } : {}),
    ...(raw.target ? { target: raw.target } : {}),
  };
}

export function readLocalCallouts(storage) {
  try {
    const data = JSON.parse(storage.getItem(CALLOUT_STORAGE));
    const entries = new Map();
    for (const raw of Array.isArray(data) ? data.slice(0, LOCAL_CALLOUT_MAX) : []) {
      const entry = normalizeLocalCallout(raw);
      if (entry) entries.set(entry.id, entry);
    }
    return [...entries.values()];
  } catch { return []; }
}

export function roomCalloutScope(room) {
  return room?.status === 'online' && room.caps?.includes('callouts') && room.hostId && room.hostId === room.self?.id
    ? room.calloutScope || null : null;
}

export async function shareSavedHostCallouts({ scope, ids, getRoom, findLocal, send,
  delay = () => new Promise(resolve => setTimeout(resolve, 125)) }) {
  // Leave headroom under the server limit of 12 writes per second for edits.
  for (const id of ids.slice(-ROOM_CALLOUT_MAX)) {
    const room = getRoom();
    if (roomCalloutScope(room) !== scope) break;
    const shared = room.callouts || [];
    if (shared.length >= ROOM_CALLOUT_MAX) break;
    const entry = findLocal(id);
    if (!entry || shared.some(row => row.id === id)) continue;
    try { if (!await send(scope, { op: 'set', callout: entry })) break; }
    catch { break; }
    await delay();
  }
}

export function visibleCallouts(local, room, mapId, showHostCallouts = true) {
  const own = local.filter(entry => entry.map === mapId);
  const seen = new Set(own.map(entry => entry.id));
  const localTargets = new Set(own.filter(entry => entry.target).map(entry => entry.target));
  const scope = roomCalloutScope(room);
  const host = showHostCallouts !== false && room?.status === 'online' && room.hostId && room.caps?.includes('callouts')
    ? (room.callouts || []).filter(entry => entry.map === mapId && !localTargets.has(entry.target) && (!scope || !seen.has(entry.id))) : [];
  return [...own.map(entry => ({ ...entry, origin: 'local' })), ...host.map(entry => ({ ...entry, origin: 'host' }))];
}
