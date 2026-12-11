'use strict';

/** 兼容旧配置及设置映射，系统的 F4 不再绑定自动截图。 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const { AUTO_SHOT_HOTKEY_DEFAULT, normalizeAccelerator, acceleratorAdvice } = require('../src/hotkey.js');

test('默认键是 F4', () => {
  assert.strictEqual(AUTO_SHOT_HOTKEY_DEFAULT, 'F4');
  assert.strictEqual(normalizeAccelerator('f4'), 'F4', '小写 f4 应归一化成 F4');
  assert.strictEqual(normalizeAccelerator('F4'), 'F4');
  assert.strictEqual(acceleratorAdvice('F4'), '', 'F 键不该唠叨"没有修饰键"');
});

test('启动和修改旧热键配置时都向设置页回报状态', () => {
  const main = read('main.js');
  assert.match(main, /AUTO_SHOT_HOTKEY_DEFAULT/, 'main.js 没引入默认键常量');
  assert.match(main, /autoShotHotkey:\s*AUTO_SHOT_HOTKEY_DEFAULT/, '默认配置里没有 autoShotHotkey');
  assert.match(main, /function applyAutoShotHotkey/, '没有 applyAutoShotHotkey（改了键不会重新注册）');
  assert.match(main, /applyAutoShotHotkey\(settings\.autoShotHotkey\)/, '启动时没按配置注册开关快捷键');
  assert.match(main, /hasOwnProperty\.call\(patch, 'autoShotHotkey'\)/, 'config:set 里没处理 autoShotHotkey');
  // 注册结果要广播回设置页（否则"按了没反应"看不出来）
  assert.match(main, /broadcast\(\{ autoShotHotkey: info \}\)/, '注册结果没广播给界面');
});

test('即使旧配置指定其他快捷键，也只回报禁用状态', () => {
  const main = read('main.js');
  const fn = /function applyAutoShotHotkey\(input\) \{[\s\S]*?\n\}/.exec(main)[0];
  const messages = [];
  const apply = require('node:vm').runInNewContext(`(${fn})`, {
    AUTO_SHOT_HOTKEY_DEFAULT, broadcast: (msg) => messages.push(msg),
  });
  for (const input of [undefined, 'F8']) {
    const state = apply(input);
    assert.strictEqual(state.accel, input || 'F4');
    assert.strictEqual(state.active, null);
    assert.strictEqual(state.disabled, true);
    assert.strictEqual(messages.at(-1).autoShotHotkey, state);
  }
  assert.ok(!main.includes('function toggleAutoShot('));
});

test('重新绑定先清旧槽位，禁用的自动截图不占用系统键', () => {
  const main = read('main.js');
  assert.match(main, /const HOTKEY_SLOTS = \{/, '没有统一的快捷键注册槽');
  assert.match(main, /HOTKEY_SLOTS[\s\S]{0,400}autoShotHotkey/, 'HOTKEY_SLOTS 里没有 autoShotHotkey');
  const fn = main.slice(main.indexOf('function applyHotkey'), main.indexOf('function applyOcrHotkey'));
  assert.match(fn, /clearGameHotkey\(name\)/);
  assert.doesNotMatch(fn, /globalShortcut\.register/);
  assert.match(main, /function applyAutoShotHotkey[\s\S]{0,300}disabled: true/);
  // OCR 那条老路径不能因为重构而丢
  assert.match(main, /function applyOcrHotkey/, 'applyOcrHotkey 被重构掉了');
});

test('设置页：输入框 + 捕获按钮，且都接进了即时生效表', () => {
  const html = read('renderer/map.html');
  assert.match(html, /id="set-autoshot-hotkey"/, '设置页没有开关快捷键输入框');
  assert.match(html, /id="set-autoshot-hotkey-capture"/, '设置页没有捕获按钮');
  assert.match(html, /id="set-autoshot-hotkey-hint"/, '设置页没有提示行');

  return (async () => {
    const { LIVE_FIELDS, LIVE_ACTIONS } = await import('../renderer/common/settings-live.js');
    const f = LIVE_FIELDS.find((x) => x.sel === '#set-autoshot-hotkey');
    assert.ok(f, '#set-autoshot-hotkey 不在 LIVE_FIELDS 里（改了不生效）');
    assert.strictEqual(f.path, 'autoShotHotkey');
    assert.ok(LIVE_ACTIONS.includes('#set-autoshot-hotkey-capture'), '捕获按钮不在 LIVE_ACTIONS 里');
  })();
});

test('渲染层：回填 + 提示行 + 开关状态对齐', () => {
  const js = read('renderer/map.js');
  assert.match(js, /function renderAutoShotHotkey/, '没有 renderAutoShotHotkey（提示行不会更新）');
  assert.match(js, /\$\('#set-autoshot-hotkey'\)\.value = c\.autoShotHotkey \|\| 'F4'/, 'openSettings 没回填快捷键');
  assert.match(js, /wireAccelCapture\('#set-autoshot-hotkey-capture', '#set-autoshot-hotkey'\)/,
    '捕获按钮没接上');
  // 两个快捷键必须共用同一份捕获/提示实现，否则改一处漏一处
  assert.match(js, /wireAccelCapture\('#set-ocr-capture', '#set-ocr-hotkey'\)/, 'OCR 没走共用捕获实现');
  assert.match(js, /function renderHotkeyHint/, '提示行没有共用实现');
  // 快捷键改了开关 -> 设置页那个勾要跟着变
  assert.match(js, /s\.config\.autoShot[\s\S]{0,200}box\.checked = on/, '设置页的勾不会跟着快捷键变');
});

test('只有按键截图定位，不为进图安排补拍', () => {
  const main = read('main.js');
  assert.ok(!/\.forceShoot\s*\(/.test(main));
  assert.match(main, /new ScreenshotWatcher\(settings\.screenshotsPath, \(pos\) => applyPosition\(pos\)/);
  assert.match(main, /shotWatcher\.start\(\)/);
});

test('老存档/手改坏的值都兜得住', () => {
  const main = read('main.js');
  // 归一化循环里必须同时覆盖快捷键字段（按循环体定位，别按注释文案定位 —— 注释会改）
  const at = main.indexOf('normalizeAccelerator(merged[field])');
  assert.ok(at > 0, '找不到快捷键归一化循环');
  const block = main.slice(Math.max(0, at - 600), at + 400);
  assert.match(block, /\['ocrHotkey', defaults\.ocrHotkey\]/, '归一化没覆盖 ocrHotkey');
  assert.match(block, /\['autoShotHotkey', defaults\.autoShotHotkey\]/, '归一化没覆盖 autoShotHotkey');
  assert.match(block, /merged\[field\] = def/, '没有回退到默认键');
});
