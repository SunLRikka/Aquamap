'use strict';

/**
 * 覆盖层的**层序**：任务地点和玩家必须压在图例标记（物资点等）之上。
 *
 * 回归背景：以前所有标记（物资点/撤离点/威胁…）都是
 * `this.overlaySvg.appendChild(frag)` 直接挂到覆盖层末尾，而玩家箭头在
 * `#buildOverlay` 里就已经挂好了 —— 于是**箱子图标无条件压过玩家箭头**，
 * 任务点（小橘框/刷新点圈）更是和区域面一起躺在最底层，物资点一密就找不着了。
 *
 * 现在拆成两层：图例标记进 `.marker-layer`，任务点进 `.quest-mark-layer`，
 * 两者都排在 `.player-layer` 之前。这个测试守住三件事：
 *   1. OVERLAY_LAYER_ORDER 的顺序本身（从下到上）；
 *   2. #buildOverlay 真的按这个顺序 append；
 *   3. 标记/任务点确实分流到那两个层，没有退回 overlaySvg。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'renderer', 'common', 'map-view.js');
const CSS = path.join(__dirname, '..', 'renderer', 'map.css');
const js = fs.readFileSync(SRC, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');

/** 取 #buildOverlay 的函数体（到下一个方法定义为止） */
function buildOverlayBody(src) {
  // 注意带 `{`：`this.#buildOverlay();` 这类调用点也含 `#buildOverlay()`，
  // 只搜函数名会截到第一次调用的位置（一开始就踩了这个坑）
  const start = src.indexOf('#buildOverlay() {');
  assert.ok(start > 0, 'map-view.js 里找不到 #buildOverlay 定义');
  const end = src.indexOf('#renderOverlay() {', start);
  assert.ok(end > start, '#buildOverlay 后面没有 #renderOverlay 定义');
  return src.slice(start, end);
}

test('层序常量：任务点在图例标记之上，玩家在最上', async () => {
  const { OVERLAY_LAYER_ORDER } = await import('../renderer/common/map-view.js');
  assert.ok(Array.isArray(OVERLAY_LAYER_ORDER), 'OVERLAY_LAYER_ORDER 没导出');
  const at = (name) => {
    const i = OVERLAY_LAYER_ORDER.indexOf(name);
    assert.ok(i >= 0, `层序里缺 ${name}`);
    return i;
  };
  // 区域面在底：它面积大，压上来会把地图糊住
  assert.strictEqual(OVERLAY_LAYER_ORDER[0], 'quest-layer', '任务区域面必须是最底层');
  // 任务点压在物资点之上（本次需求的核心）
  assert.ok(at('quest-mark-layer') > at('marker-layer'), '任务点必须画在物资点之后（压在上面）');
  // 玩家最上
  assert.ok(at('player-layer') > at('quest-mark-layer'), '玩家必须在任务点之上');
  assert.ok(at('player-layer') > at('peer-layer'), '玩家必须在队友标记之上');
  assert.strictEqual(OVERLAY_LAYER_ORDER[OVERLAY_LAYER_ORDER.length - 1], 'player-layer', '玩家必须是最后一层');
});

test('#buildOverlay 的挂载顺序与 OVERLAY_LAYER_ORDER 一致', async () => {
  const { OVERLAY_LAYER_ORDER } = await import('../renderer/common/map-view.js');
  const body = buildOverlayBody(js);
  // 只取 `setAttribute('class', 'xxx-layer')` 的出现位置（trail 是 polyline，单独处理）
  const seen = [];
  for (const m of body.matchAll(/setAttribute\('class', '([a-z-]+layer)'\)/g)) seen.push(m[1]);
  // 层序常量里去掉没有类名的 trail（polyline）
  const expected = OVERLAY_LAYER_ORDER.filter((n) => n !== 'trail');
  assert.deepStrictEqual(seen, expected, `实际挂载顺序 ${seen.join(' → ')} 与层序常量不一致`);
  // trail 夹在 peer-trail-layer 和 marker-layer 之间
  const iTrail = body.indexOf('this.trailEl = document.createElementNS');
  const iMarker = body.indexOf("setAttribute('class', 'marker-layer')");
  const iPeerTrail = body.indexOf("setAttribute('class', 'peer-trail-layer')");
  assert.ok(iPeerTrail < iTrail && iTrail < iMarker, '自己轨迹要夹在队友轨迹与图例标记之间');
});

test('标记分流：图例标记进 marker-layer，任务点进 quest-mark-layer', () => {
  // 不许再整块挂到 overlaySvg（那就是"物资点压玩家"的老写法）
  assert.doesNotMatch(js, /this\.overlaySvg\.appendChild\(frag\)/, '标记不能再直接挂到 overlaySvg');
  assert.match(js, /this\.markerLayer\.appendChild\(frag\)/, '图例标记没有进 marker-layer');
  assert.match(js, /this\.questMarkLayer\.appendChild\(questFrag\)/, '任务点没有进 quest-mark-layer');
  // 分流判定：按分组前缀 quest: 走高层
  assert.match(js, /startsWith\('quest:'\)\s*\)\s*\(isQuestMark \? questFrag : frag\)|isQuestMark = String\(m\.group/, '没有按 quest: 前缀分流标记');
  assert.match(js, /\(pin === 1 \? forced : pin === 2 \? pinned : isQuestMark \? questFrag : frag\)\.appendChild\(el\)/, '置顶分流后，普通标记仍按 isQuestMark 分层');
  assert.match(js, /this\.questMarkLayer\.appendChild\(questFrag\);\s*this\.questMarkLayer\.appendChild\(pinned\);\s*this\.questMarkLayer\.appendChild\(forced\);/, '任务点、优先标记、强显标记应依次绘制');
});

test('任务地点、刷新点、名称和定位高亮走高层，且只清理任务渲染器自己的节点', () => {
  // 区域面留底层，地点小框 + 刷新点圈进 quest-mark-layer
  assert.match(js, /markFrag\.appendChild\(box\)/, '任务地点小框没有进 quest-mark-layer');
  assert.match(js, /markFrag\.appendChild\(c\)/, '刷新点圈没有进 quest-mark-layer');
  assert.match(js, /this\.questMarkLayer\.appendChild\(markFrag\)/, 'markFrag 没有挂到 quest-mark-layer');
  const start = js.indexOf('#renderQuests() {');
  const body = js.slice(start, js.indexOf('\n  }', start));
  const cleanup = body.match(/this\.questMarkLayer\.querySelectorAll\('([^']+)'\)\.forEach\(\(o\) => o\.remove\(\)\)/);
  assert.ok(cleanup, '任务重绘必须按节点类型选择性清理高层');
  // 严格限制清理集合，确保 .map-marker 等其他渲染器的节点留在共享层中。
  const selectors = cleanup[1].split(',').map(s => s.trim()).sort();
  assert.deepStrictEqual(selectors, ['.quest-dot', '.quest-focus', '.quest-name', '.quest-spot']);
  assert.doesNotMatch(js, /this\.questMarkLayer\.innerHTML\s*=|this\.questMarkLayer\.replaceChildren\(/,
    '不能整层清空 quest-mark-layer（会连标记一起清）');

  // 定位不依赖任务勾选，任务列表为空时也应画出高亮。
  const redrawFocus = body.indexOf('this.#renderQuestFocus()');
  assert.ok(redrawFocus > cleanup.index && redrawFocus < body.indexOf('if (!this.proj || !items.length) return'),
    '清理旧高亮后应重画当前焦点，即使没有勾选任务');
  const focusStart = js.indexOf('#renderQuestFocus() {');
  const focusBody = js.slice(focusStart, js.indexOf('\n  }', focusStart));
  assert.match(focusBody, /ring\.setAttribute\('class', 'quest-focus'\)/);
  assert.match(focusBody, /ring\.setAttribute\('pointer-events', 'none'\)/, '高亮不能拦截已有标记的点击');
  assert.match(focusBody, /this\.questMarkLayer\.appendChild\(ring\)/, '定位高亮必须挂在任务高层');
});

test('CSS 里新层的地点小框仍然可点', () => {
  assert.match(css, /\.quest-mark-layer \.quest-dot/, 'map.css 缺少 .quest-mark-layer .quest-dot（点了没反应）');
  assert.match(css, /\.quest-mark-layer \.quest-spot/, 'map.css 缺少 .quest-mark-layer .quest-spot');
});
