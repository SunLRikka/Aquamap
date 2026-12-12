'use strict';

/**
 * Inventory v2: {version: 2, byMode: {regular: {}, pve: {}, pvps: {}}},
 * each item and completion-ledger delta is {total, fir}, with 0 <= fir <= total.
 * Read v1 numeric values as {total: n, fir: n}; preserve mode isolation and atomic writes.
 * All counts are nonnegative safe integers. Read errors must never overwrite a save.
 * Existing IPC channels and stale-mode rejection remain in place.
 *
 * adjust/applyDelta({mode,itemId,delta,basis='total'}) -> {mode,itemId,total,fir,held:total}.
 * basis='fir' adjusts FIR and total consistently (add FIR stock, remove FIR stock).
 * basis='total' adds non-FIR stock or removes non-FIR first.
 * setCounts({mode,rows:[{itemId,total,fir,expected:{total,fir}}]}) -> changed rows.
 * Legacy held/expected numeric request compatibility maps to both counts.
 * questInventoryFor and taskNeedSummaryFor return total/fir and held (alias of total),
 * with totalRequired, firRequired, remaining and firRemaining based on mixed needs.
 * A completion ledger records actual total/fir deltas for exact undo.
 * createQuestInventoryStore(userDataDir) exposes prepare, read, adjust, applyDelta,
 * setCounts, reconcileDone and reconcileDoneBatch.
 * prepare({legacyUserDataDir, legacyUserDataDirs} = {}) backs up the original settings,
 * annotations and state from all relevant sources before any migration or inventory write.
 * It returns {backupDir: string | null}; failure must stop dependent writes.
 * read() returns normalized v2 in memory without rewriting v1; the next successful
 * mutation persists v2 atomically. Missing file means empty stock, malformed file throws.
 * questInventoryFor({dump,tasks,mode,questId,doneIds,completedObjectives,inventory,itemNameById}) is the
 * per-quest projection. items[] retains the item-level stock and global shortage
 * fields. key is an opaque stable row ID and itemId may repeat. questCount is the
 * original count on that row. submittedCounts maps partially submitted objective
 * IDs to counts for the active game mode. Multi-item rows expose submittedCount. objectiveId is a hand-in target or null for legacy
 * data. submitted covers completed objectives and whole tasks. ready means the
 * row is still open and recorded stock covers questCount using the firOnly basis.
 * For an alternative-item target, readiness may use any accepted item in its pool.
 * taskNeedSummaryFor({dump,tasks,mode,itemId,doneIds,inventory})
 * provides all unfinished task needs. PVPS reuses regular requirements but keeps
 * its independently stored inventory. remainingTaskNeedsFor allocates FIR first.
 */
const MODES = Object.freeze(['regular', 'pve', 'pvps']);

function emptyQuestInventory() {
  return { version: 2, byMode: { regular: {}, pve: {}, pvps: {} } };
}

module.exports = Object.freeze({
  QUEST_INVENTORY_FILENAME: 'quest-inventory.json',
  IPC_QUEST_INVENTORY_QUEST: 'quest-inventory:quest',
  IPC_QUEST_INVENTORY_ADJUST: 'quest-inventory:adjust',
  IPC_QUEST_INVENTORY_CHANGED: 'quest-inventory:changed',
  MODES,
  emptyQuestInventory,
});
