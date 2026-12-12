'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const contract = require('../src/quest-inventory-contract');
const { createQuestInventoryStore, questInventoryFor, taskNeedSummaryFor } = require('../src/quest-inventory');
const { questSlice, hideoutSlice, recipeMode, isMode } = require('../src/game-mode');
const { taskNeedsFor, filterTaskNeeds, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds } = require('../src/ocr-needs');

function segment(start, end) {
  const a = main.indexOf(start), b = main.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `${start} / ${end}`);
  return main.slice(a, b);
}

function withTemp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-main-inventory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function seed(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
}

function startup(root, override, makeStore = createQuestInventoryStore) {
  const target = path.join(root, 'SunMap_data');
  const roaming = path.join(root, 'roaming');
  const ctx = vm.createContext({ fs, path, require: require('node:module').createRequire(require.resolve('../main')), console: { log() {}, error() {} }, appLog() {},
    USER_DATA_FALLBACK: roaming, USER_DATA_KEEP: ['settings.json', 'annotations.json', 'state.json', contract.QUEST_INVENTORY_FILENAME],
    process: { env: override ? { TAKOV_USER_DATA: override } : {} },
    exeSideUserDataDir: () => target, usableUserDataDir() { return true; },
    app: { setPath(_key, dir) { ctx.selected = dir; } }, createHideoutLevelStore: require('../src/hideout-level-store').createHideoutLevelStore, createQuestInventoryStore: makeStore });
  vm.runInContext(segment('function migrateUserData(', '// ---------------------------------------------------------------------------\n'), ctx);
  return ctx.selected;
}

test('主进程启动先迁移再建库存备份，覆盖变量完全隔离，第二次启动保留用户编辑', t => {
  const root = withTemp(t);
  const legacy = path.join(root, 'Aquamap_data'), current = path.join(root, 'SunMap_data');
  const override = path.join(root, 'isolated');
  seed(legacy, { 'settings.json': '{"quests":{"checked":["a"]}}', 'state.json': 'saved' });
  seed(override, { 'settings.json': '{}' });
  assert.equal(startup(root, override), override);
  assert.equal(fs.existsSync(current), false);
  assert.equal(fs.existsSync(path.join(override, 'state.json')), false);
  assert.equal(startup(root), current);
  const backup = path.join(current, 'backups/quest-inventory-v1/source-0/settings.json');
  assert.deepEqual(fs.readFileSync(backup), fs.readFileSync(path.join(legacy, 'settings.json')));
  seed(current, { 'state.json': 'edited' });
  assert.equal(startup(root), current);
  assert.equal(fs.readFileSync(path.join(current, 'state.json'), 'utf8'), 'edited');
  assert.equal(fs.readFileSync(path.join(legacy, 'state.json'), 'utf8'), 'saved');
});

test('真实启动顺序备份目标及同级旧目录、Roaming，旧侧文件迁入且保留目标原件', t => {
  const root = withTemp(t);
  const target = path.join(root, 'SunMap_data');
  const legacy = path.join(root, 'tarkov-offline-map-temp');
  const roaming = path.join(root, 'roaming');
  seed(target, { 'annotations.json': 'target' });
  seed(legacy, { 'settings.json': '{"old":true}', 'state.json': 'legacy-state', 'quest-inventory.json': JSON.stringify(contract.emptyQuestInventory()) });
  seed(roaming, { 'annotations.json': 'roaming', 'state.json': 'roaming-state' });
  let backupDir;
  const result = startup(root, null, dir => {
    const store = createQuestInventoryStore(dir);
    return { ...store, prepare(opts) { const details = store.prepare(opts); backupDir = details.backupDir; return details; } };
  });
  assert.equal(result, target);
  assert.equal(backupDir, path.join(target, 'backups', 'quest-inventory-v1'));
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json')));
  assert.deepEqual(manifest.sources.map(s => s.dir), [target, legacy, roaming]);
  assert.equal(fs.readFileSync(path.join(backupDir, 'source-0', 'annotations.json'), 'utf8'), 'target');
  assert.equal(fs.readFileSync(path.join(backupDir, 'source-1', 'state.json'), 'utf8'), 'legacy-state');
  assert.equal(fs.readFileSync(path.join(backupDir, 'source-2', 'state.json'), 'utf8'), 'roaming-state');
  assert.equal(fs.readFileSync(path.join(target, 'settings.json'), 'utf8'), '{"old":true}');
  assert.equal(fs.readFileSync(path.join(target, 'annotations.json'), 'utf8'), 'target');
  assert.equal(fs.readFileSync(path.join(target, 'state.json'), 'utf8'), 'legacy-state');
  assert.ok(fs.existsSync(path.join(target, 'quest-inventory.json')));
});

test('目标已存在但没有 settings：同级旧源补入状态，Roaming 补入配置且不覆盖目标原件', t => {
  const root = withTemp(t);
  const target = path.join(root, 'SunMap_data');
  const legacy = path.join(root, 'tarkov-offline-map-temp');
  const roaming = path.join(root, 'roaming');
  seed(target, { 'annotations.json': 'target-original' });
  seed(legacy, { 'state.json': 'legacy-original' });
  seed(roaming, { 'settings.json': '{"fromRoaming":true}', 'annotations.json': 'roaming-annotations',
    'state.json': 'roaming-state', 'quest-inventory.json': JSON.stringify(contract.emptyQuestInventory()) });
  assert.equal(startup(root), target);
  assert.equal(fs.readFileSync(path.join(target, 'settings.json'), 'utf8'), '{"fromRoaming":true}');
  assert.equal(fs.readFileSync(path.join(target, 'annotations.json'), 'utf8'), 'target-original');
  assert.equal(fs.readFileSync(path.join(target, 'state.json'), 'utf8'), 'legacy-original');
  assert.equal(fs.readFileSync(path.join(target, 'quest-inventory.json'), 'utf8'), JSON.stringify(contract.emptyQuestInventory()));
  const backupDir = path.join(target, 'backups', 'quest-inventory-v1');
  assert.equal(fs.readFileSync(path.join(backupDir, 'source-0', 'annotations.json'), 'utf8'), 'target-original');
  assert.equal(fs.readFileSync(path.join(backupDir, 'source-1', 'state.json'), 'utf8'), 'legacy-original');
  assert.equal(fs.readFileSync(path.join(backupDir, 'source-2', 'settings.json'), 'utf8'), '{"fromRoaming":true}');
  assert.equal(fs.readFileSync(path.join(roaming, 'settings.json'), 'utf8'), '{"fromRoaming":true}');
});

test('备份失败抛出并中止选择及迁移，覆盖变量隔离旧目录', t => {
  const root = withTemp(t);
  const target = path.join(root, 'SunMap_data');
  const legacy = path.join(root, 'tarkov-offline-map-temp');
  const override = path.join(root, 'isolated');
  seed(target, { 'settings.json': '{"target":true}' });
  seed(legacy, { 'state.json': 'old-state' });
  assert.throws(() => startup(root, null, () => ({ prepare() { throw new Error('backup failed'); } })), /backup failed/);
  assert.equal(fs.readFileSync(path.join(target, 'settings.json'), 'utf8'), '{"target":true}');
  assert.ok(fs.existsSync(path.join(legacy, 'state.json')));
  assert.equal(fs.existsSync(path.join(target, 'state.json')), false);
  seed(override, { 'settings.json': '{"override":true}' });
  let sources;
  assert.equal(startup(root, override, dir => ({ prepare(opts) { sources = [dir, ...opts.legacyUserDataDirs]; } })), override);
  assert.deepEqual(sources, [override]);
  assert.ok(fs.existsSync(path.join(legacy, 'state.json')));
});

function ipcFixture() {
  const events = [], refreshes = [];
  const frame = { url: 'app://renderer/map.html' };
  const sender = { mainFrame: frame, send(...args) { events.push(args); } };
  const event = { sender, senderFrame: frame };
  const tasks = [
    { id: 'q1', name: '任务一', objectives: [{ itemIds: ['a'], count: 2 }] },
    { id: 'q2', name: '任务二', objectives: [{ itemIds: ['a'], count: 1 }] },
  ];
  const rows = [{ questId: 'q1', name: '任务一', count: 2, foundInRaid: true }, { questId: 'q2', name: '任务二', count: 1 }];
  const inventory = contract.emptyQuestInventory();
  inventory.byMode.pvps.a = { total: 1, fir: 1 };
  inventory.byMode.regular.a = { total: 9, fir: 9 };
  const ctx = vm.createContext({ require: require('node:module').createRequire(path.resolve(__dirname, '../main.js')),
    fs, path, DATA_DIR: path.resolve(__dirname, '../data'), ensureEconIndex() {},
    URL, Set, ...contract, INVENTORY_MODES: contract.MODES, isMode, questSlice, hideoutSlice, recipeMode,
    questInventoryFor, taskNeedSummaryFor, taskNeedsFor, filterTaskNeeds, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds,
    hideoutName: id => id, hideoutNeedIndex: null, hideoutLevelStore: { read: () => ({ byMode: {} }) }, appLog() {}, noteEconUsed() {}, ensureNeedsIndex() {},
    reqDump: { modes: { regular: { a: rows }, pve: {} } }, ensureQuestTasks: () => tasks, questItemNames: { a: '物资' }, econById: null,
    state: { gameMode: 'pvps' }, settings: { quests: { byMode: { pvps: { done: ['q2'] }, regular: { done: ['q1'] } } } },
    mainWin: { isDestroyed: () => false, webContents: sender }, bigmapWin: null,
    ocrPriceWin: { isDestroyed: () => false, isVisible: () => true }, ocrPricePayload: { mode: 'pvps', itemId: 'a', name: '物资' },
    showOcrPriceWin: payload => refreshes.push(payload), doneTaskNames: () => new Set(),
    questInventoryStore: { read: () => inventory, adjust({ mode, itemId, delta, basis }) {
      const before = inventory.byMode[mode][itemId];
      const total = Math.max(0, before.total + delta);
      const fir = basis === 'fir' ? Math.max(0, before.fir + delta) : Math.min(total, before.fir);
      inventory.byMode[mode][itemId] = { total, fir };
      return { mode, itemId, held: total, total, fir };
    } } });
  vm.runInContext(segment('function effectiveHideoutLevels(mode)', '// 已完成任务的名字（折叠后）'), ctx);
  return { ctx, event, events, refreshes, inventory };
}

test('本机 IPC 和 F3 同用真实 PVPS 模式及当前有效完成 ID，集齐时保留 FIR 任务行', () => {
  const { ctx, event, events, refreshes, inventory } = ipcFixture();
  const detail = ctx.readQuestInventory(event, { mode: 'pvps', questId: 'q1' });
  assert.equal(detail.items[0].name, '物资');
  assert.equal(detail.items[0].held, 1);
  assert.equal(detail.items[0].remaining, 1);
  const before = ctx.needsOfItem('a', 'pvps');
  assert.equal(before.inventory.remaining, 1);
  assert.equal(before.rows.length, 1);
  assert.equal(before.rows[0].fir, true);
  assert.equal(ctx.adjustQuestInventory(event, { mode: 'pvps', itemId: 'a', delta: 1, basis: 'fir' }).held, 2);
  assert.deepEqual(inventory.byMode.regular.a, { total: 9, fir: 9 });
  assert.equal(events[0][0], contract.IPC_QUEST_INVENTORY_CHANGED);
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].needs.inventory.remaining, 0);
  assert.equal(refreshes[0].needs.rows[0].fir, true);
  assert.match(main, /已集齐/);
  assert.match(main, /\.need\.inventory\.complete/);
});

test('拒绝非地图页面、过期模式、未知物品和无效 delta；写失败无事件及浮窗刷新', () => {
  const { ctx, event, events, refreshes } = ipcFixture();
  const request = { mode: 'pvps', itemId: 'a', delta: 1, basis: 'fir' };
  assert.throws(() => ctx.adjustQuestInventory({ ...event, senderFrame: { url: event.senderFrame.url } }, request), /sender/);
  assert.throws(() => ctx.adjustQuestInventory(event, { ...request, mode: 'regular' }), /mode/);
  assert.throws(() => ctx.adjustQuestInventory(event, { ...request, itemId: '__proto__' }), /ID/);
  assert.throws(() => ctx.adjustQuestInventory(event, { ...request, itemId: 'unknown' }), /Unknown/);
  assert.throws(() => ctx.adjustQuestInventory(event, { ...request, delta: 2 }), /delta/);
  ctx.questInventoryStore.adjust = () => { throw new Error('write failed'); };
  assert.throws(() => ctx.adjustQuestInventory(event, request), /write failed/);
  assert.equal(events.length, 0);
  assert.equal(refreshes.length, 0);
});

test('F3 浮窗脚本注入真实识别负载，任务已齐样式与藏身处和 FIR 信息同时存在', () => {
  const { ctx, event } = ipcFixture();
  const htmlCtx = vm.createContext({ fs, path, __dirname: path.resolve(__dirname, '..') });
  vm.runInContext(segment('function ocrPriceHtml()', '// 触发 OCR 查价（F3）'), htmlCtx);
  const page = htmlCtx.ocrPriceHtml();
  const script = /<script>([\s\S]+?)<\/script>/.exec(page)[1];
  const elements = new Map(['t', 'lib', 'rows', 'inventory-controls', 'inventory-held', 'inventory-fir'].map(id => [id, { style: {}, addEventListener() {}, querySelectorAll() { return []; } }]));
  let render;
  const renderer = vm.createContext({
    document: { getElementById: id => elements.get(id), querySelector: () => null },
    window: { api: { onOcrResult: fn => { render = fn; } } },
  });
  vm.runInContext(script, renderer);
  const payload = { name: '物资', itemId: 'a', mode: 'pvps', match: {}, needs: ctx.needsOfItem('a', 'pvps') };
  payload.needs.rows.push({ kind: 'hideout', text: '医疗站 Lv2 ×3', fir: false });
  render(payload);
  assert.match(elements.get('rows').innerHTML, /需求进度 1 \/ 2（√ 1 \/ 2） · 还缺 1/);
  assert.match(elements.get('rows').innerHTML, /医疗站 Lv2 ×3/);
  assert.match(elements.get('rows').innerHTML, /需战局内带出/);
  ctx.adjustQuestInventory(event, { mode: 'pvps', itemId: 'a', delta: 1, basis: 'fir' });
  payload.needs = ctx.needsOfItem('a', 'pvps');
  payload.needs.rows.push({ kind: 'hideout', text: '医疗站 Lv2 ×3', fir: false });
  render(payload);
  assert.match(elements.get('rows').innerHTML, /class="need inventory complete">需求进度 2 \/ 2（√ 2 \/ 2） · 已集齐/);
  assert.match(elements.get('rows').innerHTML, /医疗站 Lv2 ×3/);
  assert.match(elements.get('rows').innerHTML, /需战局内带出/);
});


test('F3 混合任务及藏身处需求优先分配 FIR，普通库存不能满足 FIR 缺口', () => {
  const { ctx, inventory } = ipcFixture();
  ctx.hideoutNeedIndex = new Map([['a', [{module: 'workbench', level: 1, count: 3, fir: false}, {module: 'medstation', level: 1, count: 1, fir: true}]]]);
  inventory.byMode.pvps.a = { total: 7, fir: 1 };
  const summary = ctx.needsOfItem('a', 'pvps').inventory;
  assert.equal(summary.total, 7);
  assert.equal(summary.fir, 1);
  assert.equal(summary.totalRequired, 6);
  assert.equal(summary.firRequired, 3);
  assert.equal(summary.remaining, 2);
  assert.equal(summary.firRemaining, 2);
  ctx.settings.quests.byMode.pvps.done.push('q1');
  assert.equal(ctx.needsOfItem('a', 'pvps').inventory.remaining, 0);
});


test('F3 调整总数和带√与一键集齐原子落盘，模式或物品变化拒绝旧请求', t => {
  const { ctx } = ipcFixture();
  const dir = withTemp(t);
  const store = createQuestInventoryStore(dir);
  ctx.questInventoryStore = store;
  ctx.hideoutNeedIndex = new Map([['a', [{ module: 'medstation', level: 1, count: 3, fir: false }]]]);
  const frame = { url: 'app://renderer/ocr-price.html' };
  const sender = { mainFrame: frame };
  const event = { sender, senderFrame: frame };
  ctx.ocrPriceWin = { webContents: sender, isDestroyed: () => false, isVisible: () => true };
  const request = { mode: 'pvps', itemId: 'a' };
  const adjust = (action, basis) => ctx.adjustOcrInventory(event, { ...request, action, basis });
  adjust('add', 'total');
  adjust('add', 'total');
  adjust('add', 'fir');
  assert.deepEqual(store.read().byMode.pvps.a, { total: 3, fir: 1 });
  adjust('remove', 'total');
  assert.deepEqual(store.read().byMode.pvps.a, { total: 2, fir: 1 });
  adjust('fill');
  assert.deepEqual(store.read().byMode.pvps.a, { total: 5, fir: 2 });
  assert.equal(ctx.needsOfItem('a', 'pvps').inventory.remaining, 0);
  assert.throws(() => adjust('add', 'invalid'), /basis/);
  ctx.state.gameMode = 'regular';
  assert.throws(() => adjust('remove', 'fir'), /changed/);
  assert.deepEqual(store.read().byMode.pvps.a, { total: 5, fir: 2 });
});
