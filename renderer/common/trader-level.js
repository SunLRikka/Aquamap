// CommonJS for Node and a side-effect script for Electron renderer pages.
(function () {
  'use strict';
  function formatTraderLevel(level) {
    return Number.isInteger(level) && level >= 1 && level <= 4 ? ['I', 'II', 'III', 'IV'][level - 1] : '';
  }
  const api = Object.freeze({ formatTraderLevel });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.AquaTraderLevel = api;
})();
