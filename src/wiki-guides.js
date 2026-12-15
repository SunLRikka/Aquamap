'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { validPoint } = require('./wiki-guide-schema');

const normalize = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s·-]/g, '');
// 部分别名只在这一张图上等价。仍须距离交叉验证，不能只凭最近的点绑定。
const exitName = s => normalize(s).replace('合作撤离点', '合作撤离').replace('检查点', '检查站')
  .replace('走私者的地堡', '走私者地堡').replace('医疗区电梯', '医疗电梯').replace('仓库密闭门', '库房密闭门')
  .replace('ruaf路障', 'ruaf大门').replace('zb1013', 'zb013').replace(/\?$/, '');
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function withWikiSource(guide, mapId) {
  const id = /^[a-f0-9]{24}$/i;
  if (guide.wikiZh || !id.test(mapId)) return guide;
  const marker = id.test(guide.id) ? '?marker=' + guide.id : '';
  return { ...guide, wikiZh: 'https://www.eftarkov.com/map/' + mapId + marker };
}

// Keep the game geometry, conditions, switches and extract IDs. Only attach an
// illustrated guide when we can distinguish it from adjacent exits on this map.
function attachMapGuides(detail, guides) {
  if (!detail || !Array.isArray(guides)) return;
  const loose = new Map((detail.lootLoose || []).map(m => [m.id, m]));
  const exits = [...(detail.extracts || []), ...(detail.transits || [])].filter(e => e.position);
  const exitAlias = name => detail.key === 'customs' && name === '通往储备站的铁路'
    ? '通往军事基地的铁路' : exitName(name);
  detail.wikiGuides = [];
  for (const guide of guides) {
    if (!validPoint(guide)) continue;
    const g = withWikiSource(guide, detail.id);
    if (g.kind === 'extract') {
      const candidates = exits.filter(e => distance(e.position, g.position) < 70 &&
        exitAlias(e.name || e.description) === exitAlias(g.name));
      if (candidates.length) {
        for (const e of candidates) {
          if (!e.wikiDetails || distance(e.position, g.position) < distance(e.position, e.wikiDetails.position)) e.wikiDetails = g;
        }
        continue;
      }
    }
    const id = `wiki:${g.id}`;
    const old = loose.get(id);
    if (old || g.kind === 'key' || g.kind === 'doll') {
      const item = old || { id, source: 'eftarkov.com', name: g.name };
      Object.assign(item, { position: g.position, wikiFloorLayer: g.wikiFloorLayer, wikiKind: g.kind,
        items: g.items?.length ? g.items : item.items, wikiDetails: { ...item.wikiDetails, ...g } });
      if (!old) (detail.lootLoose ??= []).push(item);
      continue;
    }
    detail.wikiGuides.push(g);
  }
}

function loadGuides(maps, dataRoot) {
  const file = path.join(dataRoot, 'wiki-guides.json');
  if (!fs.existsSync(file)) return;
  const { maps: guides } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bossFile = path.join(dataRoot, 'wiki-boss-ranges.json');
  const bossRanges = fs.existsSync(bossFile) ? JSON.parse(fs.readFileSync(bossFile, 'utf8')).maps : {};
  for (const { detail } of maps) {
    if (!detail) continue;
    const ranges = (bossRanges[detail.id] || []).filter(guide => validPoint(guide) && guide.bossKeys?.length)
      .map(guide => withWikiSource(guide, detail.id));
    const ids = new Set(ranges.map(guide => guide.id));
    attachMapGuides(detail, guides?.[detail.id]?.filter(guide => !ids.has(guide.id)));
    if (ranges.length) detail.wikiBossRanges = ranges;
  }
}
module.exports = { attachMapGuides, loadGuides };
