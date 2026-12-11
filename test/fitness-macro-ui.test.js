'use strict';

/** 健身宏和自动截图已禁用，旧配置和设置页仍能回显。 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');

test('设置卡最下面有健身宏开关 + 按住快捷键 + 捕获按钮', () => {
  const html = read('renderer/map.html');
  assert.match(html, /id="set-fitness-enabled"/, '缺少健身宏开关');
  assert.match(html, /id="set-fitness-hotkey"/, '缺少健身宏快捷键输入框');
  assert.match(html, /id="set-fitness-hotkey-capture"/, '缺少按下按键捕获按钮');
  assert.match(html, /id="set-fitness-delays"/, '缺少「更改延迟」按钮');
  assert.match(html, /id="fitness-delays-dialog"/, '缺少延迟编辑弹窗');
  assert.match(html, /id="fitness-delay-grid"/, '缺少延迟输入网格');
  assert.doesNotMatch(html, /fitness-delays-save/, '实时保存后不该再有「保存并关闭」按钮');
  assert.match(html, /id="fitness-delays-cancel">关闭</, '缺少唯一的关闭按钮');
  assert.match(html, /id="set-fitness-enabled" disabled/);
  assert.ok(html.indexOf('set-fitness-enabled') > html.indexOf('set-autoshot-hint'), '健身宏应放在自动截图后面（最下面）');
});

test('出厂配置和旧存档都关闭自动截图与健身宏', () => {
  const main = read('main.js');
  assert.match(main, /fitnessMacroEnabled:\s*false/);
  assert.match(main, /autoShot:\s*\{\s*enabled:\s*false/);
  assert.match(main, /merged\.fitnessMacroEnabled = false;/);
  assert.match(main, /merged\.autoShot\.enabled = false;/);
  assert.match(main, /fitnessMacroHotkey:\s*FITNESS_MACRO_HOTKEY_DEFAULT/);
});

test('F9 长按受总开关约束，底层模拟输入也被阻断', () => {
  const main = read('main.js');
  assert.match(main, /function onFitnessKeyDown\(keycode\) \{\s*if \(!settings \|\| !settings\.fitnessMacroEnabled/);
  assert.match(main, /function ensureFitnessMacroHelper\(\) \{\s*throw new Error\(/);
  assert.match(main, /applyFitnessMacroHotkey\(settings\.fitnessMacroHotkey\)/);
  assert.ok(!main.includes('createKeyPressHelper'));
});

test('禁用的动作及其捕获、延迟等入口全部为只读', () => {
  const html = read('renderer/map.html');
  for (const match of html.matchAll(/<(?:input|button)\b[^<>]*id="set-(?:autoshot|fitness)[\w-]*"[^<>]*>/g)) {
    assert.match(match[0], /\bdisabled\b/);
  }
  assert.match(html, /定时自动截图（已禁用）/);
  assert.match(html, /自动健身宏（已禁用）/);
});

test('设置页即时生效映射：开关/快捷键/捕获都接上', () => {
  const live = read('renderer/common/settings-live.js');
  assert.match(live, /#set-fitness-enabled[\s\S]{0,80}fitnessMacroEnabled/, '开关没接配置');
  assert.match(live, /#set-fitness-hotkey[\s\S]{0,80}fitnessMacroHotkey/, '快捷键没接配置');
  assert.match(live, /#set-fitness-hotkey-capture/, '捕获按钮没登记为 action');
  const map = read('renderer/map.js');
  assert.match(map, /wireAccelCapture\('#set-fitness-hotkey-capture'/, '捕获按钮没接线');
  assert.match(map, /renderFitnessHotkey\(\)/, '没有提示行刷新');
  assert.match(map, /commitFitnessDelays/, '延迟编辑没有实时提交函数');
  assert.match(map, /addEventListener\('input', \(\) => commitFitnessDelays\(false\)\)/, '延迟输入没有实时生效');
  assert.match(map, /commitFitnessDelays\(true\)/, '关闭按钮没有落盘当前输入');
  assert.match(map, /fitnessMacroDelays/, '延迟没写进配置');
});
