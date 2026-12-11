'use strict';

const BACKPACK_RESULT_CHANNEL = 'backpack-value:result';
const BACKPACK_DISMISS_CHANNEL = 'backpack-value:dismiss';
const DEFAULT_BACKPACK_VALUE_THRESHOLD = 10000;

function normalizeBackpackThreshold(value) {
  return Number.isFinite(value) ? Math.min(1_000_000, Math.max(0, Math.round(value))) : DEFAULT_BACKPACK_VALUE_THRESHOLD;
}
module.exports = { BACKPACK_RESULT_CHANNEL, BACKPACK_DISMISS_CHANNEL, DEFAULT_BACKPACK_VALUE_THRESHOLD, normalizeBackpackThreshold };
