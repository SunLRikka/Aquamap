'use strict';

const { readDigits } = require('./health-digits');
const { PARTS } = require('./health-page');

// 以 1080p 居中画布为坐标系。每个点在数值中央，双臂、双腿按人体朝向排列。
const centers = {
  head: [457, 224], chest: [328, 322], stomach: [328, 402],
  rightArm: [162, 402], leftArm: [494, 402], rightLeg: [207, 564], leftLeg: [447, 564],
};

// 先找成行的亮字，再读原分辨率像素。暗色占位零、字边阴影和补给增减速率不应拼进数值。
function inkBox(frame, cx, cy, halfWidth, halfHeight, kind, threshold = kind === 'supply' ? 105 : 85) {
  const { pixels, width, scale } = frame;
  const left = Math.round((cx - halfWidth) * scale), right = Math.round((cx + halfWidth) * scale);
  const top = Math.round((cy - halfHeight) * scale), bottom = Math.round((cy + halfHeight) * scale);
  const hp = kind === 'hp', big = kind === 'supply';
  function ink(i) {
    const b = pixels[i], g = pixels[i + 1], r = pixels[i + 2];
    return big ? Math.max(Math.min(b, g), r) : Math.min(r, g, b);
  }
  let start = -1, best, score = -Infinity;
  for (let y = top; y <= bottom; y++) {
    let count = 0;
    if (y < bottom) for (let i = (y * width + left) * 4, end = i + (right - left) * 4; i < end; i += 4) {
      if (ink(i) >= threshold) count++;
    }
    if (count >= (hp ? 2 : 1)) {
      if (start === -1) start = y;
    } else if (start !== -1) {
      const h = (y - start) / scale;
      const rank = -Math.abs((start + y) / 2 / scale - cy) - Math.abs(h - (big ? 21 : hp ? 8 : 10));
      if (h >= (big ? 16 : 5.5) && h <= (big ? 27 : hp ? 11 : 14) && rank > score) {
        score = rank;
        best = { top: start, bottom: y };
      }
      start = -1;
    }
  }
  if (!best) return null;
  let l = right, r = left;
  for (let y = best.top; y < best.bottom; y++) for (let x = left; x < right; x++) {
    if (ink((y * width + x) * 4) >= threshold) { l = Math.min(l, x); r = Math.max(r, x + 1); }
  }
  if (l === left || r === right || r <= l || (hp && (r - l < scale * 11 || r - l > scale * 40))) return null;
  const rows = [];
  for (let y = best.top; y < best.bottom; y++) {
    const row = [];
    for (let x = l; x < r; x++) row.push(Math.max(0, ink((y * width + x) * 4) - (big ? 60 : 35)));
    rows.push(row);
  }
  return { x: (r + l) / (2 * scale), y: (best.top + best.bottom) / (2 * scale), rows };
}

function barEvidence({ pixels, width, scale }, x, y) {
  // 读色条的两端，跳过中央白字。空槽本身不能证明损毁，还要有叉号或 0/上限。
  let colored = 0, red = 0, cross = 0, last = 0;
  for (let dx = -59; dx <= 59; dx++) {
    if (Math.abs(dx) <= 18) continue;
    const at = (Math.floor(y * scale) * width + Math.floor((x + dx) * scale)) * 4;
    const b = pixels[at], g = pixels[at + 1], r = pixels[at + 2];
    if (Math.max(r, g) > 28 && Math.max(r, g) > b * 1.6 + 12) {
      if (dx < -18 || colored >= 28) {
        colored++; last = dx + 61;
        if (r > g * 3) red++;
      }
    }
  }
  for (let dx = 51; dx <= 58; dx++) for (let dy = -3; dy <= 3; dy++) {
    const at = (Math.floor((y + dy) * scale) * width + Math.floor((x + dx) * scale)) * 4;
    if (pixels[at + 2] > 60 && pixels[at + 1] < 45 && pixels[at] < 45) cross++;
  }
  const state = cross >= 7 && !colored ? 'black' : red >= 2 && red > colored * .7 ? 'red' : null;
  return { state, colored, fill: last / 122 };
}

// 数字右对齐。斜线和末位可能只隔一个物理像素，大小字各自找边界。
function supplyNumber(frame, end, y, limit) {
  for (const offset of [0, -1, 1, -2, 2, -3, 3]) {
    const box = limit ? inkBox(frame, end + 19 + offset, y + 5, 18, 9, 'max')
      : inkBox(frame, end - 25 + offset, y, 27, 20, 'supply');
    if (!box || (!limit && Math.abs(box.x + box.rows[0].length / frame.scale / 2 - end) > 5)) continue;
    const digits = readDigits(box.rows, limit ? 'max' : 'supply');
    if (!digits || digits.current > 200) continue;
    return { y: box.y, current: digits.current, max: digits.max };
  }
  return null;
}

function supplies(frame, dx, dy) {
  // 健康参数区和通用底栏的排版不同。两个数值必须处在同一行且间距匹配。
  for (const [x, y, gap] of [[330 + dx, 900 + dy, 189], [399, 906, 149]]) {
    const found = [];
    for (const [id, end] of [['water', x], ['energy', x + gap]]) {
      const value = supplyNumber(frame, end, y, false);
      if (!value) break;
      const limit = supplyNumber(frame, end, value.y, true);
      // 圈住整个右对齐的三位数槽。只跟着亮字走时，个位数会把框推到右侧上限和增减速率上。
      found.push({ id, x: end - 26, y: value.y, current: value.current,
        max: limit && limit.max >= value.current ? limit.max : null });
    }
    if (found.length === 2 && Math.abs(found[0].y - found[1].y) < 3) return found;
  }
  return [];
}

function readBar(frame, id, x, y, threshold) {
  const box = inkBox(frame, x, y, 32, 32, 'hp', threshold);
  if (!box || Math.abs(box.x - x) > 14) return null;
  const bar = barEvidence(frame, box.x, box.y);
  if (!bar.colored && !bar.state) return null;
  const fixedMax = id === 'head' || id === 'chest' ? PARTS[id][1] : undefined;
  const digits = readDigits(box.rows, 'hp');
  if (!digits || digits.max < 1 || digits.max > PARTS[id][1] || digits.current > digits.max) return null;
  if (fixedMax && digits.max !== fixedMax) return null;
  if ((bar.state === 'black') !== (digits.current === 0)) return null;
  // 中间的白字会挡住填充边界。两端看得清时，用色条排除 05/85 等矛盾读数。
  const ratio = digits.current / digits.max;
  const obscured = bar.fill >= .33 && bar.fill <= .36;
  if (obscured ? ratio < .30 || ratio > .70 : Math.abs(bar.fill - ratio) > .04) return null;
  return { id, x: box.x, y: box.y, current: digits.current, max: digits.max, state: bar.state };
}

function readHealthPage({ pixels, width, height }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || height < 720 || width < height ||
      pixels?.length !== width * height * 4) return null;
  const frame = { pixels, width, scale: height / 1080 };
  const matches = [];
  for (const [id, [x, y]] of Object.entries(centers)) {
    // 小字抗锯齿后笔画更暗。损毁时没法用填充长度校验上限，换阈值复读，冲突则只报损毁。
    const bar = readBar(frame, id, x, y, height < 1080 ? 55 : 110) || readBar(frame, id, x, y);
    if (height < 1080 && bar?.state === 'black') {
      const check = readBar(frame, id, x, y, 145) || readBar(frame, id, x, y);
      if (check && check.max !== bar.max) continue;
    }
    if (bar) matches.push({ bar, dx: bar.x - x, dy: bar.y - y });
  }
  if (matches.length < 2) return null;
  const median = axis => matches.map(row => row[axis]).sort((a, b) => a - b)[Math.floor(matches.length / 2)];
  const dx = median('dx'), dy = median('dy');
  const bars = matches.filter(m => Math.abs(m.dx - dx) < 5 && Math.abs(m.dy - dy) < 5).map(m => m.bar);
  if (bars.length < 2) return null;
  let confirmed = bars.length;
  for (const [id, [cx, cy]] of Object.entries(centers)) {
    if (bars.some(bar => bar.id === id)) continue;
    const x = cx + dx, y = cy + dy;
    const { state, fill, colored } = barEvidence(frame, x, y);
    // 多处损毁时数字可能已经消失。空槽和右端叉号同时出现才算独立证据。
    if (state === 'black') confirmed++;
    // 统一配色模式下，明显见底的短血条仍值得提醒，但不能从颜色推断上限。
    if (state || (colored >= 3 && fill < .28)) bars.push({ id, x, y, state: state || 'red' });
  }
  if (confirmed < 4) return null;
  return [...bars, ...supplies(frame, dx, dy)].map(row => ({ ...row,
    x: Math.round(row.x * frame.scale), y: Math.round(row.y * frame.scale) }));
}

module.exports = { readHealthPage };
