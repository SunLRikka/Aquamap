'use strict';

// 每张图独立解析。只把章节候选和目标传给核对页，不保留整屏文字、文件名和仓库内容。
function storyShotEvidence(raw, width, height) {
  let reply;
  try { reply = JSON.parse(raw); } catch { /* 兼容只返回文字的旧引擎 */ }
  const text = reply?.text ?? (reply ? '' : String(raw || ''));
  const source = reply?.lines?.length ? reply.lines : text.split(/\r?\n/).map(text => ({ text }));
  const rows = source.map(line => {
    const box = line.box || [];
    const xs = box.map(p => p[0]), ys = box.map(p => p[1]);
    return {
      text: String(line.text || '').normalize('NFKC').trim(),
      x: Math.min(...xs), y: Math.min(...ys), h: Math.max(...ys) - Math.min(...ys),
    };
  });
  const positioned = rows.length && rows.every(l => Number.isFinite(l.x) && Number.isFinite(l.y));
  if (positioned) rows.sort((a, b) => a.y - b.y || a.x - b.x);
  const result = { titles: [], main: [], optional: [], mode: null };
  let section = 'titles', heading;
  for (const line of rows) {
    const value = line.text.replace(/^[\s□☐☑■✔✓·•◻◇]+/, '').trim();
    const compact = value.replace(/\s/g, '');
    // 页脚是额外的冲突检查，缺失时仍以采集会话为准，绝不自动切换角色。
    const footer = compact.match(/\d+(?:\.\d+){2,}[^a-z]*[Il]?(pvps|pve|pvp)$/i);
    if (footer && (!positioned || !height || line.y > height * 0.8)) {
      result.mode = { pve: 'pve', pvp: 'regular', pvps: 'pvps' }[footer[1].toLowerCase()];
    }
    if (!value || (positioned && width && line.x > width * 0.65)) continue;
    if (/^(主要|主线|可选|次要)目标[:：]?$/.test(compact)) {
      section = /可选|次要/.test(compact) ? 'optional' : 'main';
      heading = line;
      continue;
    }
    if (/^(相关物品|任务奖励|章节奖励|主菜单|藏身处|返回)$/.test(compact)) { section = null; continue; }
    if (!section) continue;
    if (section === 'titles') {
      if (compact.startsWith('章节')) result.titles.length = 0;
      const title = value.replace(/^章\s*节\s*[:：]?\s*/, '').replace(/\s*已?激活$/, '');
      if (title.length >= 2 && title.length <= 22 && !/[。！？]/.test(title)) result.titles.push(title);
      continue;
    }
    // 目标下面的小字是剧情描述。右侧仓库行、计数、单独的勾选框也不能当目标。
    if (positioned && (line.x < heading.x - heading.h || line.h < heading.h * 0.76)) continue;
    if (/任务物品|专用仓库|带入战局|^如果|^我[的们要需]|[。！？]$/.test(value)) continue;
    const goal = value.replace(/^[1Il|](?=在|前往|找到|搜查|确认|与|将|向|和)/, '');
    if (/[\u3400-\u9fff]{2}/.test(goal) && !result[section].includes(goal)) result[section].push(goal);
  }
  return result;
}

// The story panel uses one checkbox column. Work in UI-scaled pixels so the
// checkbox border can be verified independently of OCR and of row text colour.
function storyCheckboxes(width, height, pixels) {
  const scale = height / 1440;
  const size = Math.round(26 * scale);
  if (size < 12) return [];
  const pixel = (x, y) => {
    const i = (y * width + x) * 4;
    return (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
  };
  const samples = [0.15, 0.32, 0.5, 0.68, 0.85];
  const groups = new Map();
  const inset = Math.max(2, Math.round(4 * scale));
  for (let x = Math.round(235 * scale); x <= Math.round(275 * scale); x++) {
    const rows = [];
    for (let y = Math.round(height * 0.24); y < height * 0.92 - size; y++) {
      const points = samples.map(p => Math.round(p * size));
      const border = points.flatMap(d => [pixel(x + d, y), pixel(x + d, y + size - 2),
        pixel(x + 1, y + d), pixel(x + size - 2, y + d)]);
      const light = border.reduce((total, value) => total + value, 0) / border.length;
      if (light < 57 || border.filter(value => value > light * .69).length < 18) continue;
      let marks = 0, area = 0;
      const bands = new Set();
      for (let dy = inset; dy < size - inset; dy++) {
        for (let dx = inset; dx < size - inset; dx++) {
          area++;
          if (pixel(x + dx, y + dy) > Math.max(39, light * .42)) {
            marks++;
            bands.add(Math.min(2, Math.floor(dx / size * 3)));
          }
        }
      }
      if (marks / area > .42) continue;
      const status = light > 130 && marks / area < .045 ? 'unchecked'
        : light < 125 && marks / area > .08 && bands.size === 3 ? 'checked' : 'unknown';
      rows.push({ x, y, size, status, light });
      y += size - 3;
    }
    if (rows.length) groups.set(x, rows);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length ||
    b.reduce((sum, row) => sum + row.light, 0) - a.reduce((sum, row) => sum + row.light, 0))[0] || [];
}

async function recognizeStoryImage({ width, height, pixels, ocr }) {
  const boxes = storyCheckboxes(width, height, pixels);
  const parse = raw => {
    try { return JSON.parse(raw)?.lines?.map(line => line.text) || []; }
    catch { return String(raw || '').split(/\r?\n/); }
  };
  const scale = height / 1440;
  const header = await ocr({ x: 0, y: 0, w: Math.round(width * .65), h: Math.round(340 * scale) });
  const result = storyShotEvidence(parse(header).join('\n'));
  const footer = await ocr({ x: 0, y: Math.floor(height * .925), w: Math.round(width * .35), h: Math.ceil(height * .075) });
  result.mode = storyShotEvidence(parse(footer).join('\n')).mode;
  result.rows = [];
  let type = null;
  let previous = Math.round(300 * scale);
  for (const box of boxes) {
    if (box.y - previous > Math.round(18 * scale)) {
      const heading = parse(await ocr({ x: Math.round(170 * scale), y: previous,
        w: Math.round(185 * scale), h: box.y - previous })).join('').replace(/\s/g, '');
      if (/可选目标|次要目标/.test(heading)) type = 'optional';
      else if (/主要目标|主线目标/.test(heading)) type = 'main';
      else if (box.y - previous > 64 * scale) type = null;
    }
    const x = box.x + box.size + Math.round(4 * scale);
    const y = box.y - Math.round(5 * scale);
    previous = box.y + box.size + Math.round(4 * scale);
    if (!type) continue;
    const text = parse(await ocr({ x, y, w: Math.round(width * .64) - x, h: previous - y }))
      .map(value => value.trim()).filter(value => value && !/^[\d\s,./]+$/.test(value)).join(' ')
      .replace(/^\s*[回口□☐☑✔✓](?=\s*(?:和|与|把|向|在|前往|逃离))/, '')
      .replace(/\s*\d[\d\s,.]*\/\d[\d\s,.]*$/, '').trim();
    result.rows.push({ type, text, status: box.status });
    if (text) result[type].push(text);
  }
  return result;
}

module.exports = { storyShotEvidence, storyCheckboxes, recognizeStoryImage };
