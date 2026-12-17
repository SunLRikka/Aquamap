require('../renderer/common/shot-recognition-panel');
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { buildEconIndex } = require('../src/econ-index');
const { recognizeStashText, recognizeStashImage, mergeStashResults } = require('../src/stash-shot');
const { detectStashRegions, detectStashSlots, detectFoundInRaid } = require('../src/stash-shot-roi');
const { createQuestInventoryStore, taskNeedSummaryFor } = require('../src/quest-inventory');
const { requiresFirOnly } = require('../src/stash-shot-needs');
const { loadStashItemIcon } = require('../src/stash-shot-icons');
const { filterHideoutNeeds, hideoutNeedsFor } = require('../src/ocr-needs');
const { recipeMode } = require('../src/game-mode');
const repo = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(repo, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const table = { a: [], b: [], c: [] };
const a = { id: 'a', name: '气体分析仪', w: 1, h: 1 }, b = { id: 'b', name: '电源线', w: 2, h: 1 }, c = { id: 'c', name: '其他分析仪', w: 1, h: 2 };
const byText = new Map([['气体分析仪', [a, a]], ['分析仪', [a, c]], ['电源线', [b]], ['卢布', [{ id: 'money', name: '卢布' }]]]);

test('OCR 行匹配：重复格累加、堆叠明示数量、拒绝模糊/重名和非任务物品', () => {
  const result = recognizeStashText('气体分析仪\n气体分析仪\n电源线 × 3\n分析仪\n气体\n卢布\n50/60\n电源线 × 0', byText, table);
  assert.deepEqual(result.matched.map(({ itemId, count }) => [itemId, count]), [['a', 2], ['b', 3]]);
  assert.deepEqual(result.unresolved.map(row => row.reason), ['重名', '未识别', '未识别', '未识别']);
});

test('本地实际 PaddleOCR 合成截图输出回归：仓库物品中文名、重复格、乘号、字母数字混排', () => {
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  const requirements = require('../data/requirements-dump.json').modes.regular;
  // 2026-12-11：仓库网格合成截图由内置 PaddleOCR 实测输出如下。
  const sample = '气体分析仪\n气体分析仪\n盐水溶液\n电源线×3\nZB-014钥匙\n仓库\n';
  const result = recognizeStashText(sample, byText, requirements);
  assert.deepEqual(result.matched.map(({ name, count }) => [name, count]), [
    ['气体分析仪', 2], ['盐水溶液', 1], ['电源线', 3], ['ZB-014钥匙', 1],
  ]);
});

// Build a small synthetic inventory inside a full-size game image. Actual
// geometry detection is exercised, including a rotated multi-cell item.
function gridImage() {
  const width = 2560, height = 1440, pixels = Buffer.alloc(width * height * 4);
  const x = 691, y = 145, cell = 84, cols = 4, rows = 2;
  const set = (xx, yy, [r, g, b]) => {
    const at = (yy * width + xx) * 4;
    pixels[at] = b; pixels[at + 1] = g; pixels[at + 2] = r; pixels[at + 3] = 255;
  };
  const horizontal = (from, to, yy, color) => { for (let xx = from; xx <= to; xx++) set(xx, yy, color); };
  const vertical = (from, to, xx, color) => { for (let yy = from; yy <= to; yy++) set(xx, yy, color); };
  const gold = [231, 201, 97], blue = [73, 81, 84];
  const left = x - 6, right = x + cols * cell + 5, top = y - 35, bottom = y + rows * cell + 6;
  for (const yy of [top, bottom]) horizontal(left, right, yy, gold);
  for (const xx of [left, right]) vertical(top, bottom, xx, gold);
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 1 && c === 2) continue; // the rotated 1×2 power cord
      horizontal(x + c * cell, x + (c + 1) * cell - 1, y + r * cell, blue);
    }
  }
  for (let c = 0; c <= cols; c++) vertical(y, y + rows * cell, x + c * cell, blue);
  return { width, height, pixels, x, y, cell, cols, rows };
}

function mockOCR(image, box, labels) {
  const c = Math.floor((box.x - image.x + 2) / image.cell);
  const r = Math.round((box.y - image.y) / image.cell);
  assert.ok(c >= 0 && c < image.cols && r >= 0 && r < image.rows);
  assert.ok(box.x + box.w <= image.x + image.cols * image.cell + 2);
  assert.ok(box.y + box.h <= image.y + image.rows * image.cell);
  return labels[`${c},${r}`] || '';
}
const sampleLabels = { '0,0': '气体分析仪', '1,0': '气体分析仪', '2,0': '电源线×3' };

test('纯 ROI / 占格：只读容器标签，识别重复格与旋转物品，拒绝尺寸冲突和非仓库截图', async () => {
  const image = gridImage();
  const regions = detectStashRegions(image);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].kind, 'container');
  assert.deepEqual([regions[0].x, regions[0].y, regions[0].cols, regions[0].rows], [image.x, image.y, 4, 2]);
  const slots = detectStashSlots(image, regions[0]);
  assert.ok(slots.some(slot => slot.cols === 1 && slot.rows === 2));
  const result = await recognizeStashImage({ ...image, byText, taskItems: table,
    ocrBox: async box => mockOCR(image, box, { ...sampleLabels, '3,0': '电源线' }) });
  assert.deepEqual(result.matched.map(({ itemId, count }) => [itemId, count]), [['a', 2], ['b', 3]]);
  assert.ok(result.unresolved.some(item => item.reason === '占格不符'));
  for (const input of [{ ...image, roiMode: 'stash' }, { ...image, pixels: Buffer.alloc(image.pixels.length) }]) {
    const skipped = await recognizeStashImage({ ...input, byText, taskItems: table, ocrBox: () => assert.fail('no OCR outside ROI') });
    assert.equal(skipped.matched.length, 0);
    assert.equal(skipped.regions.length, 0);
    assert.match(skipped.unresolved[0].reason, /未检测到/);
  }
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-stash-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createQuestInventoryStore(dir), changed = [], calls = [];
  const frame = { url: 'app://renderer/map.html' }, sender = { mainFrame: frame };
  const event = { sender, senderFrame: frame }, image = gridImage();
  const stat = file => ['fixture.png', 'other.png'].includes(file) ? { mtimeMs: file === 'fixture.png' ? 1 : 2 } : fs.statSync(file);
  store.applyDelta({ mode: 'pve', itemId: 'a', delta: 1 });
  store.applyDelta({ mode: 'regular', itemId: 'b', delta: 10 });
  const context = vm.createContext({ ...require('../src/stash-assets'), URL, mainWin: { isDestroyed: () => false, webContents: sender }, bigmapWin: null, INVENTORY_MODES: ['pve', 'pvps', 'regular'], currentGameMode: () => context.mode,
    mode: 'pve', settings: { quests: {} }, ocrScanEntries: new Set(), questShot: null, appLog() {}, scanProgressReporter: () => () => {},
    detachQuestShot: () => { const shot = context.questShot; context.questShot = null; return { shot }; }, disposeScanCapture: async () => {}, dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['fixture.png'] }) }, ensureNeedsIndex() {}, ensureEconIndex: () => true, recipeMode,
    reqDump: { modes: { pve: table, regular: table } }, econByText: byText, econById: new Map([[a.id, a], [b.id, b], [c.id, c]]), hideoutNeedIndex: new Map(),
    fs: { ...fs, promises: { ...fs.promises, stat: async file => stat(file) } }, path, DATA_DIR: path.join(repo, 'data'), readScanImage: () => ({ isEmpty: () => false, getSize: () => ({ width: image.width, height: image.height }), toBitmap: () => image.pixels }),
    runOcrFile: async (file, box) => { calls.push({ file, box }); return mockOCR(image, box, file === 'other.png' ? { '0,0': '气体分析仪', '2,0': '电源线×4' } : sampleLabels); }, recognizeStashImage, mergeStashResults,
    questInventoryStore: store, notifyInventoryChanged: change => changed.push(change),
    inventoryDoneIds: () => [], inventoryCompletedObjectives: () => new Set(), ensureQuestTasks: () => [], effectiveHideoutLevels: () => ({}),
    taskNeedSummaryFor, requiresFirOnly, filterHideoutNeeds, hideoutNeedsFor, loadStashItemIcon,
  });
  vm.runInContext(main.slice(main.indexOf('function inventorySubmittedCounts('), main.indexOf('function readQuestInventory(')), context);
  vm.runInContext(main.slice(main.indexOf('let stashPreview = null;'), main.indexOf('function reconcileQuestInventoryProgress(')), context);
  const preview = (request = {}) => context.previewStashShot(event, { mode: 'pve', ...request });
  const confirm = rows => context.confirmStashShot(event, { mode: 'pve', rows });
  const startSession = () => {
    context.questShot = { mode: 'stash', files: [{name: 'first.png', path: 'fixture.png'}, {name: 'second.png', path: 'other.png'}] };
    context.owner = sender;
    vm.runInContext('stashShotOwner = owner', context);
  };
  return { context, store, changed, calls, preview, confirm, startSession, event };
}

const compact = rows => JSON.parse(JSON.stringify(rows.map(({ itemId, count, expected, previousHeld }) => [itemId, count, expected, previousHeld])));

test('实际 IPC 处理函数和临时库存：预览只读、核对绝对持有量、通知、不会重复提交或跨模式写入', async t => {
  const f = fixture(t);
  const preview = await f.preview();
  assert.deepEqual(compact(preview.rows), [['a', 2, { total: 1, fir: 0 }, 1], ['b', 3, { total: 0, fir: 0 }, 0]]);
  assert.deepEqual(f.store.read().byMode.pve, { a: { total: 1, fir: 0 } });
  assert.throws(() => f.confirm([{ itemId: 'c', total: 1, fir: 0 }]), /未知仓库物品/);
  f.context.mode = 'regular';
  assert.throws(() => f.confirm([{ itemId: 'a', total: 2, fir: 0 }]), /mode has changed/);
  f.context.mode = 'pve';
  f.confirm([{ itemId: 'a', total: 4, fir: 1 }, { itemId: 'b', total: 3, fir: 0 }]);
  assert.deepEqual(f.store.read().byMode.pve, { a: { total: 4, fir: 1 }, b: { total: 3, fir: 0 } });
  assert.deepEqual(f.store.read().byMode.regular, { b: { total: 10, fir: 0 } });
  assert.deepEqual(f.changed, [{ mode: 'pve', itemId: 'a', total: 4, fir: 1, held: 4 }, { mode: 'pve', itemId: 'b', total: 3, fir: 0, held: 3 }]);
  assert.throws(() => f.confirm([{ itemId: 'a', total: 4, fir: 1 }]), /预览已失效/);
});

test('预览后并发修改，整批拒绝，取消选图、OCR 错误及未知 sender 可恢复', async t => {
  const f = fixture(t);
  f.context.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  assert.equal(await f.preview(), null);
  f.context.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['fixture.png'] });
  const original = f.context.runOcrFile;
  f.context.runOcrFile = async () => { throw new Error('OCR test failure'); };
  await assert.rejects(f.preview(), /OCR test failure/);
  f.context.runOcrFile = original;
  await assert.rejects(f.context.previewStashShot({ sender: {}, senderFrame: {} }, { mode: 'pve' }), /Invalid inventory sender/);
  await f.preview();
  f.store.applyDelta({ mode: 'pve', itemId: 'b', delta: 1 });
  assert.throws(() => f.confirm([{ itemId: 'a', total: 4, fir: 1 }, { itemId: 'b', total: 3, fir: 0 }]), /库存已变化/);
  assert.deepEqual(f.store.read().byMode.pve, { a: { total: 1, fir: 0 }, b: { total: 1, fir: 0 } });
  assert.equal(f.changed.length, 0);
  await f.preview();
  assert.throws(() => f.confirm([{ itemId: 'a', total: 1, fir: 0 }, { itemId: 'a', total: 2, fir: 0 }]), /Invalid inventory row/);
});

test('会话选择文件、ROI 和无法对齐的多截图保守合并，拒绝重复 ID 和会话外文件', async t => {
  const f = fixture(t);
  await assert.rejects(f.preview({ screenshotIds: ['first.png'] }), /会话已失效/);
  f.startSession();
  f.context.dialog.showOpenDialog = async () => assert.fail('session selection must not open file picker');
  await assert.rejects(f.preview({ screenshotIds: ['first.png', 'first.png'] }), /无效截图选择/);
  await assert.rejects(f.preview({ screenshotIds: ['unknown.png'] }), /没有选中的文件/);
  await assert.rejects(f.preview({ roiMode: 'invalid', screenshotIds: ['first.png'] }), /无效仓库识别区域/);
  const result = await f.preview({ roiMode: 'container', screenshotIds: ['first.png', 'second.png'] });
  assert.deepEqual(compact(result.rows), [['a', 2, { total: 1, fir: 0 }, 1], ['b', 4, { total: 0, fir: 0 }, 0]]);
  assert.equal(result.images, 2);
  assert.deepEqual(new Set(f.calls.map(call => call.file)), new Set(['fixture.png', 'other.png']));
  f.calls.length = 0;
  await assert.rejects(f.preview({ screenshotIds: ['first.png'] }), /会话已失效/);
  f.startSession();
  const rejectedRegion = await f.preview({ roiMode: 'stash', screenshotIds: ['first.png'] });
  assert.equal(rejectedRegion.rows.length, 0);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.store.read().byMode.pve.a, { total: 1, fir: 0 });
});

test('并行预览互斥，并发切换模式拒绝旧预览', async t => {
  const f = fixture(t);
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const original = f.context.runOcrFile;
  f.context.runOcrFile = async (...args) => { entered(); await waiting; return original(...args); };
  const pending = f.preview();
  await started;
  await assert.rejects(f.preview(), /正在识别/);
  f.context.mode = 'regular';
  release();
  await assert.rejects(pending, /游戏模式已切换/);
  f.context.mode = 'pve';
  assert.throws(() => f.confirm([{ itemId: 'a', total: 1, fir: 0 }]), /预览已失效/);
});

test('主窗口 UI 生命周期、采集和确认的 preload 入口已接通', () => {
  const preload = fs.readFileSync(path.join(repo, 'preload.js'), 'utf8');
  const html = fs.readFileSync(path.join(repo, 'renderer/map.html'), 'utf8');
  const renderer = fs.readFileSync(path.join(repo, 'renderer/map.js'), 'utf8');
  const ui = fs.readFileSync(path.join(repo, 'renderer/common/stash-shot-ui.js'), 'utf8');
  assert.match(main, /ipcMain.handle\('quest-inventory:stash-preview', previewStashShot\)/);
  assert.match(main, /ipcMain.handle\('quest-inventory:stash-confirm', confirmStashShot\)/);
  assert.match(preload, /questInventoryStashPreview:.*roiMode.*screenshotIds.*quest-inventory:stash-preview/);
  assert.match(preload, /questInventoryStashConfirm:.*quest-inventory:stash-confirm/);
  for (const id of ['qs-tab-stash', 'stash-shot-pick', 'stash-shot-confirm', 'stash-shot-panel']) assert.ok(html.includes('id="' + id + '"'));
  assert.match(html, /common\/stash-shot-ui\.js/);
  assert.match(html, /common\/stash-shot-ui\.css/);
  assert.match(renderer, /AquaStashShotUI\??\.wire/);
  assert.match(renderer, /stash\.activate\(/);
  assert.match(renderer, /stash\?\.deactivate\(/);
  for (const [method, channel] of [['stashShotStart', 'start'], ['stashShotStop', 'stop'], ['stashShotState', 'state'], ['stashShotRemove', 'remove'], ['onStashShotFile', 'file']]) {
    assert.ok(preload.includes(method) && preload.includes('stash-shot:' + channel));
    assert.ok(ui.includes('api.' + method));
  }
  assert.match(ui, /await api\.questInventoryStashPreview/);
  assert.match(ui, /await api\.questInventoryStashConfirm/);
});

// Compact connected DOM double: exercise the independent UI without opening a
// system window or invoking an actual capture session.
class Element {
  constructor(tag, doc) {
    this.tagName = tag; this.ownerDocument = doc; this.children = [];
    this.listeners = new Map(); this.attrs = new Map(); this.className = '';
    this.classList = { toggle: (name, on) => {
      const set = new Set(this.className.split(' ').filter(Boolean));
      if (on) set.add(name); else set.delete(name);
      this.className = [...set].join(' ');
    } };
  }
  get parentElement() { return this.parent; }
  append(...nodes) { for (const n of nodes) { n.remove(); n.parent = this; this.children.push(n); } }
  prepend(n) { n.remove(); n.parent = this; this.children.unshift(n); }
  before(n) { const p = this.parent, i = p.children.indexOf(this); n.remove(); p.children.splice(i, 0, n); n.parent = p; }
  after(n) { const p = this.parent, i = p.children.indexOf(this); n.remove(); p.children.splice(i + 1, 0, n); n.parent = p; }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; } }
  replaceChildren(...nodes) { for (const n of [...this.children]) n.remove(); this.append(...nodes); }
  setAttribute(name, value) { this.attrs.set(name, value); }
  addEventListener(type, cb) { this.listeners.set(type, cb); }
  dispatch(type) { if (!this.disabled) return this.listeners.get(type)?.({ target: this }); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const matches = node => selector.split(',').some(s => s.startsWith('#') ? node.id === s.slice(1)
      : s.startsWith('.') ? node.className.split(' ').includes(s.slice(1)) : node.tagName === s);
    return this.children.flatMap(n => [...(matches(n) ? [n] : []), ...n.querySelectorAll(selector)]);
  }
}

function uiFixture() {
  const doc = { createElement: tag => new Element(tag, doc) };
  const make = (tag, id, parent) => { const node = doc.createElement(tag); if (id) node.id = id; parent.append(node); return node; };
  const panel = doc.createElement('div');
  make('p', '', panel);
  const actions = make('div', '', panel), pick = make('button', 'stash-shot-pick', actions);
  const rows = make('div', 'stash-shot-rows', panel), review = make('details', 'stash-shot-unresolved', panel);
  make('summary', '', review); make('pre', '', review);
  make('div', 'stash-shot-status', panel);
  const footer = make('div', '', panel), confirm = make('button', 'stash-shot-confirm', footer);
  return { panel, pick, rows, confirm };
}

test('仓库 UI：自动收图可选择，手选保留，数量编辑、选中状态和确认写入同步', async () => {
  const { wire } = require('../renderer/common/stash-shot-ui');
  const { panel, pick, rows, confirm } = uiFixture();
  const requests = [], confirmed = [];
  let listener, stopped = 0, unsubscribed = 0, imported = 0;
  const api = {
    stashShotState: async () => ({ active: false, files: [] }),
    stashShotStart: async () => ({ active: true, files: [{ name: 'first.png' }] }),
    importQuestShots: async () => { imported++; listener({ name: 'import-1.jpg' }); },
    stashShotStop: async () => { stopped++; return { active: false, files: [] }; },
    stashShotRemove: async () => ({ active: true, files: [] }),
    onStashShotFile: cb => { listener = cb; return () => { unsubscribed++; }; },
    questInventoryStashPreview: async req => {
      requests.push(req);
      return { mode: 'pve', rows: [
        { itemId: 'a', name: '分析仪', count: 2, foundInRaidCount: 1, expected: { total: 1, fir: 0 }, iconUrl: 'app://data/item-icons/a-icon.webp' },
        { itemId: 'b', name: '电源线', count: 1, expected: { total: 3, fir: 0 } },
        { itemId: 'c', name: '货币', count: 10, expected: { total: 0, fir: 0 }, quantityUncertain: true },
      ], unresolved: [] };
    },
    questInventoryStashConfirm: async req => { confirmed.push(req); return req.rows; },
  };
  const { createScanJobs } = require('../renderer/common/ocr-scan-jobs');
  let seq = 0;
  const jobs = createScanJobs({ makeId: () => 'stash-' + (++seq) });
  const closeCalls = [];
  const state = wire({ api, panel, jobs, getMode: () => 'pve', onSubmitted: () => state.deactivate(),
    async onConfirmed(result) {
      assert.equal(rows.children.length, 0);
      assert.equal(confirm.disabled, true);
      assert.equal(await state.deactivate(), true);
      closeCalls.push(result);
    } });
  await state.activate();
  listener({ name: 'second.png' });
  const fileTiles = panel.querySelectorAll('.stash-shot-file');
  assert.equal(fileTiles.length, 2);
  const fileToggle = fileTiles[1].querySelector('input'); fileToggle.checked = false; fileToggle.dispatch('change');
  const scan = panel.querySelectorAll('button').find(btn => btn.textContent === '开始识别');
  // The fake DOM doesn't initialize select.value automatically.
  panel.querySelector('select').value = 'container';
  await scan.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests[0], { mode: 'pve', roiMode: 'container', requestId: 'stash-1', screenshotIds: ['first.png'] });
  assert.equal(rows.querySelectorAll('.stash-shot-card').length, 0);
  assert.equal(confirmed.length, 0);
  await state.activate();
  assert.equal(state.openReview(jobs.get('stash')), true);
  jobs.clear('stash');
  const cards = rows.querySelectorAll('.stash-shot-card');
  assert.equal(cards.length, 3);
  assert.equal(cards[0].querySelector('img').src, 'app://data/item-icons/a-icon.webp');
  assert.deepEqual(cards.map(card => card.querySelectorAll('input')[0].checked), [true, false, false]);
  const value = cards[0].querySelectorAll('input')[1]; value.value = '4'; value.dispatch('input');
  assert.equal(cards[0].querySelector('.stash-shot-delta').textContent, '+3');
  await confirm.dispatch('click');
  assert.deepEqual(confirmed[0], { mode: 'pve', rows: [{ itemId: 'a', total: 4, fir: 1 }] });
  assert.equal(closeCalls.length, 1);
  assert.equal(closeCalls[0].mode, 'pve');
  assert.equal(closeCalls[0].count, 1);
  await state.activate();
  await pick.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(imported, 1);
  assert.equal(requests.length, 1);
  await scan.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests[1], { mode: 'pve', roiMode: 'container', requestId: 'stash-2', screenshotIds: ['first.png', 'import-1.jpg'] });
  assert.equal(await state.deactivate(), true);
  assert.equal(stopped, 0); assert.equal(unsubscribed, 2);
  assert.equal(rows.children.length, 0);
});

test('堆叠计数须从自身格读取，拒绝耐久格式，匹配行保留待人工确认标记及离线图标', async () => {
  const image = gridImage(), ammo = { id: 'ammo', name: '弹药', types: ['ammo'], w: 1, h: 1, icon: 'ammo-icon.webp' };
  const index = new Map([['弹药', [ammo]]]);
  const result = await recognizeStashImage({ ...image, byText: index, taskItems: { ammo: [] },
    ocrBox: async box => {
      const cellX = Math.round((box.x - image.x) / image.cell);
      const cellY = Math.floor((box.y - image.y + 3) / image.cell);
      if (cellY !== 0 || cellX > 1) return '';
      if (box.y > image.y + 40) return cellX === 0 ? '1000000' : '3/3';
      return '弹药';
    } });
  assert.deepEqual(result.matched.map(row => [row.itemId, row.count, row.quantityUncertain, row.iconUrl]), [['ammo', 1000001, true, 'app://data/item-icons/ammo-icon.webp']]);
  assert.ok(result.unresolved.some(row => row.reason === '堆叠数量未确认'));
});


test('货币与无关、自定义标签静默跳过，简称严格映射', async () => {
  const image = gridImage();
  const currency = { id: 'money', name: '卢布', nameEn: 'Roubles', w: 1, h: 1 };
  const fish = { id: 'fish', name: 'Humpback鲑鱼罐头', nameEn: 'Can of humpback salmon', w: 1, h: 1 };
  const result = await recognizeStashImage({ ...image,
    byText: new Map([['卢布', [currency]], ['细鳞大马哈鱼罐头', [fish]]]), taskItems: { money: [] },
    ocrBox: async box => mockOCR(image, box, { '0,0': '卢布', '1,0': '细鳞大马哈', '3,0': '我的自定义标签' }) });
  assert.deepEqual(result.matched.map(row => [row.itemId, row.count]), [['fish', 1]]);
  assert.deepEqual(result.unresolved, []);
});

test('连续滚动同一格只计一次、另一个相同物品仍累加', () => {
  const cell = 10, top = 0, x = 100, w = 100;
  const pixels = Array.from({ length: 170 }, (_, y) => Array.from({ length: 30 }, (_, c) => (Math.imul(y + 1, 97) ^ Math.imul(c + 9, 41) ^ Math.imul(y * c + 5, 117)) & 255));
  const make = (offset, ys) => ({ regions: [{ kind: 'stash' }], scroll: { cell, x, w, top, phase: 0, rows: pixels.slice(offset, offset + 100) }, occurrences: ys.map(y => ({ itemId: 'med', name: '一堆药', count: 1, labels: ['药'], box: { x, y, w: cell, h: cell } })), matched: [{ itemId: 'med', count: ys.length }], unresolved: [] });
  const first = make(0, [20, 50, 80]), second = make(50, [0, 30, 70]);
  first.occurrences[0].foundInRaid = true;
  second.occurrences[0].foundInRaid = true;
  second.occurrences[2].foundInRaid = true;
  const merged = mergeStashResults([first, second, second]);
  assert.deepEqual(merged.matched.map(row => [row.itemId, row.count, row.foundInRaidCount]), [['med', 4, 3]]);
  assert.deepEqual(merged.unresolved, []);
});

// Colors sampled from the bundled game inventory grid assets. Check all three
// model IDs, including the two tints absent from the latest five screenshots.
test('相同火药简称按占格和蓝绿红背景独立区分型号', async () => {
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  const cases = [
    [[25, 37, 43], '590c5a7286f7747884343aea'],
    [[25, 32, 19], '5d6fc78386f77449d825f9dc'],
    [[51, 29, 26], '5d6fc87386f77449db3db94e'],
  ];
  for (const [[r, g, b], itemId] of cases) {
    const image = gridImage();
    for (let y = image.y + 4; y < image.y + 16; y++) for (let x = image.x + image.cell * 2 + 4; x < image.x + image.cell * 2 + 24; x++) {
      const p = (y * image.width + x) * 4;
      image.pixels[p] = b; image.pixels[p + 1] = g; image.pixels[p + 2] = r;
    }
    const result = await recognizeStashImage({ ...image, byText, taskItems: {}, ocrBox: async box => mockOCR(image, box, { '2,0': '火药' }) });
    assert.deepEqual(result.matched.map(row => [row.itemId, row.count]), [[itemId, 1]]);
    assert.deepEqual(result.unresolved, []);
  }
});

test('重名且同占格的炖牛肉罐头按图标主体区分大小', async () => {
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  const image = gridImage();
  for (let y = image.y + 25; y < image.y + 71; y++) for (let x = image.x + image.cell + 17; x < image.x + image.cell + 68; x++) {
    const p = (y * image.width + x) * 4;
    image.pixels[p] = 100; image.pixels[p + 1] = 87; image.pixels[p + 2] = 53;
  }
  const result = await recognizeStashImage({ ...image, byText, taskItems: {}, ocrBox: async box => mockOCR(image, box, { '0,0': '炖牛肉罐头', '1,0': '炖牛肉罐头' }) });
  assert.deepEqual(result.matched.map(row => [row.itemId, row.count]), [['57347d7224597744596b4e72', 1], ['57347da92459774491567cf5', 1]]);
  assert.deepEqual(result.unresolved, []);
});


function drawFirBadge(image, slot, color, lineOffset = 0) {
  // Render a circle and two tick strokes independently of the detector's template.
  const distance = (x, y, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - ax - dx * t, y - ay - dy * t);
  };
  for (let y = 0; y < 16; y++) for (let x = 0; x < 18; x++) {
    const ring = Math.abs(Math.hypot(x - 7.5, y - 7.5) - 6);
    const tick = Math.min(distance(x, y, 5, 7, 8, 10), distance(x, y, 8, 10, 15, 2));
    const opacity = Math.max(0, Math.min(1, 1.7 - Math.min(ring, tick)));
    const i = ((slot.y + slot.h - 18 + lineOffset + y) * image.width + slot.x + slot.w - 20 + x) * 4;
    for (let c = 0; c < 3; c++) image.pixels[i + c] = Math.round(color[2 - c] * opacity);
  }
}

test('白色和金色 FIR 逐物品检测，旋转多格只计一次，汇总总数与带√数量', async () => {
  const image = gridImage();
  const region = detectStashRegions(image)[0];
  const slots = detectStashSlots(image, region);
  const first = slots.find(s => s.x === image.x && s.y === image.y);
  const second = slots.find(s => s.x === image.x + image.cell && s.y === image.y);
  const rotated = slots.find(s => s.rows === 2);
  drawFirBadge(image, first, [178, 185, 190]);
  drawFirBadge(image, rotated, [215, 178, 82]);
  // A bright corner without the ring/tick must not be treated as FIR.
  for (let y = second.y + second.h - 18; y < second.y + second.h - 4; y++) {
    const i = (y * image.width + second.x + second.w - 16) * 4;
    image.pixels.fill(220, i, i + 12 * 4);
  }
  assert.equal(detectFoundInRaid(image, first, region.cell), true);
  assert.equal(detectFoundInRaid(image, second, region.cell), false);
  assert.equal(detectFoundInRaid(image, rotated, region.cell), true);
  const result = await recognizeStashImage({ ...image, byText, taskItems: table, ocrBox: async box => mockOCR(image, box, sampleLabels) });
  assert.deepEqual(result.matched.map(r => [r.itemId, r.count, r.foundInRaidCount]), [['a', 2, 1], ['b', 3, 3]]);
  assert.deepEqual(result.occurrences.map(r => r.foundInRaid), [true, false, true]);
});

test('右下角数字上方的白色、金色及锁定暗色 FIR，数字和锁图案本身不判 FIR', () => {
  const image = gridImage();
  const slots = [0, 1, 2, 3].map(col => ({ x: image.x + col * image.cell, y: image.y, w: image.cell, h: image.cell }));
  // Render 60/60 as independently drawn bitmap glyphs, including the slash.
  const digits = ['111001001111101111', '111101101101101111', '001001010010100100', '111001001111101111', '111101101101101111'];
  function counter(slot) {
    for (let i = 0; i < digits.length; i++) for (let y = 0; y < 6; y++) for (let x = 0; x < 3; x++) {
      if (digits[i][y * 3 + x] !== '1') continue;
      for (let xx = 0; xx < 2; xx++) for (let yy = 0; yy < 2; yy++) {
        const at = ((slot.y + slot.h - 14 + y * 2 + yy) * image.width + slot.x + slot.w - 39 + i * 7 + x * 2 + xx) * 4;
        image.pixels[at] = 25; image.pixels[at + 1] = 55; image.pixels[at + 2] = 220;
      }
    }
  }
  for (const slot of slots) counter(slot);
  drawFirBadge(image, slots[0], [178, 185, 190], -17);
  drawFirBadge(image, slots[1], [215, 178, 82], -17);
  drawFirBadge(image, slots[2], [112, 118, 124], -17);
  // Plain padlock above the counter: rectangular body and arched shackle.
  const locked = slots[3];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 15; x++) {
    const body = y >= 7 && x >= 2 && x <= 13;
    const arch = y < 8 && Math.abs(Math.hypot(x - 7.5, y - 7.5) - 5) < 1.4;
    if (!body && !arch) continue;
    const at = ((locked.y + locked.h - 35 + y) * image.width + locked.x + locked.w - 19 + x) * 4;
    image.pixels.fill(180, at, at + 3);
  }
  assert.deepEqual(slots.map(slot => detectFoundInRaid(image, slot, image.cell)), [true, true, true, false]);
});

test('由已匹配的纹理校准滚动条，跨空白重叠继续去重，不能仅靠滚动条推断', () => {
  const { scrollShift } = require('../src/stash-shot-scroll');
  const cell = 84, x = 100, w = 840, top = 0;
  const pixels = Array.from({ length: 1176 }, (_, y) => Array.from({ length: 30 }, (_, c) =>
    y >= 550 && y < 800 ? 12 : (Math.imul(y + 1, 97) ^ Math.imul(c + 9, 41) ^ Math.imul(y * c + 5, 117)) & 255));
  const make = (offset, ys, length = 168) => ({ regions: [{ kind: 'stash' }],
    scroll: { cell, x, w, top, phase: 0, rows: pixels.slice(offset, offset + 504), thumb: { start: offset / 3, length } },
    occurrences: ys.map(y => ({ itemId: 'bottle', name: '瓶', count: 1, foundInRaid: true, box: { x, y, w: cell, h: cell } })),
    matched: [{ itemId: 'bottle', count: ys.length, foundInRaidCount: ys.length }], unresolved: [] });
  const first = make(0, [84, 336]), second = make(252, [84]), third = make(672, [168]);
  assert.equal(scrollShift(first.scroll, second.scroll), 252);
  assert.equal(scrollShift(second.scroll, third.scroll), null);
  assert.equal(scrollShift(second.scroll, third.scroll, 3), 420);
  assert.deepEqual(mergeStashResults([first, second, third]).matched.map(r => [r.count, r.foundInRaidCount]), [[3, 3]]);
  assert.deepEqual(mergeStashResults([second, third]).matched.map(r => r.count), [1]);
  const resized = make(672, [168], 182);
  assert.equal(scrollShift(second.scroll, resized.scroll, 3), null);
  const unrelated = { ...third.scroll, rows: third.scroll.rows.map(row => row.map(value => 255 - value)) };
  assert.equal(scrollShift(second.scroll, unrelated, 3), null);
});

test('仓库底边越出视口、以及多格物品底边仅部分完整时不进入 OCR', () => {
  const image = gridImage();
  const region = { ...detectStashRegions(image)[0], kind: 'stash', viewTop: image.y, viewBottom: image.y + image.cell * 2 - 2 };
  const slots = detectStashSlots(image, region);
  assert.ok(slots.length > 0);
  assert.ok(slots.every(s => s.y + s.h <= region.viewBottom));
  // Make a two-column item at the bottom but omit one part of its lower divider.
  const right = image.x + image.cell, bottom = image.y + 2 * image.cell;
  for (let y = image.y + image.cell + 4; y < bottom - 4; y++) image.pixels.fill(0, (y * image.width + right) * 4, (y * image.width + right + 1) * 4);
  for (let x = right + 4; x < right + image.cell - 4; x++) image.pixels.fill(0, (bottom * image.width + x) * 4, (bottom * image.width + x + 1) * 4);
  region.viewBottom = bottom;
  assert.ok(!detectStashSlots(image, region).some(s => s.x === image.x && s.y === image.y + image.cell));
});

test('无法对齐时 FIR 与总数各取最大，并与容器累计', () => {
  const make = (kind, count, foundInRaidCount) => ({ regions: [{ kind }], matched: [{ itemId: 'a', count, foundInRaidCount }] });
  const merged = mergeStashResults([make('stash', 7, 0), make('stash', 4, 4), make('container', 2, 1), make('container', 3, 0)]);
  assert.deepEqual(merged.matched.map(r => [r.count, r.foundInRaidCount]), [[10, 5]]);
});

test('独立 UI 智能、带√及全部同步口径，保留库存下降和堆叠保护', async () => {
  const { wire } = require('../renderer/common/stash-shot-ui');
  const { panel, pick, rows, confirm } = uiFixture();
  const submitted = [];
  const api = {
    stashShotState: async () => ({ active: true, files: [{ name: 'first.png' }] }),
    onStashShotFile: () => () => {},
    questInventoryStashPreview: async () => ({ mode: 'pve', rows: [
      { itemId: 'a', name: 'A', count: 5, foundInRaidCount: 2, requiresFirOnly: true, expected: { total: 3, fir: 3 } },
      { itemId: 'b', name: 'B', count: 4, foundInRaidCount: 1, expected: { total: 2, fir: 0 } },
      { itemId: 'c', name: 'C', count: 7, foundInRaidCount: 4, quantityUncertain: true },
      { itemId: 'd', name: 'D', count: 2, foundInRaidCount: 0, requiresFirOnly: true, expected: { total: 0, fir: 0 } },
    ] }),
    questInventoryStashConfirm: async req => { submitted.push(req); },
  };
  const { createScanJobs } = require('../renderer/common/ocr-scan-jobs');
  const jobs = createScanJobs({ makeId: () => 'stash-1' });
  const state = wire({ api, panel, jobs, getMode: () => 'pve' });
  await state.activate();
  await panel.querySelectorAll('button').find(btn => btn.textContent === '开始识别').dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.openReview(jobs.get('stash')), true);
  const select = panel.querySelector('.stash-shot-count-mode');
  const values = () => rows.querySelectorAll('.stash-shot-card').map(card => {
    const [checked, input, fir] = card.querySelectorAll('input');
    return [Number(input.value), Number(fir.value), checked.checked];
  });
  assert.equal(select.value, 'smart');
  assert.deepEqual(values(), [[5, 2, false], [4, 1, true], [7, 4, false], [2, 0, false]]);
  select.value = 'fir'; select.dispatch('change');
  assert.deepEqual(values(), [[5, 2, false], [4, 1, true], [7, 4, false], [2, 0, false]]);
  assert.equal(confirm.disabled, false);
  const [, total, fir] = rows.querySelectorAll('.stash-shot-card')[1].querySelectorAll('input');
  fir.value = '5'; fir.dispatch('input');
  assert.equal(confirm.disabled, true);
  total.value = '6'; total.dispatch('input');
  select.value = 'all'; select.dispatch('change');
  assert.deepEqual(values(), [[5, 2, false], [6, 5, true], [7, 4, false], [2, 0, true]]);
  await confirm.dispatch('click');
  assert.deepEqual(submitted[0].rows, [{ itemId: 'b', total: 6, fir: 5 }, { itemId: 'd', total: 2, fir: 0 }]);
});

test('对齐相邻截图的完整威士忌格只清理同一物品和位置的残缺框', () => {
  const cell = 10, x = 100, w = 100, top = 0;
  const pixels = Array.from({ length: 160 }, (_, y) => Array.from({ length: 30 }, (_, c) => (Math.imul(y + 1, 97) ^ Math.imul(c + 9, 41) ^ Math.imul(y * c + 5, 117)) & 255));
  const make = offset => ({ regions: [{ kind: 'stash' }], scroll: { cell, x, w, top, phase: 0, rows: pixels.slice(offset, offset + 100) }, occurrences: [], matched: [], unresolved: [] });
  const first = make(0), second = make(50);
  first.occurrences.push({ itemId: 'whisky', name: '威士忌', count: 1, foundInRaid: true, box: { x, y: 60, w: 10, h: 20 } });
  const clipped = { reason: '占格不符', text: '威士忌', partialIds: ['whisky'], box: { x, y: 10, w: 10, h: 10 } };
  const other = { ...clipped, box: { ...clipped.box, x: x + 30 } };
  const ambiguous = { ...clipped, partialIds: ['whisky', 'other'] };
  second.unresolved.push(clipped, other, ambiguous);
  const merged = mergeStashResults([first, second]);
  assert.deepEqual(merged.matched.map(row => [row.itemId, row.count, row.foundInRaidCount]), [['whisky', 1, 1]]);
  assert.deepEqual(new Set(merged.unresolved), new Set([other, ambiguous]));
  assert.equal(mergeStashResults([second]).unresolved.length, 3);
});

test('仓库物品图案的错位蓝灰像素不切断两格物品，相邻真分隔线仍有效', () => {
  const image = gridImage();
  const { x, y, cell, cols, rows, width, pixels } = image;
  const itemLeft = x + 2 * cell;
  const rowLine = y + cell;
  for (let i = 7; i < cell - 7; i++) {
    const yy = rowLine - 3 + i % 7;
    const start = (yy * width + itemLeft + i) * 4;
    pixels.set([84, 81, 73, 255], start);
  }
  const region = { kind: 'stash', x, y, cell, cols, rows, viewTop: y, viewBottom: y + rows * cell };
  const slots = detectStashSlots(image, region);
  assert.deepEqual(slots.filter(s => s.x === itemLeft).map(({ y, cols, rows }) => [y, cols, rows]), [[y, 1, 2]]);
  assert.equal(slots.filter(s => s.x === x + cell).length, 2);
});

test('本地图标索引覆盖全部有素材的重名候选，不限任务需求、配色数量和占格', () => {
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  const assets = new Set(fs.readdirSync(path.join(repo, 'data', 'item-icons')));
  const expected = new Set();
  for (const group of byText.values()) {
    if (new Set(group.map(item => item.id)).size < 2) continue;
    for (const { id, grid, icon } of group) {
      if ([grid, icon, `${id}_grid.webp`, `${id}_icon.webp`, `${id}-grid.webp`, `${id}-icon.webp`].some(name => assets.has(name))) expected.add(id);
    }
  }
  const index = require('../src/stash-shot-icon-index.json');
  assert.deepEqual(new Set(Object.keys(index)), expected, '更新物品快照后请运行 node tools/stash-shot-regression.js --write-icon-index');
  for (const id of expected) for (const shape of ['grid', 'icon']) {
    const icon = loadStashItemIcon({ id }, shape);
    assert.ok(icon && icon.width <= 20 && icon.height <= 20, `${id}/${shape}`);
  }
});

test('图标索引区分同名同格候选，缺少判别证据时仍需人工核对', async () => {
  const { matchStashItemIcon } = require('../src/stash-shot-icons');
  const candidates = [{ id: '5913877a86f774432f15d444' }, { id: '62987e26a77ec735f90a2995' }];
  const source = loadStashItemIcon(candidates[0]);
  assert.equal(source.pixels.length, source.width * source.height * 4);
  assert.equal(loadStashItemIcon({ id: 'missing' }), null);
  const slot = { x: 0, y: 0, w: source.width, h: source.height };
  assert.equal(await matchStashItemIcon(source, slot, candidates), candidates[0]);
  assert.equal(await matchStashItemIcon(source, slot, candidates, () => source), null);
  assert.equal(await matchStashItemIcon(source, slot, candidates, ({ id }) => id === candidates[0].id ? source : null), null);
  const gunpowder = loadStashItemIcon({ id: '590c5a7286f7747884343aea' });
  assert.equal(gunpowder.height / gunpowder.width, 2);
});

test('任务专用 questItem 不进入仓库数量或同名候选', async () => {
  const marked = { id: 'quest-flag', name: '任务专用甲', questItem: true, w: 1, h: 1 };
  const typed = { id: 'quest-type', name: '任务专用乙', types: ['questItem'], w: 1, h: 1 };
  const normal = { id: 'normal', name: '普通物品', w: 1, h: 1 };
  const taskItems = Object.fromEntries([marked, typed, normal].map(item => [item.id, []]));
  const index = new Map([[marked.name, [marked]], [typed.name, [typed]], [normal.name, [normal]], ['同名', [normal, marked]]]);
  const text = recognizeStashText([marked.name, typed.name, normal.name, '同名'].join('\n'), index, taskItems);
  assert.deepEqual(text.matched.map(row => [row.itemId, row.count]), [[normal.id, 2]]);
  assert.deepEqual(text.unresolved, []);
  const image = gridImage();
  const labels = { '0,0': marked.name, '1,0': typed.name, '3,0': normal.name, '0,1': '同名' };
  const result = await recognizeStashImage({ ...image, byText: index, taskItems, ocrBox: box => mockOCR(image, box, labels) });
  assert.deepEqual(result.matched.map(row => [row.itemId, row.count]), [[normal.id, 2]]);
  assert.deepEqual(result.unresolved, []);
});

for (const [label, id] of [
  ['电路板', '590a3b0486f7743954552bdb'],
  ['注射器', '5d1b3f2d86f774253763b735'],
  ['U盘', null],
]) {
  test(`真实词库短名和本地图标回归 · ${label}`, async () => {
    const { byText } = buildEconIndex(require('../data/economy-dump.json'));
    const { itemsForLabel } = require('../src/stash-shot');
    const { matchStashItemIcon } = require('../src/stash-shot-icons');
    const candidates = itemsForLabel(byText, label);
    assert.equal(candidates.length, 2);
    assert.ok(candidates.every(item => item.w === 1 && item.h === 1));
    const reference = loadStashItemIcon(candidates.find(item => item.id === id) || candidates[0]);
    const slot = { x: 0, y: 0, w: reference.width, h: reference.height };
    const matched = await matchStashItemIcon(reference, slot, candidates);
    // 两种 U 盘的图案相同。词库没有专用库存证据时不能靠图标猜是哪一种。
    assert.equal(matched?.id ?? null, id);
  });
}

test('防撕布为横向 2×1，深色纹理不会生成中间分隔线', () => {
  const { byText } = buildEconIndex(require('../data/economy-dump.json'));
  const { itemsForLabel } = require('../src/stash-shot');
  const [ripstop] = itemsForLabel(byText, '防撕布');
  assert.equal(ripstop.id, '5e2af4a786f7746d3f3c3400');
  assert.deepEqual([ripstop.w, ripstop.h], [2, 1]);
  const image = gridImage();
  const { x, y, cell, rows, cols, pixels, width } = image;
  const divider = x + cell;
  for (let dy = 1; dy < cell; dy++) {
    const at = ((y + dy) * width + divider) * 4;
    pixels.fill(0, at, at + 4);
    // The real fabric texture spends about two thirds of its height on one x.
    const offset = dy % 6 < 4 ? -2 : 2;
    const darkArt = ((y + dy) * width + divider + offset) * 4;
    pixels.set([92, 84, 80, 255], darkArt);
  }
  for (const kind of ['stash', 'container']) {
    const slots = detectStashSlots(image, { kind, x, y, cell, cols, rows, viewTop: y, viewBottom: y + rows * cell });
    const first = slots.find(slot => slot.x === x && slot.y === y);
    assert.deepEqual([first.cols, first.rows], [ripstop.w, ripstop.h], kind);
    assert.equal(slots.filter(slot => slot.y === y + cell && slot.x <= divider).length, 2, kind);
  }
});
