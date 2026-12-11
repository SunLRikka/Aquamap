import { floorAtPoint, floorLabel } from './floor-names.js';
import { isRoutePoint } from './route-planner-contract.js';

const ARRIVAL_METERS = 7;
const ARRIVAL_HEIGHT = 3;
const BASE_FLOOR = '__base__';

export function routeFloorKey(detail, point) {
  const layers = detail?.layers || [];
  const { floor, y, x, z } = point;
  if (floor) {
    if (floor === BASE_FLOOR || floor === detail?.svgLayer) return BASE_FLOOR;
    const layer = layers.find(layer => [layer.name, layer.svgLayer, floorLabel(layer.name)].includes(floor));
    if (layer) return layer.svgLayer === detail?.svgLayer ? BASE_FLOOR : layer.svgLayer || layer.name;
  }
  if (!Number.isFinite(y)) return null;
  const layer = floorAtPoint(layers, x, z, y);
  return layer && layer.svgLayer !== detail?.svgLayer ? layer.svgLayer || layer.name : BASE_FLOOR;
}

function describeFloor(detail, point, targetFloor, heightDelta) {
  if (targetFloor != null && (targetFloor !== BASE_FLOOR || detail?.layers?.length)) {
    const layer = detail?.layers?.find(layer => layer.svgLayer === targetFloor || layer.name === targetFloor);
    return floorLabel(targetFloor === BASE_FLOOR ? detail?.svgLayer || '地面层' : layer?.name || targetFloor);
  }
  if (!Number.isFinite(point.y) || !(Math.abs(heightDelta) > ARRIVAL_HEIGHT)) return '';
  return `${heightDelta > 0 ? '上' : '下'}${Math.round(Math.abs(heightDelta))} 米`;
}

export function radarZoomMultiplier({ enabled, defaultZoom, indoorZoom, detail, position, next, nearbyPoints = [] } = {}) {
  if (enabled !== true || !isRoutePoint(position)) return null;
  const valid = (value, fallback) => {
    const parsed = value === '' || value == null ? NaN : Number(value);
    return Number.isFinite(parsed) ? Math.min(4, Math.max(0.5, parsed)) : fallback;
  };
  const floor = routeFloorKey(detail, position);
  const closeToTarget = next?.meters <= 22 && (!next.vertical || next.meters <= 8);
  const closeSpots = new Set();
  for (const point of nearbyPoints) {
    if (!isRoutePoint(point) || Math.hypot(point.x - position.x, point.z - position.z) > 24) continue;
    const pointFloor = routeFloorKey(detail, point);
    if (floor != null && pointFloor != null && floor !== pointFloor) continue;
    closeSpots.add(JSON.stringify([point.x, point.z, point.y]));
    if (closeSpots.size >= 2) break;
  }
  return (floor != null && floor !== BASE_FLOOR) || closeToTarget || closeSpots.size >= 2
    ? valid(indoorZoom, 1.65) : valid(defaultZoom, 1);
}

export function createRadarRouteTracker({ manual = false } = {}) {
  let key = null;
  let index = 0;
  return {
    update({ mapId, route, position, detail }) {
      const active = mapId && mapId === route?.mapId && Array.isArray(route.points)
        && route.points.length && route.points.every(isRoutePoint);
      const nextKey = active ? JSON.stringify([mapId, route.points]) : null;
      if (key !== nextKey) {
        key = nextKey;
        index = 0;
      }
      if (!active || !isRoutePoint(position)) return null;
      const playerFloor = routeFloorKey(detail, position);
      if (manual) index = 1;
      while (index < route.points.length) {
        const point = route.points[index];
        const meters = Math.hypot(point.x - position.x, point.z - position.z);
        const heightDelta = Number.isFinite(point.y) && Number.isFinite(position.y) ? point.y - position.y : null;
        const targetFloor = routeFloorKey(detail, point);
        const differentFloor = playerFloor != null && targetFloor != null && playerFloor !== targetFloor;
        if (!manual && meters <= ARRIVAL_METERS && !differentFloor && (heightDelta == null || Math.abs(heightDelta) <= ARRIVAL_HEIGHT)) {
          index++;
          continue;
        }
        return { index, point, meters, floor: describeFloor(detail, point, targetFloor, heightDelta),
          vertical: heightDelta != null && Math.abs(heightDelta) > ARRIVAL_HEIGHT ? Math.sign(heightDelta) : 0 };
      }
      return null;
    },
  };
}

export function radarScreenPoint(point, proj, viewport, width, height) {
  const p = proj.project(point.x, point.z);
  const dx = (p.x - viewport.cx) * viewport.scale;
  const dy = (p.y - viewport.cy) * viewport.scale;
  const cos = Math.cos(viewport.rot), sin = Math.sin(viewport.rot);
  return { x: width / 2 + dx * cos - dy * sin, y: height / 2 + dx * sin + dy * cos };
}

// Clamp along the center-to-target ray so the arrow and target share a bearing.
export function radarEdge(target, width, height, square, margin = 14) {
  const cx = width / 2, cy = height / 2;
  const dx = target.x - cx, dy = target.y - cy;
  const halfW = Math.max(1, cx - margin), halfH = Math.max(1, cy - margin);
  const ratio = square
    ? Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH)
    : Math.hypot(dx, dy) / Math.min(halfW, halfH);
  const factor = Math.max(1, ratio);
  return {
    x: cx + dx / factor,
    y: cy + dy / factor,
    offscreen: ratio > 1,
    heading: Math.atan2(dy, dx) * 180 / Math.PI,
  };
}

/** Serialize map loads and coalesce their pending updates to the latest complete state. */
export function createRadarStateReceiver(apply, onError) {
  let pending = null;
  let running = false;
  let config;
  return async state => {
    if (!state) return;
    if (state.config !== undefined) config = state.config;
    pending = state.config === undefined ? { ...state, config } : state;
    if (running) return;
    running = true;
    try {
      while (pending) {
        const next = pending;
        pending = null;
        try {
          await apply(next, () => pending != null);
        } catch (error) {
          onError(error);
        }
      }
    } finally {
      running = false;
    }
  };
}
