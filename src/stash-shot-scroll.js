'use strict';

// Keep a small, local visual signature of each stash viewport. Matching the
// overlapping pixels (not just item names) distinguishes a repeated physical
// slot from a second copy of an identical item further down the stash.
// The vertical thumb is a solid blue-gray strip outside the 10-column grid.
// Use it only as secondary alignment evidence after learning its pixel ratio
// from an independently matched, textured overlap in the same stash sequence.
function stashThumb(image, region, top, bottom) {
  const scale = region.cell / 84;
  const x = Math.round(region.x + region.w + 10 * scale);
  const side = Math.max(3, Math.round(6 * scale));
  if (x - side < 0 || x + side >= image.width) return null;
  const bright = (xx, yy) => {
    const i = (yy * image.width + xx) * 4;
    const [b, g, r] = image.pixels.subarray(i, i + 3);
    return r >= 140 && g >= r + 3 && b >= g && b - r <= 45;
  };
  const runs = [];
  let start = null;
  for (let y = top; y <= bottom; y++) {
    const hit = y < bottom && bright(x, y) && bright(x - 1, y) && bright(x + 1, y)
      && !bright(x - side, y) && !bright(x + side, y);
    if (hit && start === null) start = y;
    if (!hit && start !== null) {
      if (y - start >= region.cell) runs.push({ start: start - top, length: y - start });
      start = null;
    }
  }
  return runs.length === 1 && runs[0].length < (bottom - top) * .95 ? runs[0] : null;
}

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
  return { x: region.x, w: region.w, top, phase: region.y - top, cell: region.cell, rows, thumb: stashThumb(image, region, top, bottom) };
}

function thumbDelta(a, b) {
  if (!a?.thumb || !b?.thumb || Math.abs(a.thumb.length - b.thumb.length) > 3 ||
      Math.abs(a.rows.length - b.rows.length) > 3 || a.x !== b.x || a.w !== b.w || Math.abs(a.cell - b.cell) > .5) return null;
  return b.thumb.start - a.thumb.start;
}

function learnThumbScale(a, b, shift) {
  const delta = thumbDelta(a, b);
  if (delta === null || Math.abs(delta) < a.cell / 4) return null;
  const ratio = shift / delta, approximate = a.rows.length / a.thumb.length;
  return ratio >= approximate * .85 && ratio <= approximate * 1.15 ? ratio : null;
}

function scrollShift(a, b, thumbScale = null) {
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
      if (count) candidates.push({ d, score: error / count, contrast: contrast / count });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  const textured = candidates.filter(c => c.contrast >= 8);
  const best = textured[0];
  const alternative = best && textured.find(c => Math.abs(c.d - best.d) > 4);
  if (best && best.score <= 14 && (!alternative || alternative.score - best.score >= 2.5)) return best.d;
  // A mostly empty overlap can lack contrast or repeat every grid row. A
  // calibrated thumb fixes the row ambiguity, while pixel agreement is still
  // required. Never infer a shift from an uncalibrated or resized scrollbar.
  const delta = thumbDelta(a, b);
  if (!thumbScale || delta === null) return null;
  const expected = delta * thumbScale;
  const tolerance = Math.min(a.cell / 4, Math.max(5, Math.abs(expected) * .012));
  const near = candidates.filter(c => Math.abs(c.d - expected) <= tolerance && c.score <= 12)
    .sort((a, b) => a.score - b.score || Math.abs(a.d - expected) - Math.abs(b.d - expected))[0];
  return near?.d ?? null;
}

/** Ordered per-image recognizeStashImage results -> compatible preview rows.
 * Old callers/results lacking occurrence/scroll evidence retain max-per-image.
 */
function mergeStashResults(results) {
  const matched = new Map(), unresolved = [], components = [];
  let component = null, previous = null, offset = 0, thumbScale = null;
  function add(map, occurrence) {
    const row = map.get(occurrence.itemId) || { ...occurrence, count: 0, foundInRaidCount: 0, labels: [] };
    row.count += occurrence.count;
    if (occurrence.stackCount != null) row.stackCount = row.count;
    row.foundInRaidCount += occurrence.foundInRaid === true ? occurrence.count : (occurrence.foundInRaidCount || 0);
    row.labels.push(...(occurrence.labels || []));
    if (occurrence.quantityUncertain) row.quantityUncertain = true;
    delete row.box;
    delete row.foundInRaid;
    map.set(row.itemId, row);
  }
  function alignedBox(box, scroll, offset) {
    return { x: box.x - scroll.x, y: box.y - scroll.top + offset, w: box.w, h: box.h };
  }
  function coveredPartial(review, full) {
    // Require the same recognized item, an adjacent aligned screenshot and a
    // strictly smaller rectangle entirely within the complete physical slot.
    if (review.frame === full.frame || Math.abs(review.frame - full.frame) !== 1 ||
        review.note.partialIds.length !== 1 || review.note.partialIds[0] !== full.itemId) return false;
    const a = review.box, b = full.box, tolerance = 4;
    return a.x >= b.x - tolerance && a.y >= b.y - tolerance &&
      a.x + a.w <= b.x + b.w + tolerance && a.y + a.h <= b.y + b.h + tolerance &&
      (a.w < b.w - tolerance || a.h < b.h - tolerance);
  }
  for (const [frame, result] of results.entries()) {
    const visualShift = scrollShift(previous, result.scroll);
    const shift = visualShift ?? (thumbScale ? scrollShift(previous, result.scroll, thumbScale) : null);
    if (shift === null || !component) {
      component = { rows: new Map(), slots: new Map(), partialReviews: [], fullBoxes: [], kind: result.regions?.[0]?.kind };
      components.push(component);
      offset = 0;
      thumbScale = null;
    } else {
      offset += shift;
      if (visualShift !== null) {
        if (thumbDelta(previous, result.scroll) === null) thumbScale = null;
        const learned = learnThumbScale(previous, result.scroll, visualShift);
        if (learned !== null) thumbScale = learned;
      }
    }
    for (const note of result.unresolved || []) {
      if (result.scroll && note.reason === '占格不符' && note.box && note.partialIds?.length === 1) {
        component.partialReviews.push({ note, frame, box: alignedBox(note.box, result.scroll, offset) });
      } else unresolved.push(note);
    }
    if (Array.isArray(result.occurrences) && result.scroll) {
      for (const item of result.occurrences) {
        component.fullBoxes.push({ frame, itemId: item.itemId, box: alignedBox(item.box, result.scroll, offset) });
        const x = Math.round((item.box.x - result.scroll.x) / result.scroll.cell);
        const y = (item.box.y - result.scroll.top) + offset;
        const prior = [...component.slots.values()].find(slot => slot.x === x && Math.abs(slot.y - y) <= 4);
        if (!prior) {
          component.slots.set(`${x}:${y}`, { x, y, item });
          add(component.rows, item);
        } else if (prior.item.itemId !== item.itemId) {
          unresolved.push({ text: item.name, reason: '滚动重叠物品不一致，请核对', box: item.box });
        } else if (item.foundInRaid && !prior.item.foundInRaid) {
          // A badge visible in either overlapping observation confirms the same physical slot.
          component.rows.get(item.itemId).foundInRaidCount += prior.item.count;
          prior.item = { ...prior.item, foundInRaid: true };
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
    for (const review of part.partialReviews) {
      if (!part.fullBoxes.some(full => coveredPartial(review, full))) unresolved.push(review.note);
    }
    const target = part.kind === 'container' ? containers : stash;
    for (const row of part.rows.values()) {
      const existing = target.get(row.itemId);
      if (!existing) target.set(row.itemId, { ...row, foundInRaidCount: row.foundInRaidCount || 0 });
      else {
        // Without alignment we can establish only the independent maxima of
        // all items and confirmed FIR items across views.
        const foundInRaidCount = Math.max(existing.foundInRaidCount || 0, row.foundInRaidCount || 0);
        target.set(row.itemId, { ...(row.count > existing.count ? row : existing), foundInRaidCount });
      }
    }
  }
  for (const rows of [stash, containers]) for (const row of rows.values()) add(matched, row);
  return { matched: [...matched.values()], unresolved };
}

module.exports = { stashScrollEvidence, scrollShift, mergeStashResults };
