'use strict';

const BACKPACK_RESULT_CHANNEL = 'backpack-value:result';
const BACKPACK_DISMISS_CHANNEL = 'backpack-value:dismiss';
const DEFAULT_BACKPACK_VALUE_THRESHOLD = 10000;
const BACKPACK_EQUIPMENT_SLOTS = Object.freeze(['earpiece', 'headwear', 'faceCover', 'armband', 'armor', 'rig', 'backpack',
  'special1', 'special2', 'special3', 'eyewear', 'dogtag', 'primary', 'secondary', 'holster', 'scabbard']);
const DEFAULT_BACKPACK_SETTINGS = Object.freeze({
  backpackValueEnabled: true,
  backpackValueThreshold: DEFAULT_BACKPACK_VALUE_THRESHOLD,
  backpackCloseOnTab: true,
  backpackGridEnabled: false,
  backpackHudEnabled: true,
  backpackIgnoreInsured: false,
  excludedEquipment: Object.freeze({ dogtag: true }),
  protectFirNeeds: true,
  protectNonFirNeeds: true,
  backpackHudScale: 1,
  backpackHudShowUnitPrice: true,
  backpackHudShowTotalPrice: true,
  backpackHudShowSource: true,
  backpackHudShowNeeds: true,
});

function numericSetting(value, min, max, fallback) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function normalizeBackpackThreshold(value, fallback = DEFAULT_BACKPACK_VALUE_THRESHOLD) {
  return Math.round(numericSetting(value, 0, 1_000_000, fallback));
}

function normalizeBackpackSettings(patch = {}, current = DEFAULT_BACKPACK_SETTINGS) {
  const result = {};
  for (const [key, fallback] of Object.entries(DEFAULT_BACKPACK_SETTINGS)) {
    const previous = current?.[key];
    const value = patch?.[key];
    if (typeof fallback === 'boolean') {
      result[key] = typeof value === 'boolean' ? value : (typeof previous === 'boolean' ? previous : fallback);
    } else if (key === 'excludedEquipment') {
      result[key] = {};
      for (const slot of BACKPACK_EQUIPMENT_SLOTS) {
        const next = Object.hasOwn(value ?? {}, slot) ? value[slot] : undefined;
        const prior = previous?.[slot];
        const excluded = typeof next === 'boolean' ? next : typeof prior === 'boolean' ? prior : fallback[slot] === true;
        if (excluded || fallback[slot]) result[key][slot] = excluded;
      }
    } else if (key === 'backpackValueThreshold') {
      result[key] = normalizeBackpackThreshold(value, normalizeBackpackThreshold(previous));
    } else {
      result[key] = numericSetting(value, 0.75, 1.5, numericSetting(previous, 0.75, 1.5, fallback));
    }
  }
  return result;
}

module.exports = {
  BACKPACK_RESULT_CHANNEL, BACKPACK_DISMISS_CHANNEL,
  BACKPACK_EQUIPMENT_SLOTS, DEFAULT_BACKPACK_SETTINGS, DEFAULT_BACKPACK_VALUE_THRESHOLD, normalizeBackpackThreshold, normalizeBackpackSettings,
};
