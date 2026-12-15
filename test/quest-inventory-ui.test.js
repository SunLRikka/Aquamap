'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const contract = require('../src/quest-inventory-contract');
const root = path.join(__dirname, '..');
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Minimal connected DOM, including detach/replace and disabled click behavior.
class Element {
  constructor(tag, doc) {
    this.tagName = tag;
    this.doc = doc;
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.className = '';
    this.textContent = '';
    this.classList = { toggle: (name, value) => {
      const classes = new Set(this.className.split(' ').filter(Boolean));
      if (value) classes.add(name); else classes.delete(name);
      this.className = [...classes].join(' ');
    } };
  }
  get isConnected() { return this === this.doc.body || Boolean(this.parent?.isConnected); }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const node of [...this.children]) node.remove(); this.append(...nodes); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((n) => n !== this); this.parent = null; } }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); if (name === 'src') delete this.src; }
  addEventListener(type, cb) { this.listeners.set(type, cb); }
  dispatch(type) { this.listeners.get(type)?.({ stopPropagation() {} }); }
  click() { if (!this.disabled) this.dispatch('click'); }
  querySelectorAll(selector) {
    return this.children.flatMap((node) => [
      ...(node.className.split(' ').includes(selector.slice(1)) ? [node] : []),
      ...node.querySelectorAll(selector),
    ]);
  }
}
function document() {
  const doc = { createElement: (tag) => new Element(tag, doc), querySelectorAll: (s) => doc.body.querySelectorAll(s) };
  doc.body = doc.createElement('body');
  return doc;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const item = (held) => ({ itemId: 'collector-item', name: '<synthetic item>', questCount: 2, totalRequired: 3, firRequired: 0, firRemaining: 0, total: held, fir: 0, held, remaining: Math.max(0, 3 - held) });
const response = (mode, questId, held) => ({ mode, questId, items: questId === 'empty' ? [] : [item(held)] });
const changed = (mode, held) => ({ mode, itemId: 'collector-item', total: held, fir: 0, held });
function parts(panel) {
  const get = (cls) => panel.querySelectorAll('.' + cls)[0];
  const [firMinus, firPlus, minus, plus] = panel.querySelectorAll('.qi-adjust');
  return { minus, plus, firMinus, firPlus, name: get('qi-name'), status: get('qi-status'), stock: get('qi-stock'), counts: get('qi-counts'), retry: get('qi-retry') };
}
async function fixture(overrides = {}, options) {
  const { createQuestInventory } = await import('../renderer/common/quest-inventory.js');
  const doc = document();
  let listener;
  const calls = [];
  const stock = { regular: 1, pve: 0, pvps: 5 };
  const api = {
    questInventoryQuest: async ({ mode, questId }) => response(mode, questId, stock[mode]),
    questInventoryAdjust: async (msg) => { calls.push(msg); stock[msg.mode] = Math.max(0, stock[msg.mode] + msg.delta); return changed(msg.mode, stock[msg.mode]); },
    onQuestInventoryChanged: (cb) => { listener = cb; return () => { listener = null; }; },
    ...overrides,
  };
  const inventory = createQuestInventory(doc, api, options);
  const mount = (id = 'collector', panelOptions) => { const panel = inventory.create(id, panelOptions); doc.body.append(panel); return panel; };
  return { inventory, mount, calls, stock, emit: (message) => listener?.(message), hasListener: () => !!listener };
}

test('same-mode details/card update from dedicated IPC; empty tasks hide; names are text', async () => {
  const f = await fixture();
  const a = f.mount(), b = f.mount('other-quest'), empty = f.mount('empty');
  assert.equal(parts(a).plus, undefined);
  f.inventory.setMode('pve');
  await tick();
  assert.equal(empty.hidden, true);
  assert.equal(parts(a).name.textContent, '<synthetic item>');
  assert.match(parts(a).counts.textContent, /^本任务需 2$/);
  assert.match(parts(a).stock.textContent, /合计持有 0/);
  assert.equal(parts(a).minus.disabled, true);
  const plus = parts(a).plus;
  plus.click();
  await tick();
  assert.deepEqual(f.calls, [{ mode: 'pve', itemId: 'collector-item', delta: 1, basis: 'nonFir' }]);
  for (const panel of [a, b]) assert.match(parts(panel).stock.textContent, /合计持有 1/);
  assert.equal(parts(a).plus, plus);
  f.stock.pve = 4;
  f.emit(changed('regular', 9));
  await tick();
  assert.match(parts(a).stock.textContent, /持有 1/);
  f.emit(changed('pve', 4));
  await tick();
  for (const panel of [a, b]) assert.match(parts(panel).stock.textContent, /合计持有 4/);
  f.inventory.dispose();
  assert.equal(f.hasListener(), false);
});

test('rapid clicks serialize per item and refresh final authoritative amount', async () => {
  const pending = [];
  let held = 0;
  const f = await fixture({
    questInventoryQuest: async ({ mode, questId }) => response(mode, questId, held),
    questInventoryAdjust: (msg) => { const d = deferred(); pending.push({ msg, d }); return d.promise; },
  });
  f.inventory.setMode('pve');
  const panel = f.mount();
  await tick();
  const { plus, minus } = parts(panel);
  plus.click(); plus.click(); minus.click();
  await tick();
  assert.equal(pending.length, 1);
  for (const [i, delta] of [1, 1, -1].entries()) {
    assert.equal(pending[i].msg.delta, delta);
    held += delta;
    f.emit(changed('pve', held));
    pending[i].d.resolve(changed('pve', held));
    await tick();
  }
  assert.equal(pending.length, 3);
  assert.match(parts(panel).stock.textContent, /合计持有 1/);
});

test('out-of-order reads cannot overwrite a later read or another mode/detail', async () => {
  const reads = [];
  const f = await fixture({ questInventoryQuest: (msg) => { const d = deferred(); reads.push({ msg, d }); return d.promise; } });
  f.inventory.setMode('pve');
  const first = f.mount();
  await tick();
  f.emit(changed('pve', 2));
  await tick();
  reads[1].d.resolve(response('pve', 'collector', 2));
  await tick();
  reads[0].d.resolve(response('pve', 'collector', 0));
  await tick();
  assert.match(parts(first).stock.textContent, /持有 2/);
  f.inventory.setMode('regular');
  await tick();
  f.inventory.setMode('pve');
  await tick();
  first.remove();
  const second = f.mount('next');
  await tick();
  reads[4].d.resolve(response('pve', 'next', 3));
  reads[3].d.reject(new Error('old details'));
  reads[2].d.resolve(response('regular', 'collector', 10));
  await tick();
  assert.match(parts(second).stock.textContent, /持有 3/);
  assert.equal(parts(second).status.textContent, '');
  assert.equal(parts(first).stock, undefined);
});

test('mode switch drops queued stale clicks and isolates old error messages', async () => {
  const pending = [];
  const f = await fixture({ questInventoryAdjust: (msg) => { const d = deferred(); pending.push({ msg, d }); return d.promise; } });
  f.inventory.setMode('pve');
  const panel = f.mount();
  await tick();
  parts(panel).plus.click(); parts(panel).plus.click();
  await tick();
  f.inventory.setMode('pvps');
  await tick();
  assert.match(parts(panel).stock.textContent, /持有 5/);
  pending[0].d.reject(new Error('old mode'));
  await tick();
  assert.equal(pending.length, 1);
  assert.match(parts(panel).stock.textContent, /持有 5/);
  assert.equal(parts(panel).status.textContent, '');
});

test('write failure refreshes without retrying writes; read failure disables controls until explicit retry', async () => {
  let failRead = false, attempts = 0;
  const f = await fixture({
    questInventoryQuest: async ({ mode, questId }) => { if (failRead) throw Error('read'); return response(mode, questId, 1); },
    questInventoryAdjust: async () => { attempts++; throw Error('write'); },
  });
  f.inventory.setMode('pve');
  const panel = f.mount();
  await tick();
  failRead = true;
  parts(panel).plus.click();
  await tick();
  let p = parts(panel);
  assert.equal(attempts, 1);
  assert.match(p.status.textContent, /库存修改未确认/);
  assert.match(p.status.textContent, /库存读取失败/);
  assert.equal(p.plus.disabled, true);
  assert.equal(p.minus.disabled, true);
  assert.equal(p.retry.hidden, false);
  p.plus.click();
  failRead = false;
  p.retry.click();
  await tick();
  p = parts(panel);
  assert.equal(attempts, 1);
  assert.equal(p.plus.disabled, false);
  assert.equal(p.minus.disabled, false);
  assert.equal(p.retry.hidden, true);
  assert.match(p.stock.textContent, /持有 1/);
});

test('preload uses exact shared contract channels and removes changed listener', async () => {
  let api;
  const invoked = [], subscriptions = new Map();
  const electron = { contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'api') api = value; } }, ipcRenderer: {
    invoke: async (channel, payload) => { invoked.push([channel, JSON.parse(JSON.stringify(payload))]); },
    on: (channel, cb) => subscriptions.set(channel, cb),
    removeListener: (channel, cb) => { assert.equal(subscriptions.get(channel), cb); subscriptions.delete(channel); },
  } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), { process: { argv: [] }, require: (name) => { assert.equal(name, 'electron'); return electron; } });
  await api.questInventoryQuest({ mode: 'pve', questId: 'collector', extra: 1 });
  await api.questInventoryAdjust({ mode: 'pve', itemId: 'collector-item', delta: -1, basis: 'fir', extra: 1 });
  assert.deepEqual(invoked, [[contract.IPC_QUEST_INVENTORY_QUEST, { mode: 'pve', questId: 'collector' }], [contract.IPC_QUEST_INVENTORY_ADJUST, { mode: 'pve', itemId: 'collector-item', delta: -1, basis: 'fir' }]]);
  const message = changed('pve', 0);
  const stop = api.onQuestInventoryChanged((m) => assert.equal(m, message));
  subscriptions.get(contract.IPC_QUEST_INVENTORY_CHANGED)({ sender: 'synthetic' }, message);
  stop();
  assert.equal(subscriptions.size, 0);
});

test('map wiring mounts inventory in both existing task entry points', () => {
  const map = fs.readFileSync(path.join(root, 'renderer/map.js'), 'utf8');
  const card = map.slice(map.indexOf('function showQuestCard('), map.indexOf('function openReferenceImage('));
  const detail = map.slice(map.indexOf('function questDetail('));
  for (const entry of [card, detail]) {
    assert.match(entry, /const inventoryPanel = questInventory\.create\(task\.id,\s*\{\s*onRows/);
  }
  assert.match(card, /(?:inventoryAnchor\.before|focus\.container\.after)\(inventoryPanel\)/);
  assert.match(detail, /wrap\.append(?:Child)?\([^;]*\binventoryPanel\)/);
  assert.match(map, /async function applyMainState\(s\)[\s\S]*?if \(s\.gameMode !== undefined\) questInventory\.setMode\(s\.gameMode\)/);
});

// Another renderer can have its own mode and panel lifetime. changed is the only shared signal.
test('independent local renderers requery on a matching changed event', async () => {
  let held = 0;
  const left = await fixture({
    questInventoryQuest: async ({ mode, questId }) => response(mode, questId, held),
    questInventoryAdjust: async ({ mode, delta }) => {
      held += delta;
      const msg = changed(mode, held);
      right.emit(msg);
      return msg;
    },
  });
  const right = await fixture({ questInventoryQuest: async ({ mode, questId }) => response(mode, questId, mode === 'pve' ? held : 5) });
  left.inventory.setMode('pve'); right.inventory.setMode('pve');
  const a = left.mount(), b = right.mount('other');
  await tick();
  parts(a).plus.click();
  await tick();
  assert.match(parts(a).stock.textContent, /持有 1/);
  assert.match(parts(b).stock.textContent, /持有 1/);
  right.inventory.setMode('pvps');
  await tick();
  parts(a).plus.click();
  await tick();
  assert.match(parts(a).stock.textContent, /持有 2/);
  assert.match(parts(b).stock.textContent, /持有 5/);
});

test('old adjustment failures never set the status of a replacement detail', async () => {
  const operation = deferred();
  const f = await fixture({ questInventoryAdjust: () => operation.promise });
  f.inventory.setMode('pve');
  const first = f.mount();
  await tick();
  parts(first).plus.click();
  await tick();
  first.remove();
  const second = f.mount('replacement');
  await tick();
  operation.reject(new Error('old operation'));
  await tick();
  assert.match(parts(second).stock.textContent, /持有 0/);
  assert.equal(parts(second).status.textContent, '');
  assert.equal(parts(second).minus.disabled, true);
});

test('actual map entry and packaged app:// resources resolve the inventory module chain', () => {
  const html = fs.readFileSync(path.join(root, 'renderer/map.html'), 'utf8');
  const map = fs.readFileSync(path.join(root, 'renderer/map.js'), 'utf8');
  const component = fs.readFileSync(path.join(root, 'renderer/common/quest-inventory.js'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const { build } = require('../package.json');
  const entry = 'app://renderer/map.html';
  assert.match(main, /safeLoad\(mainWin, 'app:\/\/renderer\/map\.html'/);
  assert.match(main, /safeLoad\(bigmapWin, 'app:\/\/renderer\/map\.html\?bigmap=1'/);
  assert.match(main, /preload: path\.join\(__dirname, 'preload\.js'\), contextIsolation: true, nodeIntegration: false/);
  assert.match(main, /scheme: 'app', privileges: \{ standard: true, secure: true/);
  assert.match(main, /full\.endsWith\('\.js'\) \? 'text\/javascript'/);
  assert.match(html, /script-src 'self' app:/);
  const moduleUrl = new URL(html.match(/<script type="module" src="([^"]+)"/)[1], entry);
  const styleUrl = new URL(html.match(/<link rel="stylesheet" href="([^"]+)"/)[1], entry);
  const inventoryUrl = new URL(map.match(/import \{ createQuestInventory \} from '([^']+)'/)[1], moduleUrl);
  const progressUrl = new URL(component.match(/import \{ QUEST_MODES \} from '([^']+)'/)[1], inventoryUrl);
  for (const url of [moduleUrl, styleUrl, inventoryUrl, progressUrl]) {
    const relative = url.hostname + url.pathname;
    assert.ok(fs.existsSync(path.join(root, relative)), relative);
    assert.ok(build.files.includes('renderer/**/*'), relative);
  }
  assert.equal(inventoryUrl.href, 'app://renderer/common/quest-inventory.js');
  assert.ok(build.files.includes('preload.js'));
  assert.ok(build.files.includes('src/**/*'));
});

test('synthetic DOM click crosses actual sandbox preload and uses only inventory IPC', async () => {
  const { createQuestInventory } = await import('../renderer/common/quest-inventory.js');
  let exposed, held = 0;
  const calls = [], subscriptions = new Map();
  const ipcRenderer = {
    invoke: async (channel, payload) => {
      calls.push({ channel, payload: JSON.parse(JSON.stringify(payload)) });
      if (channel === contract.IPC_QUEST_INVENTORY_QUEST) return response(payload.mode, payload.questId, held);
      assert.equal(channel, contract.IPC_QUEST_INVENTORY_ADJUST);
      held += payload.delta;
      const message = changed(payload.mode, held);
      subscriptions.get(contract.IPC_QUEST_INVENTORY_CHANGED)?.({}, message);
      return message;
    },
    on: (channel, handler) => subscriptions.set(channel, handler),
    removeListener: (channel) => subscriptions.delete(channel),
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), {
    process: { argv: [] }, require: (name) => {
      assert.equal(name, 'electron');
      return { contextBridge: { exposeInMainWorld: (key, value) => { if (key === 'api') exposed = value; } }, ipcRenderer };
    },
  });
  const doc = document();
  const inventory = createQuestInventory(doc, exposed);
  inventory.setMode('pve');
  const panel = inventory.create('collector');
  doc.body.append(panel);
  await tick();
  parts(panel).plus.click();
  await tick();
  parts(panel).minus.click();
  await tick();
  assert.deepEqual(calls.filter((c) => c.channel === contract.IPC_QUEST_INVENTORY_ADJUST).map((c) => c.payload), [
    { mode: 'pve', itemId: 'collector-item', delta: 1, basis: 'nonFir' },
    { mode: 'pve', itemId: 'collector-item', delta: -1, basis: 'nonFir' },
  ]);
  assert.ok(calls.every(({ channel }) => [contract.IPC_QUEST_INVENTORY_QUEST, contract.IPC_QUEST_INVENTORY_ADJUST].includes(channel)));
  assert.match(parts(panel).stock.textContent, /合计持有 0/);
  inventory.dispose();
  assert.equal(subscriptions.size, 0);
});

test('actual preload and registered main handlers persist only the sidecar and refresh F3', async (t) => {
  const os = require('node:os');
  const { createQuestInventoryStore, questInventoryFor, taskNeedSummaryFor } = require('../src/quest-inventory');
  const { questSlice, hideoutSlice, recipeMode, isMode } = require('../src/game-mode');
  const { taskNeedsFor, filterTaskNeeds, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds } = require('../src/ocr-needs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-ui-integration-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = { 'settings.json': '{"synthetic":true}', 'annotations.json': '{}', 'state.json': '{"synthetic":true}' };
  for (const [name, bytes] of Object.entries(original)) fs.writeFileSync(path.join(dir, name), bytes);
  const store = createQuestInventoryStore(dir);
  store.prepare();
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const calls = [], handlers = new Map(), listeners = new Map(), refreshes = [];
  const senderFrame = { url: 'app://renderer/map.html' };
  const sender = { mainFrame: senderFrame, send(channel, data) { listeners.get(channel)?.({}, data); } };
  const event = { sender, senderFrame };
  const win = { isDestroyed: () => false, webContents: sender };
  const context = vm.createContext({
    require: require('node:module').createRequire(path.resolve(__dirname, '../main.js')),
    fs, path, DATA_DIR: path.resolve(__dirname, '../data'), ensureEconIndex() {},
    URL, Set, ...contract, INVENTORY_MODES: contract.MODES, questSlice, hideoutSlice, recipeMode, isMode,
    questInventoryFor, taskNeedSummaryFor, taskNeedsFor, filterTaskNeeds, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds,
    appLog() {}, noteEconUsed() {}, ensureNeedsIndex() {}, hideoutNeedIndex: null, hideoutLevelStore: { read: () => ({ byMode: {} }) }, hideoutName: id => id,
    state: { gameMode: 'pve' }, settings: { quests: { byMode: { pve: { done: [] } } } },
    reqDump: { modes: { pve: { 'collector-item': [{ questId: 'collector', name: 'Collector', count: 1, foundInRaid: true }] } } },
    ensureQuestTasks: () => [{ id: 'collector', name: 'Collector', objectives: [{ type: 'giveItem', itemIds: ['collector-item'], count: 1 }] }],
    questItemNames: { 'collector-item': 'Synthetic item' }, econById: null, doneTaskNames: () => new Set(), questInventoryStore: store,
    mainWin: win, bigmapWin: null, ocrPriceWin: { isDestroyed: () => false, isVisible: () => true },
    ocrPricePayload: { mode: 'pve', itemId: 'collector-item', name: 'Synthetic item' },
    showOcrPriceWin: payload => refreshes.push(payload), lastOcrHit: null,
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  });
  vm.runInContext(main.slice(main.indexOf('function effectiveHideoutLevels(mode)'), main.indexOf('// 已完成任务的名字（折叠后）')), context);
  const registrations = main.match(/ipcMain\.handle\(IPC_QUEST_INVENTORY_(?:QUEST|ADJUST),\s*\w+\);/g);
  assert.equal(registrations.length, 2);
  vm.runInContext(registrations.join('\n'), context);
  let exposed;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), { process: { argv: [] }, require: name => {
    assert.equal(name, 'electron');
    return { contextBridge: { exposeInMainWorld: (key, value) => { if (key === 'api') exposed = value; } }, ipcRenderer: {
      invoke: async (channel, payload) => { calls.push(channel); assert.ok(handlers.has(channel), channel); return handlers.get(channel)(event, payload); },
      on: (channel, cb) => listeners.set(channel, cb), removeListener: channel => listeners.delete(channel),
    } };
  } });
  const { createQuestInventory } = await import('../renderer/common/quest-inventory.js');
  const doc = document();
  const ui = createQuestInventory(doc, exposed);
  ui.setMode('pve');
  const panel = ui.create('collector');
  doc.body.append(panel);
  await tick();
  assert.match(parts(panel).stock.textContent, /合计持有 0/);
  assert.equal(context.needsOfItem('collector-item', 'pve').inventory.remaining, 1);
  parts(panel).firPlus.click();
  await tick();
  assert.match(parts(panel).stock.textContent, /合计持有 1/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, contract.QUEST_INVENTORY_FILENAME), 'utf8')).byMode.pve['collector-item'], { total: 1, fir: 1 });
  assert.deepEqual(createQuestInventoryStore(dir).read().byMode.pve['collector-item'], { total: 1, fir: 1 });
  assert.equal(refreshes.at(-1).needs.inventory.remaining, 0);
  assert.equal(refreshes.at(-1).needs.rows[0].fir, true);
  assert.equal(parts(panel).minus.disabled, true);
  parts(panel).plus.click();
  await tick();
  assert.deepEqual(store.read().byMode.pve['collector-item'], { total: 2, fir: 1 });
  assert.match(parts(panel).stock.textContent, /合计持有 2/);
  parts(panel).minus.click();
  await tick();
  assert.deepEqual(store.read().byMode.pve['collector-item'], { total: 1, fir: 1 });
  parts(panel).firMinus.click();
  await tick();
  assert.equal(store.read().byMode.pve['collector-item'] || 0, 0);
  assert.equal(refreshes.at(-1).needs.inventory.remaining, 1);
  for (const [name, bytes] of Object.entries(original)) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), bytes);
  assert.ok(calls.every(channel => handlers.has(channel)));
  ui.dispose();
});

test('filters and steps keyed requirement rows while duplicate item IDs refresh together', async () => {
  let reads = 0;
  let held = 0;
  const f = await fixture({
    questInventoryQuest: async ({ mode, questId }) => {
      reads++;
      return { mode, questId, items: [
        { ...item(held), key: 'normal', objectiveId: 'a', name: '主控芯片', ready: held > 0, icon: 'chip.webp' },
        { ...item(held), key: 'fir', objectiveId: 'b', name: '主控芯片', firOnly: true, ready: false, icon: '../bad.png' },
        { ...item(0), itemId: 'tool', key: 'submitted', objectiveId: 'c', name: '备用工具', submitted: true },
      ] };
    },
    questInventoryAdjust: async message => { held += message.delta; return changed(message.mode, held); },
  });
  f.inventory.setMode('pve');
  const panel = f.mount();
  await tick();
  const rows = panel.querySelectorAll('.qi-item');
  assert.equal(rows.length, 3);
  const [valid, unsafe] = panel.querySelectorAll('.qi-icon');
  assert.equal(valid.src, 'app://data/item-icons/chip.webp');
  assert.equal(unsafe.hidden, true);
  assert.equal(unsafe.src, undefined);
  valid.dispatch('error');
  assert.equal(valid.hidden, true);
  assert.match(parts(rows[1]).counts.textContent, /本任务需 2（带√）/);
  const [search] = panel.querySelectorAll('.qi-search');
  const [filter] = panel.querySelectorAll('.qi-filter');
  const [empty] = panel.querySelectorAll('.qi-no-matches');
  filter.value = 'submitted';
  filter.dispatch('change');
  assert.deepEqual(rows.map(row => row.hidden), [true, true, false]);
  search.value = 'ＴＯＯＬ';
  search.dispatch('input');
  assert.deepEqual(rows.map(row => row.hidden), [true, true, false]);
  search.value = '芯片';
  search.dispatch('input');
  assert.equal(empty.hidden, false);
  filter.value = 'collecting';
  filter.dispatch('change');
  assert.equal(empty.hidden, true);
  assert.deepEqual(rows.map(row => row.hidden), [false, false, true]);
  assert.equal(reads, 1);
  const plus = parts(rows[0]).plus;
  plus.click();
  await tick();
  assert.equal(parts(rows[0]).plus, plus);
  assert.deepEqual(rows.map(row => row.hidden), [true, false, true]);
  for (const row of rows.slice(0, 2)) {
    assert.match(parts(row).stock.textContent, /持有 1/);
    assert.deepEqual(row.querySelectorAll('.qi-stepper-value').map(el => el.textContent), ['0', '1']);
  }
});

test('submission uses the objective ID, respects permissions, and refreshes all mounted copies', async () => {
  let submitted = false;
  let result = deferred();
  const writes = [];
  const f = await fixture({
    questInventoryQuest: async ({ mode, questId }) => ({ mode, questId, items: [
      { ...item(0), key: 'objective', objectiveId: 'goal-a', submitted, ready: false },
      { ...item(0), key: 'generic', objectiveId: null, submitted: false, ready: false },
    ] }),
  }, {
    canSubmit: questId => questId === 'active',
    setSubmitted: async (questId, objectiveId, checked) => {
      writes.push({ questId, objectiveId, checked });
      await result.promise;
      submitted = checked;
    },
  });
  f.inventory.setMode('pve');
  const first = f.mount('active');
  const copy = f.mount('active');
  const readonly = f.mount('other');
  await tick();
  const [box, generic] = first.querySelectorAll('.qi-submitted');
  const [other] = copy.querySelectorAll('.qi-submitted');
  assert.equal(first.querySelectorAll('.qi-submit')[1].hidden, true);
  assert.equal(generic.disabled, true);
  assert.equal(readonly.querySelectorAll('.qi-submitted')[0].disabled, true);
  assert.equal(box.disabled, false);
  box.checked = true;
  box.dispatch('change');
  await tick();
  assert.deepEqual(writes, [{ questId: 'active', objectiveId: 'goal-a', checked: true }]);
  assert.equal(box.disabled, true);
  assert.equal(other.disabled, true);
  result.resolve();
  await tick();
  assert.equal(other.checked, true);
  assert.equal(other.disabled, false);
  result = deferred();
  other.checked = false;
  other.dispatch('change');
  await tick();
  result.reject(Error('rejected'));
  await tick();
  assert.equal(writes[1].checked, false);
  assert.equal(other.checked, true);
  assert.match(parts(copy).status.textContent, /已交状态修改未确认/);
});

test('refresh reads mounted panels and publishes coverage only after successful rendering', async () => {
  const requests = [];
  const scopes = [];
  let fail = false, empty = false;
  const f = await fixture({ questInventoryQuest: async ({ mode, questId }) => {
    requests.push(questId);
    if (fail) throw Error('read');
    return { mode, questId, items: empty ? [] : [{ ...item(1), key: 'row', objectiveId: 'goal-a' }] };
  } });
  f.inventory.setMode('pve');
  const panel = f.mount('current', { onRows(rows) {
    assert.equal(panel.querySelectorAll('.qi-item').length, rows.length);
    scopes.push(rows.map(row => row.objectiveId));
  } });
  const old = f.mount('old');
  old.remove();
  await tick();
  assert.deepEqual(scopes, [['goal-a']]);
  fail = true;
  f.inventory.refresh();
  await tick();
  assert.deepEqual(scopes, [['goal-a']]);
  assert.equal(panel.querySelectorAll('.qi-item').length, 1);
  fail = false;
  empty = true;
  f.inventory.refresh();
  await tick();
  assert.deepEqual(scopes, [['goal-a'], []]);
  assert.deepEqual(requests, ['current', 'current', 'current']);
  assert.equal(panel.hidden, true);
});

test('market value groups pick the lowest quoted substitute and disclose missing quotes', async () => {
  const groups = [
    { count: 2, options: [{ itemId: 'a', name: '高价零件', unitPrice: 4000 }, { itemId: 'b', name: '替代零件', unitPrice: 1500 },
      { itemId: 'u', name: '缺价替代', unitPrice: null }] },
    { count: 1, options: [{ itemId: 'c', name: '工具', unitPrice: 2000 }] },
    { count: 3, options: [{ itemId: 'd', name: '<无报价>', unitPrice: null }] },
  ];
  let purchases = { groups };
  const f = await fixture({ questInventoryQuest: async ({ mode, questId }) => ({ mode, questId, items: [], purchases }) });
  f.inventory.setMode('pve');
  const panel = f.mount();
  await tick();
  const [section] = panel.querySelectorAll('.qi-purchases');
  const [title] = panel.querySelectorAll('.qi-purchase-title');
  const prices = panel.querySelectorAll('.qi-purchase-total').map(el => el.textContent);
  assert.equal(panel.hidden, false);
  assert.equal(section.tagName, 'details');
  assert.equal(section.hidden, false);
  assert.match(title.textContent, /₽5,000（另有 1 组未报价）/);
  assert.deepEqual(prices, ['×2 · ₽3,000', '×1 · ₽2,000', '×3 · 暂无报价']);
  const options = panel.querySelectorAll('.qi-purchase-options').map(el => el.textContent);
  assert.match(options[0], /高价零件.*替代零件.*缺价替代（单价未知）/);
  assert.equal(options[2], '<无报价>（单价未知）');
  section.open = true;
  purchases = { groups: [groups[2]] };
  f.inventory.refresh();
  await tick();
  assert.equal(section.open, true);
  assert.match(title.textContent, /暂无报价/);
  purchases = { groups: [] };
  f.inventory.refresh();
  await tick();
  assert.equal(section.hidden, true);
  assert.equal(panel.hidden, true);
});

test('多件物品步进器按件上交，状态与需求数量同一行', async () => {
  let count = 0;
  const f = await fixture({
    questInventoryQuest: async ({ mode, questId }) => ({ mode, questId, items: [{
      ...item(0), objectiveId: 'goal', submitted: count === 2, submittedCount: count, ready: false,
    }] }),
  }, {
    canSubmit: () => true,
    setSubmitted: async (questId, objectiveId, value) => {
      assert.equal(objectiveId, 'goal');
      count = value;
    },
  });
  f.inventory.setMode('pve');
  const panel = f.mount();
  await tick();
  const [line] = panel.querySelectorAll('.qi-count-line');
  const [stepper] = panel.querySelectorAll('.qi-partial');
  assert.equal(line.querySelectorAll('.qi-counts').length, 1);
  assert.equal(line.querySelectorAll('.qi-progress').length, 1);
  assert.equal(stepper.hidden, false);
  assert.equal(panel.querySelectorAll('.qi-submit')[0].hidden, true);
  const [up] = stepper.querySelectorAll('.qi-partial-plus');
  const [down] = stepper.querySelectorAll('.qi-partial-minus');
  const [value] = stepper.querySelectorAll('.qi-partial-value');
  assert.equal(down.disabled, true);
  up.click();
  await tick();
  assert.equal(value.value, '1');
  assert.equal(value.max, '2');
  assert.equal(stepper.querySelectorAll('.qi-partial-total')[0].textContent, '/2');
  assert.equal(down.disabled, false);
  up.click();
  await tick();
  assert.equal(up.disabled, true);
  assert.equal(value.value, '2');
  value.valueAsNumber = 3;
  value.dispatch('change');
  assert.equal(count, 2);
  value.valueAsNumber = 0;
  value.dispatch('change');
  await tick();
  assert.equal(count, 0);
  assert.equal(value.value, '0');
});
