'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { mergePlayerStatusReview, TRADER_IDS } = require('../renderer/common/player-state');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');

function fixture() {
  const messages = [], adjust = [], notify = [];
  const frame = { url: 'app://renderer/library.html' };
  const library = { mainFrame: frame, send: (...args) => messages.push(args) };
  const event = { sender: library, senderFrame: frame };
  const mapFrame = { url: 'app://renderer/map.html' };
  const map = { mainFrame: mapFrame, send: (...args) => messages.push(args) };
  const mapEvent = { sender: map, senderFrame: mapFrame };
  const inventory = { version: 2, byMode: { pve: { a: { total: 3, fir: 1 } } } };
  const hideoutLevels = { pve: { security: 1 } };
  const quests = { byMode: { pve: { done: ['quest'] } } };
  const playerStatusByMode = { pve: { pmcLevel: 20, traders: { [TRADER_IDS.mechanic]: { level: 2, standing: 0.2 } } } };
  const saves = [];
  const settings = { quests, playerStatusByMode };
  const ctx = vm.createContext({ library, settings, ensureEconIndex() {}, econById: null,
    ...require('../src/stash-assets'), isCurrency: require('../src/stash-shot').isCurrency,
    needsStackQuantity: require('../src/stash-shot').needsStackQuantity, currentGameMode: () => 'pve',
    mainWin: { isDestroyed: () => false, webContents: map }, bigmapWin: null, focusMainWindow: () => true,
    mergePlayerStatusReview, saveSettings: () => saves.push(settings.playerStatusByMode), broadcast() {},
    questInventoryStore: { read: () => inventory, adjust: request => { adjust.push(request); return request; } },
    hideoutLevelStore: { read: () => ({ byMode: hideoutLevels }) }, ensureNeedsIndex() {},
    reqDump: { modes: { pve: { a: [] } } }, recipeMode: mode => mode,
    ensureQuestTasks: () => [], inventoryDoneIds: () => new Set(['quest']),
    inventoryCompletedObjectives: () => new Set(), allTaskNeedRowsFor: () => ({ a: [] }),
    hideoutNeedIndex: new Map([['b', []]]), INVENTORY_MODES: ['pve', 'regular', 'pvps'],
    isMode: mode => ['pve', 'regular', 'pvps'].includes(mode),
    notifyInventoryChanged: change => notify.push(change) });
  const start = main.indexOf('let libraryWin = null;');
  const end = main.indexOf('function openLibrary(opts)', start);
  assert.ok(start !== -1 && end > start);
  vm.runInContext(main.slice(main.indexOf('function inventorySubmittedCounts('), main.indexOf('function inventoryRequest(')), ctx);
  vm.runInContext(main.slice(start, end) + '\nlibraryWin = { webContents: library, isDestroyed: () => false };', ctx);
  return { ctx, event, mapEvent, inventory, hideoutLevels, quests, messages, adjust, notify, saves, settings };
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

test('资料库快捷识图打开仓库、藏身处和所选模式的商人总览', () => {
  const f = fixture();
  for (const tab of ['stash', 'hideout']) assert.equal(f.ctx.openCollectionShot(f.event, tab), true);
  assert.equal(f.ctx.openCollectionShot(f.event, 'traders', 'pve'), true);
  assert.throws(() => f.ctx.openCollectionShot(f.event, 'traders', 'other'), /Invalid player progress mode/);
  assert.throws(() => f.ctx.openCollectionShot(f.event, 'task'), /Invalid collection screenshot tab/);
  f.ctx.notifyLibraryCollectionChanged();
  assert.deepEqual(f.messages, [['library:collection-shot', 'stash'], ['library:collection-shot', 'hideout'],
    ['library:collection-shot', 'traders', 'pve'], ['library:collection-changed']]);
  assert.match(preload, /libraryCollectionState:.*library:collection-state/);
  assert.match(preload, /libraryCollectionAdjust:.*library:collection-adjust/);
});

test('商人总览只接收地图主框架，按模式合并勾选项并保留同一商人的空白字段', () => {
  const f = fixture(), { mechanic } = TRADER_IDS;
  const original = f.settings.playerStatusByMode.pve;
  const rows = [{ traderId: mechanic, level: 3, standing: null }];
  assert.throws(() => f.ctx.applyTraderStatusScan(f.event, 'pve', rows), /Invalid trader status sender/);
  assert.throws(() => f.ctx.applyTraderStatusScan({ ...f.mapEvent, senderFrame: { url: f.mapEvent.senderFrame.url } }, 'pve', rows),
    /Invalid trader status sender/);
  assert.throws(() => f.ctx.applyTraderStatusScan(f.mapEvent, 'pve', [...rows, { traderId: mechanic, level: 2 }]), /冲突/);
  assert.equal(f.settings.playerStatusByMode.pve, original);
  assert.deepEqual(f.ctx.applyTraderStatusScan(f.mapEvent, 'pve', rows),
    { pmcLevel: 20, traders: { [mechanic]: { level: 3, standing: 0.2 } } });
  assert.deepEqual(Object.keys(f.saves[0]), ['pve']);
  assert.deepEqual(f.messages, [['library:collection-changed', 'pve']]);
  assert.match(preload, /applyTraderStatusScan:.*player-progress:apply-scan/);
});
