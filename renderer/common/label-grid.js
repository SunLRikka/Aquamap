// One screen-space occupancy grid per main-map frame. Never change world coordinates,
// persisted toggles or the full list used by the legend's location navigator.
export class LabelGrid {
  #cells = new Map();
  reserve(x, y, width, height, required = false, pin = 0, checkOnly = false) {
    // 强显只叠画。优先标记先登记硬占位，连放大后的常显图标也要给它让位。
    if (pin === 1) return true;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return false;
    const left = x - width / 2, right = x + width / 2, top = y - height / 2, bottom = y + height / 2;
    const keys = [];
    for (let i = Math.floor(left / 48); i <= Math.floor(right / 48); ++i) {
      for (let j = Math.floor(top / 48); j <= Math.floor(bottom / 48); ++j) {
        const key = `${i},${j}`;
        if (pin !== 2 && this.#cells.get(key)?.some(b => (!required || b.pinned) && left < b.right && right > b.left && top < b.bottom && bottom > b.top)) return false;
        keys.push(key);
      }
    }
    if (checkOnly) return true;
    const box = { left, right, top, bottom, pinned: pin === 2 };
    for (const key of keys) {
      if (!this.#cells.has(key)) this.#cells.set(key, []);
      this.#cells.get(key).push(box);
    }
    return true;
  }
  quest(x, y, size, pin) {
    // 普通任务只检查优先点，不占用自己下方的任务名位置。
    return this.reserve(x, y, size, size, true, pin, pin !== 2);
  }
  rotated(x, y, width, height, degrees = 0, pin = 0) {
    const angle = degrees * Math.PI / 180;
    const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
    return this.reserve(x, y, c * width + s * height, s * width + c * height, false, pin);
  }
}

const ROAD_NAME = /(?:大街|大道|街道|街|巷|公路|路|胡同|\b(?:street|road|avenue|lane|boulevard|prospekt|st\.|ave\.))$/i;

export function markerPin(pins, key) {
  const value = pins?.[key];
  return value === 1 || value === 2 ? value : 0;
}

export function mapPriority(m, pins) {
  if (markerPin(pins, m.group) === 2) return -1;
  if (m.offFloor) return 9;
  if (m.extractIds || m.group === 'transit') return 0;
  if (m.callout || m.group.startsWith('boss:') || m.group === 'sniperScav' || m.group === 'cultist') return 1;
  if (m.group === 'label' || m.group === 'labelUpper') return ROAD_NAME.test(String(m.label || '').trim()) ? 6 : 2;
  if (m.roomLabel) return 3;
  if (m.group.startsWith('wiki') || m.group === 'lock') return 4;
  if (m.group.startsWith('loot:') || m.group === 'loose') return 7;
  return 5;
}
