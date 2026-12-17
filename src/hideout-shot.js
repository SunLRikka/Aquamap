'use strict';
const { HIDEOUT_NAMES } = require('./hideout-names');
const { badgeBox, readBadge } = require('./hideout-ocr-preprocess');
const { validLevel } = require('./hideout-level-store');

// The facility bar is anchored to the bottom edge. Use the hexagonal icon's
// upper border to split the horizontal strip into separate facility cards.
function hideoutCardBoxes(width, height, bitmap) {
  const scale = height / 1440;
  const top = Math.round(height * 0.883);
  const bottom = Math.round(height * 0.965);
  const origin = Math.round(height * 1284 / 1440);
  const pixel = (x, y) => {
    const i = (Math.round(y) * width + Math.round(x)) * 4;
    return (bitmap[i] + bitmap[i + 1] + bitmap[i + 2]) / 3;
  };
  const scores = [];
  for (let x = Math.round(100 * scale); x < width - 90 * scale; x += Math.max(1, Math.round(scale))) {
    let score = 0;
    for (let dx = 6; dx < 35; dx += 4) {
      const y = origin + dx * scale * 0.58;
      for (const sign of [-1, 1]) {
        const col = x + sign * dx * scale;
        score += pixel(col, y) - (pixel(col, y + 6 * scale) + pixel(col, y - 6 * scale)) / 2;
      }
    }
    if (score >= 48) scores.push({ x, score });
  }
  // Icons are spaced by more than 200 reference pixels. Suppress the
  // secondary peaks on an icon and nearby background edges.
  const centers = [];
  for (const candidate of scores.sort((a, b) => b.score - a.score)) {
    if (centers.every(other => Math.abs(other.x - candidate.x) > 152 * scale)) centers.push(candidate);
  }
  centers.sort((a, b) => a.x - b.x);
  return centers.map(({ x }, index) => {
    const left = Math.max(Math.round(75 * scale), Math.round(x - 55 * scale));
    const right = index + 1 < centers.length
      ? Math.round(centers[index + 1].x - 55 * scale)
      : width - Math.round(75 * scale);
    return { center: x, x: left, y: top, w: Math.max(1, right - left), h: bottom - top, leftmost: left < Math.round(300 * scale) };
  }).filter(box => box.w >= 60 * scale);
}

const SINGLE_LEVEL = new Set(['gym', 'cultist-circle', 'library', 'solar-power', 'air-filtering-unit', 'scav-case', 'booze-generator']);
const normalize = text => String(text || '').replace(/\s+/g, '').toLowerCase();

function parseHideoutCard(text, { leftmost = false, badge = null } = {}) {
  const compact = normalize(text);
  const hits = Object.entries(HIDEOUT_NAMES).filter(([, name]) => compact.includes(normalize(name)));
  if (hits.length !== 1) return null;
  const [id, name] = hits[0];
  // Isolated level badge only. Avoid the timer and build version watermark.
  const numbers = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(line => /^0[1-9]$/.test(line));
  const distinct = badge == null ? [...new Set(numbers.map(Number))] : [badge];
  let level = null;
  let status = 'unknown';
  let confidence = leftmost ? 1 : 2;
  if (compact.includes('锁定中')) { level = 0; status = 'locked'; confidence += 2; }
  else if (compact.includes('建造中')) { level = 1; status = 'building'; confidence += 2; }
  else if (compact.includes('升级中')) { level = distinct.length === 1 ? distinct[0] + 1 : null; status = 'upgrading'; confidence += 2; }
  else if (distinct.length === 1) { level = distinct[0]; status = 'built'; }
  else if (SINGLE_LEVEL.has(id) && !compact.includes('锁定')) { level = 1; status = 'built'; }
  if (level != null && !validLevel(id, level)) { level = null; status = status === 'upgrading' ? status : 'unknown'; }
  return { id, name, level, status, confidence, leftmost };
}

// A dark, contiguous locked group may have no detectable top border between cards.
// Require one exact locked marker and one marker per name. Compressed
// images sometimes confuse the first character of the repeated lock label.
function parseHideoutRegion(text, box) {
  const card = parseHideoutCard(text, box);
  if (card) return [card];
  const compact = normalize(text);
  const hits = Object.entries(HIDEOUT_NAMES).filter(([, name]) => compact.includes(normalize(name)));
  const locks = (compact.match(/(?:锁|筑|铁)定中/g) || []).length;
  if (hits.length > 1 && locks === hits.length && compact.includes('锁定中') && !/建造中|升级中/.test(compact)) {
    return hits.map(([id, name]) => ({ id, name, level: 0, status: 'locked', confidence: 4, leftmost: box.leftmost }));
  }
  return [];
}

function mergeHideoutCards(cards) {
  const groups = new Map();
  for (const card of cards.filter(Boolean)) {
    if (!groups.has(card.id)) groups.set(card.id, []);
    groups.get(card.id).push(card);
  }
  return [...groups.values()].map(group => {
    const valid = group.filter(c => c.level != null).sort((a, b) => b.confidence - a.confidence || Number(a.leftmost) - Number(b.leftmost));
    if (!valid.length) return group[0];
    const top = valid[0];
    const conflict = valid.some(c => c.confidence === top.confidence && c.level !== top.level);
    return conflict ? { ...top, level: null, status: 'conflict' } : top;
  });
}

function builtAreaEvidence(observations, width, height) {
  const scale = height / 1440;
  const isBuilt = row => row.cards.length === 1 && ['built', 'upgrading', 'building'].includes(row.cards[0].status) &&
    row.cards[0].level > 0;
  const first = observations.findIndex(isBuilt);
  const built = first < 0 ? [] : observations.slice(first);
  if (!built.length || !built.every((row, index) => isBuilt(row) &&
      (!index || row.center - built[index - 1].center < 320 * scale))) return null;
  return {
    ids: built.map(row => row.cards[0].id),
    left: first > 0 && observations[first - 1].cards.some(card => card.status === 'locked') &&
      built[0].center - observations[first - 1].center < 320 * scale,
    right: width - built.at(-1).center <= 305 * scale,
  };
}

function hasCompleteBuiltArea(frames) {
  const pending = frames.filter(Boolean);
  const reach = new Set(pending.filter(frame => frame.left).map(frame => frame.ids.at(-1)));
  for (let i = 0; i < pending.length; i++) {
    for (const frame of pending) {
      if (!frame.left && !frame.ids.some(id => reach.has(id))) continue;
      if (frame.right) return true;
      reach.add(frame.ids.at(-1));
    }
  }
  return false;
}

const WALL = 'defective-wall';
const BEHIND_WALL = ['gym', 'hall-of-fame', 'gear-rack'];

function completeHideoutReview(cards, completeBuiltArea) {
  const reviewed = new Map(mergeHideoutCards(cards).map(card => [card.id, card]));
  const infer = (id, level, status) => reviewed.set(id, { id, name: HIDEOUT_NAMES[id], level, status });
  if (!reviewed.has(WALL) && BEHIND_WALL.some(id => reviewed.has(id))) infer(WALL, 6, 'inferred-wall');
  if (completeBuiltArea) {
    for (const id of Object.keys(HIDEOUT_NAMES)) {
      if (!reviewed.has(id)) infer(id, 0, 'inferred-zero');
    }
  }
  return [...reviewed.values()];
}

async function recognizeHideoutBar(width, height, bitmap, ocr) {
  const result = [];
  const boxes = hideoutCardBoxes(width, height, bitmap);
  const observations = [];
  for (const box of boxes) {
    const text = await ocr(box);
    let cards = parseHideoutRegion(text, box);
    // Only retry isolated badges on a uniquely identified card. The timer,
    // watermark and neighbouring cards must never supply a level.
    if (cards.length === 1 && cards[0].level == null) {
      const badge = readBadge(width, height, bitmap, box.center);
      let level = badge;
      if (level == null) {
        const crop = badgeBox(width, height, box.center);
        const badgeText = String(await ocr(crop)).trim();
        if (/^0[1-9]$/.test(badgeText) && validLevel(cards[0].id, Number(badgeText))) level = Number(badgeText);
        if (level == null && height < 1080) {
          const retry = badgeBox(width, height, box.center, true);
          const retryText = String(await ocr(retry)).trim();
          if (/^0[1-9]$/.test(retryText) && validLevel(cards[0].id, Number(retryText))) level = Number(retryText);
        }
      }
      if (level != null) cards = parseHideoutRegion(text, { ...box, badge: level });
    }
    observations.push({ center: box.center, cards });
    result.push(...cards);
  }
  result.builtArea = builtAreaEvidence(observations, width, height);
  return result;
}

module.exports = { builtAreaEvidence, hasCompleteBuiltArea, completeHideoutReview, hideoutCardBoxes, parseHideoutCard, parseHideoutRegion, mergeHideoutCards, recognizeHideoutBar };
