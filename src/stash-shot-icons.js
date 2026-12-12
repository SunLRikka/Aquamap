'use strict';
const { inflateSync } = require('node:zlib');

const iconCache = new Map();
let iconIndex;

function loadStashItemIcon(item, shape = 'grid') {
  const id = item?.id;
  if (typeof id !== 'string') return null;
  iconIndex ??= require('./stash-shot-icon-index.json');
  if (!Object.hasOwn(iconIndex, id)) return null;
  const [grid, square] = iconIndex[id];
  const feature = shape === 'icon' ? square || grid : grid || square;
  if (!feature) return null;
  if (!iconCache.has(feature)) {
    const [width, height, encoded] = feature;
    const bgr = inflateSync(Buffer.from(encoded, 'base64'), { maxOutputLength: width * height * 3 });
    if (bgr.length !== width * height * 3) return null;
    const pixels = Buffer.alloc(width * height * 4, 255);
    for (let i = 0; i < width * height; i++) bgr.copy(pixels, i * 4, i * 3, i * 3 + 3);
    iconCache.set(feature, { width, height, pixels });
  }
  return iconCache.get(feature);
}

function sample({ width, pixels }, x, y, dx = 0, dy = 0) {
  // Average a small patch: the reference has already been downsampled, while
  // the screenshot can be several times larger and has subpixel grid offsets.
  const left = Math.round(x - dx), right = Math.round(x + dx);
  const top = Math.round(y - dy) * width, bottom = Math.round(y + dy) * width;
  const channel = c => (pixels[(top + left) * 4 + c] + pixels[(top + right) * 4 + c]
    + pixels[(bottom + left) * 4 + c] + pixels[(bottom + right) * 4 + c]) / 4;
  const blue = channel(0), green = channel(1), red = channel(2), alpha = channel(3);
  return { luminance: .21 * red + .72 * green + .07 * blue, redBlue: red - blue, greenBlue: green - blue, alpha };
}

function correlation(a, b) {
  const avg = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const aMean = avg(a), bMean = avg(b);
  let dot = 0, aEnergy = 0, bEnergy = 0;
  for (let index = 0; index < a.length; index++) {
    const x = a[index] - aMean, y = b[index] - bMean;
    dot += x * y;
    aEnergy += x * x;
    bEnergy += y * y;
  }
  if (Math.min(aEnergy, bEnergy) / a.length < 16) return 0;
  return dot / Math.sqrt(aEnergy * bEnergy);
}

function iconScore(image, slot, icon) {
  if (!icon?.pixels || !Number.isInteger(icon.width) || !Number.isInteger(icon.height)
      || icon.width < 4 || icon.height < 4 || icon.pixels.length !== icon.width * icon.height * 4) return -1;
  const targetRatio = slot.w / slot.h;
  const ratio = icon.width / icon.height;
  const matches = actual => Math.abs(Math.log(actual / targetRatio)) < .2;
  const rotations = [];
  if (matches(ratio)) rotations.push((u, v) => [u, v], (u, v) => [1 - u, 1 - v]);
  if (matches(1 / ratio)) rotations.push((u, v) => [v, 1 - u], (u, v) => [1 - v, u]);
  let best = -1;
  for (const rotate of rotations) {
    const reference = [], actual = [];
    // Exclude the top label, the lower-right badge, and the outer grid lines.
    for (let row = 4; row < 18; row++) for (let col = 2; col < 18; col++) {
      const u = (col + .5) / 20, v = (row + .5) / 20;
      if (u > .70 && v > .70) continue;
      const [rx, ry] = rotate(u, v);
      const template = sample(icon, rx * icon.width - .5, ry * icon.height - .5);
      if (template.alpha < 216) continue;
      reference.push(template);
      actual.push(sample(image, slot.x + u * slot.w - .5, slot.y + v * slot.h - .5,
        slot.w > 30 ? slot.w / 80 : 0, slot.h > 30 ? slot.h / 80 : 0));
    }
    if (reference.length < 30) continue;
    const get = (key, values) => values.map(sample => sample[key]);
    const match = key => correlation(get(key, reference), get(key, actual));
    // Correlation alone loses a solid paint's hue. Compare chroma directly
    // as well, clipping outliers from status overlays and the scene behind it.
    let error = 0;
    for (let i = 0; i < reference.length; i++) {
      error += Math.min(32, Math.abs(reference[i].redBlue - actual[i].redBlue)
        + Math.abs(reference[i].greenBlue - actual[i].greenBlue));
    }
    const color = 1 - error / (32 * reference.length);
    const score = .64 * match('luminance') + .10 * match('redBlue') + .06 * match('greenBlue') + .20 * color;
    best = Math.max(best, score);
  }
  return best;
}

async function matchStashItemIcon(image, slot, candidates, loadItemIcon = loadStashItemIcon) {
  if (typeof loadItemIcon !== 'function' || !candidates.length) return null;
  const equipped = slot.source === 'equipment';
  const shape = equipped && Math.abs(slot.w / slot.h - 1) < .2 ? 'icon' : 'grid';
  const pad = equipped ? Math.round(Math.min(slot.w, slot.h) * .025) : 0;
  const inner = { x: slot.x + pad, y: slot.y + pad, w: slot.w - 2 * pad, h: slot.h - 2 * pad };
  const ranked = await Promise.all(candidates.map(async item => {
    let icon;
    try { icon = await loadItemIcon(item, shape); } catch { return null; }
    let score = iconScore(image, slot, icon);
    if (pad) score = Math.max(score, iconScore(image, inner, icon));
    return score === -1 ? null : { item, score };
  }));
  if (ranked.some(match => !match)) return null;
  ranked.sort((a, b) => b.score - a.score);
  const [winner, second] = ranked;
  return winner?.score >= .61 && (!second || winner.score - second.score >= .08) ? winner.item : null;
}

const SECURE_FLASH = '590c621186f774138d11ea29';
const ENCRYPTED_FLASH = '660bbc47c38b837877075e47';
function isFlashDrivePair(slot, candidates) {
  return slot.cols === 1 && slot.rows === 1 && candidates.length === 2
    && candidates.some(item => item.id === SECURE_FLASH) && candidates.some(item => item.id === ENCRYPTED_FLASH);
}
async function resolveFlashDrivePair(image, slot, candidates, loadItemIcon) {
  if (!isFlashDrivePair(slot, candidates)) return null;
  // The snapshots may contain identical art. Only a confident comparison can
  // override the ordinary drive when OCR read a label shared by both items.
  return await matchStashItemIcon(image, slot, candidates, loadItemIcon)
    || candidates.find(item => item.id === SECURE_FLASH);
}

module.exports = { loadStashItemIcon, matchStashItemIcon, iconScore, isFlashDrivePair, resolveFlashDrivePair };
