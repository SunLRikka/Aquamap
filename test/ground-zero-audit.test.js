'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { floorMappings } = require('../tools/fetch-wiki-markers');

// Inspect the bundled SVG without a browser. Only the relative/absolute path commands
// used in these five groups are supported. Cubics are sampled for first-floor outlines.
function pathRings(path) {
  const tokens = path.match(/[a-z]|[-+]?(?:\d*\.\d+|\d+)(?:e[-+]?\d+)?/gi);
  const rings = [];
  let ring = [], x = 0, y = 0, index = 0, command;
  const number = () => Number(tokens[index++]);
  const close = () => {
    if (!ring.length) return;
    rings.push(ring);
    ({ x, y } = ring[0]);
    ring = [];
  };
  while (index < tokens.length) {
    if (/^[a-z]$/i.test(tokens[index])) command = tokens[index++];
    assert.ok(command, `Missing SVG path command near token ${index}`);
    const relative = command === command.toLowerCase();
    const kind = command.toLowerCase();
    const nextX = () => (relative ? x : 0) + number();
    const nextY = () => (relative ? y : 0) + number();
    if (kind === 'z') {
      close();
      command = null;
      continue;
    }
    if (kind === 'm') {
      if (ring.length) rings.push(ring);
      ring = [];
      command = relative ? 'l' : 'L';
    }
    if (kind === 'c') {
      const ax = nextX(), ay = nextY(), bx = nextX(), by = nextY(), ex = nextX(), ey = nextY();
      for (let i = 1; i < 12; i++) {
        const t = i / 12, u = 1 - t;
        ring.push({ x: u**3*x + 3*u*u*t*ax + 3*u*t*t*bx + t**3*ex,
          y: u**3*y + 3*u*u*t*ay + 3*u*t*t*by + t**3*ey });
      }
      x = ex;
      y = ey;
    } else {
      assert.match(kind, /^[mlhv]$/, `Unexpected SVG path command ${command}`);
      if (kind !== 'v') x = nextX();
      if (kind !== 'h') y = nextY();
    }
    assert.ok(Number.isFinite(x) && Number.isFinite(y), `Invalid SVG path coordinates near token ${index}`);
    ring.push({ x, y });
  }
  close();
  return rings;
}

function distanceToSegment({ x, y }, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
}

test('逐个复核中心区 37 个玩偶的源楼层、显示楼层和原版 SVG 覆盖', async t => {
  const { makeProjection, mapPixelBounds, pickFloorLayer, pointInPolygon, svgLayerGroups } = await import('../renderer/common/map-view.js');
  const { detail } = require('../data/maps-dump.json').maps.find(m => m.detail?.key === 'ground-zero');
  const { lootLoose } = require('../data/custom_markers.json').maps[detail.id];
  const dolls = lootLoose.filter(marker => marker.name === '玩偶刷新点');
  const svg = readFileSync(join(__dirname, '../data/maps/GroundZero.svg'), 'utf8');
  const [vx, vy, vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const groups = svgLayerGroups(svg);
  const project = makeProjection(detail);
  const px = mapPixelBounds(detail, project);
  const byLayer = new Map(Object.entries({
    Underground_Level: ['Floor-U'], Ground_Level: ['Buildings', 'Floor-1'],
    Second_Floor: ['Floor-2'], Third_Floor: ['Floor-3'],
  }).map(([layer, ids]) => [layer, ids.flatMap(id => {
    const group = svg.match(new RegExp(`<g id="${id}"[^>]*>([\\s\\S]*?)<\\/g>`));
    assert.ok(group, `Original SVG group ${id} is missing`);
    return Array.from(group[1].matchAll(/<path\b[^>]*\sd="([^"]+)"/g), ([, path]) => pathRings(path));
  })]));
  assert.equal(new Set(dolls.map(marker => marker.id)).size, 37);
  assert.equal(dolls.length, 37);
  assert.equal(byLayer.get('Third_Floor').length, 1);
  const counts = {};
  const outside = [];
  const outsideExtents = [];
  for (const marker of dolls) {
    const { id, position, wikiSourceFloor, wikiFloorLayer, wikiSourcePosition } = marker;
    counts[wikiFloorLayer] = (counts[wikiFloorLayer] ?? 0) + 1;
    assert.equal(wikiFloorLayer, floorMappings[detail.id][wikiSourceFloor].layer, id);
    assert.ok(groups.some(group => group.name === wikiFloorLayer && !group.hidden && !group.keepWith), id);
    assert.ok([wikiSourcePosition.x, wikiSourcePosition.y].every(Number.isFinite), id);
    const inferred = pickFloorLayer({ floor: 'auto', baseLayer: detail.svgLayer, layers: detail.layers, player: position });
    if (inferred !== wikiFloorLayer) outsideExtents.push(id);
    const p = project.project(position.x, position.z);
    const point = { x: vx + (p.x - px.minX) * vw / px.width, y: vy + (p.y - px.minY) * vh / px.height };
    assert.ok(point.x >= vx && point.x <= vx + vw && point.y >= vy && point.y <= vy + vh, id);
    const shapes = byLayer.get(wikiFloorLayer);
    const inside = shapes.some(rings => rings.filter(ring => pointInPolygon(ring, point.x, point.y)).length % 2 === 1);
    const gap = inside ? 0 : Math.min(...shapes.flatMap(rings => rings.flatMap(ring =>
      ring.map((a, i) => distanceToSegment(point, a, ring[(i + 1) % ring.length])))));
    if (gap > 1) outside.push([id.slice(-8), wikiFloorLayer, Number(gap.toFixed(1))]);
    if (process.env.AQUAMAP_GROUND_ZERO_AUDIT === '1') t.diagnostic(`${id} L${wikiSourceFloor} ${wikiFloorLayer} ` +
      `source=(${wikiSourcePosition.x},${wikiSourcePosition.y}) world=(${position.x},${position.y},${position.z}) ` +
      `originalOutlineGap=${gap.toFixed(2)} SVG units`);
  }
  assert.deepEqual(counts, { Underground_Level: 4, Ground_Level: 23, Second_Floor: 7, Third_Floor: 3 });
  // Map-shape discrepancies are evidence to review, not permission to move these pins.
  assert.deepEqual(outsideExtents, ['wiki:6b1ec3b1e6d02933a1924901']);
  assert.deepEqual(outside, [['43667501', 'Ground_Level', 9.4], ['7490b001', 'Third_Floor', 1.5], ['a1924901', 'Underground_Level', 108.4]]);
});
