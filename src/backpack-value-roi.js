'use strict';

const { isStashDivider } = require('./stash-shot-roi');

function detectBackpackRegions({ width, height, pixels }, { includeEquipment = true, excludedEquipment } = {}) {
  const result = (status, regions = []) => ({ status, regions });
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 640 || height < 480
    || !pixels || pixels.length !== width * height * 4) return result('none');

  const scale = height / 1440;
  const at = n => Math.round(n * scale);
  const cell = 84.16 * scale;
  const step = Math.max(1, at(3));
  const viewTop = at(105);
  const viewBottom = at(1264);
  // The inventory columns stay centered when a 16:10 viewport clips the sides.
  const right = Math.round(width / 2 + 406 * scale);
  const own = right - at(811);
  if (own < at(130) || right + at(365) >= width) return result('none');

  const divider = (x, y) => x >= 0 && x < width && y >= 0 && y < height
    && isStashDivider(pixels, (y * width + x) * 4);
  function coverage(start, end, test) {
    let hits = 0, count = 0;
    for (let p = start; p < end; p += step) { count++; if (test(p)) hits++; }
    return count ? hits / count : 0;
  }
  function vertical(x, y, length = cell) {
    return coverage(Math.round(y + at(7)), Math.round(y + length - at(7)), p =>
      divider(x, p) || divider(x + 1, p) || divider(x - 1, p));
  }
  function horizontal(x, y, w) {
    return coverage(x + at(5), x + w - at(5), p => divider(p, y));
  }
  function columnHeader(x, y) {
    return horizontal(x, y, at(85)) >= .86;
  }
  function findPockets(anchor, from, to) {
    // These four individually framed cells have a gap not found in a bag lattice.
    for (let y = from; y < to; y++) {
      if (!divider(anchor + at(20), y)) continue;
      const positions = [0, 93, 187, 280].map(offset => anchor + at(offset));
      if (!positions.every(x => columnHeader(x, y))) continue;
      if (positions.slice(1).some(x => divider(x - at(4), y))) continue;
      const bottom = Math.round(y + cell);
      // Empty pockets can expose only the outer frame. Its bottom and right
      // edges round up to two pixels beyond the nominal slot at 1440p.
      const frameInset = Math.max(1, at(2));
      if (!positions.every(x => vertical(x, y) >= .82
        && Math.max(vertical(x + at(85), y), vertical(x + at(85) + frameInset - 1, y)) >= .82
        && [bottom - 1, bottom, bottom + 1, bottom + frameInset].some(row => columnHeader(x, row)))) continue;
      return { y, positions };
    }
    return null;
  }
  function makeRegion(source, x, y, cols, rows, container) {
    return { kind: source, source, ...(container ? { container } : {}), x, y, w: Math.round(cols * cell),
      h: Math.round(rows * cell), cols, rows, cell, viewTop, viewBottom, strictEdges: true };
  }
  function pocketRegions(pockets, source, container) {
    return pockets.positions.map(x => makeRegion(source, x, pockets.y, 1, 1, container));
  }
  function grids(anchor, from, to, source, container, limitToFirst = false) {
    const regions = [];
    // Worn bag grids start to the right of the bag icon. A rig may have
    // several independent grids, and some are deliberately offset vertically.
    for (let y = from; y < to; y++) {
      for (let x = anchor - at(2); x <= anchor + at(457); x++) {
        if (!divider(x, y) || divider(x - 1, y) || !columnHeader(x, y) || vertical(x, y) < .81) continue;
        if (regions.some(r => x > r.x - at(3) && x < r.x + r.w - at(3) && y < r.y + r.h - at(4))) continue;
        let end = x + at(70);
        while (end < x + cell * 10 + at(4) && divider(end, y)) end++;
        const cols = Math.round((end - x) / cell);
        if (cols < 1 || cols > 10 || Math.abs(end - x - cols * cell) > at(5) || vertical(end - 2, y) < .76) continue;
        // Detect the accessible extent using the outer border. The slot
        // detector still requires every item's closing edges independently.
        let rows = 0;
        while (Math.round(y + (rows + 1) * cell) < Math.min(to + at(2), viewBottom)
          && vertical(x, y + rows * cell) >= .79) rows++;
        if (!rows) continue;
        regions.push(makeRegion(source, x, y, cols, rows, container));
        if (limitToFirst) return regions;
        x = end - 1;
      }
    }
    return regions;
  }

  // The two-column loot equipment panel shares the stash's outer frame.
  // The protruding single equipment tile starts lower than the top rails.
  const rightLoot = vertical(right + at(169), viewTop, cell * 2) > .82
    && vertical(right + at(253), viewTop, cell * 2) > .82
    && horizontal(right + at(253), at(189), at(85)) > .88
    && horizontal(right + at(338), at(189), at(85)) < .35
    && vertical(right + at(338), at(273)) > .82;
  const rightFrameBottom = coverage(right + at(6), right + at(825), x =>
    divider(x, viewBottom) || divider(x, viewBottom - 1) || divider(x, viewBottom + 1));
  // Recognize the right stash viewport even while the own-inventory column
  // looks identical. Prefer to abstain on an unrecognized framed right panel.
  if (!rightLoot && rightFrameBottom >= .78) return result('stash');

  const pockets = findPockets(own, viewTop + at(9), viewBottom - at(190));
  if (!pockets) return result('none');
  const bag = grids(own + at(174), Math.round(pockets.y + cell + at(31)),
    Math.min(viewBottom, pockets.y + at(350)), 'backpack', null, true);
  // The first bag may extend beyond the range used to locate its header.
  const backpack = bag.length ? grids(bag[0].x, bag[0].y, viewBottom, 'backpack', null, true) : [];
  const rig = grids(own + at(174), Math.max(viewTop, pockets.y - at(500)),
    pockets.y - at(32), 'rig');
  if (!rightLoot && !rig.length && !backpack.length) return result('none');
  const regions = [...rig, ...pocketRegions(pockets, 'pockets'), ...backpack];
  if (includeEquipment) {
    // Equipment stays fixed when the middle inventory column scrolls. The
    // equipment card's screen footprint does not encode the item's grid size.
    // The equipped rig's icon sits to the left of its first contents grid and
    // scrolls with it. The three 6B45 rigs share the same short label.
    for (const [container, contents] of [['rig', rig], ['backpack', backpack]]) {
      if (!contents.length || excludedEquipment?.[container]) continue;
      const y = Math.min(...contents.map(grid => grid.y)) - at(2);
      if (y < viewTop || y + at(172) > viewBottom) continue;
      regions.push({ x: own - at(1), y, w: at(172), h: at(172), source: 'equipment',
        container, cell, equipmentTypes: [container] });
    }
    // 特殊栏跟随口袋滚动，三格之间有间隙，不能按连续的背包网格推算。
    for (const [index, dx] of [387, 485, 584].entries()) {
      const container = `special${index + 1}`;
      if (excludedEquipment?.[container]) continue;
      regions.push({ x: own + at(dx), y: pockets.y - at(2), w: at(89), h: at(90),
        source: 'equipment', container, cell, equipmentTypes: ['specialSlot'] });
    }
    const slots = [
      ['earpiece', -789, 221, 172, 172, ['headphones']],
      ['headwear', -543, 221, 172, 172, ['helmet', '6ae86466726040b858086332']],
      ['faceCover', -297, 220, 170, 167, ['helmet', '6ae86466726040b858086332', '6ae867bee0a2cd1aac055edf', '6ae867bd630aa29a5c055ede', '6ae867bf063e50592c055ee0', '6ae875046ff1388359032d4c']],
      ['armband', -789, 443, 172, 63, ['5b3f15d486f77432d0509248']],
      ['armor', -543, 442, 170, 167, ['armor']],
      ['eyewear', -297, 442, 170, 167, ['glasses']],
      ['dogtag', -788, 547, 170, 73, ['6aa0113024680d57d406b661']],
      ['primary', -788, 668, 421, 167, ['gun']],
      ['secondary', -788, 894, 421, 167, ['gun']],
      ['holster', -297, 668, 170, 167, ['5447b5cf4bdc2d65278b4567']],
      ['scabbard', -297, 894, 170, 167, ['5447e1d04bdc2dff2f8b4567', '6ae864612cb831a2b808632e', '6ae86461a9a43f9f0608632f']],
    ];
    for (const [container, dx, y, w, h, equipmentTypes] of slots) {
      if (container === 'dogtag' ? excludedEquipment?.dogtag !== false : excludedEquipment?.[container] === true) continue;
      const box = { x: own + at(dx), y: at(y), w: at(w), h: at(h) };
      if (box.x < 0 || box.x + box.w > own || box.y + box.h > viewBottom) continue;
      regions.push({ ...box, source: 'equipment', container, cell, equipmentTypes });
    }
  }


  if (rightLoot) {
    const other = findPockets(right, at(360), viewBottom - at(190));
    if (other) {
      regions.push(...grids(right + at(174), Math.max(at(360), other.y - at(500)), other.y - at(32), 'right', 'rig'));
      regions.push(...pocketRegions(other, 'right', 'pockets'));
      const otherBag = grids(right + at(174), Math.round(other.y + cell + at(31)),
        Math.min(viewBottom, other.y + at(350)), 'right', 'backpack', true);
      if (otherBag.length) regions.push(...grids(otherBag[0].x, otherBag[0].y, viewBottom, 'right', 'backpack', true));
    }
  }
  return result('inventory', regions);
}

function isInsuredSlot({ width, height, pixels }, box, cell) {
  const { x, y, w, h } = box;
  const orange = (px, py) => {
    if (px < 0 || py < 0 || px >= width || py >= height) return false;
    const i = (py * width + px) * 4;
    const b = pixels[i], g = pixels[i + 1], r = pixels[i + 2];
    return r > 100 && g > 60 && r > g * 1.14 && r < g * 2 && g > b * 1.24;
  };
  const at = n => Math.round(n * cell / 84.16);
  // One edge can belong to a neighbouring insured slot. Require three long edges.
  function edge(horizontal, start, length, fixed) {
    for (let d = -at(3); d <= at(3); d++) {
      let count = 0;
      for (let j = 1; j <= 16; j++) {
        const p = start + Math.round(length * j / 17);
        if (horizontal ? orange(p, fixed + d) : orange(fixed + d, p)) count++;
      }
      if (count >= 13) return true;
    }
    return false;
  }
  if ([edge(true, x, w, y), edge(true, x, w, y + h - 1), edge(false, y, h, x),
    edge(false, y, h, x + w - 1)].filter(Boolean).length >= 3) return true;
  // The hollow shield moves up one line when durability is shown below it.
  for (const offset of [23, 41]) {
    for (let dy = -at(4); dy <= at(4); dy++) for (let dx = -at(4); dx <= at(4); dx++) {
      const cx = x + w - at(15) + dx, top = y + h - at(offset) + dy;
      const hit = (u, v) => orange(cx + at(u), top + at(v));
      if (!hit(0, 1) || hit(0, 6) || hit(-2, 5) || hit(2, 5)) continue;
      if (hit(-4, 1) && hit(4, 1) && hit(-6, 5) && hit(6, 5)
          && hit(-4, 10) && hit(4, 10) && (hit(0, 13) || hit(0, 14))) return true;
    }
  }
  return false;
}

module.exports = { detectBackpackRegions, isInsuredSlot };
