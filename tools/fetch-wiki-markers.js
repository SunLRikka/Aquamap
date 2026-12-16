'use strict';

// Usage: node tools/fetch-wiki-markers.js [--all|--missing] [--html=<cached page>|--cache=<dir>] [--rooms=<rooms.json>] [--check|--write]
// Optional room source: python tools/fetch-wiki-room-labels.py <cache-dir> (stdout JSON).
// Only calibrated maps with an explicit floor mapping are accepted.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..');
const { affineFit, applyX } = require('./build-coords');
const { regions, projectWikiPoint, projectRoomPoint, recordAudit } = require('./calibrate-wiki-markers');
const source = 'https://www.eftarkov.com/map/';
const origin = new URL(source).origin;
const groundZero = '653e6760052c01c1c805532f';
const factory = '55f2d3fd4bdc2d5f408b4567';
const woods = '5704e3c2d2720bac5b8b4567';
const lighthouse = '5704e4dad2720bb55b8b4567';
const customs = '56f40101d2720b2a4d8b45d6';
const shoreline = '5704e554d2720bac5b8b456e';
const terminal = '65cc8f81a9aac3e77d0cfd3e';
const labyrinth = '6733700029c367a3d40b02af';
const icebreaker = '69af492a4819ea4ba10a69c5';
const addedMaps = [factory, woods, lighthouse, shoreline, terminal, labyrinth, icebreaker];
const floorMappings = {
  [factory]: { '-1': { layer: 'Basement', y: -1.52 }, '1': { layer: 'Ground_Floor', y: 1.45 }, '2': { layer: 'Second_Floor', y: 4.5 }, '3': { layer: 'Third_Floor', y: 9.08 } },
  [woods]: { '-1': { layer: '__base__', y: -13.27 }, '1': { layer: '__base__', localY: true } },
  [lighthouse]: { '-1': { layer: 'Underground_Level', localY: true }, '1': { layer: '__base__', localY: true }, '2': { layer: '__base__', localY: true }, '3': { layer: '__base__', localY: true } },
  [shoreline]: { '1': { layer: 'Ground_Level', localY: true }, '2': { layer: 'Second_Floor', y: 0.14 }, '3': { layer: 'Third_Floor', y: 3.02 } },
  [terminal]: { '1': { layer: 'Ground_Level', y: -59.25 } },
  [labyrinth]: { '1': { layer: '__base__', y: 1.25 } },
  [icebreaker]: { '1': { layer: 'Infirmary', y: 19.46 }, '3': { layer: 'Gym/Canteen', y: 24.84 }, '4': { layer: 'Accommodation (lower)', y: 27.54 }, '9': { layer: 'Bridge', y: 42.2 } },
  '5b0fc42d86f7744a585f9105': { '1': { layer: '__base__', y: 0 } },
  '5714dc692459777137212e12': {
    '-1': { layer: 'Underground_Level', y: -5, extentY: true }, '1': { layer: 'Ground_Level', y: 0 },
    '2': { layer: 'Second_Floor', y: 4, extentY: true }, '3': { layer: 'Third_Floor', y: 8, extentY: true },
    '4': { layer: 'Fourth_Floor', y: 12, extentY: true }, '5': { layer: 'Fifth_Floor', y: 16, extentY: true },
  },
  '56f40101d2720b2a4d8b45d6': { '-1': { layer: 'Underground_Level', y: -4 }, '1': { layer: 'Ground_Level', y: 0 }, '2': { layer: 'Second_Floor', y: 4, extentY: true }, '3': { layer: 'Third_Floor', y: 8, extentY: true } },
  '5714dbc024597771384a510d': { '1': { layer: 'Ground_Level', y: 22.49 }, '2': { layer: 'First_Floor', y: 28.12 }, '3': { layer: 'Second_Floor', y: 37.6 } },
  '5704e5fad2720bc05b8b4567': {
    '-1': { layer: 'Bunkers', y: -5, extentY: true }, '1': { layer: 'Ground_Level', y: 0 },
    '2': { layer: 'Second_Floor', y: 4, extentY: true }, '3': { layer: 'Third_Floor', y: 8, extentY: true },
    '4': { layer: 'Fourth_Floor', y: 12, extentY: true }, '5': { layer: 'Fifth_Floor', y: 16, extentY: true },
  },
  [groundZero]: {
    '-1': { layer: 'Underground_Level', y: 13.5 },
    '1': { layer: 'Ground_Level', y: 24.5 },
    '2': { layer: 'Second_Floor', y: 30.7 },
    '3': { layer: 'Third_Floor', y: 34 },
  },
};


let itemIndex;
function itemById(id) {
  itemIndex ||= new Map(require('../data/economy-dump.json').items.map(item => [item.id, item]));
  return itemIndex.get(id);
}

function httpsUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

function wikiDetails(marker, itemIds) {
  const description = typeof marker.description === 'string' ? marker.description.trim() : '';
  const imageUrl = httpsUrl(marker.image_url, origin) || (Array.isArray(marker.image_urls) ? marker.image_urls.map(url => httpsUrl(url, origin)).find(Boolean) : undefined);
  const unique = [...new Set(itemIds.filter(Boolean))];
  const item = unique.length === 1 ? itemById(unique[0]) : undefined;
  // Multi-item spawns link to their actual source map instead of a single arbitrary item.
  const wikiZh = item ? `${origin}/item/${item.id}` : marker.map_id ? `${source}${marker.map_id}` : undefined;
  const wikiEn = httpsUrl(item?.wiki);
  return { ...(description ? { description } : {}), ...(imageUrl ? { imageUrl } : {}), ...(wikiZh ? { wikiZh } : {}), ...(wikiEn ? { wikiEn } : {}) };
}

function containsPoint(detail, x, z) {
  const [[ax, az], [bx, bz]] = detail.bounds;
  return [x, z].every(Number.isFinite) && x >= Math.min(ax, bx) && x <= Math.max(ax, bx) && z >= Math.min(az, bz) && z <= Math.max(az, bz);
}

function inExtent(extent, x, z) {
  return !extent.bounds?.length || extent.bounds.some(([a, b]) => x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) && z >= Math.min(a[1], b[1]) && z <= Math.max(a[1], b[1]));
}

// Use a representative altitude in the local layer's documented world range.
function extentHeight(detail, floor, x, z) {
  const layer = (detail.layers || []).find(l => (l.svgLayer || l.name) === floor.layer);
  const extent = layer?.extents?.find(e => inExtent(e, x, z) && e.height?.every(Number.isFinite));
  if (!extent) return floor.y;
  const [low, high] = extent.height;
  return floor.y >= low && floor.y <= high ? floor.y : (low + high) / 2;
}

// These are measured door heights in the Customs dorms, with the bounds
// copied from the map's dorms extents. Other buildings retain their own height.
function dormHeight(x, z, floor) {
  return x >= 165 && x <= 243 && z >= 125 && z <= 190 ? ({ '1': 0.91, '2': 3.87, '3': 6.85 })[floor] : undefined;
}

function convertRooms(detail, transform, sourceRooms) {
  const floors = floorMappings[detail.id];
  const ids = new Set();
  return sourceRooms.map(room => {
    const floor = floors[String(room.floor)];
    if (!floor || !room.id || ids.has(room.id) || !(/^[123]\d{2}$/.test(room.name) || ['WC', '\u7ba1\u7406\u5458'].includes(room.name))) throw new Error('Invalid room label: ' + room.id);
    ids.add(room.id);
    const wikiLabelLayout = { angle: room.angle || 0, width: room.width || 4.8 };
    const { x, z, region, labelAngle, labelWidth } = projectRoomPoint(detail, transform, room.floor, room.x, room.y, wikiLabelLayout);
    if (!containsPoint(detail, x, z)) throw new Error('Room outside map: ' + room.id);
    // Shoreline's published first-floor room numbers are the resort rooms.
    const y = detail.id === shoreline && room.floor === '1' ? -2.7 : detail.id === customs ? dormHeight(x, z, room.floor) ?? extentHeight(detail, floor, x, z) : extentHeight(detail, floor, x, z);
    if (!Number.isFinite(y)) throw new Error('Unknown room height: ' + room.id);
    return { id: room.id, name: room.name, position: { x: +x.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3) }, wikiFloorLayer: floor.layer, wikiLabelLayout, ...(region ? { wikiCalibrationRegion: region, labelAngle, labelWidth } : {}) };
  });
}

function parseMapConfig(html) {
  const start = html.indexOf('{"mapId"');
  if (start < 0) throw new Error('Missing map-config');
  return JSON.parse(html.slice(start, html.indexOf('</script>', start)).trim());
}

// The Ground Zero source map has parallel world X/Z axes. Fit the two axes
// independently; held-out locks detect a bad scale or an incorrect anchor.
function linearFit(points, sourceKey, targetKey) {
  const mean = key => points.reduce((sum, p) => sum + p[key], 0) / points.length;
  const mx = mean(sourceKey), my = mean(targetKey);
  const variance = points.reduce((sum, p) => sum + (p[sourceKey] - mx) ** 2, 0);
  if (variance < 1e-9) throw new Error('Degenerate calibration');
  const scale = points.reduce((sum, p) => sum + (p[sourceKey] - mx) * (p[targetKey] - my), 0) / variance;
  return value => my + scale * (value - mx);
}

function fit(points, affine = false) {
  if (affine) {
    const x = affineFit(points, p => p.x), z = affineFit(points, p => p.z);
    if (!x || !z) throw new Error('Degenerate affine calibration');
    return (px, py) => ({ x: applyX(x, px, py), z: applyX(z, px, py) });
  }
  const x = linearFit(points, 'px', 'x');
  const z = linearFit(points, 'py', 'z');
  return (px, py) => ({ x: x(px), z: z(py) });
}

// The newer source drawings have parallel axes. A quarter-turn is needed for
// Factory and the Labyrinth. The Terminal uses an isotropic fit because it
// has only two matched locks and one independent PMC spawn cluster.
// A reflected similarity also accounts for the small rotation of its drawing.
function mapAxisFit(points, id) {
  const mean = key => points.reduce((sum, p) => sum + p[key], 0) / points.length;
  if (id === terminal) {
    const px = mean('px'), py = mean('py'), x = mean('x'), z = mean('z');
    const variance = points.reduce((sum, p) => sum + (p.px - px) ** 2 + (p.py - py) ** 2, 0);
    if (variance < 1e-9) throw new Error('Degenerate calibration');
    const scale = points.reduce((sum, p) => sum - (p.px - px) * (p.x - x) + (p.py - py) * (p.z - z), 0) / variance;
    const rotation = points.reduce((sum, p) => sum + (p.py - py) * (p.x - x) + (p.px - px) * (p.z - z), 0) / variance;
    return (u, v) => ({ x: x - scale * (u - px) + rotation * (v - py), z: z + rotation * (u - px) + scale * (v - py) });
  }
  if (id !== factory && id !== labyrinth) return fit(points);
  const x = linearFit(points, 'py', 'x'), z = linearFit(points, 'px', 'z');
  return (u, v) => ({ x: x(v), z: z(u) });
}

function axisAnchors(detail, config) {
  const anchors = [];
  const add = (marker, position, id, type) => anchors.push({
    id, name: marker.title, type, sourceFloor: String(marker.floor_key),
    px: Number(marker.x), py: Number(marker.y), x: position.x, z: position.z, y: position.y,
  });
  for (const marker of config.markers) {
    if (!marker.key_item_id || !String(marker.category_path).startsWith('可互动')) continue;
    let locks = detail.locks.filter(lock => lock.key?.id === marker.key_item_id);
    if (detail.id === factory && locks.length > 1) {
      const floor = String(marker.floor_key);
      locks = locks.filter(lock => floor === '-1' ? lock.position.y < 0 : floor === '3' ? lock.position.y >= 6 : lock.position.y >= 0 && lock.position.y < 3);
    }
    if (locks.length === 1) add(marker, locks[0].position, marker.id, 'lock');
  }
  if ([factory, woods, labyrinth, icebreaker].includes(detail.id)) {
    for (const marker of config.markers.filter(m => String(m.category_path).startsWith('撤离点'))) {
      const matches = detail.extracts.filter(e => e.name === marker.title);
      if (matches.length === 1 && !anchors.some(p => p.type === 'extract' && p.name === marker.title)) add(marker, matches[0].position, marker.id, 'extract');
    }
  }
  if (detail.id === icebreaker && anchors.length >= 4) {
    const seed = mapAxisFit(anchors, detail.id);
    const used = new Set();
    // The same keycard opens doors on three decks. Match only within the
    // corresponding height interval and require an unambiguous local match.
    const decks = { '3': [22.2, 25.2], '4': [25.3, 28.2], '5': [28.3, 31.3] };
    for (const marker of config.markers.filter(m => m.category_path.startsWith('可互动') && m.key_item_id === '69bb3ec9f609db77390b0e1a')) {
      const range = decks[String(marker.floor_key)];
      if (!range) continue;
      const predicted = seed(Number(marker.x), Number(marker.y));
      const candidates = detail.locks.map((lock, index) => ({ lock, index })).filter(({lock}) => lock.key?.id === marker.key_item_id && lock.position.y >= range[0] && lock.position.y <= range[1]).map(c => ({ ...c, error: Math.hypot(c.lock.position.x - predicted.x, c.lock.position.z - predicted.z) })).sort((a,b) => a.error - b.error);
      if (candidates[0]?.error < 2 && candidates[1]?.error > 3 && !used.has(candidates[0].index)) {
        add(marker, candidates[0].lock.position, marker.id, 'lock');
        used.add(candidates[0].index);
      }
    }
  }
  if (detail.id === labyrinth && anchors.length >= 4) {
    // Alarm switches are a distinctive repeated feature. Require one-to-one
    // nearest matches within 2 m and at least 5 m separation from alternatives.
    const seed = mapAxisFit(anchors, detail.id);
    const used = new Set();
    for (const marker of config.markers.filter(m => m.title === '关闭中心区警报')) {
      const predicted = seed(Number(marker.x), Number(marker.y));
      const candidates = detail.switches.filter(s => s.name === 'Alarm Switch').map(s => ({ s, error: Math.hypot(s.position.x - predicted.x, s.position.z - predicted.z) })).sort((a,b) => a.error - b.error);
      if (candidates[0]?.error < 2 && candidates[1]?.error > 5 && !used.has(candidates[0].s.id)) {
        add(marker, candidates[0].s.position, marker.id, 'alarm-switch');
        used.add(candidates[0].s.id);
      }
    }
  }
  if (detail.id === terminal) {
    const sourceSpawns = config.markers.filter(m => m.category_path === '出生点 - PMC');
    const spawns = detail.spawns.filter(p => p.sides?.includes('pmc'));
    if (sourceSpawns.length === 1 && spawns.length >= 2) {
      const centroid = Object.fromEntries(['x', 'y', 'z'].map(k => [k, spawns.reduce((sum, s) => sum + s.position[k], 0) / spawns.length]));
      if (spawns.every(s => Math.hypot(s.position.x - centroid.x, s.position.z - centroid.z) < 3)) add(sourceSpawns[0], centroid, sourceSpawns[0].id, 'spawn-centroid');
    }
  }
  return anchors;
}

function calibrateAxes(detail, config) {
  const candidates = axisAnchors(detail, config);
  const min = detail.id === terminal ? 3 : detail.id === labyrinth || detail.id === icebreaker ? 4 : detail.id === woods ? 6 : detail.id === factory ? 5 : Math.ceil(candidates.length * 0.75);
  const maxError = 3;
  const predict = points => mapAxisFit(points, detail.id);
  const errorAt = (point, transform) => {
    const world = transform(point.px, point.py);
    return Math.hypot(world.x - point.x, world.z - point.z);
  };
  let anchors = candidates.slice();
  let validation;
  while (anchors.length >= min) {
    validation = anchors.map((point, i) => ({ ...point, error: errorAt(point, predict(anchors.filter((_, j) => i !== j))) }));
    if (validation.every(p => Number.isFinite(p.error) && p.error <= maxError)) break;
    const worst = validation.reduce((a, b) => a.error > b.error ? a : b);
    anchors = anchors.filter(p => p.id !== worst.id);
  }
  if (anchors.length < min || anchors.filter(p => p.type === 'lock').length < 2) throw new Error('Insufficient consistent axis anchors');
  const transform = predict(anchors);
  const rejected = candidates.filter(p => !anchors.includes(p)).map(p => ({ ...p, error: errorAt(p, transform) }));
  return { transform, validation, candidateCount: candidates.length, rejected, maxError, method: detail.id === terminal ? 'reflected-similarity' : 'parallel-axis' };
}

function calibrate(detail, config) {
  if (addedMaps.includes(detail.id)) return calibrateAxes(detail, config);
  let anchors = [];
  for (const marker of config.markers || []) {
    if (!marker.key_item_id || !String(marker.category_path).startsWith('可互动')) continue;
    const locks = (detail.locks || []).filter(lock => lock.key?.id === marker.key_item_id);
    if (locks.length !== 1) continue;
    const p = locks[0].position;
    if (!p) continue;
    anchors.push({ id: marker.key_item_id, name: marker.title, px: Number(marker.x), py: Number(marker.y), x: p.x, z: p.z });
  }
  anchors = anchors.filter(p => anchors.filter(q => p.id === q.id).length === 1);
  const affine = detail.id !== groundZero;
  const candidateCount = anchors.length;
  if (anchors.length < (affine ? 5 : 3)) throw new Error('Insufficient distinct lock anchors');
  if (affine) {
    // Deterministic robust affine fit from the existing coordinate builder.
    let best = [];
    for (let i = 0; i < anchors.length; i++) for (let j = i + 1; j < anchors.length; j++) for (let k = j + 1; k < anchors.length; k++) {
      let transform;
      try { transform = fit([anchors[i], anchors[j], anchors[k]], true); } catch { continue; }
      const inliers = anchors.filter(p => { const w = transform(p.px, p.py); return Math.hypot(w.x - p.x, w.z - p.z) <= 3; });
      if (inliers.length > best.length) best = inliers;
    }
    if (best.length < 5 || best.length / candidateCount < 0.75) throw new Error('Insufficient consistent anchors');
    anchors = best;
  }
  const validation = anchors.map((p, i) => {
    const predicted = fit(anchors.filter((_, j) => j !== i), affine)(p.px, p.py);
    return { id: p.id, name: p.name, error: Math.hypot(predicted.x - p.x, predicted.z - p.z) };
  });
  if (validation.some(p => !Number.isFinite(p.error) || p.error > 3)) throw new Error('Calibration rejected: ' + JSON.stringify(validation));
  return { transform: fit(anchors, affine), validation, candidateCount };
}

function convert(detail, config, sourceRooms = [], { dollsOnly = false } = {}) {
  const floors = floorMappings[detail.id];
  if (!floors || config.mapId !== detail.id) throw new Error('Unverified map/floor mapping');
  const dimensions = new Set(config.floors.map(f => f.width + 'x' + f.height));
  if (dimensions.size !== 1) throw new Error('Inconsistent floor dimensions');
  for (const region of regions.filter(r => r.mapId === detail.id)) {
    if (!dimensions.has(region.sourceSize.join('x'))) throw new Error('Regional calibration source dimensions changed: ' + region.id);
  }
  const { transform, validation, candidateCount, rejected, maxError, method } = calibrate(detail, config);
  const existing = new Set();
  const lootLoose = [];
  const references = addedMaps.includes(detail.id) ? axisAnchors(detail, config) : [];
  for (const marker of config.markers) {
    const category = String(marker.category_path);
    const doll = /塔科夫玩偶|限定玩偶刷点/.test(category);
    if (dollsOnly && !doll) continue;
    const extraCategory = detail.id === labyrinth && (category.startsWith('限定玩偶刷点') || category.endsWith('钥匙刷点'));
    if (!category.includes('塔科夫玩偶') && !category.startsWith('钥匙刷新点') && !extraCategory) continue;
    if (marker.marker_type !== 'point' || !marker.id || existing.has(marker.id)) continue;
    const floor = floors[String(marker.floor_key)];
    if (!floor || !['__base__', detail.svgLayer, ...(detail.layers || []).map(l => l.svgLayer || l.name)].includes(floor.layer)) throw new Error('Unknown floor: ' + marker.floor_key);
    const { x, z, region } = projectWikiPoint(detail, transform, marker.floor_key, Number(marker.x), Number(marker.y));
    if (!containsPoint(detail, x, z)) throw new Error('Marker out of bounds: ' + marker.id);
    let itemIds = marker.item_ids_json ? JSON.parse(marker.item_ids_json) : [marker.key_item_id || marker.item_id];
    if (detail.id === icebreaker && !itemIds.some(Boolean)) {
      // The source omits IDs for these categories. Resolve the corresponding
      // exact names from the existing economy snapshot, including its prefix.
      const itemName = category.split(' - ')[1];
      const matches = require('../data/economy-dump.json').items.filter(item => item.name === itemName || item.name === 'RSP-30 ' + itemName);
      if (matches.length !== 1) throw new Error('Unknown source item: ' + category);
      itemIds = [matches[0].id];
    }
    // Outdoor elevations vary by terrain. Use the nearest same-floor lock or
    // extract as a representative height, never claim an exact source height.
    let y = floor.extentY ? extentHeight(detail, floor, x, z) : floor.y;
    if (detail.id === customs) y = dormHeight(x, z, String(marker.floor_key)) ?? y;
    if (floor.localY) {
      const sameFloor = references.filter(p => p.sourceFloor === String(marker.floor_key));
      const reference = sameFloor.length ? sameFloor : references;
      const nearest = reference.reduce((a, b) => Math.hypot(a.x - x, a.z - z) < Math.hypot(b.x - x, b.z - z) ? a : b);
      y = nearest.y;
    }
    existing.add(marker.id);
    lootLoose.push({ id: 'wiki:' + marker.id, name: marker.title, position: { x: +x.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3) }, wikiFloorLayer: floor.layer, wikiSourceFloor: String(marker.floor_key), wikiSourcePosition: { x: Number(marker.x), y: Number(marker.y) }, wikiSourceCategory: category, ...(region ? { wikiCalibrationRegion: region } : {}), wikiDetails: wikiDetails(marker, itemIds), items: [...new Set(itemIds.filter(Boolean))].map(id => ({ id })), highValue: false, source: 'eftarkov.com' });
  }
  return { lootLoose, roomLabels: convertRooms(detail, transform, sourceRooms), validation, candidateCount, rejected, maxError, method };
}

async function main() {
  const check = process.argv.includes('--check');
  const dollsOnly = process.argv.includes('--dolls');
  if (check && process.argv.includes('--write')) throw new Error('--check and --write are mutually exclusive');
  const htmlArg = process.argv.find(a => a.startsWith('--html='));
  const cacheArg = process.argv.find(a => a.startsWith('--cache='));
  const roomsArg = process.argv.find(a => a.startsWith('--rooms='));
  const rooms = roomsArg ? JSON.parse(fs.readFileSync(roomsArg.slice(8), 'utf8').replace(/^\uFEFF/, '')) : {};
  const maps = require('../data/maps-dump.json').maps;
  const output = path.join(root, 'data', 'custom_markers.json');
  const old = fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : { maps: {} };
  const ids = process.argv.includes('--missing') ? addedMaps : dollsOnly || process.argv.includes('--all') ? Object.keys(floorMappings) : [groundZero];
  for (const id of ids) {
    try {
      const config = cacheArg ? JSON.parse(fs.readFileSync(path.join(cacheArg.slice(8), 'map-' + id + '.json'), 'utf8')) : parseMapConfig(htmlArg ? fs.readFileSync(htmlArg.slice(7), 'utf8') : await fetch(source + id, { signal: AbortSignal.timeout(30000) }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }));
      const detail = maps.find(m => m.detail.id === id)?.detail;
      const { lootLoose, roomLabels, validation, candidateCount, rejected, maxError, method } = convert(detail, config, rooms[id] || [], { dollsOnly });
      const previous = old.maps[id] || {};
      if (dollsOnly) {
        const known = new Set((previous.lootLoose || []).map(marker => marker.id));
        const added = lootLoose.filter(marker => !known.has(marker.id));
        if (check) assert.equal(added.length, 0, '缺少玩偶刷点 ' + detail.key);
        console.log(JSON.stringify({ map: detail.key, sourceDolls: lootLoose.length, added: added.length }));
        if (added.length) old.maps[id] = { ...previous, lootLoose: [...(previous.lootLoose || []), ...added] };
        continue;
      }
      const fallbackCount = lootLoose.filter(p => !p.wikiCalibrationRegion).length;
      if (check) {
        assert.deepEqual(lootLoose, previous.lootLoose, 'Marker snapshot mismatch: ' + detail.key);
        if (previous.roomLabels?.length && !rooms[id]) throw new Error('Room source required: ' + detail.key);
        assert.deepEqual(roomLabels, previous.roomLabels || [], 'Room snapshot mismatch: ' + detail.key);
        assert.deepEqual(validation, previous._calibration.validation, 'Fallback controls changed: ' + detail.key);
      }
      console.log(JSON.stringify({ map: detail.name, count: lootLoose.length, fallbackCount, regionalCount: lootLoose.length - fallbackCount, roomCount: roomLabels.length, candidateCount, anchors: validation.length, rmsError: Math.sqrt(validation.reduce((sum, p) => sum + p.error ** 2, 0) / validation.length), maxError: Math.max(...validation.map(p => p.error)), ...(check ? { reproduced: true } : {}) }));
      old.maps[id] = { ...previous, _calibration: { candidateCount, validation, rejected, maxError, method }, lootLoose };
      if (rooms[id]) {
        old.maps[id].roomLabels = roomLabels;
        old.maps[id]._roomLabelsSource = 'eftarkov.com/assets/maps/<mapId>/<floor>.svg — visible floor room text';
      }
    } catch (error) { console.error(id + ': ' + error.message); process.exitCode = 1; }
  }
  if (!process.argv.includes('--write') || process.exitCode) return;
  old.source = source;
  old.fetchedAt = new Date().toISOString();
  if (dollsOnly) {
    fs.writeFileSync(output + '.tmp', JSON.stringify(old, null, 1) + '\n');
    fs.renameSync(output + '.tmp', output);
    return;
  }
  // Data audit is kept beside the overlay so subsequent refreshes preserve the known limitations.
  old._phase6Audit = {
    ...old._phase6Audit,
    roomLabels: 'Customs dorms (reference fdd7d88f-765e-4a12-8ec3-7c6ee6ee76ec.png) and Shoreline resort, visible numeric labels extracted from source floor SVGs; room position is the approximate text centre, height representative of its source floor.',
    limitations: ['World heights are representative where source markers have no Y coordinate.', 'Other local offsets cannot be independently registered without paired map crops.', 'Room numbers outside verified Customs and Shoreline source groups are omitted.', 'Missing Wiki descriptions, images and unambiguous English item links are omitted.'],
  };
  recordAudit(old);
  fs.writeFileSync(output + '.tmp', JSON.stringify(old, null, 1) + '\n');
  fs.renameSync(output + '.tmp', output);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { parseMapConfig, calibrate, convert, floorMappings, mapAxisFit, wikiDetails, convertRooms, extentHeight };
