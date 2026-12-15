/**
 * 钥匙详情的「打开中文 Wiki」按钮。
 *
 * 用户原话（2026-11-11）："也加一个打开中午wiki的按钮"（= 中文 wiki）。
 * 物品详情一直有这个按钮，钥匙详情漏了 —— 这是补上那一个。
 *
 * 这里守四件事：
 *  1. 钥匙详情里真有这个按钮，而且用的是 `k.id`（不是名字：中文名拿去当 URL 会 404）；
 *  2. URL 和物品详情同一条规则（`https://www.eftarkov.com/item/<id>`），两边别各写一套；
 *  3. 走 `data-act="open-url"` 的 document 委托 —— 详情是 innerHTML 整块换的，
 *     单独绑 addEventListener 会在下一次重画后失效；
 *  4. 不写死任何 id（数据换了按钮还得对）。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const SRC = read('renderer', 'library.js');

/** 取某个函数体（到下一个顶层 function 为止） */
function fnBody(name) {
  const at = SRC.indexOf('function ' + name + '(');
  assert.ok(at > 0, '找不到 ' + name);
  const next = SRC.indexOf('\nfunction ', at + 10);
  return SRC.slice(at, next > 0 ? next : at + 3000);
}

test('物品和钥匙详情共用双语按钮、详情校验和分类回退', async () => {
  const { wikiButtonsHtml, wikiLinks } = await import('../renderer/common/wiki-links.js');
  assert.match(fnBody('showKeyDetail'), /wikiButtonsHtml\(\{ type: 'key', id: k\.id/);
  assert.match(fnBody('showItemDetail'), /wikiButtonsHtml\(\{ type: 'item', id: it\.id/);
  const id = '5780d0532459777a5108b9a2';
  const [zh, en] = wikiLinks({ type: 'key', id, en: 'javascript:alert(1)' });
  assert.equal(zh.url, 'https://www.eftarkov.com/item/' + id);
  assert.equal(en.fallback, true);
  assert.match(wikiButtonsHtml({ type: 'item', id }), /中文 Wiki.*英文 Wiki（分类）/);
  assert.match(wikiButtonsHtml({ type: 'item', id }), /data-act="open-url"/);
  assert.match(wikiLinks({ type: 'boss', slug: 'knight' })[1].url, /\/wiki\/Knight$/);
  assert.match(wikiLinks({ type: 'boss', slug: 'cultist-priest' })[1].url, /\/wiki\/Cultists$/);
});

test('靠 document 上的 data-act 委托，不单独绑事件（innerHTML 会整块换）', () => {
  const body = fnBody('showKeyDetail');
  assert.doesNotMatch(body, /addEventListener\('click'/, '详情里别单独绑 click，重画后就失效了');
  assert.match(SRC, /document\.addEventListener\('click', function \(e\) \{\s*const el = e\.target\.closest\('\[data-act\]'\)/,
    'document 上的 data-act 委托没了');
  assert.match(SRC, /else if \(act === 'open-url'\) \{\s*e\.preventDefault\(\);\s*api\.openExternal\(el\.getAttribute\('data-url'\)\);/,
    'open-url 分支没了（或者没走 api.openExternal）');
});

test('不写死 id：按钮指向当前选中的那把钥匙', () => {
  const body = fnBody('showKeyDetail');
  assert.doesNotMatch(body, /eftarkov\.com\/item\/[0-9a-f]{24}/,
    '别把某一把钥匙的 id 写死在模板里');
});
