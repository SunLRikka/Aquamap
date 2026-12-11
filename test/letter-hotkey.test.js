'use strict';

/**
 * 字母热键（M 等）不能走 globalShortcut —— 会把键全局吞掉，浏览器/聊天框里打不出字。
 * 用户 2026-11-25：「M 键改成大地图后，鼠标不锁定时应该能正常打字」。
 * 改成 uiohook 观察（不拦截）+ 游戏前台或雷达可见时触发。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');

test('裸键通过非拦截监听，功能键和组合键使用系统注册', () => {
  const { keyFromCode, eventShortcut, useSystemHotkey } = require('../src/game-hotkey-gate');
  for (const key of ['-', '=', 'A', '1', 'Tab', 'Space', 'Return', 'Left']) {
    assert.equal(useSystemHotkey('bigMapHotkey', key, true), false);
    assert.equal(useSystemHotkey('miniSizeUpHotkey', key, false), false);
  }
  assert.equal(keyFromCode('Minus'), '-');
  assert.equal(keyFromCode('Equal'), '=');
  assert.equal(eventShortcut('-', {ctrlKey:true, shiftKey:true}), 'Control+Shift+-');
  assert.equal(useSystemHotkey('bigMapHotkey', 'F7', true), true);
  for (let index = 1; index <= 12; index++) {
    assert.equal(useSystemHotkey('ocrHotkey', 'F' + index, true), true);
    assert.equal(useSystemHotkey('miniHotkey', 'F' + index, false), true);
  }
  for (const key of ['Control+Alt+A', 'Shift+-', 'Super+1', 'Control+F8']) {
    assert.equal(useSystemHotkey('miniHotkey', key, true), true);
  }
  const main = read('main.js');
  assert.match(main, /handleLetterHotkey\(e\)/);
  assert.match(main, /if \(observable && !system\) registerLetterHotkey/);
});

test('非拦截监听失败关闭并保留窗口助手', () => {
  const main = read('main.js');
  const fn = main.slice(main.indexOf('async function handleLetterHotkey('), main.indexOf('// Aquamap 键盘入口'));
  assert.match(fn, /await gameForegroundNow\(\)/);
  assert.match(fn, /aquamapFocused\(\)/);
  assert.match(fn, /foreground !== true && !miniVisibleForHotkeys\(\)/);
  assert.match(fn, /entry.lastAt/);
  assert.match(main, /function mouseLockedNow\(\) \{ return readWindowState\('mouse'\); \}/);
});
