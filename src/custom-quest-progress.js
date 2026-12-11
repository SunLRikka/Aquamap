'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MODES, QUEST_LIST_KEYS } = require('./game-mode');

function partition(byMode, localIds) {
  const shared = {}, local = {};
  for (const mode of MODES) {
    shared[mode] = { ...byMode?.[mode] };
    local[mode] = {};
    for (const key of QUEST_LIST_KEYS) {
      const ids = Array.isArray(byMode?.[mode]?.[key]) ? byMode[mode][key] : [];
      shared[mode][key] = ids.filter(id => !localIds.has(id));
      local[mode][key] = ids.filter(id => localIds.has(id));
    }
  }
  return { shared, local };
}

function createCustomQuestProgressStore(settingsFile, dataDir) {
  const file = path.join(path.dirname(settingsFile), 'custom-quest-progress.json');
  const backup = path.join(path.dirname(settingsFile), 'custom-quest-progress-pre-migration.settings.json');
  const localIds = new Set();
  let baseIds = new Set();
  let snapshot = null;
  let initialized = false;

  function initialize(settings) {
    const base = JSON.parse(fs.readFileSync(path.join(dataDir, 'quests-dump.json'), 'utf8'));
    baseIds = new Set((base.tasks || []).map(t => t.id));
    const overlayFile = path.join(dataDir, 'quests-overlay.json');
    const overlay = fs.existsSync(overlayFile) ? JSON.parse(fs.readFileSync(overlayFile, 'utf8')) : {};
    for (const t of overlay.tasks || []) if (t.id && !baseIds.has(t.id)) localIds.add(t.id);
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw.version !== 1 || !Array.isArray(raw.ids) || !raw.ids.every(id => typeof id === 'string') || MODES.some(m => QUEST_LIST_KEYS.some(k => !Array.isArray(raw.byMode?.[m]?.[k]) || !raw.byMode[m][k].every(id => typeof id === 'string' && raw.ids.includes(id))))) {
        throw new Error('Invalid custom quest progress file');
      }
      for (const id of raw.ids) localIds.add(id);
      snapshot = raw;
      const { shared, local } = partition(settings.quests?.byMode, localIds);
      for (const mode of MODES) {
        for (const key of QUEST_LIST_KEYS) {
          // Previously migrated IDs are authoritative in the independent file.
          const legacy = local[mode][key].filter(id => !raw.ids.includes(id));
          shared[mode][key] = [...new Set([...shared[mode][key], ...raw.byMode[mode][key], ...legacy])];
        }
      }
      settings.quests.byMode = shared;
    }
    initialized = true;
  }

  function forDisk(settings) {
    if (!initialized) throw new Error('Custom quest progress not initialized');
    const { shared, local } = partition(settings.quests?.byMode, localIds);
    const next = { version: 1, ids: [...localIds].sort(), byMode: local };
    if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
      if (!snapshot && fs.existsSync(settingsFile) && !fs.existsSync(backup)) {
        fs.copyFileSync(settingsFile, backup, fs.constants.COPYFILE_EXCL);
      }
      const temp = file + '.tmp';
      const fd = fs.openSync(temp, 'w');
      try { fs.writeFileSync(fd, JSON.stringify(next, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
      snapshot = next;
    }
    return { ...settings, quests: { ...settings.quests, byMode: shared } };
  }

  function sharedChecked(ids) {
    return initialized ? ids.filter(id => baseIds.has(id) && !localIds.has(id)) : [];
  }
  return { initialize, forDisk, sharedChecked };
}

module.exports = { partition, createCustomQuestProgressStore };
