'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');

function fixture() {
  const messages = [], adjust = [], notify = [];
  const frame = { url: 'app://renderer/library.html' };
  const library = { mainFrame: frame, send: (...args) => messages.push(args) };
  const event = { sender: library, senderFrame: frame };
  const inventory = { version: 2, byMode: { pve: { a: { total: 3, fir: 1 } } } };
  const hideoutLevels = { pve: { security: 1 } };
  const quests = { byMode: { pve: { done: ['quest'] } } };
  const ctx = vm.createContext({ library, settings: { quests }, currentGameMode: () => 'pve',
    mainWin: { webContents: { send: (...args) => messages.push(args) } }, focusMainWindow: () => true,
    questInventoryStore: { read: () => inventory, adjust: request => { adjust.push(request); return request; } },
    hideoutLevelStore: { read: () => ({ byMode: hideoutLevels }) }, ensureNeedsIndex() {},
    reqDump: { modes: { pve: { a: [] } } }, recipeMode: mode => mode,
    ensureQuestTasks: () => [], inventoryDoneIds: () => new Set(['quest']),
    inventoryCompletedObjectives: () => new Set(), allTaskNeedRowsFor: () => ({ a: [] }),
    hideoutNeedIndex: new Map([['b', []]]), INVENTORY_MODES: ['pve', 'regular', 'pvps'],
    notifyInventoryChanged: change => notify.push(change) });
  const start = main.indexOf('let libraryWin = null;');
  const end = main.indexOf('function openLibrary(opts)', start);
  assert.ok(start !== -1 && end > start);
  vm.runInContext(main.slice(start, end) + '\nlibraryWin = { webContents: library, isDestroyed: () => false };', ctx);
  return { ctx, event, inventory, hideoutLevels, quests, messages, adjust, notify };
}

test('资料库只读快照使用当前模式的库存版本、OCR 等级与任务进度', () => {
  const f = fixture(), snapshot = f.ctx.libraryCollectionState(f.event);
  assert.equal(snapshot.mode, 'pve');
  assert.equal(snapshot.inventory, f.inventory);
  assert.equal(snapshot.hideoutLevels, f.hideoutLevels);
  assert.equal(snapshot.quests, f.quests);
  assert.ok(Array.isArray(snapshot.taskNeeds.a));
  assert.throws(() => f.ctx.libraryCollectionState({ ...f.event, senderFrame: {} }), /Invalid library sender/);
});

test('资料库调数校验当前模式、任务/藏身处物品和参数，复用库存通知', () => {
  const f = fixture();
  for (const itemId of ['a', 'b']) {
    const changed = f.ctx.libraryCollectionAdjust(f.event, { mode: 'pve', itemId, delta: 1, basis: 'fir' });
    assert.equal(changed.itemId, itemId);
  }
  assert.equal(f.adjust.length, 2);
  assert.equal(f.notify.length, 2);
  for (const request of [{ mode: 'regular', itemId: 'a', delta: 1 }, { mode: 'pve', itemId: 'a', delta: 2 },
    { mode: 'pve', itemId: 'unknown', delta: 1 }]) {
    assert.throws(() => f.ctx.libraryCollectionAdjust(f.event, request));
  }
});

test('快捷识图只允许仓库物品和藏身处，OCR 更新通知资料库', () => {
  const f = fixture();
  for (const tab of ['stash', 'hideout']) assert.equal(f.ctx.openCollectionShot(f.event, tab), true);
  assert.throws(() => f.ctx.openCollectionShot(f.event, 'task'), /Invalid collection screenshot tab/);
  f.ctx.notifyLibraryCollectionChanged();
  assert.deepEqual(f.messages, [['library:collection-shot', 'stash'], ['library:collection-shot', 'hideout'], ['library:collection-changed']]);
  assert.match(preload, /libraryCollectionState:.*library:collection-state/);
  assert.match(preload, /libraryCollectionAdjust:.*library:collection-adjust/);
});
