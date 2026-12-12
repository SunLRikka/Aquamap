'use strict';

// 小血条的字只有约 8 px 高。用简单线段描述通用数字骨架，联合分字与读数。
// 不依赖游戏字体或背包 OCR 进程。兼容斜杠零、窄 1、相邻笔画粘连。
const paths = {
  0: ['10 50 61 68 59 19 08 01 10', '08 61'],
  1: ['02 30 39', '09 69'],
  2: ['00 50 61 63 08 09 69'],
  3: ['00 60 24 54 65 68 59 09'],
  4: ['59 50 06 66'],
  5: ['60 00 04 54 65 68 59 09'],
  6: ['60 10 01 08 19 59 68 65 54 04'],
  7: ['00 60 61 27 29'],
  8: ['10 50 61 63 54 14 03 01 10', '14 05 08 19 59 68 65 54'],
  9: ['65 15 04 01 10 50 61 68 59 09'],
  '/': ['09 60'],
};

function glyph(char, lines) {
  const aspect = char === '1' ? .51 : char === '/' ? .72 : .8;
  const segments = [];
  for (const line of lines) {
    const points = line.split(' ').map(p => [Number(p[0]) * aspect / .8, Number(p[1])]);
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1], [u, v] = points[i];
      segments.push([x, y, u - x, v - y]);
    }
  }
  const ink = [];
  for (let y = 0; y < 10; y++) for (let col = 0; col < 8; col++) {
    const x = (col - .5) * aspect / .8;
    let nearest = Infinity;
    for (const [u, v, dx, dy] of segments) {
      const t = Math.min(1, Math.max(0, ((x - u) * dx + (y - v) * dy) / (dx * dx + dy * dy)));
      nearest = Math.min(nearest, (u + t * dx - x) ** 2 + (v + t * dy - y) ** 2);
    }
    ink.push(Math.exp(-nearest / .85));
  }
  const norm = Math.hypot(...ink);
  return { char, aspect, ink: ink.map(v => v / norm) };
}
const glyphs = Object.entries(paths).map(([char, lines]) => glyph(char, lines));

// 上限前的斜线与首位数字常常粘连。将斜线也作为一个字符读取，保留窄的首位 1。
const formats = {
  hp: { prefix: /^\d{1,2}(?:\/\d{0,2})?$/, complete: /^\d{1,2}\/\d{1,2}$/ },
  supply: { prefix: /^\d{1,3}$/, complete: /^\d{1,3}$/ },
  max: { prefix: /^\/\d{0,3}$/, complete: /^\/\d{2,3}$/ },
};

function readDigits(rows, kind) {
  const { prefix, complete } = formats[kind];
  const height = rows.length, width = rows[0]?.length;
  if (height < 5 || height > 72 || !width || width > 5 * height) return null;
  // 将每段候选墨迹归一到相同大小。窄字不强行拉宽到两个字的间距。
  // 抗锯齿让小字的上下边缘比笔画中心更淡。
  const inset = height < 8 ? .3 : 0;
  const sample = new Float32Array(80);
  function candidates(left, right) {
    const w = right - left;
    let norm = 0;
    for (let i = 0; i < 80; i++) {
      const x = Math.max(left, Math.min(right - 1, left + (i % 8 + .5) * w / 8 - .5));
      const y = Math.max(0, Math.min(height - 1, (Math.floor(i / 8) + .5) * (height - 2 * inset) / 10 - .5 + inset));
      const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, right - 1);
      const a = rows[y0], b = rows[Math.min(y0 + 1, height - 1)];
      const v = (a[x0] + (a[x1] - a[x0]) * (x - x0)) * (1 - y + y0) +
        (b[x0] + (b[x1] - b[x0]) * (x - x0)) * (y - y0);
      sample[i] = v;
      norm += v * v;
    }
    if (!norm) return [];
    norm = Math.sqrt(norm);
    const result = [];
    for (const { char, aspect, ink } of glyphs) {
      const delta = w / height - aspect;
      if (Math.abs(delta) > .29 || (kind === 'supply' && char === '/')) continue;
      let dot = 0;
      for (let i = 0; i < 80; i++) dot += sample[i] * ink[i];
      const cost = 1 - dot / norm + delta * delta * .65;
      if (cost < .32) result.push({ char, cost });
    }
    return result;
  }
  // 每个切点只保留各语法位置的最优路径。血量必须有可辨认的斜线，不能把一串数硬拆开。
  const states = Array.from({ length: width + 1 }, () => new Map());
  states[0].set('', { text: '', cost: 0 });
  for (let x = 0; x < width; x++) {
    if (!states[x].size) continue;
    for (let end = x + Math.ceil(height * .3); end <= Math.min(width, x + height * 1.09); end++) {
      if (end < width && width - end < height * .3) continue;
      for (const { char, cost } of candidates(x, end)) for (const prev of states[x].values()) {
        const text = prev.text + char;
        if (!prefix.test(text)) continue;
        const key = text.replace(/\d/g, 'd'), total = prev.cost + cost * (end - x);
        if (total < (states[end].get(key)?.cost ?? Infinity)) states[end].set(key, { text, cost: total });
      }
    }
  }
  let best;
  for (const item of states[width].values()) {
    if (!complete.test(item.text)) continue;
    if (!best || item.cost < best.cost) best = item;
  }
  if (!best || best.cost / width > .215) return null;
  const [current, max] = best.text.split('/').map(s => s ? Number(s) : undefined);
  if (kind === 'max' && (max < 80 || max > 200)) return null;
  return { current, max, error: best.cost / width };
}

module.exports = { readDigits };
