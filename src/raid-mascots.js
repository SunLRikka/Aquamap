'use strict';

const signatures = require('./raid-effect-signatures');

// 1080 高的局内 HUD 轮廓采样点。取轮廓而非整块背景，避开各部位的交界线。
const contours = {
  head: [[64,35],[67,27],[74,24],[82,28],[85,37],[80,47],[66,49]],
  chest: [[61,56],[56,68],[54,80],[52,94],[66,92],[79,94],[92,83],[88,69]],
  stomach: [[54,102],[51,115],[61,119],[70,126],[81,119],[87,111],[85,101]],
  left: [[49,68],[42,78],[33,94],[28,106],[28,122],[31,136],[39,136],[36,119],[42,102],[49,90]],
  right: [[99,61],[106,74],[113,90],[117,103],[115,121],[110,136],[102,133],[106,116],[102,99],[96,88]],
  legL: [[47,143],[46,164],[46,191],[47,216],[40,231],[53,223],[57,195],[60,171],[68,146]],
  legR: [[72,141],[77,162],[86,186],[92,209],[94,235],[103,233],[102,209],[98,187],[97,160],[93,141]],
};

// Electron nativeImage.toBitmap() 返回 BGRA。局内状态识别不加载文字 OCR 或物价库。
function bodyPart(points, read) {
  let green = 0, hurt = 0, black = 0;
  for (const [x, y] of points) {
    let good = false, bad = false, dark = false, edge = false;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const [r, g, b] = read(x + i, y + j);
      if (g > 43 && g - r > 26 && g - b > 24) good = true;
      if (r > 105 && r - b > 54 && r > g * 0.92) bad = true;
      if (Math.max(r, g, b) < 31) dark = true;
      if (Math.max(r, g, b) > 57) edge = true;
    }
    if (good) green++;
    else if (bad) hurt++;
    else if (dark && edge) black++;
  }
  const min = Math.ceil(points.length * .62);
  if (green >= min) return 'normal';
  if (hurt >= min) return 'hurt';
  if (black >= min) return 'black';
  return null;
}

// 形状和颜色都要吻合。取最接近的候选，低对比背景、相近候选一律不猜。
function effectAt(read, x, y, side) {
  const luma = Array(16).fill(0), color = [0, 0, 0];
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
    const [r, g, b] = read(x + (i + .5) * side / 16, y + (j + .5) * side / 16);
    color[0] += r / 256; color[1] += g / 256; color[2] += b / 256;
    luma[(j >> 2) * 4 + (i >> 2)] += (r * .299 + g * .587 + b * .114) / 16;
  }
  if (Math.max(...luma) - Math.min(...luma) < 32) return null;
  let best = Infinity, next = Infinity, result;
  for (const [art, label, rgb, pattern] of signatures) {
    let error = 0;
    for (let i = 0; i < 3; i++) error += (color[i] - rgb[i]) ** 2 / 3;
    for (let i = 0; i < 16; i++) error += (luma[i] - pattern[i]) ** 2 / 16;
    if (error < best) { next = best; best = error; result = { art, label }; }
    else if (error < next) next = error;
  }
  return best < 665 && best < next * .72 ? { ...result, error: best } : null;
}

function detectHealth({ pixels, width, height }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || height < 540 || width < height || pixels?.length !== width * height * 4) return [];
  const scale = height / 1080;
  const read = (x, y) => {
    const at = (Math.round(y * scale) * width + Math.round(x * scale)) * 4;
    return [pixels[at + 2], pixels[at + 1], pixels[at]];
  };
  const parts = Object.fromEntries(Object.entries(contours).map(([key, points]) => [key, bodyPart(points, read)]));
  const colored = Object.values(parts).filter(p => p === 'normal' || p === 'hurt');
  if (colored.length < 4 || !parts.chest || !parts.head) return [];
  // 暮色、黄色室内灯光、绿色植被也可能命中颜色阈值。轮廓外两列不该同时呈现同样的颜色。
  for (const x of [12, 135]) {
    const outside = bodyPart(Array.from({ length: 12 }, (_, i) => [x, 30 + 17 * i]), read);
    if (outside && colored.filter(p => p === outside).length >= 4) return [];
  }
  const alerts = [];
  const injured = v => v === 'hurt' || v === 'black';
  const add = (art, name, value) => alerts.push({ art, label: name + (value === 'black' ? '损毁' : '受伤') });
  if (injured(parts.left) && injured(parts.right)) add('arms', '双臂', parts.left === parts.right ? parts.left : 'hurt');
  else if (injured(parts.left)) add('arm-l', '手臂', parts.left);
  else if (injured(parts.right)) add('arm-r', '手臂', parts.right);
  if (injured(parts.legL) || injured(parts.legR)) add('legs', injured(parts.legL) && injured(parts.legR) ? '双腿' : '腿部',
    injured(parts.legL) && injured(parts.legR) && parts.legL !== parts.legR ? 'hurt' : injured(parts.legL) ? parts.legL : parts.legR);
  if (injured(parts.stomach)) add('stomach', '腹部', parts.stomach);
  if (injured(parts.chest)) add('chest-hurt', '胸部', parts.chest);
  if (injured(parts.head)) add('head', '头部', parts.head);
  // 状态图标从人体右上角向右排列，允许缩放和像素取整的偏差。
  for (let slot = 0; slot < 8; slot++) {
    let best;
    for (const step of [23, 25, 27]) for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const match = effectAt(read, 147.5 + step * slot + dx, 8.5 + dy, 21);
      if (match && (!best || match.error < best.error)) best = match;
    }
    if (best && !alerts.some(item => item.art === best.art)) alerts.push({ art: best.art, label: best.label });
  }
  return alerts;
}

function canValue(settings) {
  return settings.backpackValueEnabled !== false && settings.ocrEnabled !== false &&
    Boolean(settings.backpackGridEnabled || settings.backpackHudEnabled || settings.mascotTreasure === true);
}

function treasureMarks(payload, display) {
  const cutoff = display.backpackValueThreshold * 3;
  if (display.mascotTreasure !== true || !Number.isFinite(cutoff) || cutoff <= 0 ||
      payload.status !== 'inventory' || payload.phase === 'provisional') return [];
  const { width, height } = payload.imageSize || {};
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];
  const marks = [];
  const sorted = (payload.rows || []).filter(row => row.itemId && ['keep', 'value'].includes(row.advice) &&
    !row.needsReview && Number.isFinite(row.perSlot) && row.perSlot >= cutoff && !(display.backpackIgnoreInsured && row.insured))
    .sort((a, b) => b.perSlot - a.perSlot);
  const size = Math.round(height * .075);
  for (const row of sorted) {
    const { x, y, w, h } = row.bounds || {};
    if (![x, y, w, h, width, height].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) continue;
    const left = Math.max(0, Math.min(width - size, x + (w - size) / 2));
    const top = y >= size ? y - size : y + h;
    if (top + size > height || marks.some(m => Math.abs(m.left - left) < size && Math.abs(m.top - top) < size)) continue;
    marks.push({ art: ['chest', 'ruby', 'coin'][marks.length], left, top, size, below: top > y });
    if (marks.length === 3) break;
  }
  return marks;
}

module.exports = { detectHealth, canValue, treasureMarks };
