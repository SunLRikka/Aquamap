'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { affineFit, applyX } = require('./build-coords');
const { regions } = require('../data/wiki-marker-calibration.json');

// The renderer stretches the SVG viewBox over the projected map bounds.
// Both calibrated maps have a 180-degree world rotation, so SVG x runs
// towards decreasing world X and SVG y towards increasing world Z.
function svgToWorld(detail, region, [sx, sy]) {
  if (detail.coordinateRotation !== 180) throw new Error('Unexpected map rotation: ' + detail.id);
  const [[x0, z0], [x1, z1]] = detail.bounds;
  const [width, height] = region.viewBox;
  return { x: x0 + sx / width * (x1 - x0), z: z0 + sy / height * (z1 - z0) };
}

function worldToSvg(detail, region, { x, z }) {
  const [[x0, z0], [x1, z1]] = detail.bounds;
  return [(x - x0) / (x1 - x0) * region.viewBox[0], (z - z0) / (z1 - z0) * region.viewBox[1]];
}

function fit(controls) {
  const fx = affineFit(controls, p => p.x);
  const fz = affineFit(controls, p => p.z);
  if (!fx || !fz) throw new Error('Degenerate regional affine');
  return (px, py) => ({ x: applyX(fx, px, py), z: applyX(fz, px, py) });
}

function errorAt(control, transform) {
  const p = transform(control.px, control.py);
  return Math.hypot(p.x - control.x, p.z - control.z);
}

function residuals(errors) {
  return { count: errors.length, rms: Math.sqrt(errors.reduce((sum, x) => sum + x * x, 0) / errors.length), max: Math.max(...errors) };
}

function calibrateRegion(detail, region) {
  const controls = region.controls.map(c => ({ px: c.source[0], py: c.source[1], ...svgToWorld(detail, region, c.base) }));
  if (controls.length < 4) throw new Error('Insufficient regional controls: ' + region.id);
  const transform = fit(controls);
  const training = residuals(controls.map(p => errorAt(p, transform)));
  const leaveOneOut = residuals(controls.map((p, i) => errorAt(p, fit(controls.filter((_, j) => i !== j)))));
  if (!Number.isFinite(leaveOneOut.max) || leaveOneOut.max > 1) throw new Error('Regional calibration rejected: ' + region.id);
  return { transform, controls, training, leaveOneOut };
}

// A single affine can look adequate on its training controls while failing on
// a whole omitted building. Report this cross-region check for maps with
// multiple independently registered areas.
function compareMapRegions(detail) {
  const local = regions.filter(r => r.mapId === detail.id);
  if (local.length < 2) return [];
  const registered = local.map(r => ({ id: r.id, controls: calibrateRegion(detail, r).controls }));
  const combined = fit(registered.flatMap(r => r.controls));
  return registered.map(r => {
    const heldOut = fit(registered.filter(p => p !== r).flatMap(p => p.controls));
    return { id: r.id, combined: residuals(r.controls.map(p => errorAt(p, combined))), heldOut: residuals(r.controls.map(p => errorAt(p, heldOut))) };
  });
}

function regionFor(detail, floor, px, py) {
  return regions.find(r => {
    const [left, top, right, bottom] = r.bounds;
    return detail.id === r.mapId && String(floor) === r.floor && px >= left && px <= right && py >= top && py <= bottom;
  });
}

function projectWikiPoint(detail, fallback, floor, px, py) {
  const region = regionFor(detail, floor, px, py);
  if (!region) return fallback(px, py);
  return { ...calibrateRegion(detail, region).transform(px, py), region: region.id };
}

// Room-only registration. The Customs Wiki dorm border polygons are identical
// on 1F/2F/3F (the base SVG has independently drawn interior groups).
// Shoreline: opposing outer wing extents from Wiki floor 3 path745/path746
// and base Floor-3-W/Floor-3-E. These are extent intersections, not individual
// interior-wall landmarks. The shared footprint is also used for 1F/2F.
const shoreRoomRegion = {
  id: 'shoreline-resort-footprint', mapId: '5704e554d2720bac5b8b456e',
  floor: '3', baseSvg: 'Shoreline.svg', viewBox: [1559.5717, 1032.4935],
  bounds: [700, 280, 940, 385],
  controls: [
    { source: [710.476, 344.23], base: [645, 309.334] },
    { source: [710.476, 377.637], base: [645, 342.651] },
    { source: [805.161, 344.23], base: [739.627, 309.334] },
    { source: [805.161, 377.637], base: [739.627, 342.651] },
    { source: [837.980, 344.23], base: [772.552, 309.368] },
    { source: [837.980, 377.637], base: [772.552, 342.685] },
    { source: [932.597, 344.23], base: [867.168, 309.368] },
    { source: [932.597, 377.637], base: [867.168, 342.685] },
  ],
};
const roomRegions = [regions.find(r => r.id === 'customs-dorms'), shoreRoomRegion];

function roomRegionFor(detail, floor, px, py) {
  if (!['1', '2', '3'].includes(String(floor))) return undefined;
  return roomRegions.find(r => {
    const [left, top, right, bottom] = r.bounds;
    return detail.id === r.mapId && px >= left && px <= right && py >= top && py <= bottom;
  });
}

function projectRoomPoint(detail, fallback, floor, px, py, sourceLayout = {}) {
  const region = roomRegionFor(detail, floor, px, py);
  if (!region) return fallback(px, py);
  const { transform } = calibrateRegion(detail, region);
  const point = transform(px, py);
  const radians = (sourceLayout.angle || 0) * Math.PI / 180;
  const span = sourceLayout.width || 4.8;
  const end = transform(px + Math.cos(radians) * span, py + Math.sin(radians) * span);
  const [a, b] = worldToSvg(detail, region, point);
  const [c, d] = worldToSvg(detail, region, end);
  const angle = Math.atan2(d - b, c - a) * 180 / Math.PI;
  return { ...point, region: region.id,
    labelAngle: +((((angle + 90) % 180 + 180) % 180) - 90).toFixed(2),
    labelWidth: +Math.hypot(end.x-point.x, end.z-point.z).toFixed(3),
  };
}

// Refresh only the calibrated coordinates from the immutable source pixels
// in the existing snapshot. Rooms encode their source pixel in their stable ID.
function updateSnapshot(snapshot, maps, sourceRooms) {
  for (const mapId of new Set(regions.map(r => r.mapId))) {
    const detail = maps.find(m => m.detail.id === mapId).detail;
    const entry = snapshot.maps[mapId];
    for (const marker of entry.lootLoose) {
      const source = marker.wikiSourcePosition;
      const { x, z, region } = projectWikiPoint(detail, () => marker.position, marker.wikiSourceFloor, source.x, source.y);
      if (!region) continue;
      marker.position.x = +x.toFixed(3);
      marker.position.z = +z.toFixed(3);
      delete marker.wikiPositionCorrection;
      marker.wikiCalibrationRegion = region;
    }
  }
  for (const region of roomRegions) {
    const detail = maps.find(m => m.detail.id === region.mapId).detail;
    const entry = snapshot.maps[region.mapId];
    if (sourceRooms?.[region.mapId]) {
      // Reuse the normal import entry point, including floor height validation.
      const { convertRooms } = require('./fetch-wiki-markers');
      entry.roomLabels = convertRooms(detail, () => { throw new Error('Room outside registered region'); }, sourceRooms[region.mapId]);
      continue;
    }
    for (const room of entry.roomLabels || []) {
      const [, , floor, , px, py] = room.id.split(':');
      const projected = projectRoomPoint(detail, () => room.position, floor, Number(px), Number(py), room.wikiLabelLayout);
      if (!projected.region) continue;
      room.position.x = +projected.x.toFixed(3);
      room.position.z = +projected.z.toFixed(3);
      room.wikiCalibrationRegion = projected.region;
      room.labelAngle = projected.labelAngle;
      room.labelWidth = projected.labelWidth;
    }
  }
  recordAudit(snapshot);
  return snapshot;
}

function recordAudit(snapshot) {
  const audit = snapshot._phase6Audit ||= {};
  if (audit.screenshotCorrection) {
    audit.historicalScreenshotCorrection = audit.screenshotCorrection;
    delete audit.screenshotCorrection;
  }
  audit.regionalCalibration = 'Floor 1 wall geometry controls and validation in wiki-marker-calibration.json; regional affine replaces the historical five-marker correction.';
  audit.roomRegistration = 'Customs room-only registration transfers shared floor-1 dorm boundary controls to 2F/3F; Shoreline uses paired 3F wing extents across floors. WC uses visible Wiki text and source room geometry.';
  audit.limitations = [...new Set([...(audit.limitations || []), 'Regional geometry is visually sampled; other floors and in-game spawn locations are unverified.', 'Room fit residuals measure registered footprint, not independent interior-wall or in-game accuracy.'])];
}

// Produce standalone SVGs over the actual Aqua Map base floor. Red denotes
// previous position, cyan the candidate, yellow a registered wall control.
function renderVerification(before, after, maps, output) {
  fs.mkdirSync(output, { recursive: true });
  for (const region of regions) {
    const detail = maps.find(m => m.detail.id === region.mapId).detail;
    const previous = before.maps[region.mapId];
    const candidate = after.maps[region.mapId];
    const oldById = new Map([...previous.lootLoose, ...(previous.roomLabels || [])].map(p => [p.id, p]));
    const points = candidate.lootLoose.filter(p => p.wikiCalibrationRegion === region.id);
    const coords = [...region.controls.map(c => c.base), ...points.map(p => worldToSvg(detail, region, p.position))];
    const xs = coords.map(p => p[0]);
    const ys = coords.map(p => p[1]);
    const left = Math.min(...xs) - 4, top = Math.min(...ys) - 4;
    const width = Math.max(...xs) - left + 4, height = Math.max(...ys) - top + 4;
    const markup = points.map(p => {
      const [a, b] = worldToSvg(detail, region, oldById.get(p.id).position);
      const [x, y] = worldToSvg(detail, region, p.position);
      const label = p.id.startsWith('room:') ? p.name : p.id.slice(-6);
      return `<path d="M${a} ${b}L${x} ${y}" stroke="#fff" stroke-width=".14"/><circle cx="${a}" cy="${b}" r=".55" stroke="#ff4040" fill="none" stroke-width=".25"/><circle cx="${x}" cy="${y}" r=".55" stroke="#00ffff" fill="none" stroke-width=".25"/><text x="${x + .7}" y="${y - .6}" fill="#00ffff" stroke="#111" stroke-width=".12" paint-order="stroke" font-size=".9">${label}</text>`;
    }).join('');
    const controls = region.controls.map(({base: [x, y]}) => `<path d="M${x - .4} ${y}h.8M${x} ${y - .4}v.8" stroke="#ffe54a" stroke-width=".22"/>`).join('');
    const base = fs.readFileSync(path.join(__dirname, '..', 'data', 'maps', region.baseSvg), 'utf8');
    const svg = base.replace(/viewBox="[^"]+"/, `viewBox="${left} ${top} ${width} ${height}"`).replace('<svg ', `<svg width="${width * 10}" height="${height * 10}" `).replace('</svg>', `<style>g[data-layer]:not([data-layer="Ground_Level"]):not([data-keep-with-group="Ground_Level"]){display:none}</style><g>${controls}${markup}</g></svg>`);
    fs.writeFileSync(path.join(output, `${region.id}.svg`), svg);
  }
}

function renderRoomVerification(snapshot, maps, output) {
  for (const region of roomRegions) {
    const detail = maps.find(m => m.detail.id === region.mapId).detail;
    const base = fs.readFileSync(path.join(__dirname, '..', 'data', 'maps', region.baseSvg), 'utf8');
    const rooms = snapshot.maps[region.mapId].roomLabels;
    const coords = rooms.map(p => worldToSvg(detail, region, p.position));
    const xs = coords.map(p => p[0]), ys = coords.map(p => p[1]);
    const left = Math.min(...xs) - 8, top = Math.min(...ys) - 8;
    const width = Math.max(...xs) - left + 8, height = Math.max(...ys) - top + 8;
    for (const floor of ['Ground_Level', 'Second_Floor', 'Third_Floor']) {
      const ground = floor === 'Ground_Level';
      const css = `svg > g[id]:not([id="${floor}"]):not([id="Ground_Level"]){display:none}` +
        (ground ? 'svg > g[data-keep-with-group="Ground_Level"]{display:block!important}' : 'svg > g#Ground_Level{opacity:.28}');
      const markup = rooms.filter(p => p.wikiFloorLayer === floor).map(p => {
        const [x,y] = worldToSvg(detail, region, p.position);
        const font = Math.min(1.6, p.labelWidth / (p.name.length * .65));
        return `<text x="${x}" y="${y}" transform="rotate(${p.labelAngle} ${x} ${y})" text-anchor="middle" dominant-baseline="central" fill="#fff" stroke="#10151c" stroke-width="${font*.12}" paint-order="stroke" font-family="Arial,sans-serif" font-size="${font}">${p.name}</text>`;
      }).join('');
      const svg = base.replace(/viewBox="[^"]+"/, `viewBox="${left} ${top} ${width} ${height}"`).replace('</svg>', `<style>${css}</style><g>${markup}</g></svg>`);
      fs.writeFileSync(path.join(output, `${detail.key}-${floor}-rooms.svg`), svg);
    }
  }
}

function main() {
  const output = process.argv.find(a => a.startsWith('--verify='));
  if (!output) throw new Error('Usage: node tools/calibrate-wiki-markers.js --verify=<output-dir> [--write]');
  const snapshot = path.join(__dirname, '..', 'data', 'custom_markers.json');
  const before = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
  const maps = require('../data/maps-dump.json').maps;
  const roomsArg = process.argv.find(a => a.startsWith('--rooms='));
  const roomSource = roomsArg && JSON.parse(fs.readFileSync(roomsArg.slice(8), 'utf8').replace(/^\uFEFF/, ''));
  const after = updateSnapshot(structuredClone(before), maps, roomSource);
  renderVerification(before, after, maps, output.slice(9));
  renderRoomVerification(after, maps, output.slice(9));
  for (const region of roomRegions) {
    const detail = maps.find(m => m.detail.id === region.mapId).detail;
    const { training, leaveOneOut } = calibrateRegion(detail, region);
    console.log(JSON.stringify({ roomRegion: region.id, training, leaveOneOut }));
  }
  for (const region of regions) {
    const detail = maps.find(m => m.detail.id === region.mapId).detail;
    const { training, leaveOneOut } = calibrateRegion(detail, region);
    const entry = after.maps[region.mapId];
    console.log(JSON.stringify({ id: region.id, training, leaveOneOut, markers: entry.lootLoose.filter(p => p.wikiCalibrationRegion === region.id).length, rooms: (entry.roomLabels || []).filter(p => p.wikiCalibrationRegion === region.id).length }));
  }
  for (const mapId of new Set(regions.map(r => r.mapId))) {
    const detail = maps.find(m => m.detail.id === mapId).detail;
    const globalComparison = compareMapRegions(detail);
    if (globalComparison.length) console.log(JSON.stringify({ mapId, globalComparison }));
  }
  if (process.argv.includes('--write')) {
    fs.writeFileSync(snapshot + '.tmp', JSON.stringify(after, null, 1) + '\n');
    fs.renameSync(snapshot + '.tmp', snapshot);
  }
}

module.exports = { regions, roomRegions, regionFor, roomRegionFor, calibrateRegion, compareMapRegions, projectWikiPoint, projectRoomPoint, updateSnapshot, recordAudit };
if (require.main === module) main();
