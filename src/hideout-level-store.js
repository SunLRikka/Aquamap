'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { HIDEOUT_NAMES } = require('./hideout-names');
const MODES = ['regular', 'pve', 'pvps'];
const MAX_LEVEL = { stash: 4, 'defective-wall': 6, library: 1, gym: 1, 'cultist-circle': 1, 'air-filtering-unit': 1, 'scav-case': 1, 'booze-generator': 1, 'solar-power': 1 };
const validLevel = (id, level) => Object.hasOwn(HIDEOUT_NAMES, id) && Number.isInteger(level) && level >= 0 && level <= (MAX_LEVEL[id] || 3);

function cleanSlice(raw) {
  return Object.fromEntries(Object.entries(raw || {}).filter(([id, level]) => validLevel(id, level)));
}
function createHideoutLevelStore(dir) {
  const file = path.join(dir, 'hideout-levels.json');
  const backup = path.join(dir, 'hideout-levels-pre-migration.settings.json');
  const original = path.join(dir, 'settings.json');
  let cached;
  function read(legacy) {
    if (cached) return structuredClone(cached);
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { version: 1, byMode: Object.fromEntries(MODES.map(m => [m, cleanSlice(legacy?.[m])])) };
    }
    if (parsed.version !== 1 || !parsed.byMode || MODES.some(m => !parsed.byMode[m] || typeof parsed.byMode[m] !== 'object' || Array.isArray(parsed.byMode[m]))) throw Error('Invalid hideout level store');
    for (const mode of MODES) {
      if (Object.entries(parsed.byMode[mode]).some(([id, level]) => !validLevel(id, level))) throw Error('Invalid hideout level entry');
    }
    cached = parsed;
    return structuredClone(parsed);
  }
  function update(mode, levels, legacy) {
    if (!MODES.includes(mode) || !levels || typeof levels !== 'object' || Array.isArray(levels)) throw Error('Invalid hideout mode or levels');
    if (Object.entries(levels).some(([id, level]) => !(level === null ? Object.hasOwn(HIDEOUT_NAMES, id) : validLevel(id, level)))) throw Error('Invalid hideout level');
    const next = read(legacy);
    for (const [id, level] of Object.entries(levels)) {
      if (level === null) delete next.byMode[mode][id];
      else next.byMode[mode][id] = level;
    }
    fs.mkdirSync(dir, { recursive: true });
    // Preserve the original settings before the first independent-store write.
    if (!fs.existsSync(file) && fs.existsSync(original) && !fs.existsSync(backup)) fs.copyFileSync(original, backup, fs.constants.COPYFILE_EXCL);
    const temp = `${file}.${process.pid}.tmp`;
    try {
      const fd = fs.openSync(temp, 'w');
      try { fs.writeFileSync(fd, JSON.stringify(next, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
      cached = next;
    } finally { try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    return structuredClone(next.byMode[mode]);
  }
  function reset(mode, keepStash, legacy) {
    return update(mode, Object.fromEntries(Object.keys(HIDEOUT_NAMES)
      .filter(id => id !== 'stash' || !keepStash).map(id => [id, 0])), legacy);
  }
  return { read, update, reset };
}
module.exports = { createHideoutLevelStore, validLevel };
