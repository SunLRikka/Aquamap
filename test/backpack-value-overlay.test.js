'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = readFileSync(path.join(__dirname, '../renderer/backpack-value-overlay.js'), 'utf8');
const css = readFileSync(path.join(__dirname, '../renderer/backpack-value-overlay.css'), 'utf8');

function element(tagName) {
  return {
    tagName, children: [], dataset: {}, style: {}, hidden: true, textContent: '', events: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(fragment) { this.children = [...fragment.children]; },
    addEventListener(name, listener) { this.events[name] = listener; },
  };
}

function setup(code = script) {
  const ids = Object.fromEntries(['panel', 'rows', 'scroll', 'empty', 'summary', 'dismiss',
    'unit-heading', 'total-heading', 'marks'].map(id => [id, element(id)]));
  const document = { ...element('document'), getElementById: id => ids[id], createElement: element, createDocumentFragment: () => element('fragment') };
  const calls = { dismissals: 0, unsubscribed: false, render: null };
  const window = { ...element('window'), api: {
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

test('格子层只显示有安全坐标的保留和低价标记，清理过期标记', () => {
  const gridScript = readFileSync(path.join(__dirname, '../renderer/backpack-value-grid.js'), 'utf8');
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
  assert.equal(keep.textContent, '◇');
  assert.equal(keep.style.left, '25%');
  assert.equal(low.textContent, '↓');
  render({ status: 'none' });
  assert.equal(ids.marks.children.length, 0);
});
