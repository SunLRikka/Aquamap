'use strict';

// CLI check against the saved Streets map page. Reuses its machine-readable map config.
// Source: https://www.eftarkov.com/map/5714dc692459777137212e12 (mirror: img.eftarkov.com).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parseMapConfig } = require('./fetch-wiki-markers.js');
const { landmarkLabels } = require('../renderer/common/display-names.js');
const { maps } = require('../data/maps-dump.json');

const mapId = '5714dc692459777137212e12';
const landmarkCategory = '6ac263599f762eba45838e01';

function fitAxis(samples) {
  const mean = index => samples.reduce((sum, sample) => sum + sample[index], 0) / samples.length;
  const sourceMean = mean(0);
  const worldMean = mean(1);
  const variance = samples.reduce((sum, [source]) => sum + (source - sourceMean) ** 2, 0);
  assert.ok(variance > 0, 'Calibration needs distinct source coordinates');
  const covariance = samples.reduce((sum, [source, world]) => sum + (source - sourceMean) * (world - worldMean), 0);
  return source => worldMean + covariance / variance * (source - sourceMean);
}

function verify(config, detail) {
  assert.equal(config.mapId, detail.id, 'Wrong Wiki map page');
  const wiki = new Map(config.markers.map(marker => [marker.id, marker]));
  const registered = landmarkLabels(detail.id, detail.labels).filter(label => label.wikiMarkerId);
  const ids = new Set();
  for (const label of registered) {
    const { wikiMarkerId, wikiTitle } = label;
    const marker = wiki.get(wikiMarkerId);
    assert.ok(marker, `${wikiTitle}: Wiki marker ${wikiMarkerId} missing`);
    assert.ok(!ids.has(wikiMarkerId), `${wikiTitle}: Wiki marker ${wikiMarkerId} used twice`);
    ids.add(wikiMarkerId);
    assert.equal(marker.title, wikiTitle, wikiMarkerId);
    assert.equal(marker.category_id, landmarkCategory, wikiTitle);
    assert.equal(String(marker.floor_key), '1', wikiTitle);
    assert.ok(Number.isFinite(Number(marker.x)) && Number.isFinite(Number(marker.y)), wikiTitle);
  }
  // Fit across the map using landmarks identified by name. Put the repeated names and
  // the Wiki-only additions through the same check without using them to fit the axes.
  const anchors = registered.filter(label => ['4S店', 'Klimov商场', '电影院', '白鲸餐厅', '小康科迪亚', '工地'].includes(label.wikiTitle));
  assert.equal(anchors.length, 6);
  const worldX = fitAxis(anchors.map(label => [Number(wiki.get(label.wikiMarkerId).x), label.position[0]]));
  const worldZ = fitAxis(anchors.map(label => [Number(wiki.get(label.wikiMarkerId).y), label.position[1]]));
  // The hotel label is spread across a large area. Independently check its named co-op exit.
  const pinewoodExit = detail.extracts.find(exit => exit.name.startsWith('Pinewood地下室'));
  const wikiPinewoodExit = config.markers.find(marker => marker.title === pinewoodExit?.name);
  assert.ok(wikiPinewoodExit, 'Missing the Pinewood exit control point');
  assert.ok(Math.hypot(worldX(Number(wikiPinewoodExit.x)) - pinewoodExit.position.x,
    worldZ(Number(wikiPinewoodExit.y)) - pinewoodExit.position.z) < 15, 'Pinewood exit does not match');
  let maxOffset = 0;
  for (const label of registered) {
    const marker = wiki.get(label.wikiMarkerId);
    const offset = Math.hypot(worldX(Number(marker.x)) - label.position[0], worldZ(Number(marker.y)) - label.position[1]);
    // Pinewood spans several buildings. Its two map labels use different sides of the complex.
    const maxBuildingOffset = label.wikiTitle === '松木酒店' ? 65 : 30;
    assert.ok(offset < maxBuildingOffset, `${label.displayName}: Wiki and local anchors differ by ${offset.toFixed(1)} m`);
    maxOffset = Math.max(maxOffset, offset);
  }
  return { count: ids.size, maxOffset };
}

if (require.main === module) {
  const page = process.argv[2];
  if (!page) {
    console.error('Usage: node tools/verify-wiki-callout-names.js <saved Streets Wiki HTML>');
    process.exitCode = 1;
  } else {
    const { detail } = maps.find(map => map.detail.id === mapId);
    const { count, maxOffset } = verify(parseMapConfig(fs.readFileSync(page, 'utf8')), detail);
    console.log(`${count} Wiki landmarks matched by ID, title, category and floor. Largest anchor offset: ${maxOffset.toFixed(1)} m.`);
  }
}
