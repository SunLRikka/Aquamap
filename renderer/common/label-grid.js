// One screen-space occupancy grid per main-map frame. Never change world coordinates,
// persisted toggles or the full list used by the legend's location navigator.
export class LabelGrid {
  #cells = new Map();
  reserve(x, y, width, height, required = false) {
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return false;
    const left = x - width / 2, right = x + width / 2, top = y - height / 2, bottom = y + height / 2;
    const keys = [];
    for (let i = Math.floor(left / 48); i <= Math.floor(right / 48); ++i) {
      for (let j = Math.floor(top / 48); j <= Math.floor(bottom / 48); ++j) {
        const key = `${i},${j}`;
        if (!required && this.#cells.get(key)?.some(b => left < b.right && right > b.left && top < b.bottom && bottom > b.top)) return false;
        keys.push(key);
      }
    }
    const box = { left, right, top, bottom };
    for (const key of keys) {
      if (!this.#cells.has(key)) this.#cells.set(key, []);
      this.#cells.get(key).push(box);
    }
    return true;
  }
  rotated(x, y, width, height, degrees = 0) {
    const angle = degrees * Math.PI / 180;
    const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
    return this.reserve(x, y, c * width + s * height, s * width + c * height);
  }
}

export function mapPriority(m) {
  if (m.offFloor) return 9;
  if (m.extractIds || m.group === 'transit') return 0;
  if (m.callout || m.group.startsWith('boss:') || m.group === 'sniperScav' || m.group === 'cultist') return 1;
  if (m.group === 'label' || m.group === 'labelUpper') return 2;
  if (m.roomLabel) return 3;
  if (m.group.startsWith('wiki') || m.group === 'lock') return 4;
  if (m.group.startsWith('loot:') || m.group === 'loose') return 7;
  return 5;
}
