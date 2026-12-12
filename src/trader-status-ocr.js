'use strict';

const { TRADER_IDS } = require('../renderer/common/player-state');

const ALIASES = {
  prapor: /\bprapor\b|俄商|帕拉波尔|普拉波尔|帕普尔|普拉帕/,
  therapist: /\btherapist\b|治疗师|医生|医疗商|大妈/,
  fence: /\bfence\b|黑商|跳蚤商|栅栏|销赃人|弗恩斯|^商人$/,
  skier: /\bskier\b|滑雪者|滑雪商|滑雪哥|斯基尔/,
  peacekeeper: /\bpeace\s*keeper\b|维和者|维和商|美商/,
  mechanic: /\bmechanic\b|枪匠|机械师|机械商|技工|修理工/,
  ragman: /\bragman\b|拉格曼|服装商|服装哥|淘布人|破布商/,
  jaeger: /\bjaeger\b|\bjager\b|猎人|耶格|贾格|杰格/,
  ref: /\bref\b|竞技场裁判|裁判/,
};
const PMC_LABEL = /(?:\bPMC\b\s*(?:level|lv\.?)|(?:level|lv\.?)\s*\bPMC\b|PMC\s*(?:等级|等級)|(?:角色|玩家)\s*(?:等级|等級)|\bcharacter\s+level\b)/i;
const LEVEL_LABEL = /(?:(?:\bloyalty\s*(?:level|lvl?\.?)\b|\btrader\s*(?:level|lvl?\.?)\b)|\bL\s*L\.?|(?:商人|友好度|忠诚度?|信任度?|忠誠度?|信賴度?)\s*(?:等级|等級)?)/i;
const STANDING_LABEL = /(?:\b(?:standing|reputation|rep\.?)\b|声[望誉]|聲望|好感度|好感|关系值|關係值|信誉|信譽|评价|忠诚度(?!\s*等级)|忠誠度(?!\s*等級))/i;
const LEVEL_VALUE = /^\s*[:：=]?\s*(\d{1,3}|IV|III|II|I)(?![\p{L}\d]|[.,]\s*\d)/iu;
const STANDING_VALUE = /^\s*[:：=]?\s*([+-]?\s*\d{1,2}[.,]\d{1,3}|[+-]?\s*100[.,]0{1,3})(?![\d.,])/;
const SLOT_IDS = Object.values(TRADER_IDS);

function normalizeText(text) {
  return String(text || '').slice(0, 6000).normalize('NFKC').replace(/[−–]/g, '-').replace(/\r\n?/g, '\n');
}

function traderIdsIn(line) {
  const normalized = line.toLowerCase().replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/gu, '');
  return Object.keys(ALIASES).filter(slug => ALIASES[slug].test(normalized)).map(slug => TRADER_IDS[slug]);
}

function readValues(line, nextLine, label, pattern) {
  const values = [];
  for (const match of line.matchAll(new RegExp(label.source, label.flags + 'g'))) {
    const after = line.slice(match.index + match[0].length);
    const value = pattern.exec(after) || (/^\s*[:：=]?\s*$/.test(after) && pattern.exec(nextLine || ''));
    if (value) values.push(value[1]);
  }
  return values;
}

function readLevel(raw, max) {
  if (raw == null) return null;
  const value = Number(raw) || ['I', 'II', 'III', 'IV'].indexOf(raw.toUpperCase()) + 1;
  return Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

function readStanding(raw) {
  if (raw == null) return null;
  const value = Number(raw.replace(/\s+/g, '').replace(',', '.'));
  return Number.isFinite(value) && Math.abs(value) <= 100 ? value : null;
}

function single(values) {
  const distinct = [...new Set(values)];
  return distinct.length === 1 ? distinct[0] : null;
}

function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

function slotLevel(text) {
  const value = normalizeText(text).trim();
  if (/^(?:皇冠|👑|♛)$/.test(value)) return 4;
  const match = /^(?:L\s*L\.?\s*[:=]?\s*)?([1-4]|IV|III|II|I)$/i.exec(value);
  return match ? readLevel(match[1], 4) : null;
}

function slotStanding(text, traderId) {
  // The chart icon sometimes becomes a letter. Keep the number, including its sign.
  const value = normalizeText(text).trim().replace(/^[\p{L}|]+\s*/u, '');
  const match = STANDING_VALUE.exec(value);
  if (match && match[0].length === value.length) return readStanding(match[1]);
  // The real portrait-row OCR can drop the tiny decimal point even in a tight crop.
  // Ordinary portrait cards use two decimal places, while Fence also shows three.
  if (/^[+-]?\d{3}$/.test(value)) return Number(value) / 100;
  if (traderId === TRADER_IDS.fence && /^[+-]?\d{4}$/.test(value)) return Number(value) / 1000;
  return null;
}

function fixedPortraitLayout(anchors, points, width, height, makeBox) {
  if (anchors.length < 5) return null;
  const slots = anchors.map(anchor => ({ ...anchor, slot: SLOT_IDS.indexOf(anchor.id) }));
  const pitches = slots.flatMap((anchor, i) => slots.slice(i + 1).map(next =>
    (next.x - anchor.x) / (next.slot - anchor.slot)));
  const pitch = median(pitches);
  if (pitch < 0.045 || pitch > 0.12) return null;
  const start = median(slots.map(anchor => anchor.x - pitch * anchor.slot));
  const nameY = median(slots.map(anchor => anchor.y));
  const portraitPitch = pitch * width / height;
  // This pass is specific to the carousel at the top edge of the trading screen.
  // The slot order and spacing let us recover a name that the full pass missed.
  if (start < pitch * 0.36 || start > pitch * 0.76 || start + pitch * 8.5 > 1 ||
      nameY < portraitPitch * 1.03 || nameY > portraitPitch * 1.55 ||
      slots.some(anchor => Math.abs(anchor.x - start - pitch * anchor.slot) > pitch * 0.19)) return null;
  const pmcBottom = nameY - portraitPitch * 0.48;
  const pmcPoints = points.filter(point => point.x > 0.82 && point.y < pmcBottom);
  const columns = SLOT_IDS.map((traderId, i) => {
    const x = start + pitch * i;
    const badge = { left: x - pitch * 0.46, right: x - pitch * 0.24,
      top: nameY - portraitPitch * 0.79, bottom: nameY - portraitPitch * 0.58 };
    const rep = { left: x - pitch * 0.16, right: x + pitch * 0.28,
      top: nameY + portraitPitch * 0.144, bottom: nameY + portraitPitch * 0.326 };
    const badgeCrop = makeBox(badge.left, badge.top, badge.right, badge.bottom);
    const repCrop = makeBox(rep.left, rep.top, rep.right, rep.bottom);
    const columnCrop = makeBox(x - pitch * 0.48, badge.top, x + pitch * 0.44, rep.bottom);
    const matching = ({ left, right, top, bottom }) => points.filter(point =>
      point.x >= left && point.x <= right && point.y >= top && point.y <= bottom);
    return { traderId, badgeCrop, repCrop, columnCrop,
      level: single(matching(badge).map(point => slotLevel(point.text)).filter(value => value != null)),
      standing: single(matching(rep).map(point => slotStanding(point.text, traderId)).filter(value => value != null)),
    };
  });
  return { pmcLevel: readPmcHeader(pmcPoints.map(point => point.text)),
    pmcCrop: makeBox(0.82, 0, 1, pmcBottom), columns };
}

// Whole-image OCR sees the trader carousel too. Only associate a value with a
// trader when the line names one or the entire screenshot names just one.
function parseTraderStatusOcr(input) {
  const text = normalizeText(input);
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const screenshotTrader = single(lines.flatMap(traderIdsIn));
  const pmc = [];
  const fields = new Map();
  for (const [i, line] of lines.entries()) {
    const nextLine = lines[i + 1];
    pmc.push(...readValues(line, nextLine, PMC_LABEL, LEVEL_VALUE).map(value => readLevel(value, 100)).filter(value => value !== null));
    const levels = readValues(line, nextLine, LEVEL_LABEL, LEVEL_VALUE).map(value => readLevel(value, 4)).filter(value => value !== null);
    const standings = readValues(line, nextLine, STANDING_LABEL, STANDING_VALUE).map(readStanding).filter(value => value !== null);
    if (!levels.length && !standings.length) continue;
    const traderId = single(traderIdsIn(line)) || screenshotTrader;
    if (!fields.has(traderId)) fields.set(traderId, { level: [], standing: [] });
    const row = fields.get(traderId);
    row.level.push(...levels);
    row.standing.push(...standings);
  }
  const traders = [...fields].map(([traderId, row]) => ({
    traderId, level: single(row.level), standing: single(row.standing),
  })).filter(row => row.level !== null || row.standing !== null);
  return { pmcLevel: single(pmc), traders, text };
}

// Keep the focused passes bounded. Other aspect ratios still get the full OCR.
function traderStatusCropBoxes(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 640 || height < 360 || width / height > 3.2 || width / height < 1.25) return [];
  function box(x1, y1, x2, y2) {
    const x = Math.round(width * x1), y = Math.round(height * y1);
    return { x, y, w: Math.round(width * x2) - x, h: Math.round(height * y2) - y };
  }
  return [box(0.64, 0.07, 0.99, 0.40), box(0.01, 0.09, 0.38, 0.41)];
}

// Keep the geometry internal so callers keep receiving the existing review shape.
function readPortraitLayout({ width, height, lines }) {
  const empty = { pmcLevel: null, traders: [], columnCrops: [], pmcCrop: null };
  if (!width || !height || !Array.isArray(lines)) return empty;
  const points = [];
  for (const line of lines) {
    if (typeof line?.text !== 'string' || !Array.isArray(line.box) || line.box.length !== 4 ||
        !line.box.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite))) continue;
    const xs = line.box.map(p => p[0] / width);
    const x = xs.reduce((sum, n) => sum + n, 0) / 4;
    const y = line.box.reduce((sum, p) => sum + p[1], 0) / 4 / height;
    if (x < 0 || x > 1 || y < 0 || y > 0.44) continue;
    const text = normalizeText(line.text).trim();
    points.push({ x, y, text, span: Math.max(...xs) - Math.min(...xs), id: single(traderIdsIn(text)) });
  }
  const order = (a, b) => Math.abs(a.y - b.y) < 0.007 ? a.x - b.x : a.y - b.y;
  const names = points.filter(p => p.id && p.y <= 0.35 && p.span < 0.14);
  let anchors = [];
  for (const name of names) {
    const nearby = names.filter(p => Math.abs(p.y - name.y) < 0.024).sort((a, b) => a.span - b.span);
    const unique = nearby.filter((p, i) => nearby.findIndex(a => a.id === p.id) === i);
    if (unique.length > anchors.length) anchors = unique;
  }
  if (anchors.length < 3) return empty;
  anchors.sort((a, b) => a.x - b.x);
  const makeBox = (left, top, right, bottom) => {
    const x = Math.round(Math.max(0, left) * width), y = Math.round(Math.max(0, top) * height);
    return { x, y, w: Math.round(Math.min(1, right) * width) - x, h: Math.round(Math.min(1, bottom) * height) - y };
  };
  const fixed = fixedPortraitLayout(anchors, points, width, height, makeBox);
  if (fixed) {
    const traders = fixed.columns.map(({ traderId, level, standing }) => ({ traderId, level, standing }))
      .filter(row => row.level != null || row.standing != null);
    return { ...empty, traders, pmcLevel: fixed.pmcLevel, fixed };
  }
  const medianY = median(anchors.map(p => p.y));
  const gaps = anchors.slice(1).map((p, i) => p.x - anchors[i].x);
  const pitch = median(gaps);
  const halfWidth = Math.min(0.075, pitch * 0.55);
  // Recover a dropped caption between regularly spaced neighbours. The retry
  // must read a new name itself before anything can be assigned to that column.
  if (gaps.length >= 4 && pitch > 0 && gaps.filter(gap => Math.abs(gap - pitch) < pitch * 0.25).length >= 3) {
    anchors = anchors.flatMap((p, i) => {
      const next = anchors[i + 1];
      const ratio = next ? (next.x - p.x) / pitch : 0;
      if (ratio < 1.75 || ratio > 2.25) return [p];
      return [p, { id: null, x: (p.x + next.x) / 2, y: medianY }];
    });
  }
  // The character badge is above the strip and must never serve as a trader badge.
  const pmcBottom = Math.min(0.11, medianY - 0.065);
  const upperRight = points.filter(p => p.x > 0.82 && p.y < pmcBottom).sort(order).map(p => p.text);
  const traders = [], columnCrops = [];
  for (const [i, anchor] of anchors.entries()) {
    const left = Math.max(anchor.x - halfWidth, i ? (anchors[i - 1].x + anchor.x) / 2 : 0);
    const right = Math.min(anchor.x + halfWidth, i + 1 < anchors.length ? (anchors[i + 1].x + anchor.x) / 2 : 1);
    const top = Math.max(0, anchor.y - 0.16), bottom = Math.min(0.44, anchor.y + 0.095);
    const cell = points.filter(p => p.x >= left && p.x < right && p.span <= right - left &&
      p.y >= top && p.y <= bottom && !(p.x > 0.82 && p.y < pmcBottom) && (!p.id || p.id === anchor.id));
    if (anchor.id) {
      const row = readColumn(cell.sort(order).map(p => p.text), anchor.id);
      if (row.level != null || row.standing != null) traders.push(row);
    }
    columnCrops.push({ traderId: anchor.id, box: makeBox(left, anchor.x > 0.82 ? Math.max(top, pmcBottom) : top, right, bottom) });
  }
  return { pmcLevel: readPmcHeader(upperRight), traders, columnCrops,
    pmcCrop: pmcBottom >= 0.025 ? makeBox(0.82, 0, 1, pmcBottom) : null };
}

function readPmcHeader(lines) {
  const labeled = parseTraderStatusOcr(lines.join('\n')).pmcLevel;
  if (labeled != null) return labeled;
  return single(lines.filter(text => /^\d{1,3}$/.test(text))
    .map(text => readLevel(text, 100)).filter(level => level != null));
}

function readColumn(lines, traderId) {
  // Cropped text can include the edge of another caption. A named result for
  // a different trader is unsafe to assign to this column.
  const ids = new Set(lines.flatMap(traderIdsIn));
  if ([...ids].some(id => id !== traderId)) return { traderId, level: null, standing: null };
  const explicit = parseTraderStatusOcr(lines.join('\n')).traders.find(row => !row.traderId || row.traderId === traderId);
  const levels = lines.filter(text => /^(?:[1-4]|IV|III|II|I)$/i.test(text)).map(text => readLevel(text, 4));
  const standings = lines.flatMap(text => {
    const match = STANDING_VALUE.exec(text);
    return match && match[0].length === text.length ? [readStanding(match[1])] : [];
  });
  return { traderId, level: explicit?.level ?? single(levels), standing: explicit?.standing ?? single(standings) };
}

function readPortraitStrip(options) {
  const { pmcLevel, traders } = readPortraitLayout(options);
  return { pmcLevel, traders };
}

// The pale badge is inset from the portrait border. Only count thin vertical
// strokes through its middle, away from the serifs and the portrait outline.
function badgeLevel({ pixels, width, height }, { x, y, w, h }) {
  if (!pixels || pixels.length !== width * height * 4 || w < 20 || h < 20) return null;
  const left = x + Math.round(.24 * w), right = x + Math.round(.86 * w);
  const top = y + Math.round(.39 * h), bottom = y + Math.round(.62 * h);
  const columns = [];
  for (let col = left; col < right; col++) {
    const strip = [];
    for (let row = top; row < bottom; row++) strip.push(pixels[(row * width + col) * 4 + 1]);
    columns.push(median(strip));
  }
  const paper = Math.max(...columns);
  if (paper < 150 || Math.min(columns[0], columns.at(-1)) < paper * .7) return null;
  const dark = columns.map(value => value < paper * .62);
  const centers = [];
  for (let i = 0; i < dark.length; i++) {
    if (!dark[i]) continue;
    const start = i;
    while (dark[i + 1]) i++;
    if (i - start + 1 > w * .11) return null;
    centers.push(left + (start + i) / 2);
  }
  if (!centers.length || centers.length > 3 ||
      Math.abs((centers[0] + centers.at(-1)) / 2 - (x + w * .54)) > w * .085) return null;
  for (let i = 1; i < centers.length; i++) {
    const gap = (centers[i] - centers[i - 1]) / w;
    if (gap < .13 || gap > .245) return null;
  }
  return centers.length;
}

async function readFixedPortrait(fixed, whole, readBox, frame) {
  const hits = [];
  async function read(box) {
    if (typeof readBox !== 'function') return [];
    try {
      const lines = normalizeText(await readBox(box)).split('\n').map(line => line.trim()).filter(Boolean);
      hits.push(lines.join('\n'));
      return lines;
    } catch { return []; }
  }
  const traders = [];
  for (const { traderId, badgeCrop, repCrop, columnCrop, level, standing } of fixed.columns) {
    const glyph = single((await read(badgeCrop)).map(slotLevel).filter(value => value != null));
    const badge = glyph === 4 || level === 4 ? 4 : badgeLevel(frame, badgeCrop) ?? glyph;
    const rep = single((await read(repCrop)).map(text => slotStanding(text, traderId)).filter(value => value != null));
    const column = badge == null || rep == null ? await read(columnCrop) : [];
    const row = {
      traderId,
      level: badge ?? single(column.map(slotLevel).filter(value => value != null)) ?? level,
      standing: rep ?? single(column.map(text => slotStanding(text, traderId)).filter(value => value != null)) ?? standing,
    };
    if (row.level != null || row.standing != null) traders.push(row);
  }
  const pmcLevel = fixed.pmcLevel ?? whole.pmcLevel ?? readPmcHeader(await read(fixed.pmcCrop));
  return { pmcLevel, traders, text: [...new Set([whole.text, ...hits].filter(Boolean))].join('\n\n').slice(0, 9000) };
}

async function recognizeTraderStatusCrops({ width, height, pixels, readBox, fullText, lines }) {
  const whole = parseTraderStatusOcr(fullText);
  const spatial = readPortraitLayout({ width, height, lines });
  if (spatial.fixed) return readFixedPortrait(spatial.fixed, whole, readBox, { width, height, pixels });
  const results = [whole, spatial];
  if (typeof readBox === 'function') {
    if (spatial.columnCrops.length) {
      const knownIds = new Set(spatial.columnCrops.map(column => column.traderId));
      for (const { traderId, box } of spatial.columnCrops) {
        const row = spatial.traders.find(entry => entry.traderId === traderId);
        if (row?.level != null && row.standing != null) continue;
        try {
          const text = normalizeText(await readBox(box));
          const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
          const id = traderId || single(lines.flatMap(traderIdsIn));
          if (!id || (!traderId && knownIds.has(id))) continue;
          const cropped = readColumn(lines, id);
          if (cropped.level != null || cropped.standing != null) results.push({ traders: [cropped], text });
        } catch { /* Preserve independent columns when a crop fails. */ }
      }
      if (whole.pmcLevel == null && spatial.pmcLevel == null && spatial.pmcCrop) {
        try {
          const text = normalizeText(await readBox(spatial.pmcCrop));
          const pmcLevel = readPmcHeader(text.split('\n').map(line => line.trim()).filter(Boolean));
          if (pmcLevel != null) results.push({ traders: [], pmcLevel, text });
        } catch { /* Seller status is still available to review. */ }
      }
    } else if (!whole.traders.some(row => row.traderId && row.level != null && row.standing != null)) {
      for (const box of traderStatusCropBoxes(width, height)) {
        try {
          const cropped = parseTraderStatusOcr(await readBox(box));
          if (cropped.pmcLevel != null || cropped.traders.length) results.push(cropped);
        } catch { /* A failed crop does not discard the successful full-image pass. */ }
      }
    }
  }
  const traderIds = new Set(results.flatMap(result => result.traders.map(row => row.traderId)));
  const traders = Array.from(traderIds, traderId => {
    const candidates = results.flatMap(result => result.traders.filter(row => row.traderId === traderId));
    return {
      traderId,
      level: single(candidates.map(row => row.level).filter(value => value != null)),
      standing: single(candidates.map(row => row.standing).filter(value => value != null)),
    };
  }).filter(row => row.level != null || row.standing != null);
  return {
    pmcLevel: single(results.map(result => result.pmcLevel).filter(value => value != null)),
    traders,
    text: [...new Set(results.map(result => result.text).filter(Boolean))].join('\n\n').slice(0, 9000),
  };
}

module.exports = { parseTraderStatusOcr, recognizeTraderStatusCrops, readPortraitStrip };
