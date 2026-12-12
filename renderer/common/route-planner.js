import { factionKind } from './extract-merge.js';
import { EXACT_ROUTE_LIMIT, isRoutePoint } from './route-planner-contract.js';

const distance = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);
const locationKey = ({ x, z, y, floor }) => JSON.stringify([
  x, z, Number.isFinite(y) ? y : null, Number.isFinite(y) ? null : floor ?? null,
]);

function uniquePoints(points, seen = new Set()) {
  return points.filter(point => {
    if (!isRoutePoint(point)) return false;
    const key = typeof point.spawnKey === 'string' && point.spawnKey ? `spawn:${point.spawnKey}` : locationKey(point);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Callers intersect known local and peer extract IDs before passing candidates.
// A supplied status is authoritative, while old static planner callers may omit it.
export function extractForFaction(point, faction) {
  if (!isRoutePoint(point) || point.available === false) return false;
  if (point.status != null && point.status !== 'available') return false;
  const kind = point.group == null ? factionKind(point) : point.group;
  return kind === faction || kind === 'shared'
    || kind === `extract_${faction}` || kind === 'extract_shared';
}

function closestPoint(from, points) {
  let point = null, cost = Infinity;
  for (const candidate of points) {
    const value = distance(from, candidate);
    if (!point || value < cost) {
      point = candidate;
      cost = value;
    }
  }
  return { point, cost: point ? cost : 0 };
}

// Subsets contain only task points. Adding the terminal cost at the end allows
// the same DP to optimize an open path, a fixed end, or the nearest extract.
function heldKarp(distances, startCosts, terminalCosts) {
  const n = startCosts.length;
  const full = (1 << n) - 1;
  const costs = new Float64Array((full + 1) * n).fill(Infinity);
  const previous = new Int8Array(costs.length).fill(-2);
  for (let last = 0; last < n; last++) {
    const cell = (1 << last) * n + last;
    costs[cell] = startCosts[last];
    previous[cell] = -1;
  }
  for (let mask = 1; mask < full; mask++) {
    for (let last = 0; last < n; last++) {
      const cell = mask * n + last;
      if (previous[cell] === -2) continue;
      for (let next = 0; next < n; next++) {
        const bit = 1 << next;
        if (mask & bit) continue;
        const dest = (mask | bit) * n + next;
        const cost = costs[cell] + distances[last][next];
        if (previous[dest] !== -2 && cost >= costs[dest]) continue;
        costs[dest] = cost;
        previous[dest] = last;
      }
    }
  }
  let last = 0;
  for (let i = 1; i < n; i++) {
    if (costs[full * n + i] + terminalCosts[i] < costs[full * n + last] + terminalCosts[last]) last = i;
  }
  const order = [];
  for (let mask = full; last >= 0;) {
    order.push(last);
    const prev = previous[mask * n + last];
    mask ^= 1 << last;
    last = prev;
  }
  return order.reverse();
}

function nearestNeighbor2Opt(distances, startCosts, terminalCosts) {
  const n = startCosts.length;
  const visited = new Uint8Array(n);
  const order = [];
  for (let step = 0; step < n; step++) {
    const costs = step === 0 ? startCosts : distances[order[step - 1]];
    let next = -1;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && (next < 0 || costs[i] < costs[next])) next = i;
    }
    order.push(next);
    visited[next] = 1;
  }

  // A reversal keeps the internal lengths unchanged. The last boundary may
  // instead be a fixed endpoint or a different nearest extract after reversal.
  // Bound the scans to keep large selections responsive in the renderer.
  for (let pass = 0; pass < Math.min(n, 32); pass++) {
    let bestGain = 1e-9, bestLeft = -1, bestRight = -1;
    for (let left = 0; left < n - 1; left++) {
      const before = left === 0 ? startCosts : distances[order[left - 1]];
      const first = order[left];
      for (let right = left + 1; right < n; right++) {
        const after = right === n - 1 ? terminalCosts : distances[order[right + 1]];
        const last = order[right];
        const gain = before[first] + after[last] - before[last] - after[first];
        if (gain > bestGain) {
          bestGain = gain;
          bestLeft = left;
          bestRight = right;
        }
      }
    }
    if (bestLeft < 0) break;
    for (let i = bestLeft, j = bestRight; i < j; i++, j--) {
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  return order;
}

/**
 * Route points carry world x/z (required), y, floor, id and label. The first
 * point at identical coordinates and height (or floor if height is unknown)
 * wins. Source order also breaks distance ties consistently.
 *
 * An omitted end selects the closest eligible extract from the final stop.
 * null makes an open route. A point fixes an arbitrary endpoint.
 * Legs report planar metres and signed height change, or null without both heights.
 */
export function planRoute({ start, tasks = [], extracts = [], faction = 'pmc', end } = {}) {
  if (!isRoutePoint(start)) return null;
  const fixed = isRoutePoint(end) ? end : null;
  const seen = new Set([locationKey(start)]);
  if (fixed) seen.add(locationKey(fixed));
  const stops = uniquePoints(Array.isArray(tasks) ? tasks : [], seen);
  const side = String(faction).toLowerCase() === 'scav' ? 'scav' : 'pmc';
  const exits = end === undefined && Array.isArray(extracts)
    ? uniquePoints(extracts.filter(point => extractForFaction(point, side))) : [];
  const terminalFrom = from => fixed ? { point: fixed, cost: distance(from, fixed) } : closestPoint(from, exits);
  const exact = stops.length <= EXACT_ROUTE_LIMIT;
  let ordered = [], lastExit;
  if (stops.length) {
    const terminals = stops.map(terminalFrom);
    const terminalCosts = terminals.map(({ cost }) => cost);
    const startCosts = stops.map(point => distance(start, point));
    const distances = stops.map(a => stops.map(b => distance(a, b)));
    const order = (exact ? heldKarp : nearestNeighbor2Opt)(distances, startCosts, terminalCosts);
    ordered = order.map(i => stops[i]);
    lastExit = terminals[order.at(-1)].point;
  } else {
    lastExit = terminalFrom(start).point;
  }

  const points = [start, ...ordered];
  if (lastExit) {
    if (locationKey(lastExit) !== locationKey(points.at(-1))) points.push(lastExit);
    else if (points.at(-1).spawnKey) points.push(lastExit);
    else if (points.length > 1) points[points.length - 1] = lastExit;
  }
  const legs = points.slice(1).map((to, i) => {
    const from = points[i];
    const heightDelta = Number.isFinite(from.y) && Number.isFinite(to.y) ? to.y - from.y : null;
    return { from, to, distance: distance(from, to), heightDelta };
  });
  return {
    points, tasks: ordered, end: lastExit, legs,
    totalDistance: legs.reduce((total, leg) => total + leg.distance, 0),
    method: exact ? 'exact' : 'heuristic',
  };
}
