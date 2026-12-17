'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const contract = require('../src/quest-inventory-contract');
const { resolveScreenshotDir } = require('../src/screenshot-path');
const { normalizeTeamColor, normalizePeerColors } = require('../src/raid-experience-state');
const { createQuestInventoryStore, questInventoryFor, taskNeedSummaryFor } = require('../src/quest-inventory');
const { questSlice, hideoutSlice, recipeMode, isMode } = require('../src/game-mode');
const { taskNeedsFor, filterTaskNeeds, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds } = require('../src/ocr-needs');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
function segment(start, end) {
  const a = main.indexOf(start), b = main.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `${start} / ${end}`);
  return main.slice(a, b);
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
function fixture(withHideout = false) {
  const shown = [], logs = [], calls = [], timers = [];
  let boxVisible = false;
  const frame = { url: 'app://renderer/map.html' };
  const sender = { mainFrame: frame, send() {} };
  const event = { sender, senderFrame: frame };
  const inventory = contract.emptyQuestInventory();
  inventory.byMode.pvps.a = { total: 1, fir: 1 };
  inventory.byMode.regular.a = { total: 2, fir: 2 };
  const tasks = [{ id: 'q1', name: '任务', objectives: [{ itemIds: ['a'], count: 2 }] }];
  const rows = [{ questId: 'q1', name: '任务', count: 2, foundInRaid: true }];
  let pt = { x: 100, y: 100 }, nextOcr;
  const hideoutByMode = { regular: {}, pve: {}, pvps: {} };
  const ctx = vm.createContext({ URL, Set, resolveScreenshotDir, normalizeTeamColor, normalizePeerColors, DOCUMENTS_DIR: __dirname, ...contract, INVENTORY_MODES: contract.MODES, isMode, questSlice, hideoutSlice, recipeMode,
    questInventoryFor, taskNeedSummaryFor, taskNeedsFor, filterTaskNeeds, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds,
    hideoutName: id => id, hideoutNeedIndex: withHideout ? new Map([['a', [{ module: 'workbench', level: 1, count: 1 }, { module: 'workbench', level: 2, count: 2 }]]]) : null,
    hideoutLevelStore: { read: () => ({ byMode: hideoutByMode }) }, appLog: msg => logs.push(msg), noteEconUsed() {}, ensureNeedsIndex() {},
    reqDump: { modes: { regular: { a: rows }, pve: { a: rows } } }, ensureQuestTasks: () => tasks, ensureQuestCatalog: () => ({ forMode: () => tasks }), ...require('../src/settings-migration'), questItemNames: { a: '物资' }, econById: null,
    normalizeMascotSettings: require('../src/raid-mascots').normalizeMascotSettings,
    keepCurrentProgress: require('../src/prestige-state').keepCurrentProgress,
    questLogProgress: null, questLogEvents: [], questInventoryLogStart: 1000, state: { gameMode: 'pvps', prestigeEpochs: {} }, settings: { quests: { byMode: { pvps: { done: [] }, regular: { done: [] }, pve: { done: [] } } } },
    mainWin: { isDestroyed: () => false, webContents: sender }, bigmapWin: null,
    ocrPriceWin: { isDestroyed: () => false, isVisible: () => true }, ocrPricePayload: null,
    doneTaskNames: () => new Set(), questInventoryStore: { read: () => inventory, adjust({ mode, itemId, delta, basis }) {
      const before = inventory.byMode[mode][itemId] || { total: 0, fir: 0 };
      const total = Math.max(0, before.total + delta);
      const fir = basis === 'fir' ? Math.max(0, before.fir + delta) : Math.min(before.fir, total);
      inventory.byMode[mode][itemId] = { total, fir }; return { mode, itemId, total, fir, held: total };
    } },
    resolvedGameMode: () => ({ mode: ctx.state.gameMode }), questShotBusy: false, econFetchedAt: 'snapshot1',
    screen: { getCursorScreenPoint: () => pt, getDisplayNearestPoint: () => ({ scaleFactor: 1 }), dipToScreenPoint: p => p },
    OCR_REF_H: 1080, ocrMetricsFor: () => ({ gap: 2, up: 2, h: 20, w: 100, minW: 20, probeStart: 100, probeStep: 10, probeMax: 100, k: 1 }),
    createWidthProbe: () => ({ next: () => 100, feed() { this.done = true; }, tries: 1 }),
    showOcrBox() { boxVisible = true; }, physRectToDip() {}, hideOcrBox() { boxVisible = false; },
    showOcrNotice: notice => { ctx.ocrPricePayload = { notice }; }, paddleReady: true, paddleProc: {},
    runOcr: () => { calls.push(pt); const res = nextOcr || Promise.resolve('物资'); nextOcr = null; return res; },
    ocrLineCandidates: () => [], sliceIsSpecific: () => true, sliceOcrText: raw => raw,
    findItemsByText: text => ({ items: [{ id: 'a', name: text }], phrase: text }),
    conversionHintForOcr: () => null,
    priceSummary: (_item, mode) => ({ mode, avg24: mode === 'pvps' ? 30 : mode === 'regular' ? 40 : 50 }),
    isKeyItem: () => false, econKeyIds: new Set(), clockText: time => time,
    setTimeout: cb => { timers.push(cb); }, broadcast() {},
    showOcrPopup: (_pt, _disp, payload) => { ctx.ocrPricePayload = payload; shown.push(payload); },
    showOcrPriceWin: payload => { ctx.ocrPricePayload = payload; shown.push(payload); },
  });
  vm.runInContext(segment('function effectiveHideoutLevels(mode)', '// 已完成任务的名字（折叠后）'), ctx);
  vm.runInContext(segment('const OCR_REUSE_MS = 4000;', '/** 把查价结果显示出来'), ctx);
  vm.runInContext(segment('async function triggerOcrPrice()', '// ===========================================================================\n//  自动更新'), ctx);
  const trigger = async () => { await ctx.triggerOcrPrice(); assert.ok(!logs.some(s => s.includes('OCR 查价失败')), logs.join('\n')); };
  return { ctx, shown, calls, timers, trigger, hideoutByMode, boxVisible: () => boxVisible, move: (x) => { pt = { x, y: 100 }; }, deferNext: promise => { nextOcr = promise; },
    adjust: delta => ctx.adjustQuestInventory(event, { mode: ctx.state.gameMode, itemId: 'a', delta, basis: 'fir' }) };
}

test('同点 F3 缓存命中实时读取持有和完成集合，+1、-1、完成任务无需重抓屏', async () => {
  const f = fixture();
  await f.trigger();
  assert.equal(f.calls.length, 1);
  const first = f.shown.at(-1);
  assert.equal(first.needs.inventory.remaining, 1);
  assert.equal(f.adjust(1).held, 2);
  assert.equal(f.shown.at(-1).needs.inventory.remaining, 0);
  await f.trigger();
  assert.equal(f.shown.at(-1).needs.inventory.remaining, 0);
  assert.equal(f.shown.at(-1).match, first.match);
  assert.equal(f.shown.at(-1).needs.rows[0].fir, true);
  assert.equal(f.adjust(-1).held, 1);
  await f.trigger();
  assert.equal(f.shown.at(-1).needs.inventory.remaining, 1);
  f.ctx.settings.quests.byMode.pvps.done = ['q1'];
  await f.trigger();
  assert.equal(f.shown.at(-1).needs.inventory, undefined);
  assert.equal(f.shown.at(-1).needs.rows.length, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(first.needs.inventory.remaining, 1);
});

test('切模式令同点旧价格缓存作废，新模式持有量、价格及完成集合独立', async () => {
  const f = fixture();
  await f.trigger();
  f.ctx.state.gameMode = 'regular';
  await f.trigger();
  assert.equal(f.calls.length, 2);
  assert.equal(f.shown.at(-1).mode, 'regular');
  assert.equal(f.shown.at(-1).match.avg24, 40);
  assert.equal(f.shown.at(-1).needs.inventory.remaining, 0);
  f.ctx.state.gameMode = 'pve';
  f.ctx.settings.quests.byMode.pve.done = ['q1'];
  await f.trigger();
  assert.equal(f.calls.length, 3);
  assert.equal(f.shown.at(-1).mode, 'pve');
  assert.equal(f.shown.at(-1).match.avg24, 50);
  assert.equal(f.shown.at(-1).needs.rows.length, 0);
});

test('旧的异步识别返回后不能倒灌已刷新库存及缓存，待定新请求用实时模式', async () => {
  const f = fixture();
  await f.trigger();
  f.move(200);
  const pending = deferred();
  f.deferNext(pending.promise);
  const oldRun = f.trigger();
  f.move(100);
  f.adjust(1);
  assert.equal(f.boxVisible(), true);
  await f.trigger(); // 同坐标缓存复用，作废 200 坐标的旧识别
  assert.equal(f.boxVisible(), false);
  const newest = f.shown.at(-1);
  assert.equal(newest.needs.inventory.remaining, 0);
  const before = f.shown.length;
  pending.resolve('过期识别');
  await oldRun;
  assert.equal(f.shown.length, before);
  await f.trigger();
  assert.equal(f.shown.at(-1).name, newest.name);
  assert.equal(f.shown.at(-1).needs.inventory.remaining, 0);
  assert.equal(f.calls.length, 2);
  f.move(300);
  const changingMode = deferred();
  f.deferNext(changingMode.promise);
  const newRun = f.trigger();
  f.ctx.state.gameMode = 'pve';
  changingMode.resolve('物资');
  await newRun;
  assert.equal(f.shown.at(-1).mode, 'pve');
  assert.equal(f.shown.at(-1).match.avg24, 50);
  assert.equal(f.shown.at(-1).needs.inventory.remaining, 2);
});

// Same-position cache hits must recompute the independent hideout slice.
test('F3 缓存命中按当前模式实时扣减藏身处材料需求', async () => {
  const f = fixture(true);
  await f.trigger();
  assert.equal(f.shown.at(-1).needs.rows.filter(r => r.kind === 'hideout').length, 2);
  f.hideoutByMode.pvps.workbench = 1;
  await f.trigger();
  assert.equal(f.calls.length, 1);
  assert.equal(f.shown.at(-1).needs.rows.filter(r => r.kind === 'hideout').length, 1);
  assert.match(f.shown.at(-1).needs.rows.find(r => r.kind === 'hideout').text, /Lv2/);
  f.ctx.state.gameMode = 'regular';
  await f.trigger();
  assert.equal(f.shown.at(-1).needs.rows.filter(r => r.kind === 'hideout').length, 2);
});


test('实际库存文件：F3 完成扣减、缓存重用、取消恢复与模式隔离', async t => {
  const f = fixture();
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aq-f3-regression-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createQuestInventoryStore(dir);
  store.applyDelta({ mode: 'pvps', itemId: 'a', delta: 3, basis: 'fir' });
  store.applyDelta({ mode: 'regular', itemId: 'a', delta: 5, basis: 'fir' });
  f.ctx.questInventoryStore = store;
  await f.trigger();
  assert.equal(f.shown.at(-1).needs.inventory.total, 3);
  const before = f.ctx.settings.quests;
  f.ctx.settings.quests = { byMode: { ...before.byMode, pvps: { done: ['q1'] } } };
  const changes = f.ctx.reconcileQuestInventoryProgress(before, 'pvps');
  assert.equal(changes[0].held, 1);
  for (const change of changes) f.ctx.notifyInventoryChanged(change);
  assert.equal(f.shown.at(-1).needs.inventory, undefined);
  await f.trigger();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(store.read().byMode.regular.a, { total: 5, fir: 5 });
  const completed = f.ctx.settings.quests;
  f.ctx.settings.quests = before;
  for (const change of f.ctx.reconcileQuestInventoryProgress(completed, 'pvps')) f.ctx.notifyInventoryChanged(change);
  assert.equal(f.shown.at(-1).needs.inventory.total, 3);
  assert.equal(f.calls.length, 1);
});


test('日志历史恢复、实时完成和手动完成经 config:set 写回，切模式批量提交、重复事件不多扣', async t => {
  const f = fixture();
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aq-f3-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createQuestInventoryStore(dir);
  for (const mode of ['pvps', 'regular', 'pve']) store.applyDelta({ mode, itemId: 'a', delta: 4, basis: 'fir' });
  f.ctx.questInventoryStore = store;
  Object.assign(f.ctx, require('../src/hotkey-enabled'));
  Object.assign(f.ctx, require('../src/game-input-health'));
  f.ctx.normalizeBackpackSettings = require('../src/backpack-value-contract').normalizeBackpackSettings;
  const body = segment('    const previousQuests = settings.quests;', '    // 图例单独倍率');
  vm.runInContext('function configSet(patch) { const markerToggles = {}, labelToggles = {}; ' + body + ' }', f.ctx);
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'map.js'), 'utf8').replace(/\r\n/g, '\n');
  const logBody = renderer.slice(renderer.indexOf('function applyQuestLogProgress(data)'), renderer.indexOf('function applyQuestLogProgress(data)') + renderer.slice(renderer.indexOf('function applyQuestLogProgress(data)')).indexOf('return changed || storyChanged;') + 'return changed || storyChanged;\n}'.length);
  const logContext = vm.createContext({ state: {}, quest: { dump: { tasks: [{ id: 'q1' }] }, ui: {}, progressMode: 'pvps', checked: new Set() }, questLine: { done: new Set(), ignored: new Set(), failed: new Set(), skip: new Set() }, applyStoryLogProgress: () => false, normMode: mode => mode, paintLogState() {}, refreshQuests() {}, saveQuestCfg() {
    const current = f.ctx.settings.quests.byMode;
    const mode = logContext.quest.progressMode;
    f.ctx.configSet({ quests: { byMode: { ...current, [mode]: { done: [...logContext.questLine.done] } } } });
  } });
  vm.runInContext(logBody, logContext);
  const history = { modes: { pvps: { done: ['q1'] } } };
  f.ctx.questLogProgress = history; f.ctx.questLogEvents = [{ mode: 'pvps', status: 'completed', questId: 'q1', dt: 900 }];
  logContext.applyQuestLogProgress(history);
  assert.deepEqual(store.read().byMode.pvps.a, { total: 4, fir: 4 });
  const live = { modes: { regular: { done: ['q1'] } } };
  f.ctx.questLogProgress = live; f.ctx.questLogEvents.push({ mode: 'regular', status: 'completed', questId: 'q1', dt: 1100 });
  // Renderer still holds the previous mode while the main process has already switched.
  f.ctx.state.gameMode = 'pve'; logContext.quest.progressMode = 'regular'; logContext.questLine.done.clear();
  logContext.applyQuestLogProgress(live);
  logContext.applyQuestLogProgress(live);
  assert.deepEqual(store.read().byMode.regular.a, { total: 2, fir: 2 });
  assert.deepEqual(store.read().byMode.pve.a, { total: 4, fir: 4 });
  const byMode = f.ctx.settings.quests.byMode;
  f.ctx.configSet({ quests: { byMode: { ...byMode, pve: { done: ['q1'] } } } });
  assert.deepEqual(store.read().byMode.pve.a, { total: 2, fir: 2 });
  f.ctx.configSet({ quests: { byMode: { ...byMode, pve: { done: [] }, regular: { done: [] } } } });
  assert.deepEqual(store.read().byMode.pve.a, { total: 4, fir: 4 });
  assert.deepEqual(store.read().byMode.regular.a, { total: 4, fir: 4 });
  assert.deepEqual(store.read().byMode.pvps.a, { total: 4, fir: 4 });
});

test('背包配置落盘并在重建设置页后恢复，热键独立启用不会覆盖其他槽', async t => {
  const f = fixture();
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aq-field-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  Object.assign(f.ctx, require('../src/hotkey-enabled'), require('../src/game-input-health'), {
    normalizeBackpackSettings: require('../src/backpack-value-contract').normalizeBackpackSettings,
    fs, SETTINGS_FILE: file, configDirty: false,
    customQuestProgress: { forDisk: value => value },
    clearTimeout() {}, setTimeout: () => ({ unref() {} }),
  });
  const body = segment('    const previousQuests = settings.quests;', '    // 图例单独倍率');
  vm.runInContext('function configSet(patch) { const markerToggles = {}, labelToggles = {}; ' + body + ' }', f.ctx);
  vm.runInContext(segment('let settingsSaveTimer = null;', '// ---- 卡顿探针'), f.ctx);
  for (const [checked, threshold] of [[false, 0], [true, 23500]]) {
    f.ctx.configSet({ backpackValueEnabled: checked, backpackValueThreshold: threshold, hotkeyEnabled: { bigMapHotkey: false } });
    f.ctx.configSet({ hotkeyEnabled: { miniHotkey: true } });
    f.ctx.saveSettings();
    f.ctx.flushSettingsSync();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.backpackValueEnabled, checked);
    assert.equal(saved.backpackValueThreshold, threshold);
    assert.deepEqual(saved.hotkeyEnabled, { miniHotkey: true, bigMapHotkey: false });
    const { bindHotkeyEnableControls, fieldOf, paintBackpackSettings, patchFor } = await import('../renderer/common/settings-live.js');
    const backpack = { checked: !checked };
    const thresholdInput = { value: '', type: 'number' };
    const rows = new Map();
    const doc = {
      querySelector(selector) {
        if (selector === '#set-backpack-value') return backpack;
        if (selector === '#set-backpack-threshold') return thresholdInput;
        if (selector === '#set-mini-size-keys') return null;
        return { closest: () => ({ after: label => rows.set(selector, label.children[0]) }) };
      },
      createElement: () => ({ append(...children) { this.children = children; }, setAttribute() {}, addEventListener() {} }),
    };
    bindHotkeyEnableControls(doc, { getConfig: async () => saved });
    await new Promise(resolve => setImmediate(resolve));
    paintBackpackSettings(doc, saved);
    assert.equal(backpack.checked, checked);
    assert.equal(Number(thresholdInput.value), threshold);
    assert.deepEqual(patchFor(fieldOf('#set-backpack-threshold'), thresholdInput), { backpackValueThreshold: threshold });
    assert.deepEqual(patchFor(fieldOf('#set-backpack-value'), backpack), { backpackValueEnabled: checked });
    assert.equal(rows.get('#set-bigmap-hotkey').checked, false);
    assert.equal(rows.get('#set-mini-hotkey').checked, true);
  }
});
