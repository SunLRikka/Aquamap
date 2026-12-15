'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../renderer/backpack-value-overlay.js'), 'utf8');
const css = readFileSync(path.join(__dirname, '../renderer/backpack-value-overlay.css'), 'utf8');
const gridScript = readFileSync(path.join(__dirname, '../renderer/backpack-value-grid.js'), 'utf8');
const gridCss = readFileSync(path.join(__dirname, '../renderer/backpack-value-grid.css'), 'utf8');

function element(tagName) {
  return {
    tagName, children: [], dataset: {}, style: {}, hidden: true, textContent: '', events: {},
    append(...nodes) { this.children.push(...nodes); },
    setAttribute(name, value) { this[name] = value; },
    get lastElementChild() { return this.children.at(-1); },
    replaceChildren(fragment) { this.children = [...fragment.children]; },
    addEventListener(name, listener) { this.events[name] = listener; },
  };
}

function setup(code = script, storage = new Map()) {
  const ids = Object.fromEntries(['panel', 'rows', 'scroll', 'empty', 'summary', 'dismiss',
    'unit-heading', 'total-heading', 'cell-heading', 'sort-unit', 'sort-total', 'sort-cell', 'marks'].map(id => [id, element(id)]));
  for (const id of ['sort-unit', 'sort-total', 'sort-cell']) ids[id].append(element('span'));
  ids['cell-heading'].hidden = false;
  const document = { ...element('document'), getElementById: id => ids[id], createElement: element, createDocumentFragment: () => element('fragment') };
  const calls = { dismissals: 0, unsubscribed: false, render: null };
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const window = { ...element('window'), localStorage, api: {
    onBackpackValue(callback) { calls.render = callback; return () => { calls.unsubscribed = true; }; },
    dismissBackpackValue() { calls.dismissals++; },
  } };
  vm.runInNewContext(code, { window, document });
  return { window, document, ids, calls, render: calls.render };
}

test('背包 HUD 安全渲染，未知项沉底并可关闭', () => {
  const { window, document, ids, calls, render } = setup();
  render({ status: 'stash' });
  assert.equal(ids.panel.hidden, true);
  render({ status: 'inventory', threshold: 10000, totals: { knownValue: 1234, unresolvedRows: 1, keepRows: 1, lowRows: 1 }, rows: [{
    name: '<b>样本</b>', source: 'right', container: 'pockets', width: 1, height: 1, count: 1,
    fir: 'confirmed', iconUrl: 'app://data/item-icons/blocked.png', advice: 'review', reasons: ['报价未确认'],
  }, {
    itemId: 'keep', name: '保留项', source: 'backpack', width: 2, height: 1, advice: 'keep', firPending: true,
    reasons: ['任务缺口', '藏身处缺口'], requirements: [{ kind: 'task', text: '交付任务', count: 3, fir: true }],
  }, {
    itemId: 'low', name: '低价项', source: 'rig', width: 1, height: 1, advice: 'low', totalPrice: 1200, perSlot: 1200,
  }] });
  assert.equal(ids.panel.hidden, false);
  assert.match(ids.summary.textContent, /1,234.*10,000.*1 项低单格价.*1 项建议保留.*1 项待确认/);
  const [keep, low, review] = ids.rows.children;
  const [item, size, , , , decision] = review.children;
  assert.deepEqual(item.children.map(child => child.tagName), ['div']);
  assert.equal(item.children[0].children[0].textContent, '<b>样本</b>');
  assert.equal(item.children[0].children[1].textContent, '右侧物资 · 口袋 · √');
  assert.equal(size.textContent, '1×1');
  assert.equal(decision.children[0].textContent, '待确认');
  assert.equal(decision.children[1].textContent, '报价未确认');
  const detail = keep.children[5].children[0];
  assert.equal(detail.tagName, 'details');
  assert.equal(detail.children[0].textContent, '任务/藏身处需求（确认√中…）');
  assert.equal(detail.children[0].title, '交付任务 ×3 · 需√');
  assert.equal(detail.children[1].children[0].textContent, '交付任务 ×3 · 需√');
  assert.equal(low.dataset.advice, 'low');
  assert.equal(low.children[5].children[0].textContent, '低单格价');
  assert.ok(css.includes('#b8423b'));
  ids.dismiss.events.click();
  assert.equal(ids.panel.hidden, true);
  render({ status: 'inventory', rows: [] });
  assert.equal(ids.empty.hidden, false);
  document.events.keydown({ key: 'Escape' });
  assert.equal(calls.dismissals, 2);
  window.events.unload();
  assert.equal(calls.unsubscribed, true);
});

test('独立隐藏价格列、来源和需求详情，应用显示缩放', () => {
  const { ids, render } = setup();
  render({ status: 'inventory', display: { backpackHudShowUnitPrice: false, backpackHudShowTotalPrice: false,
    backpackHudShowSource: false, backpackHudShowNeeds: false, backpackHudScale: 1.25 }, rows: [{
    itemId: 'valid', name: '物品', source: 'rig', advice: 'keep', reasons: ['任务缺口'],
    requirements: [{ text: '任务', count: 1, fir: true }],
  }] });
  assert.equal(ids['unit-heading'].hidden, true);
  assert.equal(ids['total-heading'].hidden, true);
  assert.equal(ids.panel.style.zoom, 1.25);
  const [item, , , decision] = ids.rows.children[0].children;
  assert.equal(item.children[0].children.length, 1);
  assert.equal(decision.children[0].textContent, '建议保留');
});

test('格子层只显示有安全坐标的标记，清理过期标记', () => {
  const { ids, render } = setup(gridScript);
  const goodBox = { x: 100, y: 100, w: 102, h: 80 };
  render({ status: 'inventory', imageSize: { width: 800, height: 600 }, rows: [
    { itemId: 'x', bounds: goodBox, advice: 'keep', firPending: true },
    { itemId: 'y', bounds: goodBox, advice: 'low' },
    { itemId: 'z', bounds: { ...goodBox, x: 700 }, advice: 'keep' },
    { itemId: 'a', bounds: goodBox, advice: 'review' },
    { itemId: null, bounds: goodBox, advice: 'low' },
  ] });
  const [keep, low] = ids.marks.children;
  assert.equal(ids.marks.children.length, 2);
  assert.equal(keep.dataset.advice, 'keep');
  assert.equal(low.dataset.advice, 'low');
  render({ status: 'none' });
  assert.equal(ids.marks.children.length, 0);
});


test('三个价格列对有报价的物品统一排序，无价项始终沉底', () => {
  const { ids, render } = setup();
  const entry = (name, unitPrice, totalPrice, perSlot, advice = 'value') => ({ itemId: name, name, unitPrice, totalPrice, perSlot, advice });
  const rows = [entry('A', 10, 90, 25), entry('保留甲', 100, 100, 100, 'keep'),
    entry('待确认', null, null, null, 'review'), entry('B', 40, 45, 30),
    entry('保留乙', 1, 1, 1, 'keep'), entry('C', 20, 50, 10)];
  const titles = () => ids.rows.children.map(row => row.children[0].children.at(-1).children[0].textContent);
  render({ status: 'inventory', rows });
  for (const [kind, names] of [['unit', ['A', 'C', 'B']], ['total', ['B', 'C', 'A']], ['cell', ['C', 'A', 'B']]]) {
    const button = ids[`sort-${kind}`], heading = ids[`${kind}-heading`];
    button.events.click();
    assert.equal(heading['aria-sort'], 'ascending');
    assert.equal(button.lastElementChild.textContent, '↑');
    assert.deepEqual(titles(), ['保留乙', ...names, '保留甲', '待确认']);
    button.events.click();
    assert.equal(heading['aria-sort'], 'descending');
    assert.deepEqual(titles(), ['保留甲', ...names.toReversed(), '保留乙', '待确认']);
  }
});

test('重开窗口恢复排序列和方向，临时隐藏价格列后也可恢复', () => {
  const storage = new Map();
  const payload = { status: 'inventory', rows: [
    { itemId: 'low', name: '低', unitPrice: 1 },
    { itemId: 'high', name: '高', unitPrice: 10 },
  ] };
  const first = setup(script, storage);
  first.render(payload);
  first.ids['sort-unit'].events.click();
  first.ids['sort-unit'].events.click();

  const { ids, render } = setup(script, storage);
  const titles = () => ids.rows.children.map(row => row.children[0].children.at(-1).children[0].textContent);
  render(payload);
  assert.equal(ids['unit-heading']['aria-sort'], 'descending');
  assert.deepEqual(titles(), ['高', '低']);
  render({ ...payload, display: { backpackHudShowUnitPrice: false } });
  assert.equal(ids['unit-heading']['aria-sort'], 'none');
  assert.deepEqual(titles(), ['低', '高']);
  render(payload);
  assert.equal(ids['unit-heading']['aria-sort'], 'descending');
  assert.deepEqual(titles(), ['高', '低']);
});

test('HUD 缩放随窗口尺寸更新，新增装备槽来源显示中文名', () => {
  const { window, ids, render } = setup();
  window.innerWidth = 544;
  window.innerHeight = 335;
  const equipment = Object.entries({ earpiece: '耳机', headwear: '头部装备', faceCover: '面罩', armband: '袖标',
    armor: '护甲', eyewear: '眼镜', dogtag: '狗牌' });
  render({ status: 'inventory', rows: equipment.map(([container]) => ({ itemId: container, source: 'equipment', container })),
    display: { backpackHudScale: 1.25 } });
  assert.equal(ids.panel.style.zoom, 1.25);
  assert.deepEqual(ids.rows.children.map(row => row.children[0].children[0].children[1].textContent), equipment.map(([, label]) => label));
  window.innerWidth = 680;
  window.innerHeight = 335;
  window.events.resize();
  assert.equal(ids.panel.style.zoom, 1.25 * Math.sqrt(1.25));
  window.innerHeight = 500;
  window.events.resize();
  assert.ok(ids.panel.style.zoom > 1.25 * Math.sqrt(1.25));
});

test('格子直标按物品边缘绘制内框，保留保护优先级且不写入格内字符', () => {
  const { ids, render, window } = setup(gridScript);
  window.devicePixelRatio = 1.25;
  const bounds = { x: 200, y: 150, w: 100, h: 50 };
  render({ status: 'inventory', imageSize: { width: 800, height: 500 },
    gridLayout: { offset: { x: 105, y: 20 } }, display: { backpackIgnoreInsured: true }, rows: [
    { itemId: 'insured', bounds, advice: 'low', insured: true },
    { itemId: 'low', bounds, advice: 'low' },
    { itemId: 'keep', bounds, advice: 'keep', conversionHint: { extraPerSlot: 20 } },
    { itemId: 'high', bounds, advice: 'value' },
    { itemId: 'conversion', bounds, advice: 'low', conversionHint: { extraPerSlot: 20 } },
    { itemId: 'review', bounds, advice: 'review' },
    { itemId: 'offscreen', bounds: { ...bounds, x: 750 }, advice: 'value' },
  ] });
  assert.deepEqual(ids.marks.children.map(mark => mark.dataset.advice), ['low', 'keep', 'value', 'conversion']);
  for (const mark of ids.marks.children) {
    assert.equal(mark.textContent, '');
    assert.deepEqual(mark.style, { left: '244px', top: '136px', width: '80px', height: '40px',
      boxShadow: 'inset 0 0 0 1.6px var(--frame)' });
  }
  assert.match(gridCss, /pointer-events: none/);
});

test('数值 HUD 标题栏可拖动，关闭按钮可点击', () => {
  assert.match(css, /header\s*\{[^}]*-webkit-app-region:\s*drag;/);
  assert.match(css, /#dismiss\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  const { calls, ids } = setup();
  ids.dismiss.events.click();
  assert.equal(calls.dismissals, 1);
});

test('动画帧暂停时两个背包浮层仍应用最终 FIR，迟到帧不覆盖新结果', () => {
  for (const code of [script, gridScript]) {
    const { window, ids, render } = setup(code);
    const frames = [], timeouts = [];
    window.requestAnimationFrame = callback => frames.push(callback);
    window.setTimeout = callback => timeouts.push(callback);
    window.clearTimeout = () => {};
    const before = { status: 'inventory', phase: 'provisional', imageSize: { width: 800, height: 600 },
      rows: [{ itemId: 'keep', bounds: { x: 100, y: 100, w: 102, h: 80 }, advice: 'keep', firPending: true }] };
    render(before);
    render({ ...before, phase: 'final', rows: [] });
    const layer = code === script ? ids.rows : ids.marks;
    assert.equal(layer.children.length, 1);
    timeouts.shift()();
    assert.equal(layer.children.length, 0);
    render(before);
    while (frames.length) frames.shift()();
    assert.equal(layer.children.length, 1);
  }
});

test('购买价格紧邻估值显示，独立标示跳蚤解锁与商人任务购买条件', () => {
  const { ids, calls } = setup();
  calls.render({ status: 'inventory', rows: [{ itemId: 'id', totalPrice: 42000, perSlot: 42000, priceSource: 'trader',
    purchaseQuotes: [
      { source: 'flea', name: '跳蚤购入', price: 62000, state: 'locked', reason: '需 Lv25' },
      { source: 'flea', name: '跳蚤购入', price: 62000, state: 'unknown', reason: 'Lv25 可购' },
      { source: 'flea', name: '跳蚤购入', price: 62000, state: 'available', reason: '' },
      { name: '俄商购入', price: 48000, state: 'unknown', reason: '购买条件待确认' },
    ] }] });
  const price = ids.rows.children[0].children[3];
  assert.equal(price.textContent, '₽42,000');
  assert.deepEqual(price.children.map(node => [node.textContent, node.dataset.state, node.title]), [
    ['商人', undefined, undefined],
    ['跳蚤购入 ₽62,000 · 需 Lv25', 'locked', '需 Lv25'],
    ['跳蚤购入 ₽62,000 · Lv25 可购', 'unknown', 'Lv25 可购'],
    ['跳蚤购入 ₽62,000', 'available', undefined],
    ['俄商购入 ₽48,000 · 待确认', 'unknown', '购买条件待确认'],
  ]);
});
