'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { MODES, QUEST_INVENTORY_FILENAME, emptyQuestInventory } = require('./quest-inventory-contract');
const { recipeMode } = require('./game-mode');
const { foldText } = require('./search-fold');

const BACKUP_FILES = ['settings.json', 'annotations.json', 'state.json'];
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
const validId = (id) => typeof id === 'string' && id.length > 0 && id === id.trim()
  && !['__proto__', 'constructor', 'prototype'].includes(id);

function checkMode(mode) {
  if (!MODES.includes(mode)) throw new Error(`Invalid inventory mode: ${mode}`);
}

const ZERO = Object.freeze({ total: 0, fir: 0 });
const validPair = value => record(value) && Object.keys(value).length === 2
  && validCount(value.total) && validCount(value.fir) && value.fir <= value.total;
const samePair = (a, b) => a.total === b.total && a.fir === b.fir;
const stockAt = (slice, id) => own(slice, id) ? slice[id] : ZERO;
const resultFor = (mode, itemId, counts) => ({ mode, itemId, ...counts, held: counts.total });
function setStock(slice, id, counts) {
  if (!validPair(counts)) throw new Error('Quest inventory count overflow');
  if (counts.total) slice[id] = counts;
  else delete slice[id];
}
function legacyPair(n) { return { total: n, fir: n }; }

function validateInventory(value) {
  if (!record(value) || ![1, 2].includes(value.version) || !record(value.byMode)
      || Object.keys(value).some(key => !['version', 'byMode', 'completed'].includes(key)) || Object.keys(value.byMode).length !== MODES.length) {
    throw new Error('Invalid quest inventory schema');
  }
  const isLegacy = value.version === 1;
  const valid = isLegacy ? validCount : validPair;
  for (const mode of MODES) {
    if (!own(value.byMode, mode) || !record(value.byMode[mode])) throw new Error(`Invalid inventory mode: ${mode}`);
    for (const [id, count] of Object.entries(value.byMode[mode])) {
      if (!validId(id) || !valid(count)) throw new Error(`Invalid inventory count: ${mode}/${id}`);
    }
  }
  if (own(value, 'completed')) {
    if (!record(value.completed) || Object.keys(value.completed).length !== MODES.length) throw new Error('Invalid completion ledger');
    for (const mode of MODES) {
      if (!own(value.completed, mode) || !record(value.completed[mode])) throw new Error('Invalid completion mode');
      for (const [questId, items] of Object.entries(value.completed[mode])) {
        if (!validId(questId) || !record(items) || Object.entries(items).some(([id, count]) => !validId(id) || !valid(count))) throw new Error('Invalid completion entry');
      }
    }
  }
  if (!isLegacy) return value;
  const convert = items => Object.fromEntries(Object.entries(items).map(([id, n]) => [id, legacyPair(n)]));
  const migrated = { version: 2, byMode: Object.fromEntries(MODES.map(mode => [mode, convert(value.byMode[mode])])) };
  if (value.completed) migrated.completed = Object.fromEntries(MODES.map(mode => [mode,
    Object.fromEntries(Object.entries(value.completed[mode]).map(([id, items]) => [id, convert(items)])),
  ]));
  return migrated;
}

// ENOENT alone denotes absence. Permission, I/O and parsing errors must propagate.
function optionalBytes(file) {
  try { return fs.readFileSync(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function readInventory(dir) {
  const bytes = optionalBytes(path.join(dir, QUEST_INVENTORY_FILENAME));
  return bytes === null ? emptyQuestInventory() : validateInventory(JSON.parse(bytes.toString('utf8')));
}

const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex');
const directoryKey = (dir) => process.platform === 'win32' ? dir.toLowerCase() : dir;

function sourceDirectories(userDataDir, { legacyUserDataDir, legacyUserDataDirs = [] } = {}) {
  if (!Array.isArray(legacyUserDataDirs)) throw new Error('Invalid legacyUserDataDirs');
  const sources = new Map();
  for (const dir of [userDataDir, ...(legacyUserDataDir ? [legacyUserDataDir] : []), ...legacyUserDataDirs]) {
    if (typeof dir !== 'string' || !dir.trim()) throw new Error('Invalid backup source directory');
    const absolute = path.resolve(dir);
    sources.set(directoryKey(absolute), absolute);
  }
  return [...sources.values()];
}

function writeSynced(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function verifyBackup(backupDir, requiredSources) {
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  if (!record(manifest) || manifest.version !== 1 || !Array.isArray(manifest.sources) || !manifest.sources.length) {
    throw new Error('Invalid quest inventory backup manifest');
  }
  const seen = new Set();
  let hasOriginal = false;
  for (const [index, source] of manifest.sources.entries()) {
    if (!record(source) || typeof source.dir !== 'string' || !path.isAbsolute(source.dir)
        || !record(source.files) || Object.keys(source.files).length !== BACKUP_FILES.length) {
      throw new Error('Invalid quest inventory backup source');
    }
    const key = directoryKey(path.resolve(source.dir));
    if (seen.has(key)) throw new Error('Duplicate quest inventory backup source');
    seen.add(key);
    for (const filename of BACKUP_FILES) {
      if (!own(source.files, filename)) throw new Error(`Incomplete inventory backup: ${filename}`);
      const entry = source.files[filename];
      const bytes = optionalBytes(path.join(backupDir, `source-${index}`, filename));
      if (entry === null) {
        if (bytes !== null) throw new Error(`Unexpected inventory backup file: ${filename}`);
      } else {
        if (!record(entry) || bytes === null || entry.size !== bytes.length || entry.sha256 !== checksum(bytes)) {
          throw new Error(`Inventory backup checksum mismatch: ${filename}`);
        }
        hasOriginal = true;
      }
    }
  }
  if (!hasOriginal) throw new Error('Empty quest inventory backup manifest');
  // source-0 is always the destination profile. A portable profile may move together with its backup.
  // A newly discovered migration source must be backed up before it may be read by the migration.
  for (const dir of requiredSources.slice(1)) {
    if (!seen.has(directoryKey(dir)) && BACKUP_FILES.some((name) => optionalBytes(path.join(dir, name)) !== null)) {
      throw new Error(`Missing original inventory backup source: ${dir}`);
    }
  }
}

function ensureBackup(backupDir, sources) {
  if (fs.existsSync(backupDir)) {
    verifyBackup(backupDir, sources);
    return true;
  }
  // Read only the three original files from each source, never caches or prior backups.
  const snapshots = sources.map((dir) => BACKUP_FILES.map((name) => optionalBytes(path.join(dir, name))));
  // Fresh installations have no original bytes to preserve. Do not publish an empty completion marker.
  if (!snapshots.some((files) => files.some((bytes) => bytes !== null))) return false;
  fs.mkdirSync(path.dirname(backupDir), { recursive: true });
  const stage = fs.mkdtempSync(`${backupDir}.tmp-`);
  try {
    const manifest = { version: 1, sources: [] };
    for (const [index, dir] of sources.entries()) {
      const files = {};
      const dest = path.join(stage, `source-${index}`);
      fs.mkdirSync(dest);
      for (const [fileIndex, filename] of BACKUP_FILES.entries()) {
        const bytes = snapshots[index][fileIndex];
        files[filename] = bytes === null ? null : { size: bytes.length, sha256: checksum(bytes) };
        if (bytes !== null) writeSynced(path.join(dest, filename), bytes);
      }
      manifest.sources.push({ dir, files });
    }
    writeSynced(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2));
    verifyBackup(stage, sources);
    // Stage is never treated as a completed backup. Publish the whole directory in one rename.
    try { fs.renameSync(stage, backupDir); } catch (e) {
      if (!fs.existsSync(backupDir)) throw e;
      verifyBackup(backupDir, sources);
    }
    verifyBackup(backupDir, sources);
    return true;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
function atomicWriteInventory(dir, value) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, QUEST_INVENTORY_FILENAME);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeSynced(temporary, JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function createQuestInventoryStore(userDataDir) {
  const dir = path.resolve(userDataDir);
  // Both the published backup and incomplete stages are inside the protected user data directory.
  const backupDir = path.join(dir, 'backups', 'quest-inventory-v1');
  let preparedSources = [dir];
  function prepare(options = {}) {
    const requested = sourceDirectories(dir, options);
    const sources = sourceDirectories(dir, { legacyUserDataDirs: [...preparedSources, ...requested] });
    for (const source of sources) readInventory(source);
    const complete = ensureBackup(backupDir, sources);
    preparedSources = sources;
    return { backupDir: complete ? backupDir : null };
  }
  function read() { return readInventory(dir); }
  function applyDelta({ mode, itemId, delta, basis = 'total' }) {
    checkMode(mode);
    if (!validId(itemId) || !Number.isSafeInteger(delta) || !['total', 'fir', 'nonFir'].includes(basis)) throw new Error('Invalid quest inventory adjustment');
    prepare();
    const value = read();
    const slice = value.byMode[mode];
    const current = stockAt(slice, itemId);
    let next;
    if (basis === 'fir') {
      const fir = Math.max(0, current.fir + delta);
      next = { total: current.total + (fir - current.fir), fir };
    } else if (basis === 'nonFir') {
      const nonFir = Math.max(0, current.total - current.fir + delta);
      next = { total: current.fir + nonFir, fir: current.fir };
    } else {
      const total = Math.max(0, current.total + delta);
      next = { total, fir: Math.min(current.fir, total) };
    }
    setStock(slice, itemId, next);
    atomicWriteInventory(dir, value);
    return resultFor(mode, itemId, next);
  }
  // 确认截图后写绝对数量。并发调整任一计数都会使旧预览失效，整批原子落盘。
  function setCounts({ mode, rows }) {
    checkMode(mode);
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('Invalid inventory rows');
    prepare();
    const value = read(), slice = value.byMode[mode], seen = new Set();
    const changes = [];
    for (const { itemId, total, fir, held, expected } of rows) {
      const next = total === undefined && fir === undefined ? legacyPair(held) : { total, fir };
      const prior = typeof expected === 'number' ? legacyPair(expected) : expected;
      if (!validId(itemId) || !validPair(next) || !validPair(prior) || seen.has(itemId)) throw new Error('Invalid inventory row');
      seen.add(itemId);
      const current = stockAt(slice, itemId);
      if (!samePair(current, prior)) throw new Error('库存已变化，请重新识别');
      if (samePair(current, next)) continue;
      setStock(slice, itemId, next);
      changes.push(resultFor(mode, itemId, next));
    }
    if (changes.length) atomicWriteInventory(dir, value);
    return changes;
  }
  function adjust(request) {
    if (request.delta !== 1 && request.delta !== -1) throw new Error('Invalid quest inventory adjustment');
    return applyDelta(request);
  }
  // Apply the completion and its exact consumptions in one atomic write. A retry
  // cannot consume inventory twice, and undo never creates items that were absent.
  function reconcileDoneIn(value, { mode, before, after, dump, tasks }) {
    checkMode(mode);
    const previous = doneSet(before), next = doneSet(after);
    const added = [...next].filter(id => !previous.has(id));
    const removed = [...previous].filter(id => !next.has(id));
    if (!added.length && !removed.length) return { dirty: false, changes: [] };
    const ledger = (value.completed ||= Object.fromEntries(MODES.map(m => [m, {}])))[mode];
    const slice = value.byMode[mode];
    const changed = new Set();
    let dirty = false;
    function change(itemId, delta) {
      const current = stockAt(slice, itemId);
      setStock(slice, itemId, { total: current.total + delta.total, fir: current.fir + delta.fir });
      if (delta.total || delta.fir) changed.add(itemId);
    }
    for (const questId of removed) {
      if (!own(ledger, questId)) continue;
      for (const [itemId, counts] of Object.entries(ledger[questId])) change(itemId, counts);
      delete ledger[questId];
      dirty = true;
    }
    const table = requirementsTable(dump, mode);
    const index = taskIndex(tasks);
    if (!dump?.modes?.[recipeMode(mode)] && added.length) throw new Error('Quest requirements unavailable');
    const known = new Set((tasks || []).map(task => task.id));
    const completing = added.filter(id => validId(id) && known.has(id) && !own(ledger, id));
    const completingSet = new Set(completing);
    for (const questId of completing) ledger[questId] = {};
    if (completing.length) dirty = true;
    for (const itemId of Object.keys(table)) {
      if (!validId(itemId) || !own(slice, itemId)) continue;
      const rows = resolvedRows(table, itemId, index).map(({ display }) => display)
        .filter(row => completingSet.has(row.questId));
      // 同一批完成的任务先扣 FIR，再用非 FIR 满足普通需求，必要时才使用剩余 FIR。
      for (const row of rows.sort((a, b) => Number(b.fir) - Number(a.fir))) {
        const stock = stockAt(slice, itemId);
        const total = Math.min(row.count, row.fir ? stock.fir : stock.total);
        const fir = row.fir ? total : Math.max(0, total - (stock.total - stock.fir));
        if (!total) continue;
        change(itemId, { total: -total, fir: -fir });
        const consumed = ledger[row.questId];
        const prior = stockAt(consumed, itemId);
        consumed[itemId] = { total: prior.total + total, fir: prior.fir + fir };
      }
    }
    return { dirty, changes: [...changed].map(itemId => resultFor(mode, itemId, stockAt(slice, itemId))) };
  }
  function reconcileDoneBatch(requests) {
    if (!requests.length) return [];
    prepare();
    const value = read();
    const results = requests.map(request => reconcileDoneIn(value, request));
    if (results.some(result => result.dirty)) atomicWriteInventory(dir, value);
    return results.flatMap(result => result.changes);
  }
  function reconcileDone(request) { return reconcileDoneBatch([request]); }
  function reset(mode) {
    checkMode(mode);
    const next = read();
    next.byMode[mode] = {};
    if (next.completed) next.completed[mode] = {};
    atomicWriteInventory(dir, next);
  }
  return { prepare, read, adjust, applyDelta, reconcileDone, reconcileDoneBatch, setCounts, reset };
}

function taskName(name) {
  return foldText(String(name || '').replace(/[(（]\s*PVE\s*[)）]\s*$/i, '').trim());
}

function matchingObjectives(task, itemId) {
  return (Array.isArray(task.objectives) ? task.objectives : []).filter((objective) => objective
    && ((Array.isArray(objective.itemIds) && objective.itemIds.includes(itemId))
      || objective.item === itemId || objective.item?.id === itemId || objective.itemId === itemId));
}

function taskIndex(tasks) {
  const byName = new Map();
  const byId = new Map();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || !validId(task.id)) continue;
    byId.set(task.id, task);
    for (const name of new Set([taskName(task.name), taskName(task.nameEn)])) {
      if (!name) continue;
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(task);
    }
  }
  return { byName, byId };
}

function candidateMatches(row, itemId, byName) {
  const matching = (byName.get(taskName(row.name)) || [])
    .map((task) => ({ task, objectives: matchingObjectives(task, itemId) }))
    .filter((candidate) => candidate.objectives.length > 0);
  if (matching.length <= 1) return matching;
  // Some same-name variants ask for different counts. Do not sum paired findItem/giveItem objectives.
  const sameCount = matching.filter(({ objectives }) => objectives.some((o) => o.count === row.count));
  return sameCount.length ? sameCount : matching;
}

// Only infer a complete set when the real objectives agree on the requirement semantics.
function equivalentCandidates(matches, row) {
  if (matches.length < 2 || !row.traderName) return false;
  const signatures = [];
  for (const { task, objectives } of matches) {
    const trader = task.trader?.id || task.trader;
    if (typeof trader !== 'string' || !trader) return false;
    if (task.traderName && foldText(task.traderName) !== foldText(row.traderName)) return false;
    if (objectives.some((o) => o.count !== row.count || o.optional === true
      || !['findItem', 'giveItem'].includes(o.type))) return false;
    // Paired find/give objectives express one stock requirement. FIR may appear only on the find objective.
    const fir = objectives.some((o) => o.foundInRaid === true || o.fir === true
      || /战局中|战局内|found\s+in\s+raid|\bFIR\b/i.test(String(o.text || '')));
    if (fir !== (row.foundInRaid === true)) return false;
    const objectiveSignatures = objectives.map((o) => JSON.stringify([
      o.type, o.count, o.itemTotal ?? null, [...new Set(Array.isArray(o.itemIds) ? o.itemIds : [])].sort(),
    ])).sort();
    signatures.push(JSON.stringify([trader, objectiveSignatures]));
  }
  return signatures.every((signature) => signature === signatures[0]);
}

function requirementsTable(dump, mode) {
  checkMode(mode);
  return dump?.modes?.[recipeMode(mode)] || {};
}

function resolvedRows(table, itemId, index) {
  const source = own(table, itemId) ? table[itemId] : null;
  if (!Array.isArray(source)) return [];
  const groups = new Map();
  const resolved = source.filter((row) => row && row.name && validCount(row.count) && row.count > 0)
    .map((row) => {
      // A real task ID in the source is authoritative even if the local quest list is older.
      const explicit = [row.taskId, row.questId, row.task?.id].find(validId);
      const matches = explicit ? [] : candidateMatches(row, itemId, index.byName);
      const candidates = explicit ? [explicit] : [...new Set(matches.map(({ task }) => task.id))].sort();
      const display = { name: String(row.name), trader: String(row.traderName || ''), count: row.count, fir: row.foundInRaid === true };
      if (candidates.length === 1) display.questId = candidates[0];
      const entry = { display, candidates };
      if (candidates.length > 1 && equivalentCandidates(matches, row)) {
        const key = JSON.stringify([taskName(row.name), display.trader, display.count, display.fir, candidates]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(entry);
      }
      return entry;
    });
  for (const group of groups.values()) {
    const candidates = group[0].candidates;
    if (group.length !== candidates.length) continue;
    // Another row may already claim a candidate (for example an explicit taskId or different FIR).
    // In that case this group alone cannot prove a one-to-one correspondence.
    const groupEntries = new Set(group);
    const candidateSet = new Set(candidates);
    if (resolved.some((entry) => !groupEntries.has(entry)
      && entry.candidates.some((id) => candidateSet.has(id)))) continue;
    // The rows are interchangeable: each distinct ID owns exactly one identical requirement.
    for (const [i, entry] of group.entries()) {
      entry.candidates = [candidates[i]];
      entry.display.questId = candidates[i];
    }
  }
  return resolved;
}
function doneSet(doneIds) {
  return doneIds instanceof Set ? doneIds : new Set(Array.isArray(doneIds) ? doneIds : []);
}

function handInObjectives(task, itemId) {
  return matchingObjectives(task || {}, itemId).filter(objective => ['giveItem', 'giveQuestItem'].includes(objective.type)
    && validCount(objective.count) && objective.count > 0 && objective.optional !== true);
}

const objectiveFir = objective => objective.foundInRaid === true || objective.fir === true
  || /战局中|战局内|found\s+in\s+raid|\bFIR\b/i.test(String(objective.text || ''));

// A find/give pair is one need. Split an aggregate row only when the hand-in objectives account for it.
// With multiple source rows, signatures that have the same count and FIR are interchangeable.
function attributeHandIns(task, itemId, entries) {
  const objectives = handInObjectives(task, itemId);
  if (!entries.length || !objectives.length) return new Map();
  if (entries.length === 1) {
    const [entry] = entries;
    if (objectives.reduce((sum, objective) => sum + objective.count, 0) === entry.display.count
        && (entry.display.fir || !objectives.some(objectiveFir))) return new Map([[entry, objectives]]);
    return new Map();
  }
  if (entries.length !== objectives.length) return new Map();
  const attributed = new Map();
  const unassigned = new Set(entries);
  const order = objectives.slice().sort((a, b) => Number(objectiveFir(b)) - Number(objectiveFir(a)));
  for (const objective of order) {
    const compatible = [...unassigned].filter(({ display }) => display.count === objective.count
      && (!objectiveFir(objective) || display.fir));
    if (!compatible.length || compatible.some(entry => entry.display.fir !== compatible[0].display.fir)) return new Map();
    const [entry] = compatible;
    attributed.set(entry, [objective]);
    unassigned.delete(entry);
  }
  return attributed;
}

function objectiveCredit(objective, completed, submittedCounts) {
  const id = objective?.id;
  if (!validId(id)) return 0;
  if (completed.has(id)) return objective.count;
  const partial = own(submittedCounts, id) ? submittedCounts[id] : 0;
  return validCount(partial) ? Math.min(partial, objective.count - 1) : 0;
}

/** Ambiguous legacy rows receive credit only if every candidate proves it. */
function subtractCompletedObjectives(resolved, itemId, index, completed, submittedCounts, done) {
  if (!completed.size && !Object.keys(submittedCounts).length) return resolved;
  const entriesByTask = new Map();
  for (const entry of resolved) for (const id of entry.candidates) {
    if (!entriesByTask.has(id)) entriesByTask.set(id, []);
    entriesByTask.get(id).push(entry);
  }
  const attribution = new Map();
  for (const [id, entries] of entriesByTask) {
    const task = index.byId.get(id);
    if (!done.has(id) && task?.objectives?.some(objective => validCount(objective?.count) && objective.count > 0
      && objectiveCredit(objective, completed, submittedCounts))) {
      attribution.set(id, attributeHandIns(task, itemId, entries));
    }
  }
  return resolved.map(entry => {
    const { candidates, display } = entry;
    if (!candidates.length) return entry;
    const credit = Math.min(...candidates.map(id => done.has(id) ? display.count :
      (attribution.get(id)?.get(entry) || []).reduce((count, objective) => count + objectiveCredit(objective, completed, submittedCounts), 0)));
    return credit ? { ...entry, display: { ...display, count: display.count - credit } } : entry;
  });
}

function summarizeResolved(resolved, itemId, done, slice, index, completedObjectives, submittedCounts) {
  // Retain unresolved rows. For an ambiguous row, only all candidate IDs completed is sufficient.
  const rows = subtractCompletedObjectives(resolved, itemId, index, doneSet(completedObjectives), submittedCounts, done)
    .filter(({ candidates, display }) => display.count > 0 && (!candidates.length || !candidates.every((id) => done.has(id))))
    .map(({ display }) => display).sort((a, b) => b.count - a.count);
  const { total, fir } = stockAt(slice, itemId);
  const totalRequired = rows.reduce((sum, row) => sum + row.count, 0);
  const firRequired = rows.reduce((sum, row) => sum + (row.fir ? row.count : 0), 0);
  const firRemaining = Math.max(0, firRequired - fir);
  const remaining = Math.max(firRemaining, totalRequired - total);
  return { rows, totalRequired, firRequired, total, fir, held: total, remaining, firRemaining };
}

function taskNeedSummaryFor({ dump, tasks, mode, itemId, doneIds, completedObjectives, submittedCounts = {}, inventory }) {
  const table = requirementsTable(dump, mode);
  const slice = validateInventory(inventory ?? emptyQuestInventory()).byMode[mode];
  const index = taskIndex(tasks);
  return summarizeResolved(resolvedRows(table, itemId, index), itemId, doneSet(doneIds), slice, index, completedObjectives, submittedCounts);
}

/** 批量读取与单个物品相同的需求行，避免为每个物品重复构建任务索引和校验库存。 */
function allTaskNeedRowsFor({ dump, tasks, mode, doneIds, completedObjectives, submittedCounts = {}, inventory }) {
  const table = requirementsTable(dump, mode);
  const slice = validateInventory(inventory ?? emptyQuestInventory()).byMode[mode];
  const index = taskIndex(tasks);
  const done = doneSet(doneIds);
  const completed = doneSet(completedObjectives);
  return Object.fromEntries(Object.keys(table).map(itemId => [itemId,
    summarizeResolved(resolvedRows(table, itemId, index), itemId, done, slice, index, completed, submittedCounts).rows,
  ]));
}

function remainingTaskNeedsFor(options) {
  const summary = taskNeedSummaryFor(options);
  let total = summary.total, fir = summary.fir;
  const ordered = [...summary.rows].sort((a, b) => Number(b.fir) - Number(a.fir));
  const remaining = [];
  for (const row of ordered) {
    const used = Math.min(row.fir ? fir : total, row.count);
    if (row.fir) fir -= used;
    total -= used;
    fir = Math.min(fir, total);
    if (row.count > used) remaining.push({ ...row, count: row.count - used });
  }
  return remaining.sort((a, b) => b.count - a.count);
}

function questInventoryFor({ dump, tasks, mode, questId, doneIds, completedObjectives, submittedCounts = {}, inventory, itemNameById }) {
  const table = requirementsTable(dump, mode);
  const slice = validateInventory(inventory ?? emptyQuestInventory()).byMode[mode];
  const index = taskIndex(tasks);
  const done = doneSet(doneIds);
  const completed = doneSet(completedObjectives);
  const task = index.byId.get(questId);
  const items = [];
  for (const itemId of Object.keys(table)) {
    const resolved = resolvedRows(table, itemId, index);
    const matching = resolved.filter(({ candidates }) => candidates.includes(questId));
    if (!matching.length) continue;
    const { rows, ...summary } = summarizeResolved(resolved, itemId, done, slice, index, completed, submittedCounts);
    const name = (typeof itemNameById === 'function' && itemNameById(itemId)) || itemId;
    const add = (questCount, firOnly, objective = null) => {
      const objectiveId = objective?.id ?? null;
      const submitted = done.has(questId) || (objectiveId !== null && completed.has(objectiveId));
      const submittedCount = submitted ? questCount : objectiveCredit(objective, completed, submittedCounts);
      const alternatives = Array.isArray(objective?.itemIds) ? objective.itemIds : [];
      const itemIds = new Set([itemId, ...alternatives.filter(validId)]);
      const available = [...itemIds].reduce((count, id) => {
        const stock = stockAt(slice, id);
        return count + (firOnly ? stock.fir : stock.total);
      }, 0);
      items.push({
        itemId, name, questCount, ...summary,
        key: JSON.stringify([questId, itemId, objectiveId, objectiveId === null ? firOnly : null]),
        objectiveId, submitted, ready: !submitted && available >= questCount - submittedCount, firOnly,
        ...(objectiveId && questCount > 1 ? { submittedCount } : {}),
      });
    };
    const assigned = matching.filter(({ display }) => display.questId === questId);
    // Only the largest legacy candidate proves a need when source rows cannot be assigned to a task.
    const possible = matching.reduce((best, entry) => !best || entry.display.count > best.display.count
      || (entry.display.count === best.display.count && entry.display.fir) ? entry : best, null);
    const cardEntries = assigned.length ? assigned : [possible];
    const attributed = attributeHandIns(task, itemId, cardEntries);
    const unmatched = new Map();
    for (const entry of cardEntries) {
      const objectives = attributed.get(entry);
      const { count, fir } = entry.display;
      if (!objectives?.length) {
        unmatched.set(fir, (unmatched.get(fir) || 0) + count);
        continue;
      }
      for (const objective of objectives) {
        if (validId(objective.id)) add(objective.count, fir, objective);
        else unmatched.set(fir, (unmatched.get(fir) || 0) + objective.count);
      }
    }
    for (const [fir, count] of unmatched) add(count, fir);
  }
  return { mode, questId, items };
}

module.exports = { createQuestInventoryStore, questInventoryFor, taskNeedSummaryFor, remainingTaskNeedsFor, allTaskNeedRowsFor };
