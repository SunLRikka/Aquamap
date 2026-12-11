'use strict';

// Keep the capture and file OCR paths on the same ROI. Coordinates are in
// physical pixels. The wide right margin leaves room for long localized names.
function getRaidExtractBox(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return null;
  const x = Math.floor(width * 0.68);
  return { x, y: 0, w: width - x, h: Math.max(1, Math.ceil(height * 52 / 100)) };
}

const TITLE = /^(?:(?:找到|寻找|查看|前往|定位)?撤离点(?:列表)?|(?:find\s+the\s+|find\s+|available\s+)?(?:extraction|exfil)\s+(?:points?|zones?))\s*[:：]?$/i;
const SLOT = /^(?:exfil|exit|撤离点?)\s*#?\s*(?:\d{2}|\d(?=\D|$))\s*[:：.\-]?\s*/i;
const TRANSIT = /^(?:(?:转移点?|转场点?)\s*#?\s*\d+|transit\b)/i;
const TIMER = /\s+[\d?]{1,2}:[\d?]{2}:[\d?]{2}$/;
// 海关 Scav 基地地下室的地图标签是 ZB-013，游戏撤离列表写 ZB-1013。
const HUD_ALIASES_BY_EXTRACT = { eed82bd27cacd23d8a82d7d72525d6fa55ced535: ['ZB-1013'] };
const LABELS = [
  ['unavailable', /(?:不可用|不可撤离|不能撤离|未开放|已关闭|已撤离|未激活|unavailable|closed|inactive)$/i],
  ['conditional', /(?:[?？]{2,}|条件未满足|需要条件|有条件|conditional|requirements?)$/i],
  ['available', /(?:可通行|可撤离|已开放|已激活|available|open|active)$/i],
];
const NAME_ANNOTATION = /\s*[（(](?:合作撤离点?|信号弹|载具撤离点?|交互撤离点?)[）)]\s*$/;
const trimSeparators = text => text.trim().replace(/[\s:：|\[\]【】]+$/g, '');
const nameKey = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[\s‐‑–—·]+/g, '').replace(/-/g, '');

function nameIndex(extracts) {
  const names = new Map();
  for (const extract of extracts) {
    if (typeof extract?.id !== 'string' || !extract.id) continue;
    const aliases = Array.isArray(extract.aliases) ? extract.aliases : [];
    for (const value of [extract.name, extract.nameEn, ...aliases, ...(Object.hasOwn(HUD_ALIASES_BY_EXTRACT, extract.id) ? HUD_ALIASES_BY_EXTRACT[extract.id] : [])]) {
      if (typeof value !== 'string') continue;
      for (const key of [nameKey(value), nameKey(value.replace(NAME_ANNOTATION, ''))]) {
        if (!key) continue;
        if (!names.has(key)) names.set(key, extract);
        else if (names.get(key)?.id !== extract.id) names.set(key, null);
      }
    }
  }
  return names;
}

function lineBox(line, roi) {
  if (!Array.isArray(line?.box) || line.box.length !== 4 || !line.box.every(p => (
    Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])
  ))) return null;
  const xs = line.box.map(p => p[0]);
  const ys = line.box.map(p => p[1]);
  const left = Math.floor(Math.min(...xs)), right = Math.ceil(Math.max(...xs));
  const top = Math.floor(Math.min(...ys)), bottom = Math.ceil(Math.max(...ys));
  if (left < roi.x || right > roi.x + roi.w || top < roi.y || bottom > roi.y + roi.h || right - left < 3 || bottom - top < 4) return null;
  return { left, right, top, bottom, cy: (top + bottom) / 2 };
}

function matchName(text, names) {
  const lookup = value => names.get(nameKey(value)) || names.get(nameKey(value.replace(NAME_ANNOTATION, '')));
  text = text.replace(TIMER, '');
  const exact = lookup(text);
  if (exact) return { extract: exact };
  for (const [status, pattern] of LABELS) {
    const suffix = pattern.exec(text);
    if (!suffix) continue;
    const before = text.slice(0, suffix.index);
    // Latin labels need a separator. Require an exact Chinese name on the left.
    if (/^[a-z]/i.test(suffix[0]) && !/[\s:：|]$/.test(before)) continue;
    const extract = lookup(trimSeparators(before));
    if (extract) return { extract, status };
  }
  return null;
}

function colorStatus(box, pixels, width) {
  const colors = { available: 0, conditional: 0, unavailable: 0, neutral: 0 };
  for (let y = box.top; y < box.bottom; y++) {
    for (let x = box.left, p = (y * width + x) * 4; x < box.right; x++, p += 4) {
      const b = pixels[p], g = pixels[p + 1], r = pixels[p + 2];
      if (g >= 125 && g - r >= 33 && g - b >= 33) colors.available++;
      else if (r >= 145 && g >= 105 && Math.abs(r - g) <= 80 && Math.min(r, g) - b >= 40) colors.conditional++;
      else if (r >= 135 && r - g >= 44 && r - b >= 44) colors.unavailable++;
      else if (Math.min(r, g, b) >= 170 && Math.max(r, g, b) - Math.min(r, g, b) <= 24) colors.neutral++;
    }
  }
  const total = Object.values(colors).reduce((sum, n) => sum + n, 0);
  const area = (box.right - box.left) * (box.bottom - box.top);
  // Dense solid fills and mixed background colors aren't good glyph evidence.
  if (total < Math.max(8, area * 0.035) || total > area * 0.72) return null;
  return Object.keys(colors).find(color => colors[color] >= total * 0.72) || null;
}

function nearbyRow(a, b) {
  return Math.abs(a.cy - b.cy) <= 0.50 * Math.max(a.bottom - a.top, b.bottom - b.top);
}

/**
 * Full screenshot: OCR receives the top-right ROI and returns full-image boxes.
 * Already cropped screenshot: pass origin {x,y}. OCR receives the entire crop,
 * and both its boxes and BGRA pixels use crop-local coordinates.
 * [] means there was no trustworthy result. The caller keeps the last good list.
 */
async function recognizeRaidExtracts({ width, height, origin, pixels, extracts, ocrBox } = {}) {
  const fullRoi = getRaidExtractBox(width, height);
  if (!fullRoi || !Array.isArray(extracts) || typeof ocrBox !== 'function') return [];
  if (origin != null && (!Number.isFinite(origin.x) || !Number.isFinite(origin.y))) return [];
  const roi = origin ? { x: 0, y: 0, w: width, h: height } : fullRoi;
  const names = nameIndex(extracts);
  if (!names.size) return [];
  const hasPixels = ArrayBuffer.isView(pixels) && pixels.length === width * height * 4;
  const result = await ocrBox(roi);
  if (!Array.isArray(result?.lines)) return [];
  const lines = [];
  for (const line of result.lines.slice(0, 128)) {
    const box = lineBox(line, roi);
    if (!box || !Number.isFinite(line.confidence) || line.confidence < 0.78 || typeof line.text !== 'string') continue;
    const text = line.text.normalize('NFKC').trim();
    if (text.length > 140 || !text) continue;
    lines.push({ ...box, text, confidence: line.confidence });
  }
  const titles = lines.filter(line => TITLE.test(line.text));
  const transitRows = lines.filter(line => TRANSIT.test(line.text));
  const transitTop = Math.min(Infinity, ...transitRows.map(line => line.cy - (line.bottom - line.top) / 2));
  const slots = lines.filter(line => SLOT.test(line.text) && !line.text.replace(SLOT, '').trim());
  const matches = [];
  for (const line of lines) {
    // The transit section is separate; its split name can also be a valid extract name.
    if (line.cy >= transitTop || TRANSIT.test(line.text)) continue;
    const prefix = slots.find(prefix => (
      nearbyRow(prefix, line) && prefix.right <= line.left && line.left - prefix.right <= roi.w * 0.24
    ));
    const slot = SLOT.test(line.text) || !!prefix;
    const text = trimSeparators(line.text.replace(SLOT, ''));
    const match = matchName(text, names);
    if (!match) continue;
    const label = lines.find(other => other.left >= line.right && other.left - line.right <= roi.w * 0.28 && nearbyRow(line, other) && LABELS.some(([, pattern]) => pattern.test(other.text) && other.text.match(pattern)[0] === other.text));
    const explicit = match.status || (label && LABELS.find(([, pattern]) => pattern.test(label.text))[0]);
    const color = !explicit && hasPixels
      ? colorStatus(line, pixels, width) || (prefix && colorStatus(prefix, pixels, width))
      : null;
    const heading = titles.some(title => title.cy < line.cy && line.cy - title.cy <= roi.h * 0.93);
    const extract = match.extract;
    const annotated = NAME_ANNOTATION.test(extract.name || '');
    const conditional = extract.conditions || extract.condition || extract.transferItem || extract.switches?.length || annotated;
    const knownRequirement = (slot || heading) && annotated;
    const status = explicit || (color === 'neutral' ? (conditional ? 'conditional' : 'available') : color)
      || (knownRequirement ? 'conditional' : null);
    matches.push({ ...line, id: extract.id, status, anchored: slot || heading });
  }
  const statusById = new Map();
  for (const match of matches) {
    if (!match.status) continue;
    const consistentList = match.confidence >= 0.89 && matches.some(other => (
      other.id !== match.id && other.confidence >= 0.89 && other.status && !nearbyRow(match, other)
      && Math.abs(match.cy - other.cy) <= roi.h * 0.28 && Math.abs(match.right - other.right) <= roi.w * 0.24
    ));
    if (!match.anchored && !consistentList) continue;
    if (!statusById.has(match.id)) statusById.set(match.id, match.status);
    else if (statusById.get(match.id) !== match.status) statusById.set(match.id, null);
  }
  return [...statusById].flatMap(([id, status]) => status ? [{ id, status }] : []);
}

module.exports = { getRaidExtractBox, recognizeRaidExtracts };
