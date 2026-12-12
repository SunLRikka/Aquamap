'use strict';

const { DEFAULT_BACKPACK_VALUE_THRESHOLD } = require('./backpack-value-contract');
const { detectBackpackRegions, isInsuredSlot } = require('./backpack-value-roi');
const { detectStashSlots, detectFoundInRaid } = require('./stash-shot-roi');
const { itemsForLabel, slotBackground, beefCan, needsStackQuantity } = require('./stash-shot');
const { isFlashDrivePair, resolveFlashDrivePair, matchStashItemIcon } = require('./stash-shot-icons');
const { inflateSync } = require('node:zlib');
const { buildEconIndex } = require('./econ-index');

const yieldToRenderer = () => new Promise(resolve => setImmediate(resolve));

const goodCount = value => Number.isSafeInteger(value) && value > 0;
const isTaskItem = item => item?.questItem === true || item?.isQuestItem === true || item?.taskItem === true
  || item?.types?.some(type => /^(?:quest|task)(?:[-_ ]?item)?$/i.test(type));
const croppedLabels = new Map([['pmagd-6', 'PMAG D-60'], ['#fireklea', '#FireKlean']]);
const isMoney = item => ['Roubles', 'Dollars', 'Euros'].includes(item.nameEn);
const armorIcons = new Map();

function load6B45Icon(item, shape) {
  const key = item.id + '/' + shape;
  if (!armorIcons.has(key)) {
    const feature = require('./backpack-6b45-icons.json')[item.id]?.[shape];
    if (!feature) return null;
    const [width, height, encoded] = feature;
    const pixels = inflateSync(Buffer.from(encoded, 'base64'), { maxOutputLength: width * height * 4 });
    armorIcons.set(key, { width, height, pixels });
  }
  return armorIcons.get(key);
}

function bestBackpackPrice(item, mode) {
  const record = item.p?.[mode];
  const fleaUnavailable = item.types?.includes('noFlea') || item.fleaAllowed === false;
  // 缺少报价数的旧快照仍可用；明确没有报价时，不能用残留最低价或历史均价估算。
  const hasFleaQuote = !fleaUnavailable && (record?.offers == null || goodCount(record.offers));
  const flea = hasFleaQuote ? [record?.last, record?.avg].find(goodCount) ?? null : null;
  // sell 由 sellFor 归一化而来，是商人付给玩家的卢布价。buy 是相反方向。
  const sell = (Array.isArray(record?.sell) ? record.sell : []).reduce((best, offer) =>
    goodCount(offer?.p) && (!best || offer.p > best.p) ? offer : best, null);
  const useFlea = flea !== null && (!sell || flea >= sell.p);
  return {
    unitPrice: useFlea ? flea : sell?.p ?? null,
    priceSource: useFlea ? 'flea' : sell ? 'trader' : null,
    traderId: useFlea ? null : sell?.t ?? null,
    priceComplete: flea !== null || Boolean(fleaUnavailable && sell),
  };
}

function protectionFor(context, getNeeds, protect, { protectFirNeeds, protectNonFirNeeds }) {
  const reasons = new Set();
  const { itemId, item, mode, fir } = context;
  if (isTaskItem(item)) reasons.add('任务物品');
  if (isMoney(item)) reasons.add('货币');
  let verified = false;
  const requirements = [];
  let firPending = false;
  if (typeof getNeeds === 'function') {
    try {
      const needs = getNeeds(itemId, mode);
      if (!Array.isArray(needs?.rows)) throw new Error('Invalid needs');
      verified = !needs.inventoryUnavailable;
      const noGap = verified && needs.inventory?.remaining === 0 && !(needs.inventory?.firRemaining > 0);
      const { remaining, firRemaining } = needs.inventory || {};
      const knowGapKinds = verified && Number.isSafeInteger(remaining) && Number.isSafeInteger(firRemaining);
      for (const row of noGap ? [] : needs.rows) {
        if (row?.kind !== 'task' && row?.kind !== 'hideout') { verified = false; continue; }
        if (knowGapKinds && (row.fir ? firRemaining === 0 : remaining === firRemaining)) continue;
        if (row.fir ? !protectFirNeeds || fir === 'absent' : !protectNonFirNeeds) continue;
        reasons.add(row.kind === 'task' ? '任务缺口' : '藏身处缺口');
        requirements.push({ kind: row.kind, text: row.text, count: row.count, fir: Boolean(row.fir) });
        if (row.fir && fir === 'pending') firPending = true;
        if (row.fir && fir === 'unknown') reasons.add('需要战局中获取（√未确认）');
      }
      // A summarized row has no FIR kind. Keep it conservatively if any enabled
      // demand can use this occurrence. The backpack's main provider sends all rows.
      const mayProtectOmitted = !noGap && (
        (protectFirNeeds && fir !== 'absent' && (!knowGapKinds || firRemaining > 0))
        || (protectNonFirNeeds && (!knowGapKinds || remaining > firRemaining))
      );
      if (mayProtectOmitted && needs.more?.tasks > 0) reasons.add('任务缺口');
      if (mayProtectOmitted && needs.more?.hideout > 0) reasons.add('藏身处缺口');
    } catch { reasons.add('需求未确认'); }
  }
  if (typeof protect === 'function') {
    try {
      const decision = protect(context);
      if (typeof decision === 'boolean' || typeof decision === 'string' || Array.isArray(decision)) {
        if (typeof getNeeds !== 'function') verified = true;
        if (decision === true) reasons.add('需要保留');
        for (const reason of Array.isArray(decision) ? decision : typeof decision === 'string' ? [decision] : []) {
          if (typeof reason === 'string' && reason.trim()) reasons.add(reason.trim());
        }
      } else { verified = false; }
    } catch { verified = false; }
  }
  if (!verified) reasons.add('需求未确认');
  return { reasons: [...reasons], requirements, firPending };
}

/** Price and advice for occurrences whose OCR identity and layout have already been checked. */
function valueBackpackRows({ occurrences = [], mode = 'regular', threshold = DEFAULT_BACKPACK_VALUE_THRESHOLD,
  getNeeds, protect, protectFirNeeds = true, protectNonFirNeeds = true, backpackIgnoreInsured = false } = {}) {
  const cutoff = Number.isFinite(threshold) && threshold >= 0 ? threshold : DEFAULT_BACKPACK_VALUE_THRESHOLD;
  const totals = { knownValue: 0, pricedRows: 0, unresolvedRows: 0, keepRows: 0, lowRows: 0 };
  const rows = occurrences.map(occurrence => {
    const { item, source, container, box, fir = 'unknown', count = null, reason = null, displayName } = occurrence;
    const equipped = source === 'equipment' && item;
    const width = equipped ? item.w ?? item.width : box.cols;
    const height = equipped ? item.h ?? item.height : box.rows;
    const { x, y, w, h } = box;
    const bounds = [x, y, w, h].every(Number.isFinite) ? { x, y, w, h } : null;
    const base = { source, ...(container ? { container } : {}), width, height, count, fir, bounds,
      ...(occurrence.insured ? { insured: true } : {}) };
    if (!item) {
      totals.unresolvedRows++;
      return { ...base, itemId: null, name: displayName || '未确认物品', iconUrl: null, unitPrice: null,
        priceSource: null, traderId: null, totalPrice: null, perSlot: null, advice: 'review',
        reasons: [reason || '物品未识别'] };
    }
    const itemId = item.id;
    const iconUrl = typeof item.icon === 'string' && /^[a-zA-Z0-9_-]+\.webp$/.test(item.icon)
      ? 'app://data/item-icons/' + item.icon : null;
    const price = bestBackpackPrice(item, mode);
    const quantity = goodCount(count) ? count : null;
    const gross = price.unitPrice * quantity;
    const totalPrice = price.unitPrice !== null && quantity !== null && Number.isSafeInteger(gross) ? gross : null;
    const slots = goodCount(width) && goodCount(height) ? width * height : 0;
    const perSlot = totalPrice !== null && slots > 0 ? totalPrice / slots : null;
    const { reasons, requirements, firPending } = protectionFor({ itemId, item, mode, fir, source, count: quantity },
      getNeeds, protect, { protectFirNeeds, protectNonFirNeeds });
    const protectedItem = reasons.some(entry => entry !== '需求未确认');
    if (reason) reasons.push(reason);
    if (quantity === null && !reason) reasons.push('数量未确认');
    if (price.unitPrice === null) reasons.push('当前模式无报价');
    else if (!price.priceComplete) reasons.push('跳蚤报价未确认');
    const review = reason || perSlot === null || !price.priceComplete || reasons.includes('需求未确认');
    const low = !protectedItem && !review && perSlot < cutoff;
    if (low && occurrence.insured) base.insuredLow = true;
    const advice = protectedItem ? 'keep' : review ? 'review' : low && !(backpackIgnoreInsured && occurrence.insured) ? 'low' : 'value';
    if (totalPrice !== null) { totals.knownValue += totalPrice; totals.pricedRows++; }
    if (review) totals.unresolvedRows++;
    if (advice === 'keep') totals.keepRows++;
    if (advice === 'low') totals.lowRows++;
    const { priceComplete, ...quotes } = price;
    return { ...base, count: quantity, itemId, name: item.name || item.nameEn || itemId,
      iconUrl, ...quotes, totalPrice, perSlot, advice, reasons, requirements, firPending };
  });
  return { rows, totals, threshold: cutoff };
}

function labelCrop(slot, cell, retry = false) {
  const inset = retry ? 0 : Math.max(1, Math.round(cell * .025));
  return { x: slot.x + inset, y: slot.y + inset, w: slot.w - inset * 2, h: Math.round(cell * (retry ? .29 : .20)) };
}

function showsLabel({ width, pixels }, { x, y, w, h }) {
  // The empty grid often shows the world behind it. Only the much brighter
  // right-aligned label strip is a reason to schedule an OCR request.
  let bright = 0;
  for (let row = y; row < y + h; row++) for (let col = x + Math.floor(w * .25); col < x + w - 2; col++) {
    const index = (row * width + col) * 4;
    if (Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) >= 133 && ++bright >= 6) return true;
  }
  return false;
}

async function readText(ocrBox, box) {
  const result = await ocrBox(box);
  return (Array.isArray(result) ? result.map(row => row?.text) : String(result ?? '').split(/\r?\n/))
    .map(text => String(text ?? '').trim()).filter(Boolean).join(' ');
}

async function parseLabel(byText, text, slot, image, cell, equipmentTypes, loadItemIcon) {
  if (slot.container === 'armband' && /^evas[l1]on$/i.test(text)) text = 'Evasion';
  if (equipmentTypes?.includes('specialSlot') && /^[千于]扰器$/.test(text)) text = '干扰器';
  if (slot.source === 'pockets') text = text.replace(/^[5-8]\s+/, '');
  if (slot.cols === 1 && slot.rows === 2 && /^aquamar[l1]?$/i.test(text)) text = 'Aquamari';
  let candidates = itemsForLabel(byText, text), count = null;
  if (!candidates.length) {
    const clipped = croppedLabels.get(text.toLowerCase().replace(/\s+/g, ''));
    if (clipped) candidates = itemsForLabel(byText, clipped);
  }
  if (!candidates.length) {
    const medical = text.match(/^(.+?)\s+(?:\d{1,4}(?:\/\d{1,4})?|[A-Za-z])$/u)?.[1];
    // Nearby durability/status glyphs can enter the label crop. Only accept
    // this fallback for an exact medical label; the glyph is not a stack count.
    if (medical) candidates = itemsForLabel(byText, medical).filter(item => item.types?.includes('meds'));
  }
  if (!candidates.length) {
    const suffix = text.match(/^(.+?)\s*[×xX]\s*(\d{1,6})$/u);
    if (suffix) { candidates = itemsForLabel(byText, suffix[1]); count = Number(suffix[2]); }
  }
  let fits = candidates.filter(item => equipmentTypes
    ? equipmentTypes.some(type => type === item.cat || type === item.category || item.types?.includes(type))
    : ((item.w === slot.cols && item.h === slot.rows) || (item.h === slot.cols && item.w === slot.rows)));
  if (isFlashDrivePair(slot, fits)) fits = [await resolveFlashDrivePair(image, slot, fits, loadItemIcon)];
  if (fits.length > 1 && fits.every(item => ['blue', 'green', 'red', 'black'].includes(item.bg))
    && new Set(fits.map(item => item.bg)).size === fits.length) {
    const bg = slotBackground(image, slot, cell);
    const colored = fits.filter(item => item.bg === bg);
    if (colored.length === 1) fits = colored;
  }
  if (fits.length > 1) {
    const beef = beefCan(image, slot, fits);
    if (beef) fits = [beef];
  }
  if (fits.length > 1 && /^6b45$/i.test(text.trim())) {
    // The equipped rig uses a square icon even though its item occupies 3×4.
    const shape = equipmentTypes ? 'icon' : 'grid';
    // The equipped card has a frame and padding not present in the icon template.
    const pad = Math.round(cell * .045);
    const inner = { ...slot, x: slot.x + pad, y: slot.y + pad, w: slot.w - pad * 2, h: slot.h - pad * 2 };
    const match = box => matchStashItemIcon(image, box, fits, item => load6B45Icon(item, shape));
    const visual = (equipmentTypes && await match(inner)) || await match(slot);
    if (visual) fits = [visual];
  }
  // Prestige variants of a dogtag share their faction text. A helmet label also
  // omits the Ronin paint variant. Preserve the identified family for review.
  if (fits.length > 1 && slot.container === 'dogtag' && /^(?:USEC|BEAR)$/i.test(text)) {
    return { item: null, count, displayName: `${text.toUpperCase()} 狗牌`, reason: '狗牌版本待确认' };
  }
  if (fits.length > 1 && equipmentTypes && text === '浪人面罩') {
    return { item: null, count, displayName: 'DevTac 浪人面罩', reason: '面罩配色待确认' };
  }
  return { item: fits.length === 1 ? fits[0] : null, count,
    reason: fits.length > 1 ? '物品重名' : candidates.length ? '占格不符' : '物品未识别' };
}

/**
 * Pure image analysis; pixel buffers are BGRA. Pass a cached detection and economy byText
 * index when the caller has them. OCR accepts an integer {x,y,w,h} crop and returns text
 * or [{text}]. getNeeds(itemId, mode) returns {rows, more, inventory?, inventoryUnavailable?}.
 * protect({itemId,item,mode,fir,source,count}) returns false, true, or reason text/list.
 * The absence of a matching FIR badge is unknown. Both callbacks are synchronous.
 */
async function analyzeBackpackImage({ width, height, pixels, detection, economyItems, byText,
  mode = 'regular', threshold, ocrBox, getNeeds, protect, protectFirNeeds, protectNonFirNeeds,
  includeEquipment = true, excludedEquipment, backpackIgnoreInsured, onProvisional, loadItemIcon }) {
  const image = { width, height, pixels };
  const { status, regions } = detection ?? detectBackpackRegions(image, { includeEquipment, excludedEquipment });
  const occurrences = [];
  if (status === 'inventory' && typeof ocrBox === 'function') {
    const index = byText ?? buildEconIndex(Array.isArray(economyItems) ? { items: economyItems } : economyItems).byText;
    for (const region of regions) for (const box of region.equipmentTypes ? [region] : detectStashSlots(image, region)) {
      const equipmentInset = region.equipmentTypes ? Math.round(box.w * (region.container === 'special1' ? .34
        : region.equipmentTypes.includes('specialSlot') ? 0 : .31)) : 0;
      const labelBox = { ...box, x: box.x + equipmentInset, w: box.w - equipmentInset };
      const crop = labelCrop(labelBox, region.cell);
      const extended = labelCrop(labelBox, region.cell, true);
      if (!showsLabel(image, extended)) continue;
      const position = { source: region.source, container: region.container, box, cell: region.cell,
        insured: isInsuredSlot(image, box, region.cell) };
      let label, count;
      try {
        const slot = { ...box, source: region.source };
        const parse = text => parseLabel(index, text, slot, image, region.cell, region.equipmentTypes, loadItemIcon);
        const text = await readText(ocrBox, crop);
        label = await parse(text);
        if (!label.item) {
          // Widen the strip downwards to recover clipped descenders and secondary pieces of the name.
          const retryCrop = { ...extended, h: Math.min(box.h, Math.max(extended.h, Math.round(region.cell * .24))) };
          const retryText = await readText(ocrBox, retryCrop);
          let retry = await parse(retryText);
          if (!retry.item && region.equipmentTypes?.includes('gun')) {
            // Some custom weapon labels append a preset nickname after the base item.
            // Recover the base only when its exact standalone short name is unique.
            const lead = retryText.match(/^([\p{L}\d-]{3,})\s+\S/u)?.[1];
            if (lead) retry = await parse(lead);
          }
          if (retry.item || label.reason === '物品未识别') label = retry;
        }
        count = label.count;
        if (label.item && (needsStackQuantity(label.item) || isMoney(label.item)) && count === null) {
          const inset = Math.max(1, Math.round(region.cell * .02));
          const h = Math.round(region.cell * .22);
          const counter = await readText(ocrBox, { x: box.x + Math.floor(box.w * .37),
            y: box.y + box.h - h - inset, w: box.w - Math.floor(box.w * .37) - inset, h });
          if (/^[1-9]\d{0,8}$/.test(counter)) count = Number(counter);
        } else if (label.item && count === null) { count = 1; }
      } catch {
        occurrences.push({ ...position, fir: 'unknown', reason: 'OCR 暂不可用' });
        continue;
      }
      occurrences.push({ ...position, fir: 'pending', count, item: label.item,
        reason: label.item ? null : label.reason, displayName: label.displayName });
    }
  }
  const payloadFor = () => ({ status, mode, regions, imageSize: { width, height },
    ...valueBackpackRows({ occurrences, mode, threshold, protect, protectFirNeeds, protectNonFirNeeds, backpackIgnoreInsured,
      getNeeds: typeof getNeeds === 'function' ? cachedNeeds : undefined }) });
  const needsById = new Map();
  function cachedNeeds(itemId, mode) {
    if (!needsById.has(itemId)) needsById.set(itemId, getNeeds(itemId, mode));
    return needsById.get(itemId);
  }
  if (onProvisional && occurrences.some(row => row.item)) {
    onProvisional({ ...payloadFor(), phase: 'provisional' });
    // Allow the main process to send/render the first result before the badge pass.
    await yieldToRenderer();
  }
  for (const row of occurrences) {
    const { box, cell } = row;
    const visibleBadgeArea = box.w >= cell * .5 && box.h >= cell * .5
      && box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.y + box.h <= height;
    row.fir = detectFoundInRaid(image, box, cell) ? 'confirmed' : visibleBadgeArea ? 'absent' : 'unknown';
  }
  return { ...payloadFor(), phase: 'final' };
}

module.exports = { detectBackpackRegions, analyzeBackpackImage, recognizeBackpackImage: analyzeBackpackImage,
  valueBackpackRows, bestBackpackPrice };
