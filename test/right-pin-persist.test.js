'use strict';

/**
 * 右键标点：窗口重开之后必须还在（用户 2026-12-01）。
 *
 * 现场：小地图关了再开，标点不见了，只有刷新一次才出现；F7 大地图有时候也不显示。
 *
 * 根因（`MapView#setMap`）：原来**无条件**把 `rightPin` 置空（"换图就抹掉"）。
 * 而窗口刚打开时的顺序是「主进程推状态 → 渲染层 setRightPin → 地图加载完 setMap」，
 * 于是刚拿到的标点被自己抹掉；之后没有人再推一次状态，标点就一直缺席。
 * 刷新之所以"能修好"，是因为刷新会重新走一遍状态推送 —— 撞上哪个顺序全看加载快慢，
 * 所以大地图那边表现为"有时候"。
 *
 * 修法：只有**真的换了图**（prevId 存在且和新图不同）才抹。
 * 这里做源码级守卫 —— MapView 要 DOM，单测跑不起来，而这行代码的正确与否就是全部。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 取出 setMap 的函数体（到下一个同类缩进的方法定义为止） */
function setMapBody(src) {
  const at = src.indexOf('async setMap(detail, svgText, opts = {}) {');
  assert.ok(at > 0, '找不到 MapView#setMap');
  const end = src.indexOf('\n  async ', at + 10);
  return src.slice(at, end > 0 ? end : at + 6000);
}

test('MapView#setMap：首次加载不能抹掉右键标点', () => {
  const body = setMapBody(read('renderer/common/map-view.js'));
  // 必须先把旧图 id 存下来，再判断
  assert.match(body, /const prevId = this\.detail && this\.detail\.id/,
    'setMap 没记下上一张图的 id，就没法区分"首次加载"和"换图"');
  // 换图时可能有多个同条件的清理块，必须找到真正负责标点的那个。
  // 检查同一个条件块内同时清空标点、指纹，并核对所有清空赋值均在该块内。
  const changedMapBlocks = [...body.matchAll(/if \(prevId && detail && prevId !== detail\.id\) \{([^{}]*?)\n    \}/g)];
  const pinClearBlocks = changedMapBlocks.filter(m => /this\.rightPin\s*=\s*null;/.test(m[1]));
  assert.strictEqual(pinClearBlocks.length, 1, '只有真的换图时才可清空 rightPin');
  assert.match(pinClearBlocks[0][1], /this\.rightPinKey\s*=\s*null;/,
    '清标点时必须清 rightPinKey（旧指纹会让新图不重绘）');
  const allPinClears = [...body.matchAll(/this\.rightPin\s*=\s*null;/g)];
  assert.strictEqual(allPinClears.length, 1, '首次加载或同图更新不得另行清空 rightPin');

});

test('setMap 结束时会重画覆盖层（标点才能真的画出来）', () => {
  const body = setMapBody(read('renderer/common/map-view.js'));
  const tail = body.slice(-600);
  assert.match(tail, /#renderOverlay\(\)/, 'setMap 结尾没有重绘覆盖层，标点只存在内存里');
});

test('两个窗口都会从主进程状态里同步右键标点', () => {
  const mini = read('renderer/minimap.js');
  assert.match(mini, /view\.setRightPin\(remotePin\)/, '小地图没同步标点');
  const map = read('renderer/map.js');
  assert.match(map, /view\.setRightPin\(remotePin\)/, '主窗口/大地图没同步标点');
  // 主进程侧：state.rightPin 是唯一真相，广播里带出去
  const main = read('main.js');
  assert.match(main, /state\.rightPin = path\.length/, '主进程没把标点写进 state');
});
