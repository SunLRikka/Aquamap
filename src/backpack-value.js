'use strict';

const { DEFAULT_BACKPACK_VALUE_THRESHOLD } = require('./backpack-value-contract');
const { detectBackpackRegions } = require('./backpack-value-roi');
const { detectStashSlots, detectFoundInRaid } = require('./stash-shot-roi');
const { itemsForLabel, slotBackground, beefCan, needsStackQuantity } = require('./stash-shot');
const { buildEconIndex } = require('./econ-index');

const goodPrice = value => Number.isFinite(value) && value > 0;
const goodCount = value => Number.isSafeInteger(value) && value > 0;
const isTaskItem = item => item?.questItem === true || item?.isQuestItem === true || item?.taskItem === true
  || item?.types?.some(type => /^(?:quest|task)(?:[-_ ]?item)?$/i.test(type));
const isMoney = item => ['Roubles', 'Dollars', 'Euros'].includes(item.nameEn);

function bestBackpackPrice(item, mode) {
  const record = item.p?.[mode];
  const fleaUnavailable = item.types?.includes('noFlea') || item.fleaAllowed === false;
  const flea = fleaUnavailable ? null : [record?.last, record?.avg].find(goodPrice) ?? null;
  const sell = (Array.isArray(record?.sell) ? record.sell : []).reduce((best, offer) =>
    goodPrice(offer?.p) && (!best || offer.p > best.p) ? offer : best, null);
  if (item.nameEn === 'Roubles') return { unitPrice: 1, priceSource: 'currency', traderId: null, priceComplete: true };
  return {
    unitPrice: flea !== null && (!sell || flea >= sell.p) ? flea : sell?.p ?? null,
    priceSource: flea !== null && (!sell || flea >= sell.p) ? 'flea' : sell ? 'trader' : null,
    traderId: sell && (flea === null || flea < sell.p) ? sell.t ?? null : null,
    priceComplete: flea !== null || Boolean(fleaUnavailable && sell),
  };
}

function protectionFor(context, getNeeds, protect) {
  const reasons = new Set();
  const { itemId, item, mode, fir } = context;
  if (isTaskItem(item)) reasons.add('任务物品');
  if (isMoney(item)) reasons.add('货币');
  let verified = false;
  if (typeof getNeeds === 'function') {
    try {
      const needs = getNeeds(itemId, mode);
      if (!Array.isArray(needs?.rows)) throw new Error('Invalid needs');
      verified = !needs.inventoryUnavailable;
      const noGap = verified && needs.inventory?.remaining === 0 && !(needs.inventory?.firRemaining > 0);
      for (const row of noGap ? [] : needs.rows) {
        if (row?.kind !== 'task' && row?.kind !== 'hideout') { verified = false; continue; }
        reasons.add(row.kind === 'task' ? '任务缺口' : '藏身处缺口');
        if (row.fir && fir !== 'confirmed') reasons.add('需要战局中获取（√未确认）');
      }
      if (!noGap && needs.more?.tasks > 0) reasons.add('任务缺口');
      if (!noGap && needs.more?.hideout > 0) reasons.add('藏身处缺口');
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
  return [...reasons];
}

/** Price and advice for occurrences whose OCR identity and layout have already been checked. */
function valueBackpackRows({ occurrences = [], mode = 'regular', threshold = DEFAULT_BACKPACK_VALUE_THRESHOLD, getNeeds, protect } = {}) {
  const cutoff = Number.isFinite(threshold) && threshold >= 0 ? threshold : DEFAULT_BACKPACK_VALUE_THRESHOLD;
  const totals = { knownValue: 0, pricedRows: 0, unresolvedRows: 0, keepRows: 0, lowRows: 0 };
  const rows = occurrences.map(occurrence => {
    const { item, source, container, box, fir = 'unknown', count = null, reason = null } = occurrence;
    const width = box.cols, height = box.rows;
    const base = { source, ...(container ? { container } : {}), width, height, count, fir };
    if (!item) {
      totals.unresolvedRows++;
      return { ...base, itemId: null, name: '未确认物品', iconUrl: null, unitPrice: null,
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
    const reasons = protectionFor({ itemId, item, mode, fir, source, count: quantity }, getNeeds, protect);
    const protectedItem = reasons.some(entry => entry !== '需求未确认');
    if (reason) reasons.push(reason);
    if (quantity === null && !reason) reasons.push('数量未确认');
    if (price.unitPrice === null) reasons.push('当前模式无报价');
    else if (!price.priceComplete) reasons.push('跳蚤报价未确认');
    const review = reason || perSlot === null || !price.priceComplete || reasons.includes('需求未确认');
    const advice = protectedItem ? 'keep' : review ? 'review' : perSlot < cutoff ? 'low' : 'value';
    if (totalPrice !== null) { totals.knownValue += totalPrice; totals.pricedRows++; }
    if (review) totals.unresolvedRows++;
    if (advice === 'keep') totals.keepRows++;
    if (advice === 'low') totals.lowRows++;
    const { priceComplete, ...quotes } = price;
    return { ...base, count: quantity, itemId, name: item.name || item.nameEn || itemId,
      iconUrl, ...quotes, totalPrice, perSlot, advice, reasons };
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

function parseLabel(byText, text, slot, image, cell) {
  let candidates = itemsForLabel(byText, text), count = null;
  if (!candidates.length) {
    const suffix = text.match(/^(.+?)\s*[×xX]\s*(\d{1,6})$/u);
    if (suffix) { candidates = itemsForLabel(byText, suffix[1]); count = Number(suffix[2]); }
  }
  let fits = candidates.filter(item => (item.w === slot.cols && item.h === slot.rows)
    || (item.h === slot.cols && item.w === slot.rows));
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
  mode = 'regular', threshold, ocrBox, getNeeds, protect }) {
  const image = { width, height, pixels };
  const { status, regions } = detection ?? detectBackpackRegions(image);
  const occurrences = [];
  if (status === 'inventory' && typeof ocrBox === 'function') {
    const index = byText ?? buildEconIndex(Array.isArray(economyItems) ? { items: economyItems } : economyItems).byText;
    for (const region of regions) for (const box of detectStashSlots(image, region)) {
      const crop = labelCrop(box, region.cell);
      const extended = labelCrop(box, region.cell, true);
      if (!showsLabel(image, extended)) continue;
      const position = { source: region.source, container: region.container, box };
      const fir = detectFoundInRaid(image, box, region.cell) ? 'confirmed' : 'unknown';
      let label, count;
      try {
        label = parseLabel(index, await readText(ocrBox, crop), box, image, region.cell);
        if (!label.item) {
          const retry = parseLabel(index, await readText(ocrBox, extended), box, image, region.cell);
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
        occurrences.push({ ...position, fir, reason: 'OCR 暂不可用' });
        continue;
      }
      occurrences.push({ ...position, fir, count, item: label.item, reason: label.item ? null : label.reason });
    }
  }
  return { status, mode, regions, ...valueBackpackRows({ occurrences, mode, threshold, getNeeds, protect }) };
}

module.exports = { detectBackpackRegions, analyzeBackpackImage, recognizeBackpackImage: analyzeBackpackImage,
  valueBackpackRows, bestBackpackPrice };
