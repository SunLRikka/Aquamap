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
    tagName, children: [], dataset: {}, hidden: true, textContent: '', events: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(fragment) { this.children = [...fragment.children]; },
    addEventListener(name, listener) { this.events[name] = listener; },
  };
}

test('overlay renders scoped sources and review reasons safely, and uses the two preload APIs', () => {
  const ids = Object.fromEntries(['panel', 'rows', 'scroll', 'empty', 'summary', 'dismiss'].map(id => [id, element(id)]));
  const document = { ...element('document'), getElementById: id => ids[id], createElement: element, createDocumentFragment: () => element('fragment') };
  let render, dismissals = 0, unsubscribed = false;
  const window = { ...element('window'), api: {
    onBackpackValue(callback) { render = callback; return () => { unsubscribed = true; }; },
    dismissBackpackValue() { dismissals++; },
  } };
  vm.runInNewContext(script, { window, document });
  render({ status: 'stash' });
  assert.equal(ids.panel.hidden, true);
  render({ status: 'inventory', threshold: 10000, totals: { knownValue: 1234, unresolvedRows: 1, keepRows: 1, lowRows: 1 }, rows: [{
    name: '<b>样本</b>', source: 'right', container: 'pockets', width: 1, height: 1, count: 1,
    fir: 'confirmed', iconUrl: 'app://data/item-icons/blocked.png', advice: 'review', reasons: ['报价未确认'],
  }, {
    name: '保留项', source: 'backpack', width: 2, height: 1, advice: 'keep',
    reasons: ['任务缺口', '藏身处缺口', '需要战局中获取（√未确认）'],
  }, {
    name: '低价项', source: 'rig', width: 1, height: 1, advice: 'low', totalPrice: 1200, perSlot: 1200,
  }] });
  assert.equal(ids.panel.hidden, false);
  assert.match(ids.summary.textContent, /1,234.*10,000.*1 项低单格价.*1 项建议保留.*1 项待确认/);
  const [item, size, , , decision] = ids.rows.children[0].children;
  assert.deepEqual(item.children.map(child => child.tagName), ['div']);
  assert.equal(item.children[0].children[0].textContent, '<b>样本</b>');
  assert.equal(item.children[0].children[1].textContent, '右侧物资 · 口袋 · √');
  assert.equal(size.textContent, '1×1');
  assert.equal(decision.children[0].textContent, '待确认');
  assert.equal(decision.children[1].textContent, '报价未确认');
  const [review, keep, low] = ids.rows.children;
  assert.equal(review.dataset.advice, 'review');
  assert.equal(keep.children[4].children[0].textContent, '任务/藏身处需求 · 建议保留');
  assert.equal(keep.children[4].children[1].textContent, '需要战局中获取（√未确认）');
  assert.equal(low.dataset.advice, 'low');
  assert.equal(low.children[4].children[0].textContent, '低单格价');
  assert.ok(css.includes('tr[data-advice="low"] { background: #321b25'));
  assert.ok(css.includes('tr[data-advice="low"] .numeric { color: #ff939a'));
  ids.dismiss.events.click();
  assert.equal(ids.panel.hidden, true);
  render({ status: 'inventory', rows: [] });
  assert.equal(ids.empty.hidden, false);
  document.events.keydown({ key: 'Escape' });
  assert.equal(dismissals, 2);
  window.events.unload();
  assert.equal(unsubscribed, true);
});
