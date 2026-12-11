'use strict';
const { inflateSync } = require('node:zlib');

const iconCache = new Map();
let iconIndex;

function loadStashItemIcon(item) {
  const id = item?.id;
  if (typeof id !== 'string') return null;
  iconIndex ??= require('./stash-shot-icon-index.json');
  if (!Object.hasOwn(iconIndex, id)) return null;
  if (!iconCache.has(id)) {
    const [width, height, encoded] = iconIndex[id];
    const pixels = inflateSync(Buffer.from(encoded, 'base64'), { maxOutputLength: width * height * 4 });
    iconCache.set(id, { width, height, pixels });
  }
  return iconCache.get(id);
}

function sample({ width, pixels }, x, y) {
  const i = (Math.round(y) * width + Math.round(x)) * 4;
  const [blue, green, red, alpha] = pixels.subarray(i, i + 4);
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
      || icon.width < 8 || icon.height < 8 || icon.pixels.length !== icon.width * icon.height * 4) return -1;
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
    for (let row = 0; row < 12; row++) for (let col = 0; col < 12; col++) {
      const u = .10 + col * .073, v = .24 + row * .054;
      if (u > .70 && v > .70) continue;
      const [rx, ry] = rotate(u, v);
      const template = sample(icon, rx * (icon.width - 1), ry * (icon.height - 1));
      if (template.alpha < 216) continue;
      reference.push(template);
      actual.push(sample(image, slot.x + u * (slot.w - 1), slot.y + v * (slot.h - 1)));
    }
    if (reference.length < 30) continue;
    const get = (key, values) => values.map(sample => sample[key]);
    const match = key => correlation(get(key, reference), get(key, actual));
    const score = .74 * match('luminance') + .15 * match('redBlue') + .11 * match('greenBlue');
    best = Math.max(best, score);
  }
  return best;
}

async function matchStashItemIcon(image, slot, candidates, loadItemIcon = loadStashItemIcon) {
  if (typeof loadItemIcon !== 'function' || candidates.length > 12) return null;
  const ranked = await Promise.all(candidates.map(async item => {
    let icon;
    try { icon = await loadItemIcon(item); } catch { return null; }
    const score = iconScore(image, slot, icon);
    return score === -1 ? null : { item, score };
  }));
  if (ranked.some(match => !match)) return null;
  ranked.sort((a, b) => b.score - a.score);
  const [winner, second] = ranked;
  return winner?.score >= .61 && (!second || winner.score - second.score >= .15) ? winner.item : null;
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
