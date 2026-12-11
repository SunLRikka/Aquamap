'use strict';

// Keep a small, local visual signature of each stash viewport. Matching the
// overlapping pixels (not just item names) distinguishes a repeated physical
// slot from a second copy of an identical item further down the stash.
function stashScrollEvidence(image, region) {
  if (region.kind !== 'stash') return null;
  const top = region.viewTop ?? region.y;
  const bottom = region.viewBottom ?? region.y + region.h;
  const xs = Array.from({ length: 30 }, (_, i) => Math.round(region.x + region.w * (i + .5) / 30));
  const rows = [];
  for (let y = top; y < bottom; y++) {
    const row = [];
    for (const x of xs) {
      const i = (y * image.width + x) * 4;
      row.push((image.pixels[i] + image.pixels[i + 1] + image.pixels[i + 2]) / 3 | 0);
    }
    rows.push(row);
  }
  return { x: region.x, w: region.w, top, phase: region.y - top, cell: region.cell, rows };
}

function scrollShift(a, b) {
  if (!a || !b || a.w !== b.w || a.x !== b.x || Math.abs(a.cell - b.cell) > .5) return null;
  const minOverlap = Math.round(a.cell * .65);
  const candidates = [];
  // The lattice phase constrains possible vertical shifts to one per grid row.
  for (let k = -Math.ceil(b.rows.length / a.cell); k <= Math.ceil(a.rows.length / a.cell); k++) {
    const shift = Math.round(k * a.cell + a.phase - b.phase);
    for (let delta = -2; delta <= 2; delta++) {
      const d = shift + delta;
      const start = Math.max(0, -d), end = Math.min(b.rows.length, a.rows.length - d);
      if (end - start < minOverlap) continue;
      let error = 0, count = 0, contrast = 0;
      for (let y = start + 3; y < end - 3; y += 9) {
        const ar = a.rows[y + d], br = b.rows[y];
        for (let c = 0; c < ar.length; c++) {
          error += Math.abs(ar[c] - br[c]);
          contrast += Math.abs(ar[c] - ar[Math.max(0, c - 1)]);
          count++;
        }
      }
      if (count && contrast / count >= 8) candidates.push({ d, score: error / count });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0];
  const alternative = candidates.find(c => Math.abs(c.d - best.d) > 4);
  if (!best || best.score > 14 || (alternative && alternative.score - best.score < 2.5)) return null;
  return best.d;
}

/** Ordered per-image recognizeStashImage results -> compatible preview rows.
 * Old callers/results lacking occurrence/scroll evidence retain max-per-image.
 */
function mergeStashResults(results) {
  const matched = new Map(), unresolved = [], components = [];
  let component = null, previous = null, offset = 0;
  function add(map, occurrence) {
    const row = map.get(occurrence.itemId) || { ...occurrence, count: 0, labels: [] };
    row.count += occurrence.count;
    row.labels.push(...(occurrence.labels || []));
    if (occurrence.quantityUncertain) row.quantityUncertain = true;
    delete row.box;
    map.set(row.itemId, row);
  }
  for (const result of results) {
    unresolved.push(...(result.unresolved || []));
    const shift = scrollShift(previous, result.scroll);
    if (shift === null || !component) {
      component = { rows: new Map(), slots: new Map(), kind: result.regions?.[0]?.kind };
      components.push(component);
      offset = 0;
    } else offset += shift;
    if (Array.isArray(result.occurrences) && result.scroll) {
      for (const item of result.occurrences) {
        const x = Math.round((item.box.x - result.scroll.x) / result.scroll.cell);
        const y = (item.box.y - result.scroll.top) + offset;
        const prior = [...component.slots.values()].find(slot => slot.x === x && Math.abs(slot.y - y) <= 4);
        if (!prior) {
          component.slots.set(`${x}:${y}`, { x, y, item });
          add(component.rows, item);
        } else if (prior.item.itemId !== item.itemId) {
          unresolved.push({ text: item.name, reason: '滚动重叠物品不一致，请核对', box: item.box });
        }
      }
    } else {
      for (const row of result.matched || []) component.rows.set(row.itemId, { ...row, labels: [...(row.labels || [])] });
    }
    previous = result.scroll || null;
  }
  // Different unaligned stash views use the conservative legacy maximum.
  // A modal container is its own inventory, but repeated modal scans still use max.
  const stash = new Map(), containers = new Map();
  for (const part of components) {
    const target = part.kind === 'container' ? containers : stash;
    for (const row of part.rows.values()) {
      const existing = target.get(row.itemId);
      if (!existing || row.count > existing.count) target.set(row.itemId, row);
    }
  }
  for (const rows of [stash, containers]) for (const row of rows.values()) add(matched, row);
  return { matched: [...matched.values()], unresolved };
}

module.exports = { stashScrollEvidence, scrollShift, mergeStashResults };
