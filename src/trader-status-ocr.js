'use strict';

const { TRADER_IDS } = require('../renderer/common/player-state');

const ALIASES = {
  prapor: /\bprapor\b|俄商|帕拉波尔|普拉波尔|帕普尔|普拉帕/,
  therapist: /\btherapist\b|治疗师|医生|医疗商|大妈/,
  fence: /\bfence\b|黑商|跳蚤商|栅栏|销赃人|弗恩斯/,
  skier: /\bskier\b|滑雪者|滑雪商|滑雪哥|斯基尔/,
  peacekeeper: /\bpeace\s*keeper\b|维和者|维和商|美商/,
  mechanic: /\bmechanic\b|机械师|机械商|技工|修理工/,
  ragman: /\bragman\b|拉格曼|服装商|服装哥|淘布人|破布商/,
  jaeger: /\bjaeger\b|\bjager\b|猎人|耶格尔|贾格|杰格/,
  ref: /\bref\b|竞技场裁判|裁判/,
};
const PMC_LABEL = /(?:\bPMC\b\s*(?:level|lv\.?)|(?:level|lv\.?)\s*\bPMC\b|PMC\s*等级|(?:角色|玩家)等级)/i;
const LEVEL_LABEL = /(?:(?:\bloyalty\s*(?:level|lvl?\.?)\b|\btrader\s*(?:level|lvl?\.?)\b)|\bL\s*L\.?|(?:商人|友好度|忠诚度?|信任度?|忠誠度?|信賴度?)\s*(?:等级|等級)?)/i;
const STANDING_LABEL = /(?:\b(?:standing|reputation|rep\.?)\b|声[望誉]|聲望|好感度|好感|关系值|關係值|信誉|信譽|评价|忠诚度(?!\s*等级)|忠誠度(?!\s*等級))/i;
const LEVEL_VALUE = /^\s*[:：=]?\s*(\d{1,3}|IV|III|II|I)(?![\p{L}\d]|[.,]\s*\d)/iu;
const STANDING_VALUE = /^\s*[:：=]?\s*([+-]?\s*\d{1,2}[.,]\d{1,3}|[+-]?\s*100[.,]0{1,3})(?![\d.,])/;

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

// Portrait captions and their labels can be separate detections. Group only
// a row with several unambiguous names, so the vendor's sell list cannot be
// mistaken for the overview. Conflicting values are left blank for review.
function readPortraitStrip({ width, height, lines }) {
  if (!width || !height || !Array.isArray(lines)) return { pmcLevel: null, traders: [] };
  const points = [];
  for (const line of lines) {
    if (typeof line.text !== 'string' || !Array.isArray(line.box) || line.box.length !== 4 ||
        !line.box.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite))) continue;
    const x = line.box.reduce((sum, p) => sum + p[0], 0) / 4 / width;
    const y = line.box.reduce((sum, p) => sum + p[1], 0) / 4 / height;
    if (x < 0 || x > 1 || y < 0 || y > 0.43) continue;
    points.push({ x, y, text: normalizeText(line.text).trim(), id: single(traderIdsIn(line.text)) });
  }
  const names = points.filter(point => point.id && point.y <= 0.34);
  let anchors = [];
  for (const name of names) {
    const nearby = names.filter(p => Math.abs(p.y - name.y) < 0.024);
    const unique = nearby.filter((p, i) => nearby.findIndex(a => a.id === p.id) === i);
    if (unique.length > anchors.length) anchors = unique;
  }
  if (anchors.length < 3) return { pmcLevel: null, traders: [] };
  anchors.sort((a, b) => a.x - b.x);
  const traders = anchors.flatMap((anchor, i) => {
    const left = i > 0 ? (anchors[i - 1].x + anchor.x) / 2 : anchor.x - 0.055;
    const right = i + 1 < anchors.length ? (anchors[i + 1].x + anchor.x) / 2 : anchor.x + 0.055;
    const cell = points.filter(p => p.x >= left && p.x < right && Math.abs(p.x - anchor.x) < 0.06 &&
      p.y >= anchor.y - 0.16 && p.y <= anchor.y + 0.06 && (!p.id || p.id === anchor.id));
    const explicit = parseTraderStatusOcr(cell.map(p => p.text).join('\n')).traders.find(row => row.traderId === anchor.id);
    const badge = cell.filter(p => p.y <= anchor.y && /^[1-4]$|^(?:IV|III|II|I)$/i.test(p.text));
    const reputation = cell.filter(p => p.y >= anchor.y && /^[+-]?\d{1,2}[.,]\d{1,3}$/.test(p.text));
    const level = explicit?.level ?? single(badge.map(p => readLevel(p.text, 4)));
    const standing = explicit?.standing ?? single(reputation.map(p => readStanding(p.text)));
    return level != null || standing != null ? [{ traderId: anchor.id, level, standing }] : [];
  });
  const upperRight = points.filter(p => p.x > 0.82 && p.y < Math.min(0.11, anchors[0].y - 0.04));
  const labeled = parseTraderStatusOcr(upperRight.map(p => p.text).join('\n')).pmcLevel;
  const numeric = single(upperRight.filter(p => /^\d{1,3}$/.test(p.text)).map(p => readLevel(p.text, 100)).filter(n => n >= 1));
  return { pmcLevel: labeled ?? numeric, traders };
}

async function recognizeTraderStatusCrops({ width, height, readBox, fullText, lines }) {
  const whole = parseTraderStatusOcr(fullText);
  const spatial = readPortraitStrip({ width, height, lines });
  const results = [whole, spatial];
  if (typeof readBox === 'function' && !results.some(result => result.traders.some(row => row.traderId && row.level != null && row.standing != null))) {
    for (const box of traderStatusCropBoxes(width, height)) {
      try {
        const cropped = parseTraderStatusOcr(await readBox(box));
        // A tight crop can exclude the trader name. Keep unnamed proposals
        // available for manual assignment and never infer a trader from geometry.
        if (cropped.pmcLevel != null || cropped.traders.length) results.push(cropped);
      } catch { /* A failed crop does not discard the successful full-image pass. */ }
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
