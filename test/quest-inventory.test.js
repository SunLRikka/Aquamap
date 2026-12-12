'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const { isProtected } = require('../src/update-apply');
const { createQuestInventoryStore, questInventoryFor, taskNeedSummaryFor, remainingTaskNeedsFor, allTaskNeedRowsFor } = require('../src/quest-inventory');
const { emptyQuestInventory, QUEST_INVENTORY_FILENAME } = require('../src/quest-inventory-contract');
const { buildHideoutIndex, hideoutNeedsFor, filterHideoutNeeds, summarizeNeeds } = require('../src/ocr-needs');

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aquamap-inventory-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function makeTask(id, name, itemId, count) {
  return { id, name, trader: 'Fence', objectives: [{ type: 'giveItem', itemIds: [itemId], count }] };
}
function row(name, count, foundInRaid = false, questId) {
  return { name, count, foundInRaid, traderName: 'Fence', ...(questId ? { questId } : {}) };
}
function makeDump(regular, pve = regular) { return { modes: { regular, pve } }; }
function projection(dump, tasks, inventory = emptyQuestInventory(), more = {}) {
  return { dump, tasks, mode: 'regular', itemId: 'a', doneIds: [], inventory, ...more };
}

test('real Collector snapshot: 1/1, FIR retained in raw summary, no remaining row, detail and F3 agree', () => {
  const dump = require('../data/requirements-dump.json');
  const quests = require('../data/quests-dump.json');
  const collector = quests.tasks.find((task) => task.name === '收藏家');
  assert.ok(collector);
  const itemId = collector.objectives[0].itemIds[0];
  const inventory = emptyQuestInventory();
  const opts = projection(dump, quests.tasks, inventory, { itemId });
  const initial = taskNeedSummaryFor(opts);
  const target = initial.rows.find((r) => r.questId === collector.id);
  assert.equal(target.count, 1);
  assert.equal(target.fir, true);
  assert.equal(initial.totalRequired, 1);
  inventory.byMode.regular[itemId] = { total: 1, fir: 1 };
  const full = taskNeedSummaryFor(opts);
  assert.deepEqual(full, { rows: initial.rows, totalRequired: 1, firRequired: 1, total: 1, fir: 1, held: 1, remaining: 0, firRemaining: 0 });
  assert.deepEqual(remainingTaskNeedsFor(opts), []);
  const detail = questInventoryFor({ ...opts, questId: collector.id, itemNameById: (id) => quests.items[id] });
  const { key, ...line } = detail.items.find((r) => r.itemId === itemId);
  assert.ok(key);
  assert.deepEqual(line, {
    itemId, name: quests.items[itemId], questCount: 1, totalRequired: 1, firRequired: 1, total: 1, fir: 1, held: 1, remaining: 0, firRemaining: 0,
    objectiveId: collector.objectives[0].id, submitted: false, ready: true, firOnly: true,
  });
  assert.deepEqual(taskNeedSummaryFor({ ...opts, doneIds: [collector.id] }), {
    rows: [], totalRequired: 0, firRequired: 0, total: 1, fir: 1, held: 1, remaining: 0, firRemaining: 0,
  });
});

test('legacy ID resolution matches itemId and count; completed same-name tasks cannot hide other IDs', () => {
  const tasks = [makeTask('t1', '任务', 'a', 2), makeTask('t2', '任务', 'b', 2), makeTask('t3', '任务', 'a', 3)];
  const dump = makeDump({ a: [row('任务', 2), row('任务', 3)], b: [row('任务', 2)] });
  const opts = projection(dump, tasks, undefined, { doneIds: ['t1'] });
  assert.deepEqual(taskNeedSummaryFor(opts).rows.map((r) => r.questId), ['t3']);
  assert.deepEqual(taskNeedSummaryFor({ ...opts, itemId: 'b' }).rows.map((r) => r.questId), ['t2']);
  assert.equal(questInventoryFor({ ...opts, questId: 't1' }).items[0].questCount, 2);
  assert.equal(questInventoryFor({ ...opts, questId: 't3' }).items[0].questCount, 3);
});

test('explicit task ID takes precedence and unresolved legacy row remains visible', () => {
  const tasks = [makeTask('wrong', '同名', 'a', 1)];
  const dump = makeDump({ a: [row('同名', 1, true, 'real'), row('未收录', 2)] });
  const opts = projection(dump, tasks, undefined, { doneIds: ['wrong'] });
  const initial = taskNeedSummaryFor(opts);
  assert.equal(initial.totalRequired, 3);
  assert.equal(initial.rows.find((r) => r.name === '同名').questId, 'real');
  assert.equal(taskNeedSummaryFor({ ...opts, doneIds: ['real'] }).totalRequired, 2);
  assert.equal(questInventoryFor({ ...opts, questId: 'wrong' }).items.length, 0);
});

test('ambiguous identical old rows remain until all candidate IDs are completed', () => {
  const tasks = [makeTask('one', '同名', 'a', 5), makeTask('two', '同名', 'a', 5)];
  const opts = projection(makeDump({ a: [row('同名', 5)] }), tasks, undefined, { doneIds: ['one'] });
  assert.equal(taskNeedSummaryFor(opts).totalRequired, 5);
  assert.equal(taskNeedSummaryFor(opts).rows[0].questId, undefined);
  assert.equal(questInventoryFor({ ...opts, questId: 'two' }).items[0].totalRequired, 5);
  assert.equal(taskNeedSummaryFor({ ...opts, doneIds: ['one', 'two'] }).remaining, 0);
});

test('stock is deducted once across tasks and raw FIR and hideout semantics are preserved', () => {
  const tasks = [makeTask('a1', 'First', 'a', 4), makeTask('a2', 'Second', 'a', 3)];
  const inventory = emptyQuestInventory();
  inventory.byMode.regular.a = { total: 5, fir: 5 };
  const opts = projection(makeDump({ a: [row('First', 4), row('Second', 3, true)] }), tasks, inventory);
  const summary = taskNeedSummaryFor(opts);
  assert.equal(summary.totalRequired, 7);
  assert.equal(summary.held, 5);
  assert.equal(summary.remaining, 2);
  assert.deepEqual(summary.rows.map((r) => r.count), [4, 3]);
  assert.deepEqual(remainingTaskNeedsFor(opts), [{ name: 'First', trader: 'Fence', count: 2, fir: false, questId: 'a1' }]);
  for (const questId of ['a1', 'a2']) {
    assert.equal(questInventoryFor({ ...opts, questId }).items[0].remaining, 2);
  }
  const hideout = filterHideoutNeeds(hideoutNeedsFor(buildHideoutIndex([{ normalizedName: 'medstation', levels: [
    { level: 1, requirements: [{ item: 'a', count: 1 }] },
    { level: 2, requirements: [{ item: 'a', count: 3, fir: true }] },
  ] }]), 'a'), { medstation: 1 });
  inventory.byMode.regular.a = { total: 7, fir: 7 };
  assert.equal(taskNeedSummaryFor(opts).rows.length, 2);
  assert.deepEqual(remainingTaskNeedsFor(opts), []);
  assert.deepEqual(summarizeNeeds(remainingTaskNeedsFor(opts), hideout).rows, [
    { kind: 'hideout', text: 'medstation Lv2 ×3', fir: true },
  ]);
});

test('three independent modes, persisted across store recreation, decrement clamps at zero', (t) => {
  const dir = path.join(temp(t), 'profile');
  const store = createQuestInventoryStore(dir);
  assert.deepEqual(store.read(), emptyQuestInventory());
  for (const mode of ['regular', 'pve', 'pvps']) store.adjust({ mode, itemId: 'a', delta: 1 });
  store.adjust({ mode: 'regular', itemId: 'a', delta: 1 });
  store.adjust({ mode: 'pve', itemId: 'b', delta: 1 });
  const subprocess = execFileSync(process.execPath, ['-e',
    'const {createQuestInventoryStore}=require(process.argv[1]); console.log(JSON.stringify(createQuestInventoryStore(process.argv[2]).read()));',
    require.resolve('../src/quest-inventory'), dir], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(subprocess).byMode, { regular: { a: { total: 2, fir: 0 } }, pve: { a: { total: 1, fir: 0 }, b: { total: 1, fir: 0 } }, pvps: { a: { total: 1, fir: 0 } } });
  const reopened = createQuestInventoryStore(dir);
  assert.deepEqual(reopened.read().byMode, { regular: { a: { total: 2, fir: 0 } }, pve: { a: { total: 1, fir: 0 }, b: { total: 1, fir: 0 } }, pvps: { a: { total: 1, fir: 0 } } });
  const dump = makeDump({ a: [row('Task', 4, false, 'task')] }, { a: [row('Task', 6, false, 'task')] });
  for (const [mode, remaining] of [['regular', 2], ['pve', 5], ['pvps', 3]]) {
    assert.equal(taskNeedSummaryFor(projection(dump, [], reopened.read(), { mode })).remaining, remaining);
  }
  assert.equal(reopened.adjust({ mode: 'pve', itemId: 'a', delta: -1 }).held, 0);
  assert.equal(reopened.adjust({ mode: 'pve', itemId: 'a', delta: -1 }).held, 0);
  assert.deepEqual(reopened.read().byMode, { regular: { a: { total: 2, fir: 0 } }, pve: { b: { total: 1, fir: 0 } }, pvps: { a: { total: 1, fir: 0 } } });
  assert.deepEqual(fs.readdirSync(dir), [QUEST_INVENTORY_FILENAME]);
});

test('multiple original sources backed up byte-for-byte, repeat prepare preserves originals and restores all files', (t) => {
  const root = temp(t);
  const dirs = ['target', 'old1', 'old2'].map((name) => path.join(root, name));
  const names = ['settings.json', 'annotations.json', 'state.json'];
  const original = new Map();
  for (const [index, dir] of dirs.entries()) {
    fs.mkdirSync(dir);
    for (const [fileIndex, name] of names.entries()) {
      const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x7b, index, fileIndex, 0x0d, 0x0a, 0xff]);
      const file = path.join(dir, name);
      original.set(file, bytes);
      fs.writeFileSync(file, bytes);
    }
  }
  const store = createQuestInventoryStore(dirs[0]);
  const { backupDir } = store.prepare({ legacyUserDataDirs: dirs.slice(1) });
  const manifestPath = path.join(backupDir, 'manifest.json');
  const manifestBytes = fs.readFileSync(manifestPath);
  for (const file of original.keys()) fs.writeFileSync(file, 'changed');
  const reopened = createQuestInventoryStore(dirs[0]);
  assert.equal(reopened.prepare({ legacyUserDataDirs: dirs.slice(1).reverse() }).backupDir, backupDir);
  assert.deepEqual(fs.readFileSync(manifestPath), manifestBytes);
  const manifest = JSON.parse(manifestBytes.toString());
  for (const [index, source] of manifest.sources.entries()) {
    for (const name of names) {
      const saved = path.join(backupDir, `source-${index}`, name);
      const file = path.join(source.dir, name);
      assert.deepEqual(fs.readFileSync(saved), original.get(file));
      fs.copyFileSync(saved, file);
      assert.deepEqual(fs.readFileSync(file), original.get(file));
    }
  }
});

// Exercise the actual main-process migration branches with synthetic folders, without loading Electron.
function runMainMigration(dir, legacy, fallback) {
  const main = fs.readFileSync(require.resolve('../main'), 'utf8').replace(/\r\n/g, '\n');
  const fallbackStart = main.indexOf('function migrateUserData(from, to) {');
  const fallbackEnd = main.indexOf('const USER_DATA_DIR =', fallbackStart);
  const siblingStart = main.indexOf('try {\n  if (process.env.TAKOV_USER_DATA) throw { skip: true };');
  const siblingEnd = main.indexOf("app.setPath('userData', USER_DATA_DIR);", siblingStart);
  for (const offset of [fallbackStart, fallbackEnd, siblingStart, siblingEnd]) assert.ok(offset >= 0);
  const errors = [];
  const context = {
    fs, path, USER_DATA_DIR: dir, legacyUserDataDir: legacy, USER_DATA_FALLBACK: fallback,
    USER_DATA_KEEP: ['settings.json', 'annotations.json', 'state.json', QUEST_INVENTORY_FILENAME],
    process: { env: {} }, appLog: (message) => { if (message.includes('失败')) errors.push(message); },
    console: { log() {}, error(...args) { errors.push(args.join(' ')); } },
  };
  vm.runInNewContext(main.slice(fallbackStart, fallbackEnd) + '\n' + main.slice(siblingStart, siblingEnd)
    + '\nmigrateUserData(USER_DATA_FALLBACK, USER_DATA_DIR);', context);
  assert.deepEqual(errors, []);
}

test('internal backup creates destination without settings and both real old migration branches still import original files', (t) => {
  const root = temp(t);
  for (const kind of ['sibling', 'appdata']) {
    const install = path.join(root, kind);
    fs.mkdirSync(install);
    const dir = path.join(install, 'Aquamap_data');
    const legacy = path.join(install, 'tarkov-offline-map-temp');
    const fallback = path.join(install, 'appdata');
    const source = kind === 'sibling' ? legacy : fallback;
    fs.mkdirSync(source);
    const names = ['settings.json', 'annotations.json', 'state.json'];
    for (const filename of names) fs.writeFileSync(path.join(source, filename), JSON.stringify({ file: filename }));
    fs.mkdirSync(path.join(source, 'backups'));
    fs.writeFileSync(path.join(source, 'backups', 'previous.json'), 'do not recursively copy');
    const store = createQuestInventoryStore(dir);
    const { backupDir } = store.prepare({ legacyUserDataDirs: [legacy, fallback] });
    assert.equal(backupDir, path.join(dir, 'backups', 'quest-inventory-v1'));
    assert.equal(fs.existsSync(dir), true);
    assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false);
    const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json')));
    assert.equal(manifest.sources[0].files['settings.json'], null);
    const index = kind === 'sibling' ? 1 : 2;
    const saved = path.join(backupDir, `source-${index}`);
    assert.deepEqual(fs.readdirSync(saved).sort(), names.sort());
    runMainMigration(dir, legacy, fallback);
    for (const filename of names) assert.deepEqual(fs.readFileSync(path.join(dir, filename)), fs.readFileSync(path.join(saved, filename)));
    assert.equal(fs.existsSync(path.join(dir, 'backups', 'previous.json')), false);
    assert.equal(store.prepare({ legacyUserDataDirs: [legacy, fallback] }).backupDir, backupDir);
    assert.deepEqual(fs.readdirSync(saved).sort(), names.sort());
  }
});

test('empty install publishes no backup marker and later creates a real original-byte backup', (t) => {
  const root = temp(t);
  const dir = path.join(root, 'Aquamap_data');
  const legacy = path.join(root, 'tarkov-offline-map-temp');
  const fallback = path.join(root, 'appdata');
  const store = createQuestInventoryStore(dir);
  assert.deepEqual(store.prepare({ legacyUserDataDirs: [legacy, fallback] }), { backupDir: null });
  assert.equal(fs.existsSync(dir), false);
  store.adjust({ mode: 'regular', itemId: 'one', delta: 1 });
  assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
  const original = Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
  fs.writeFileSync(path.join(dir, 'settings.json'), original);
  store.adjust({ mode: 'regular', itemId: 'one', delta: 1 });
  const { backupDir } = createQuestInventoryStore(dir).prepare({ legacyUserDataDirs: [legacy, fallback] });
  assert.deepEqual(fs.readFileSync(path.join(backupDir, 'source-0', 'settings.json')), original);
  assert.equal(isProtected(path.relative(root, path.join(backupDir, 'source-0', 'settings.json'))), true);
  assert.equal(isProtected(path.relative(root, `${backupDir}.tmp-example/source-0/settings.json`)), true);
});
test('backup failure and corrupted backup block inventory writes, preserve source bytes', (t) => {
  const dir = path.join(temp(t), 'profile');
  fs.mkdirSync(dir);
  const settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, 'original');
  const store = createQuestInventoryStore(dir);
  const backupDir = path.join(dir, 'backups', 'quest-inventory-v1');
  fs.mkdirSync(path.dirname(backupDir), { recursive: true });
  fs.writeFileSync(backupDir, 'obstacle');
  assert.throws(() => store.prepare());
  assert.throws(() => store.adjust({ mode: 'regular', itemId: 'a', delta: 1 }));
  assert.equal(fs.existsSync(path.join(dir, QUEST_INVENTORY_FILENAME)), false);
  assert.equal(fs.readFileSync(settings, 'utf8'), 'original');
  fs.unlinkSync(backupDir);
  store.prepare();
  fs.writeFileSync(path.join(backupDir, 'source-0', 'settings.json'), 'corrupted');
  assert.throws(() => store.prepare(), /checksum mismatch/);
  assert.throws(() => store.adjust({ mode: 'regular', itemId: 'a', delta: 1 }), /checksum mismatch/);
  assert.equal(fs.existsSync(path.join(dir, QUEST_INVENTORY_FILENAME)), false);
});

test('corrupt sidecar and invalid adjustments never overwrite existing bytes', (t) => {
  const dir = path.join(temp(t), 'profile');
  const store = createQuestInventoryStore(dir);
  store.adjust({ mode: 'regular', itemId: 'a', delta: 1 });
  const file = path.join(dir, QUEST_INVENTORY_FILENAME);
  for (const bytes of ['{bad', JSON.stringify({ version: 1, byMode: { regular: { a: -1 }, pve: {}, pvps: {} } }),
    JSON.stringify({ version: 2, byMode: { regular: { a: 1 }, pve: {}, pvps: {} } }),
    JSON.stringify({ version: 2, byMode: { regular: { a: { total: 1, fir: 2 } }, pve: {}, pvps: {} } }),
    '{"version":1,"byMode":{"regular":{"__proto__":1},"pve":{},"pvps":{}}}']) {
    fs.writeFileSync(file, bytes);
    assert.throws(() => store.read());
    assert.throws(() => store.prepare());
    assert.throws(() => store.adjust({ mode: 'regular', itemId: 'a', delta: 1 }));
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  }
  const valid = JSON.stringify(emptyQuestInventory());
  fs.writeFileSync(file, valid);
  for (const adjustment of [{ mode: 'invalid', itemId: 'a', delta: 1 }, { mode: 'regular', itemId: '__proto__', delta: 1 },
    { mode: 'regular', itemId: 'a', delta: 2 }, { mode: 'regular', itemId: 'a', delta: '1' }]) {
    assert.throws(() => store.adjust(adjustment));
    assert.equal(fs.readFileSync(file, 'utf8'), valid);
  }
});

test('failed atomic rename preserves the last successful sidecar and removes temporary file', (t) => {
  const dir = path.join(temp(t), 'profile');
  const store = createQuestInventoryStore(dir);
  store.adjust({ mode: 'regular', itemId: 'a', delta: 1 });
  const file = path.join(dir, QUEST_INVENTORY_FILENAME);
  const before = fs.readFileSync(file);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw new Error('simulated atomic rename failure');
    return rename(from, to);
  });
  assert.throws(() => store.adjust({ mode: 'regular', itemId: 'a', delta: 1 }), /atomic rename failure/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(dir), [QUEST_INVENTORY_FILENAME]);
});

test('real same-name battery requirements cover both IDs in regular, pve and pvps and count only unfinished IDs', () => {
  const dump = require('../data/requirements-dump.json');
  const quests = require('../data/quests-dump.json');
  const variants = quests.tasks.filter((task) => task.name === '电池换新');
  assert.equal(variants.length, 2);
  const itemId = variants[0].objectives.find((o) => o.type === 'giveItem').itemIds[0];
  const [first, second] = variants.map((task) => task.id);
  const inventory = emptyQuestInventory();
  inventory.byMode.regular[itemId] = { total: 1, fir: 1 };
  inventory.byMode.pve[itemId] = { total: 2, fir: 2 };
  inventory.byMode.pvps[itemId] = { total: 0, fir: 0 };
  for (const mode of ['regular', 'pve', 'pvps']) {
    const opts = projection(dump, quests.tasks, inventory, { itemId, mode });
    const batteryRows = (doneIds) => taskNeedSummaryFor({ ...opts, doneIds }).rows.filter((r) => r.name === '电池换新');
    assert.deepEqual(new Set(batteryRows([]).map((r) => r.questId)), new Set([first, second]));
    assert.deepEqual(batteryRows([first]).map((r) => r.questId), [second]);
    assert.deepEqual(batteryRows([first, second]), []);
    for (const questId of [first, second]) {
      assert.equal(questInventoryFor({ ...opts, questId }).items.find((r) => r.itemId === itemId).questCount, 1);
    }
  }
  const regular = taskNeedSummaryFor(projection(dump, quests.tasks, inventory, { mode: 'regular', itemId, doneIds: [first] }));
  const season = taskNeedSummaryFor(projection(dump, quests.tasks, inventory, { mode: 'pvps', itemId }));
  const pve = taskNeedSummaryFor(projection(dump, quests.tasks, inventory, { mode: 'pve', itemId, doneIds: [first, second] }));
  assert.equal(regular.rows.filter((r) => r.name === '电池换新').length, 1);
  assert.equal(season.rows.filter((r) => r.name === '电池换新').length, 2);
  assert.equal(pve.rows.filter((r) => r.name === '电池换新').length, 0);
  assert.equal(regular.held, 1);
  assert.equal(season.held, 0);
  assert.equal(pve.held, 2);
});

test('complete identical multi-to-multi groups assign each ID once, partial completion deducts exactly one row', () => {
  const tasks = ['one', 'two', 'three'].map((id) => makeTask(id, 'Same', 'a', 2));
  const dump = makeDump({ a: tasks.map(() => row('Same', 2)) });
  const inventory = emptyQuestInventory();
  inventory.byMode.regular.a = { total: 1, fir: 1 };
  const opts = projection(dump, tasks, inventory);
  for (let n = 0; n <= tasks.length; n++) {
    const doneIds = tasks.slice(0, n).map((t) => t.id);
    const summary = taskNeedSummaryFor({ ...opts, doneIds });
    assert.equal(summary.totalRequired, (tasks.length - n) * 2);
    assert.equal(summary.rows.length, tasks.length - n);
    assert.deepEqual(new Set(summary.rows.map((r) => r.questId)), new Set(tasks.slice(n).map((t) => t.id)));
    assert.equal(summary.remaining, Math.max(0, summary.totalRequired - 1));
    assert.equal(questInventoryFor({ ...opts, doneIds, questId: 'one' }).items[0].questCount, 2);
  }
});

test('incomplete and non-equivalent groups do not fabricate task IDs or double detail counts', () => {
  const tasks = ['one', 'two', 'three'].map((id) => makeTask(id, 'Same', 'a', 2));
  const twoRows = makeDump({ a: [row('Same', 2), row('Same', 2)] });
  const opts = projection(twoRows, tasks, undefined, { doneIds: ['one'] });
  assert.deepEqual(taskNeedSummaryFor(opts).rows.map((r) => r.questId), [undefined, undefined]);
  assert.equal(taskNeedSummaryFor(opts).totalRequired, 4);
  assert.equal(questInventoryFor({ ...opts, questId: 'two' }).items[0].questCount, 2);
  for (const differing of ['trader', 'fir', 'objective']) {
    const group = tasks.slice(0, 2).map((t) => ({ ...t, objectives: t.objectives.map((o) => ({ ...o })) }));
    if (differing === 'trader') group[1].trader = 'another';
    if (differing === 'fir') group[1].objectives[0].foundInRaid = true;
    if (differing === 'objective') group[1].objectives[0].optional = true;
    const result = taskNeedSummaryFor({ ...opts, tasks: group });
    assert.equal(result.totalRequired, 4);
    assert.deepEqual(result.rows.map((r) => r.questId), [undefined, undefined]);
  }
});

test('future source taskId wins over legacy name match and is passed through as questId', () => {
  const tasks = [makeTask('wrong', 'Same', 'a', 1)];
  const dump = makeDump({ a: [{ ...row('Same', 1), taskId: 'right' }] });
  assert.deepEqual(taskNeedSummaryFor(projection(dump, tasks, undefined, { doneIds: ['wrong'] })).rows.map((r) => r.questId), ['right']);
  assert.equal(taskNeedSummaryFor(projection(dump, tasks, undefined, { doneIds: ['right'] })).totalRequired, 0);
});

test('process exit before or after backup publish preserves original and restart verifies the first complete backup', (t) => {
  const root = temp(t);
  const modulePath = require.resolve('../src/quest-inventory');
  for (const phase of ['before', 'after']) {
    const dir = path.join(root, phase);
    fs.mkdirSync(dir);
    const source = path.join(dir, 'settings.json');
    const original = Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d, 0x0d, 0x0a]);
    fs.writeFileSync(source, original);
    const backupDir = path.join(dir, 'backups', 'quest-inventory-v1');
    const childScript = `
      const fs = require('node:fs');
      const { createQuestInventoryStore } = require(process.argv[1]);
      const [dir, backupDir, phase] = process.argv.slice(2);
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to === backupDir) {
          if (phase === 'after') rename(from, to);
          process.exit(73);
        }
        return rename(from, to);
      };
      createQuestInventoryStore(dir).prepare();`;
    assert.throws(() => execFileSync(process.execPath, ['-e', childScript, modulePath, dir, backupDir, phase]),
      (error) => error.status === 73);
    assert.deepEqual(fs.readFileSync(source), original);
    assert.equal(fs.existsSync(backupDir), phase === 'after');
    const store = createQuestInventoryStore(dir);
    assert.equal(store.prepare().backupDir, backupDir);
    const saved = path.join(backupDir, 'source-0', 'settings.json');
    assert.deepEqual(fs.readFileSync(saved), original);
    fs.writeFileSync(source, 'changed after first successful prepare');
    assert.equal(createQuestInventoryStore(dir).prepare().backupDir, backupDir);
    assert.deepEqual(fs.readFileSync(saved), original);
  }
});

test('moving a portable profile preserves its original backup and refuses a new unbacked legacy source', (t) => {
  const root = temp(t);
  const dir = path.join(root, 'original', 'Aquamap_data');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), 'first original');
  const initial = createQuestInventoryStore(dir).prepare();
  const originalManifest = fs.readFileSync(path.join(initial.backupDir, 'manifest.json'));
  fs.writeFileSync(path.join(dir, 'settings.json'), 'updated settings');
  const dest = path.join(root, 'moved', 'Aquamap_data');
  fs.mkdirSync(path.dirname(dest));
  fs.renameSync(dir, dest);
  const legacy = path.join(root, 'moved', 'tarkov-offline-map-temp');
  const store = createQuestInventoryStore(dest);
  const moved = store.prepare({ legacyUserDataDirs: [legacy] });
  assert.deepEqual(fs.readFileSync(path.join(moved.backupDir, 'manifest.json')), originalManifest);
  assert.equal(fs.readFileSync(path.join(moved.backupDir, 'source-0', 'settings.json'), 'utf8'), 'first original');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'settings.json'), 'unbacked legacy');
  assert.throws(() => store.prepare({ legacyUserDataDirs: [legacy] }), /Missing original inventory backup source/);
  assert.equal(fs.readFileSync(path.join(legacy, 'settings.json'), 'utf8'), 'unbacked legacy');
});

test('completion deduction is atomic, idempotent, mode-local and reversible by the amounts actually consumed', (t) => {
  const store = createQuestInventoryStore(temp(t));
  const tasks = [makeTask('one', 'One', 'a', 5)];
  const dump = makeDump({ a: [row('One', 5, false, 'one')] });
  store.applyDelta({ mode: 'pve', itemId: 'a', delta: 3 });
  store.applyDelta({ mode: 'regular', itemId: 'a', delta: 7 });
  const request = { mode: 'pve', before: [], after: ['one'], dump, tasks };
  assert.deepEqual(store.reconcileDone(request), [{ mode: 'pve', itemId: 'a', total: 0, fir: 0, held: 0 }]);
  assert.deepEqual(store.reconcileDone(request), []);
  assert.deepEqual(store.read().byMode.regular.a, { total: 7, fir: 0 });
  store.applyDelta({ mode: 'pve', itemId: 'a', delta: 1 });
  assert.deepEqual(store.reconcileDone({ ...request, before: ['one'], after: [] }), [{ mode: 'pve', itemId: 'a', total: 4, fir: 0, held: 4 }]);
  assert.deepEqual(store.reconcileDone({ ...request, before: ['one'], after: [] }), []);
});


test('v1 stock and completion ledger migrate on read without modifying original bytes, then write v2 and undo', t => {
  const dir = temp(t);
  const file = path.join(dir, QUEST_INVENTORY_FILENAME);
  const legacy = { version: 1, byMode: { regular: { a: 3 }, pve: {}, pvps: { a: 2 } },
    completed: { regular: { q: { a: 4 } }, pve: {}, pvps: {} } };
  const bytes = JSON.stringify(legacy);
  fs.writeFileSync(file, bytes);
  const store = createQuestInventoryStore(dir);
  assert.deepEqual(store.read().byMode.regular.a, { total: 3, fir: 3 });
  assert.deepEqual(store.read().completed.regular.q.a, { total: 4, fir: 4 });
  assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  assert.deepEqual(store.applyDelta({ mode: 'regular', itemId: 'a', delta: 2 }),
    { mode: 'regular', itemId: 'a', total: 5, fir: 3, held: 5 });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 2);
  assert.deepEqual(store.reconcileDone({ mode: 'regular', before: ['q'], after: [], tasks: [], dump: makeDump({}) }),
    [{ mode: 'regular', itemId: 'a', total: 9, fir: 7, held: 9 }]);
  assert.deepEqual(store.read().byMode.pvps.a, { total: 2, fir: 2 });
});

test('dual-count adjustments clamp safely and compare both expected counts atomically', t => {
  const store = createQuestInventoryStore(temp(t));
  const adjust = (delta, basis) => store.applyDelta({ mode: 'pve', itemId: 'a', delta, basis });
  assert.deepEqual(adjust(3, 'fir'), { mode: 'pve', itemId: 'a', total: 3, fir: 3, held: 3 });
  assert.deepEqual(adjust(4, 'total'), { mode: 'pve', itemId: 'a', total: 7, fir: 3, held: 7 });
  assert.deepEqual(adjust(-2, 'total'), { mode: 'pve', itemId: 'a', total: 5, fir: 3, held: 5 });
  assert.deepEqual(adjust(-9, 'fir'), { mode: 'pve', itemId: 'a', total: 2, fir: 0, held: 2 });
  store.setCounts({ mode: 'pve', rows: [{ itemId: 'a', total: 2, fir: 1, expected: { total: 2, fir: 0 } }] });
  assert.throws(() => store.setCounts({ mode: 'pve', rows: [
    { itemId: 'b', total: 3, fir: 1, expected: { total: 0, fir: 0 } },
    { itemId: 'a', total: 4, fir: 2, expected: { total: 2, fir: 0 } },
  ] }), /库存已变化/);
  assert.deepEqual(store.read().byMode.pve, { a: { total: 2, fir: 1 } });
  assert.throws(() => store.setCounts({ mode: 'pve', rows: [{ itemId: 'a', total: 0, fir: 1, expected: { total: 2, fir: 1 } }] }), /Invalid inventory row/);
  assert.deepEqual(adjust(-9, 'total'), { mode: 'pve', itemId: 'a', total: 0, fir: 0, held: 0 });
});

test('FIR shortage remains even with excess ordinary copies, completion and undo consume the exact split', t => {
  const tasks = [makeTask('ordinary', 'Ordinary', 'a', 4), makeTask('fir', 'FIR', 'a', 3)];
  const dump = makeDump({ a: [row('Ordinary', 4), row('FIR', 3, true)] });
  const store = createQuestInventoryStore(temp(t));
  const set = (total, fir, expected) => store.setCounts({ mode: 'regular', rows: [{ itemId: 'a', total, fir, expected }] });
  set(9, 2, { total: 0, fir: 0 });
  const opts = projection(dump, tasks, store.read());
  const summary = taskNeedSummaryFor(opts);
  assert.equal(summary.totalRequired, 7);
  assert.equal(summary.firRequired, 3);
  assert.equal(summary.remaining, 1);
  assert.equal(summary.firRemaining, 1);
  assert.deepEqual(remainingTaskNeedsFor(opts), [{ name: 'FIR', trader: 'Fence', count: 1, fir: true, questId: 'fir' }]);
  set(5, 3, { total: 9, fir: 2 });
  const request = { mode: 'regular', before: [], after: ['ordinary', 'fir'], dump, tasks };
  assert.deepEqual(store.reconcileDone(request), [{ mode: 'regular', itemId: 'a', total: 0, fir: 0, held: 0 }]);
  assert.deepEqual(store.read().completed.regular, { ordinary: { a: { total: 2, fir: 0 } }, fir: { a: { total: 3, fir: 3 } } });
  assert.deepEqual(store.reconcileDone({ ...request, before: ['ordinary', 'fir'], after: ['fir'] }), [{ mode: 'regular', itemId: 'a', total: 2, fir: 0, held: 2 }]);
  assert.deepEqual(store.reconcileDone({ ...request, before: ['fir'], after: [] }), [{ mode: 'regular', itemId: 'a', total: 5, fir: 3, held: 5 }]);
});


test('手动提交目标扣除对应收集需求，撤销恢复且批量/F3/卡片保持一致', () => {
  const tasks = [{ id:'q', name:'任务', objectives:[
    {id:'found',type:'findItem',itemIds:['a'],count:5},
    {id:'first',type:'giveItem',itemIds:['a'],count:2},
    {id:'second',type:'giveItem',itemIds:['a'],count:3},
    {id:'other',type:'giveItem',itemIds:['b'],count:1},
  ]}];
  const dump = makeDump({a:[row('任务',5,true,'q')],b:[row('任务',1,false,'q')]});
  const opts = projection(dump,tasks,undefined,{completedObjectives:['first','found']});
  assert.equal(taskNeedSummaryFor(opts).totalRequired,3);
  assert.equal(taskNeedSummaryFor(opts).firRequired,3);
  assert.equal(remainingTaskNeedsFor(opts)[0].count,3);
  const detail = questInventoryFor({ ...opts, questId: 'q' }).items.filter(line => line.itemId === 'a');
  assert.deepEqual(detail.map(line => [line.objectiveId, line.questCount, line.submitted, line.totalRequired]), [
    ['first', 2, true, 3], ['second', 3, false, 3],
  ]);
  assert.equal(new Set(detail.map(line => line.key)).size, 2);
  const undone = questInventoryFor({ ...opts, questId: 'q', completedObjectives: [] }).items.filter(line => line.itemId === 'a');
  assert.deepEqual(detail.map(line => line.key), undone.map(line => line.key));
  assert.ok(undone.every(line => !line.submitted && line.totalRequired === 5));
  const finished = questInventoryFor({ ...opts, questId: 'q', doneIds: ['q'] }).items;
  assert.ok(finished.every(line => line.submitted && !line.ready && line.totalRequired === 0));
  assert.deepEqual(allTaskNeedRowsFor(opts), {
    a:taskNeedSummaryFor(opts).rows, b:taskNeedSummaryFor({...opts,itemId:'b'}).rows,
  });
  assert.equal(taskNeedSummaryFor({...opts,completedObjectives:[]}).totalRequired,5);
  assert.equal(taskNeedSummaryFor({...opts,completedObjectives:['first','second']}).totalRequired,0);
  assert.equal(taskNeedSummaryFor({...opts,doneIds:['q']}).totalRequired,0);
});


test('同一物品的普通与带√目标各有稳定的行，提交只扣对应全局需求', () => {
  const tasks = [{ id: 'q', name: '混合', objectives: [
    { id: 'fir', type: 'giveItem', itemIds: ['a'], count: 2, foundInRaid: true },
    { id: 'plain', type: 'giveItem', itemIds: ['a'], count: 2 },
  ] }];
  const table = makeDump({ a: [row('混合', 2, false, 'q'), row('混合', 2, true, 'q')] });
  const inventory = emptyQuestInventory();
  inventory.byMode.regular.a = { total: 3, fir: 1 };
  const opts = projection(table, tasks, inventory, { questId: 'q' });
  const lines = questInventoryFor(opts).items;
  assert.equal(lines.length, 2);
  assert.equal(new Set(lines.map(line => line.key)).size, 2);
  const byObjective = new Map(lines.map(line => [line.objectiveId, line]));
  assert.equal(byObjective.get('fir').firOnly, true);
  assert.equal(byObjective.get('fir').ready, false);
  assert.equal(byObjective.get('plain').ready, true);
  const after = { ...opts, completedObjectives: ['plain'] };
  const summary = taskNeedSummaryFor(after);
  assert.equal(summary.totalRequired, 2);
  assert.equal(summary.firRemaining, 1);
  assert.equal(summary.remaining, 1);
  assert.deepEqual(questInventoryFor(after).items.map(line => line.key), lines.map(line => line.key));
  assert.equal(questInventoryFor(after).items.find(line => line.objectiveId === 'plain').submitted, true);
});

test('替代品共用一个提交目标，带√的可用库存可跨替代品累计', () => {
  const tasks = [{ id: 'q', name: '替代', objectives: [
    { id: 'pick-two', type: 'giveItem', itemIds: ['a', 'b', 'c'], count: 2 },
  ] }];
  const table = makeDump({ a: [row('替代', 2, true, 'q')], b: [row('替代', 2, true, 'q')] });
  const inventory = emptyQuestInventory();
  inventory.byMode.regular.a = { total: 3, fir: 1 };
  inventory.byMode.regular.b = { total: 3, fir: 0 };
  const opts = projection(table, tasks, inventory, { questId: 'q' });
  assert.ok(questInventoryFor(opts).items.every(line => !line.ready));
  inventory.byMode.regular.c = { total: 1, fir: 1 };
  const open = questInventoryFor(opts).items;
  assert.deepEqual(open.map(line => [line.itemId, line.objectiveId, line.questCount, line.ready]), [
    ['a', 'pick-two', 2, true], ['b', 'pick-two', 2, true],
  ]);
  const submitted = questInventoryFor({ ...opts, completedObjectives: ['pick-two'] }).items;
  assert.deepEqual(submitted.map(line => line.key), open.map(line => line.key));
  assert.ok(submitted.every(line => line.submitted && !line.ready && line.totalRequired === 0));
});

test('缺少目标 ID 的旧库存需求仍可计算就绪状态', () => {
  const inventory = emptyQuestInventory();
  inventory.byMode.regular.a = { total: 2, fir: 0 };
  const opts = projection(makeDump({ a: [row('旧任务', 2)] }), [makeTask('q', '旧任务', 'a', 2)], inventory, { questId: 'q' });
  const [line] = questInventoryFor(opts).items;
  assert.equal(line.objectiveId, null);
  assert.equal(line.ready, true);
  assert.equal(line.firOnly, false);
  const [done] = questInventoryFor({ ...opts, doneIds: ['q'] }).items;
  assert.equal(done.key, line.key);
  assert.ok(done.submitted && !done.ready);
});

test('旧目标缺 ID 时仍保留数量并计入同物品其余目标的已提交情况', () => {
  const tasks = [{ id: 'q', name: '旧任务', objectives: [
    { type: 'giveItem', itemIds: ['a'], count: 3 },
    { id: 'known', type: 'giveItem', itemIds: ['a'], count: 2 },
  ] }];
  const table = makeDump({ a: [row('旧任务', 5, false, 'q')] });
  const opts = projection(table, tasks, undefined, { questId: 'q', completedObjectives: ['known'] });
  assert.deepEqual(questInventoryFor(opts).items.map(line => [line.objectiveId, line.questCount, line.submitted]), [
    ['known', 2, true], [null, 3, false],
  ]);
  assert.equal(taskNeedSummaryFor(opts).totalRequired, 3);
});

test('一件部分上交同时减少所有替代品的缺口，且保留带√库存', () => {
  const tasks = [{ id: 'q', name: '替代', objectives: [
    { id: 'pick-two', type: 'giveItem', itemIds: ['a', 'b'], count: 2 },
  ] }];
  const table = makeDump({ a: [row('替代', 2, true, 'q')], b: [row('替代', 2, true, 'q')] });
  const inventory = emptyQuestInventory();
  inventory.byMode.regular.a = { total: 1, fir: 1 };
  const opts = projection(table, tasks, inventory, { questId: 'q' });
  assert.deepEqual(questInventoryFor(opts).items.map(line => [line.submittedCount, line.ready]), [[0, false], [0, false]]);
  const partial = { ...opts, submittedCounts: { 'pick-two': 1 } };
  assert.deepEqual(questInventoryFor(partial).items.map(line => [line.submittedCount, line.ready, line.totalRequired]), [[1, true, 1], [1, true, 1]]);
  assert.equal(taskNeedSummaryFor({ ...partial, itemId: 'a' }).remaining, 0);
  assert.equal(taskNeedSummaryFor({ ...partial, itemId: 'b' }).remaining, 1);
  assert.deepEqual(inventory.byMode.regular.a, { total: 1, fir: 1 });
  assert.ok(questInventoryFor({ ...partial, completedObjectives: ['pick-two'] }).items.every(line => line.submitted && line.submittedCount === 2));
});
