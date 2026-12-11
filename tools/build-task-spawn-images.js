'use strict';

// node tools/build-task-spawn-images.js [--write] [--cache=build/wiki-fieldfix]
// Task guide links supply marker IDs. The independently calibrated map supplies
// their coordinates, so guide order and task-spot order never enter the match.
const fs = require('node:fs');
const path = require('node:path');
const { parseMapConfig, calibrate, floorMappings } = require('./fetch-wiki-markers');
const { projectWikiPoint } = require('./calibrate-wiki-markers');
const { applyQuestsOverlay } = require('../src/quests-data');

const data = path.resolve(__dirname, '../data');
const readData = file => JSON.parse(fs.readFileSync(path.join(data, file), 'utf8'));
const base = 'https://www.eftarkov.com';
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const maxDistance = 3;
const minSeparation = 1;

function guideMarkers(guideHtml = '') {
  const links = [...(guideHtml || '').matchAll(/<a data-map="([a-f0-9]{24})" data-marker="([a-f0-9]{24})"[^>]*>/g)];
  return links.map(([, mapId, markerId]) => ({ mapId, markerId }));
}

function inExtent(extent, point) {
  return point.y >= extent.height[0] && point.y <= extent.height[1] && (!extent.bounds?.length || extent.bounds.some(([[x1, z1], [x2, z2]]) =>
    point.x >= Math.min(x1, x2) && point.x <= Math.max(x1, x2) &&
    point.z >= Math.min(z1, z2) && point.z <= Math.max(z1, z2)));
}

function onMarkerFloor(detail, marker, point) {
  const floor = floorMappings[detail.id]?.[String(marker.floor_key)];
  if (!floor) return false;
  if (floor.layer === '__base__') return (detail.layers || []).every(layer => layer.svgLayer === '__base__');
  const layer = detail.layers?.find(layer => layer.svgLayer === floor.layer);
  if (layer?.extents?.length) return layer.extents.some(extent => inExtent(extent, point));
  const hasUpperFloor = detail.layers?.some(layer => layer.extents?.some(extent => inExtent(extent, point)));
  return !hasUpperFloor && (floor.localY || Math.abs(point.y - floor.y) <= 2.5);
}

function unambiguous(candidates) {
  const [first, second] = candidates.sort((a, b) => a.distance - b.distance);
  return first && first.distance <= maxDistance && (!second || second.distance > maxDistance || second.distance - first.distance >= minSeparation) ? first : null;
}

function matchTaskPoints(spots, markers, detail) {
  const hits = [];
  const compatible = (spot, marker) => onMarkerFloor(detail, marker.source, spot.point);
  for (const marker of markers) {
    const best = unambiguous(spots.filter(spot => compatible(spot, marker))
      .map(spot => ({ spot, distance: distance(spot.point, marker.world) })));
    if (!best) continue;
    const reverse = unambiguous(markers.filter(candidate => compatible(best.spot, candidate))
      .map(candidate => ({ candidate, distance: distance(best.spot.point, candidate.world) })));
    if (reverse?.candidate === marker) hits.push({ ...best, marker });
  }
  return hits;
}

async function mapData(detail, cache) {
  const file = cache && path.resolve(cache, `map-${detail.id}.html`);
  let html;
  if (file && fs.existsSync(file)) {
    html = fs.readFileSync(file, 'utf8');
  } else {
    const response = await fetch(`${base}/map/${detail.id}`, {
      headers: { 'user-agent': 'AquaMap/2.5 (+https://github.com/Watermiao1/Aquamap; open-source offline companion)' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    html = await response.text();
    if (file) fs.writeFileSync(file, html);
  }
  const config = parseMapConfig(html);
  const { transform } = calibrate(detail, config);
  return { markers: new Map(config.markers.map(marker => [marker.id, marker])), transform };
}

async function main() {
  const { taskSpawnKey } = await import('../renderer/common/fieldfix-contract.js');
  const quests = readData('quests-dump.json');
  applyQuestsOverlay(quests, data);
  const guides = readData('task-guides.json').guides;
  const maps = readData('maps-dump.json').maps.map(row => row.detail);
  const cache = process.argv.find(arg => arg.startsWith('--cache='))?.slice(8);
  if (cache) fs.mkdirSync(cache, { recursive: true });
  const work = new Map();
  for (const task of quests.tasks) {
    const links = guideMarkers(guides[task.id]?.guideHtml);
    const spots = task.objectives.flatMap(objective => (objective.spots || []).map(point => ({ objective, point })));
    for (const mapId of new Set(spots.map(spot => spot.point.map))) {
      if (!links.some(link => link.mapId === mapId)) continue;
      if (!work.has(mapId)) work.set(mapId, []);
      work.get(mapId).push({ task, spots: spots.filter(spot => spot.point.map === mapId), links: links.filter(link => link.mapId === mapId) });
    }
  }
  const files = new Set(fs.readdirSync(path.join(data, 'task-shots')));
  const points = new Map();
  const gapMaps = [];
  for (const [mapId, rows] of work) {
    const detail = maps.find(map => map.id === mapId);
    if (!detail || !floorMappings[mapId]) {
      gapMaps.push({ mapId, reason: 'no Wiki floor mapping' });
      continue;
    }
    try {
      const { markers, transform } = await mapData(detail, cache);
      for (const { task, spots, links } of rows) {
        const candidates = [];
        for (const link of new Map(links.map(link => [link.markerId, link])).values()) {
          const marker = markers.get(link.markerId);
          if (marker?.task_id !== task.id || marker.marker_type !== 'point') continue;
          const sourceImages = (marker.image_urls || []).flatMap(url => {
            const match = url.match(/^\/uploads\/infoImg\/([A-Za-z0-9_-]+)\.[a-z]+$/i);
            return match ? [`${match[1]}.webp`] : [];
          });
          const images = [...new Set(sourceImages)].filter(name => files.has(name));
          // Keep image-less markers in the coordinate match so they can still prevent a false positive.
          const world = projectWikiPoint(detail, transform, marker.floor_key, Number(marker.x), Number(marker.y));
          if (Number.isFinite(world.x) && Number.isFinite(world.z)) candidates.push({ source: marker, world, images });
        }
        for (const hit of matchTaskPoints(spots, candidates, detail)) {
          if (!hit.marker.images.length) continue;
          const key = taskSpawnKey(mapId, task.id, hit.spot.objective.id, hit.spot.point);
          points.set(key, { markerId: hit.marker.source.id, images: hit.marker.images });
        }
      }
    } catch (error) {
      gapMaps.push({ mapId, reason: error.message });
    }
  }
  const payload = { source: `${base}/map/<mapId> + ${base}/task/<taskId>`, points: Object.fromEntries([...points].sort(([a], [b]) => a.localeCompare(b))) };
  if (process.argv.includes('--write')) fs.writeFileSync(path.join(data, 'task-spawn-images.json'), JSON.stringify(payload, null, 2) + '\n');
  console.log(JSON.stringify({ points: points.size, tasks: new Set([...points.keys()].map(key => JSON.parse(key)[1])).size, gapMaps }, null, 2));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { guideMarkers, matchTaskPoints };
