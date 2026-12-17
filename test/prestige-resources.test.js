'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createQuestInventoryStore } = require('../src/quest-inventory');
const { createHideoutLevelStore } = require('../src/hideout-level-store');
const { TRADER_IDS } = require('../renderer/common/player-state');
const { completedPrestigeIds, withPrestigeDone } = require('../renderer/common/prestige-tasks');
const { resetPrestigeProgress, updatePrestige } = require('../src/prestige-state');
const { builtAreaEvidence, hasCompleteBuiltArea, completeHideoutReview } = require('../src/hideout-shot');
const { parseStashBalances, validStashBalances, stashUnitValue, stashSubtotal } = require('../src/stash-assets');
const { needsStackQuantity, isRelevant } = require('../src/stash-shot');
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');

test('转生快捷重置按选项清除当前档案，保留 Stash、另一档案与通用设置', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-prestige-resource-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inventory = createQuestInventoryStore(dir);
  const hideout = createHideoutLevelStore(dir);
  for (const mode of ['regular', 'pve']) {
    inventory.setCounts({ mode, rows: [{ itemId: 'ammo', total: 60, fir: 30, expected: { total: 0, fir: 0 } }] });
    hideout.update(mode, { stash: 4, medstation: 3 });
  }
  const pve = { prestigeLevel: 2, cutoffTime: 1000, history: [] };
  const character = { pmcLevel: 42, traders: {} };
  const balances = { rub: 1000, usd: 10, eur: 2 };
  const settings = { prestigeByMode: { pve, regular: {} }, playerStatusByMode: { pve: character, regular: character },
    stashBalancesByMode: { pve: balances, regular: balances }, collectionResetByMode: {},
    screenshotsPath: 'test-path', homeMap: 'test-map', quests: {} };
  const sender = { mainFrame: {} };
  const handlers = {};
  const ctx = vm.createContext({ settings, isMode: mode => ['regular', 'pve'].includes(mode), TRADER_IDS,
    currentGameMode: () => 'pve', updatePrestige, resetPrestigeProgress, state: { prestigeEpochs: {} },
    notifyInventoryChanged() {}, resetQuestPlan() {}, scanQuestLogHistory() {}, rebuildQuestLogProgress() {},
    randomUUID: () => 'collection-reset', saveSettings() {}, broadcast() {}, notifyLibraryCollectionChanged() {},
    mainWin: { webContents: sender }, bigmapWin: null, questInventoryStore: inventory, hideoutLevelStore: hideout,
    stashPreview: { mode: 'pve' }, stashResetEpochs: {}, ocrPricePayload: null,
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } } });
  const start = main.indexOf("  ipcMain.handle('prestige:manage'");
  vm.runInContext(main.slice(start, main.indexOf("  // 只清除确认时的模式", start)), ctx);
  const invoke = request => handlers['prestige:manage']({ sender, senderFrame: sender.mainFrame },
    { mode: 'pve', action: 'reset-resources', ...request });
  const resources = { inventory: true, hideout: true, keepStash: true, player: true, collection: true };
  assert.equal(invoke({ confirmLevel: 1, resources }).ok, false);
  assert.equal(inventory.read().byMode.pve.ammo.total, 60);
  assert.equal(invoke({ confirmLevel: 2, resources }).ok, true);
  assert.deepEqual(inventory.read().byMode.pve, {});
  assert.deepEqual(inventory.read().byMode.regular.ammo, { total: 60, fir: 30 });
  assert.equal(hideout.read().byMode.pve.medstation, 0);
  assert.equal(hideout.read().byMode.pve.stash, 4);
  assert.deepEqual(hideout.read().byMode.regular, { stash: 4, medstation: 3 });
  assert.equal(settings.playerStatusByMode.pve.pmcLevel, 1);
  assert.equal(settings.playerStatusByMode.pve.traders[TRADER_IDS.therapist].level, 1);
  assert.equal(settings.playerStatusByMode.pve.traders[TRADER_IDS.therapist].standing, 0);
  assert.equal(settings.playerStatusByMode.regular, character);
  assert.equal(settings.stashBalancesByMode.pve, null);
  assert.equal(settings.stashBalancesByMode.regular, balances);
  assert.equal(settings.collectionResetByMode.pve, 'collection-reset');
  assert.equal(settings.collectionResetByMode.regular, undefined);
  assert.equal(settings.prestigeByMode.pve, pve);
  assert.equal(settings.homeMap, 'test-map');
  assert.equal(ctx.stashPreview, null);
  inventory.applyDelta({ mode: 'pve', itemId: 'hose', delta: 8, basis: 'fir' });
  settings.stashBalancesByMode.pve = balances;
  assert.equal(invoke({ action: 'clear-collected', mode: 'regular' }).ok, false);
  assert.equal(invoke({ action: 'clear-collected' }).ok, true);
  assert.deepEqual(inventory.read().byMode.pve, {});
  assert.equal(settings.stashBalancesByMode.pve, balances);
  inventory.applyDelta({ mode: 'pve', itemId: 'hose', delta: 5, basis: 'total' });
  assert.equal(invoke({ action: 'create', level: 3, cutoffTime: 2000, resources: { inventory: false, collection: false } }).ok, true);
  assert.deepEqual(inventory.read().byMode.pve, {});
  assert.equal(settings.stashBalancesByMode.pve, null);
  assert.equal(settings.prestigeByMode.pve.prestigeLevel, 3);
});

test('藏身处跨图首尾有重叠后才归零，易碎墙优先采用直接识别', () => {
  const row = (center, id, status, level) => ({ center, cards: [{ id, status, level }] });
  const frames = [
    builtAreaEvidence([row(250, 'security', 'locked', 0), row(490, 'stash', 'built', 4), row(730, 'medstation', 'built', 2)], 1440, 1440),
    builtAreaEvidence([row(940, 'medstation', 'built', 2), row(1180, 'gym', 'built', 1)], 1440, 1440),
  ];
  assert.equal(hasCompleteBuiltArea(frames.slice(1)), false);
  assert.equal(hasCompleteBuiltArea(frames), true);
  const review = (cards, complete) => Object.fromEntries(completeHideoutReview(cards, complete).map(row => [row.id, row.level]));
  assert.equal(review([], false).gym, undefined);
  assert.equal(review([], true).gym, 0);
  assert.equal(review([], true)['hall-of-fame'], 0);
  assert.equal(review([], true)['gear-rack'], 0);
  assert.equal(review([], true)['defective-wall'], 0);
  assert.equal(review([{ id: 'gear-rack', level: 0, status: 'locked' }], false)['defective-wall'], 6);
  assert.equal(review([{ id: 'defective-wall', level: 5 }, { id: 'gym', level: 1 }], true)['defective-wall'], 5);
});

test('现金栏需要三种高置信余额，格内现金排除，GP 币保留物资属性，堆叠按单位计价', () => {
  const line = (text, confidence = .95) => ({ text, confidence });
  const lines = [line('₽ 2 500 000'), line('$ 12,200'), line('€ 45')];
  assert.deepEqual(parseStashBalances({ lines }), { rub: 2500000, usd: 12200, eur: 45 });
  assert.equal(parseStashBalances({ lines: [lines[0], lines[1], line('€ 45', .5)] }), null);
  assert.equal(parseStashBalances({ lines: lines.slice(1) }), null);
  assert.equal(validStashBalances({ rub: -1, usd: 0, eur: 0 }), false);
  assert.equal(isRelevant({ id: '5696686a4bdc2da3298b456a' }, { '5696686a4bdc2da3298b456a': [] }), false);
  assert.equal(isRelevant({ id: '5d235b4d86f7742e017bc88a', types: ['barter', 'noFlea'] }, {}), true);
  const ammo = { types: ['ammo'], p: { pve: { last: 400, sell: [{ p: 180 }] } } };
  assert.equal(needsStackQuantity(ammo), true);
  assert.equal(needsStackQuantity({ types: ['ammo', 'ammoBox'] }), false);
  assert.equal(stashSubtotal(stashUnitValue(ammo, 'pve'), 60), 24000);
  assert.equal(stashSubtotal(stashUnitValue(ammo, 'pve'), 30), 12000);
});

test('新起点完成状态随独立档位推导，普通任务清空后仍保留且拒绝写入推导项', () => {
  const tasks = [
    { id: 'first-pve', prestigeStage: 1, modes: ['pve'] },
    { id: 'second-pve', prestigeStage: 2, modes: ['pve'] },
    { id: 'third-pve', prestigeStage: 3, modes: ['pve'] },
    { id: 'first-pvp', prestigeStage: 1, modes: ['regular'] },
  ];
  const profiles = { pve: { prestigeLevel: 2 }, regular: { prestigeLevel: 0 } };
  const stored = new Set(['normal-task']);
  const view = withPrestigeDone(stored, () => completedPrestigeIds(tasks, 'pve', profiles));
  assert.deepEqual([...view], ['normal-task', 'first-pve', 'second-pve']);
  assert.equal(view.delete('first-pve'), false);
  view.add('second-pve');
  assert.deepEqual([...stored], ['normal-task']);
  view.clear();
  assert.deepEqual([...view], ['first-pve', 'second-pve']);
  const settings = { quests: { byMode: { pve: { done: ['normal-task'] } } } };
  resetPrestigeProgress(settings, 'pve', { resetQuests: true }, 'pve');
  assert.deepEqual([...view], ['first-pve', 'second-pve']);
  assert.deepEqual([...completedPrestigeIds(tasks, 'regular', profiles)], []);
  profiles.pve.prestigeLevel = 1;
  assert.deepEqual([...view], ['first-pve']);
});
