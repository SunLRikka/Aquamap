'use strict';
const { foldText } = require('./search-fold');
const { stashScrollEvidence, mergeStashResults } = require('./stash-shot-scroll');
const { matchStashItemIcon, isFlashDrivePair, resolveFlashDrivePair } = require('./stash-shot-icons');

const CURRENCY = new Set(['Roubles', 'Dollars', 'Euros']);
const isCurrency = item => ['5449016a4bdc2d6f028b456f', '5696686a4bdc2da3298b456a', '569668774bdc2da2298b4568'].includes(item.id)
  || CURRENCY.has(item.nameEn) || ['卢布', '美元', '欧元'].includes(item.name);
// The requested pantry/gunpowder inventory includes craft ingredients which
// are absent from the quest/hideout-upgrade lookup in the current dump.
const extraInventory = new Set(['Gunpowder "Kite"', 'Gunpowder "Eagle"', 'Gunpowder "Hawk"', 'Can of beef stew (Large)', 'Can of beef stew (Small)', 'Can of humpback salmon']);
const isQuestItem = item => item.questItem === true || item.isQuestItem === true || item.taskItem === true
  || item.types?.some(type => /^(?:quest|task)(?:[-_ ]?item)?$/i.test(type));
const isRelevant = (item, taskItems) => !isCurrency(item) && !isQuestItem(item)
  && (Object.hasOwn(taskItems, item.id) || extraInventory.has(item.nameEn) || needsStackQuantity(item) || item.id === '5d235b4d86f7742e017bc88a' || item.types?.includes('ammoBox'));

// In-game short names sometimes differ from the localized economy dump. Only
// explicit, observed aliases are added; no fuzzy matching of arbitrary tags.
const LABEL_ALIASES = new Map([
  ['细鳞大马哈', '细鳞大马哈鱼罐头'],
  ['士力架', '士腻架'],
]);
function itemsForLabel(byText, text) {
  const key = foldText(text);
  const items = byText.get(key) || byText.get(foldText(LABEL_ALIASES.get(key))) || [];
  return [...new Map(items.map(item => [item.id, item])).values()];
}


// 仓库 OCR 的短名常与其他物品重复。仅接受完整、唯一的名称/短名；
// 数量必须与标签同一行并明确有乘号，避免把耐久度、弹药数当作库存。
function recognizeStashText(text, byText, taskItems) {
  const matched = new Map(), unresolved = [];
  const get = label => itemsForLabel(byText, label);
  for (const raw of String(text || '').split(/\r?\n/)) {
    const label = raw.trim();
    if (!label) continue;
    let items = get(label), count = 1;
    if (!items.length) {
      const suffix = label.match(/^(.+?)\s*[×xX]\s*(\d{1,6})$/u);
      if (suffix) {
        items = get(suffix[1]);
        count = Number(suffix[2]);
      }
    }
    if (items.length && items.every(isQuestItem)) continue;
    items = items.filter(item => !isQuestItem(item));
    if (items.length !== 1 || count < 1) {
      unresolved.push({ text: label, reason: items.length > 1 ? '重名' : '未识别' });
      continue;
    }
    const item = items[0];
    if (!isRelevant(item, taskItems)) continue;
    const entry = matched.get(item.id) || { itemId: item.id, name: item.name || item.id, count: 0, foundInRaidCount: 0, labels: [] };
    entry.count += count;
    entry.labels.push(label);
    matched.set(item.id, entry);
  }
  return { matched: [...matched.values()], unresolved };
}
module.exports = { recognizeStashText, itemsForLabel, slotBackground, beefCan, needsStackQuantity, isCurrency, isRelevant, resolveSlotItem };

const { detectStashRegions, detectStashSlots, detectFoundInRaid } = require('./stash-shot-roi');

// The rarity tint in the empty label corner is independent of the object art.
// Use only a dominant tint and leave contradictory colors unresolved.
function slotBackground(image, slot, cell) {
  const votes = { blue: 0, green: 0, red: 0, black: 0 };
  let total = 0;
  for (let y = slot.y + Math.round(cell * .045); y < slot.y + cell * .18; y++) {
    for (let x = slot.x + Math.round(cell * .045); x < slot.x + cell * .27; x++) {
      const i = (y * image.width + x) * 4;
      const b = image.pixels[i], g = image.pixels[i + 1], r = image.pixels[i + 2];
      if (Math.max(r, g, b) > 80 || Math.min(r, g, b) < 6) continue;
      total++;
      if (g - r >= 7 && g - r <= 17 && b - g >= 2 && b - g <= 20) votes.blue++;
      if (g - r >= 4 && g - r <= 14 && g - b >= 8 && g - b <= 19) votes.green++;
      if (r - g >= 15 && r - g <= 30 && g - b >= 0 && g - b <= 10) votes.red++;
      if (Math.max(r, g, b) - Math.min(r, g, b) <= 4) votes.black++;
    }
  }
  return total >= cell * .4 ? Object.keys(votes).find(color => votes[color] / total >= .65) : undefined;
}

// Both localized beef cans have exactly the same short name, size and rarity.
// Their art differs: the tall can's blue body versus the short can's olive label.
// Thresholds measured from the bundled grid icons, with an abstention interval.
function beefCan(image, slot, candidates) {
  if (candidates.length !== 2 || !candidates.every(item => /^Can of beef stew \((Small|Large)\)$/.test(item.nameEn || ''))) return null;
  let cyan = 0, total = 0;
  for (let y = slot.y + Math.round(slot.h * .28); y < slot.y + slot.h * .85; y++) {
    for (let x = slot.x + Math.round(slot.w * .2); x < slot.x + slot.w * .8; x++) {
      const i = (y * image.width + x) * 4;
      const b = image.pixels[i], g = image.pixels[i + 1], r = image.pixels[i + 2];
      total++;
      if (g - r >= 10 && b - r >= 12 && b >= 45) cyan++;
    }
  }
  const fraction = cyan / total;
  const size = fraction >= .27 ? 'Large' : fraction <= .16 ? 'Small' : null;
  return size && candidates.find(item => item.nameEn.endsWith(`(${size})`));
}

// Sample the interior, excluding the label and status badge. A small 3×3
// average tolerates the lattice phase and color variation between slots.
function medicationSignature(image, slot) {
  const signature = [];
  for (let row = 0; row < 10; row++) for (let col = 0; col < 12; col++) {
    const x = Math.round(slot.x + slot.w * (.12 + col * .063));
    const y = Math.round(slot.y + slot.h * (.22 + row * .065));
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += image.pixels[((y + dy) * image.width + x + dx) * 4 + c];
      signature.push(sum / 9);
    }
  }
  return signature;
}
function medicationDistance(a, b) {
  return a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
}

function needsStackQuantity(item) {
  return item.types?.includes('ammo') && !item.types.some(type => ['grenade', 'ammoBox', 'container'].includes(type));
}

// A package and its loose contents can have the same label AND footprint.
// A numeric counter breaks a tie, but never overrides a confident package
// match. A missing counter is not evidence that this must be a package.
async function resolveSlotItem(image, slot, cell, fits, loadItemIcon, readStack) {
  if (fits.length < 2) return fits[0] || null;
  if (isFlashDrivePair(slot, fits)) return resolveFlashDrivePair(image, slot, fits, loadItemIcon);
  if (fits.every(item => ['blue', 'green', 'red', 'black'].includes(item.bg))
    && new Set(fits.map(item => item.bg)).size === fits.length) {
    const bg = slotBackground(image, slot, cell);
    const colored = fits.find(item => item.bg === bg);
    if (colored) return colored;
  }
  const visual = beefCan(image, slot, fits) || await matchStashItemIcon(image, slot, fits, loadItemIcon);
  if (visual) return visual;
  const stacks = fits.filter(needsStackQuantity);
  if (stacks.length && stacks.length < fits.length && await readStack() > 1) {
    return stacks.length === 1 ? stacks[0] : matchStashItemIcon(image, slot, stacks, loadItemIcon);
  }
  return null;
}

/** Read only the label strip of each verified item rectangle. OCR receives
 * integer coordinates in the original screenshot. It may return plain text or
 * positioned lines, but the crop itself establishes which item owns the label.
 * Optional loadItemIcon(item) decodes local art to {width,height,pixels: BGRA}.
 * Visual matching is limited to same-label candidates with the same footprint. */
async function recognizeStashImage({ width, height, pixels, roiMode = 'auto', byText, taskItems, ocrBox, loadItemIcon }) {
  const image = { width, height, pixels, roiMode };
  const regions = detectStashRegions(image);
  const matched = new Map(), unresolved = [], occurrences = [], unidentified = [];
  if (!regions.length) {
    return { matched: [], unresolved: [{ text: '截图', reason: '未检测到完整的指定仓库网格，请选择对应截图' }], regions };
  }
  const itemsFor = text => itemsForLabel(byText, text);
  const notes = (text, reason, slot, extra = {}) => unresolved.push({ text, reason, box: { x: slot.x, y: slot.y, w: slot.w, h: slot.h }, ...extra });
  for (const region of regions) {
    for (const slot of detectStashSlots(image, region)) {
      // Item name is right-aligned in the top strip. No durability, capacity,
      // ammo counter, character equipment, title bar or other panels are read.
      const inset = Math.max(1, Math.round(region.cell * .025));
      const box = { x: slot.x + inset, y: slot.y + inset, w: slot.w - inset * 2, h: Math.round(region.cell * .20) };
      const readLabel = async crop => {
        const result = await ocrBox(crop);
        return (Array.isArray(result) ? result.map(r => r.text) : String(result || '').split(/\r?\n/)).map(s => String(s || '').trim()).filter(Boolean).join(' ');
      };
      let text = await readLabel(box);
      // A 1-cell label can be clipped at a subpixel divider. Retry only when
      // the first crop is empty/unrecognized, expanding to the item divider
      // and increasing text height without borrowing pixels from adjacent slots.
      if (!itemsFor(text).length && !/^(.+?)\s*[×xX]\s*(\d{1,6})$/u.test(text)) {
        const retry = await readLabel({ x: slot.x, y: slot.y, w: slot.w, h: Math.round(region.cell * .29) });
        if (itemsFor(retry).length) text = retry;
        // Single-character labels (药、书) sometimes disappear in wide strips.
        // The game right-aligns labels, so retry the right half of the same tile.
        if (!itemsFor(text).length && slot.cols > 1 && !/^[×xX]/u.test(text)) {
          const x = slot.x + Math.round(slot.w * .45);
          const rightLabel = await readLabel({ x, y: slot.y, w: slot.x + slot.w - x, h: Math.round(region.cell * .24) });
          if (itemsFor(rightLabel).length) text = rightLabel;
        }
        if (!itemsFor(text).length && slot.cols === 1) {
          const x = slot.x + Math.round(slot.w * .46);
          const narrow = await readLabel({ x, y: slot.y, w: slot.x + slot.w - x, h: Math.round(region.cell * .30) });
          if (itemsFor(narrow).length && foldText(narrow).length === 1) text = narrow;
        }
      }
      if (!text) { if (slot.cols === 1 && slot.rows === 1) unidentified.push({ ...slot, cell: region.cell }); continue; }
      let candidates = itemsFor(text), count = 1, explicitCount = false;
      if (!candidates.length) {
        const suffix = text.match(/^(.+?)\s*[×xX]\s*(\d{1,6})$/u);
        if (suffix) { candidates = itemsFor(suffix[1]); count = Number(suffix[2]); explicitCount = true; }
      }
      if (!candidates.some(item => isRelevant(item, taskItems))) {
        if (!candidates.length && slot.cols === 1 && slot.rows === 1) unidentified.push({ ...slot, cell: region.cell });
        continue;
      }
      const fits = candidates.filter(item => !isQuestItem(item) && Number.isInteger(item.w) && Number.isInteger(item.h)
        && ((item.w === slot.cols && item.h === slot.rows) || (item.h === slot.cols && item.w === slot.rows)));
      let stackCount;
      const readStack = async () => {
        if (explicitCount) return count;
        if (stackCount !== undefined) return stackCount;
        const h = Math.round(region.cell * .22);
        const crop = { x: slot.x + inset, y: slot.y + slot.h - h - inset, w: slot.w - inset * 2, h };
        const result = await ocrBox(crop, true);
        const text = Array.isArray(result) ? result.filter(line => line.confidence >= .86).map(line => line.text).join(' ')
          : String(result || '').trim();
        stackCount = /^[1-9]\d{0,8}$/.test(text) ? Number(text) : null;
        return stackCount;
      };
      const item = await resolveSlotItem(image, slot, region.cell, fits, loadItemIcon, readStack);
      if (!item || count < 1) {
        const partialIds = !fits.length ? candidates.filter(item => isRelevant(item, taskItems) && item.w >= slot.cols && item.h >= slot.rows && (item.w > slot.cols || item.h > slot.rows)).map(item => item.id) : [];
        notes(text, !fits.length ? '占格不符' : '重名或数量无效', slot, partialIds.length ? { partialIds: [...new Set(partialIds)] } : {});
        continue;
      }
      if (!isRelevant(item, taskItems)) continue;
      const stack = needsStackQuantity(item);
      let quantityUncertain = false;
      if (stack) {
        count = await readStack();
        quantityUncertain = !count;
        if (quantityUncertain) {
          count = 1;
          notes(text, '堆叠数量未确认', slot);
        }
      } else if (item.types?.includes('ammoBox')) {
        count = 1;
      }
      const iconUrl = typeof item.icon === 'string' && /^[a-zA-Z0-9_-]+\.webp$/.test(item.icon)
        ? 'app://data/item-icons/' + item.icon : undefined;
      const entry = matched.get(item.id) || { itemId: item.id, name: item.name || item.id, count: 0, foundInRaidCount: 0, labels: [], iconUrl, ...(stack ? { stackCount: count, quantityUncertain } : {}) };
      const foundInRaid = detectFoundInRaid(image, slot, region.cell);
      if (quantityUncertain) entry.quantityUncertain = true;
      entry.count += count;
      if (stack) entry.stackCount = entry.count;
      if (foundInRaid) entry.foundInRaidCount += count;
      entry.labels.push(text);
      matched.set(item.id, entry);
      occurrences.push({ itemId: item.id, name: entry.name, count, foundInRaid, labels: [text], iconUrl, ...(stack ? { stackCount: count, quantityUncertain } : {}), box: { ...slot } });
    }
  }
  // The one-character medication label can be lost by PaddleOCR. A tile
  // with no known label can match an independently OCR-confirmed medication
  // in this frame, but only with an exceptionally close item-art signature.
  const med = itemsFor('药').find(item => item.nameEn === 'Pile of meds' && isRelevant(item, taskItems));
  const confirmed = med && occurrences.filter(row => row.itemId === med.id);
  if (confirmed?.length) {
    const references = confirmed.map(row => medicationSignature(image, row.box)).filter(ref => Math.max(...ref) - Math.min(...ref) > 70);
    const entry = matched.get(med.id);
    for (const slot of unidentified) {
      const signature = medicationSignature(image, slot);
      if (!references.some(ref => medicationDistance(ref, signature) <= 13)) continue;
      const foundInRaid = detectFoundInRaid(image, slot, slot.cell);
      entry.count++;
      if (foundInRaid) entry.foundInRaidCount++;
      entry.labels.push('药');
      occurrences.push({ itemId: med.id, name: entry.name, count: 1, foundInRaid, labels: ['药'], iconUrl: entry.iconUrl, box: { ...slot } });
    }
  }
  return { matched: [...matched.values()], unresolved, regions, occurrences, scroll: regions.length === 1 ? stashScrollEvidence(image, regions[0]) : null };
}
module.exports.recognizeStashImage = recognizeStashImage;

module.exports.mergeStashResults = mergeStashResults;
