'use strict';

/**
 * 任务栏「日志识别任务」：默认开，实时监听 push-notifications，按模式同步任务栏/任务线。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('任务栏标题右边是日志识别按钮，不再有数字角标', () => {
  const html = read('renderer/map.html');
  const css = read('renderer/map.css');
  assert.match(html, /id="quest-log-sync"[^>]*class="quest-log-sync active"/, '按钮不存在或默认没开');
  assert.doesNotMatch(html, /id="quest-badge"/, '旧数字角标还在');
  assert.doesNotMatch(css, /\.quest-badge\b/, '旧角标样式还在');
  const js = read('renderer/map.js');
  assert.doesNotMatch(js, /quest-badge/, '旧角标代码还在');
});

test('默认 logSync=true，按钮可暂停，主进程广播按模式快照', () => {
  const js = read('renderer/map.js');
  const main = read('main.js');
  assert.match(js, /logSync: true/, '默认没开');
  assert.match(js, /function applyQuestLogProgress/, '没有应用日志快照');
  assert.match(js, /quest\.ui\.logSync === false/, '没有按开关拦截');
  assert.match(js, /api\.questLogSync\(\)/, '按钮没有手动重扫');
  assert.match(main, /logSync: true/, '主进程默认配置没开');
  assert.match(main, /new QuestLogWatcher/, '没有实时监听');
  assert.match(main, /broadcast\(\{ questLogProgress \}\)/, '没有广播任务快照');
  assert.match(read('preload.js'), /questLogSync: \(\) => ipcRenderer\.invoke\('quest:log-sync'\)/, 'preload 没接 IPC');
});

/**
 * 设置页「目录」卡片里也放一份日志识别控件（用户 2026-12-01）：
 * 「在目录内，画条线，然后添加日志识别任务的开关按钮、我转生了按钮、刷新」。
 *
 * 为什么要有：换日志目录的时候顺手就能开/关、重读、标记转生，
 * 不用再跑回任务栏那个小按钮上找。两处开关必须共用同一份状态，否则会显示打架。
 */
test('设置页「目录」卡片：有分隔线，有开关/重新读取/我转生了三个按钮', () => {
  const html = read('renderer/map.html');
  const start = html.indexOf('<h3>目录</h3>');
  assert.ok(start > 0, '找不到目录卡片');
  const card = html.slice(start, html.indexOf('</section>', start));

  assert.match(card, /<hr class="sec-split" \/>/, '目录卡片里没有分隔线');
  assert.match(card, /id="set-log-sync"[^>]*class="ql-sync active"[^>]*>日志识别任务：开</, '没有日志识别开关（或默认没开）');
  assert.match(card, /id="set-log-refresh"[^>]*>重新读取</, '没有「重新读取」按钮');
  assert.match(card, /id="set-log-prestige"[^>]*>我转生了</, '没有「我转生了」按钮');
  assert.match(card, /id="set-log-state"/, '没有状态行（读没读到日志得能看见）');
  // 控件必须排在目录输入之后：先填目录，再开关识别
  assert.ok(card.indexOf('id="set-logs"') < card.indexOf('id="set-log-sync"'), '开关应该在目录输入框下面');
});

test('设置页的开关和任务栏的开关共用一份状态，不各写各的', () => {
  const js = read('renderer/map.js');
  // 两个按钮都走 toggleLogSync，不要复制一份逻辑
  assert.match(js, /const toggleLogSync = async \(\) => \{/, '没有统一的开关函数');
  assert.match(js, /if \(logSyncBtn\) logSyncBtn\.addEventListener\('click', toggleLogSync\);/, '任务栏按钮没接统一逻辑');
  assert.match(js, /if \(setLogSyncBtn\) setLogSyncBtn\.addEventListener\('click', toggleLogSync\);/, '设置页按钮没接统一逻辑');
  // 两处按钮的亮/灭必须由同一个函数画
  assert.match(js, /const sbtn = \$\('#set-log-sync'\);/, '设置页按钮没有同步状态');
  assert.match(js, /sbtn\.textContent = on \? '日志识别任务：开' : '日志识别任务：关';/, '设置页按钮文案不跟状态走');
});

test('「我转生了」不等自动检测，直接弹转生流程', () => {
  const js = read('renderer/map.js');
  assert.match(js, /askPrestigeNotice\(\{ force: true \}\)/, '手动按钮没传 force');
  // force 要真的能绕过"没检测到就不弹"，否则按钮点了没反应
  assert.match(js, /if \(!detected && !force\) return 'skip';/, 'force 绕不过守卫');
});

test('主进程的快照带上事件条数，设置页才能显示"读到了多少"', () => {
  const main = read('main.js');
  assert.match(main, /questLogProgress = \{ at: Date\.now\(\), count: questLogEvents\.length, modes \};/, '快照里没有 count');
  const js = read('renderer/map.js');
  assert.match(js, /function paintLogState\(\)/, '没有状态行渲染函数');
  assert.match(js, /条任务事件/, '状态行没显示条数');
});
