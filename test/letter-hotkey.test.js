'use strict';

/**
 * 字母热键（M 等）不能走 globalShortcut —— 会把键全局吞掉，浏览器/聊天框里打不出字。
 * 用户 2026-11-25：「M 键改成大地图后，鼠标不锁定时应该能正常打字」。
 * 改成 uiohook 观察（不拦截）+ 只在游戏锁鼠标时触发。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');

test('普通键和组合键通过非拦截监听，系统注册只保留必要的功能键', () => {
  const { keyFromCode, eventShortcut, useSystemHotkey } = require('../src/game-hotkey-gate');
  for (const key of ['-', '=', 'A', 'Control+Alt+A', 'Shift+-', 'Tab', 'Space', 'Return', 'Left']) {
    assert.equal(useSystemHotkey('bigMapHotkey', key, true), false);
    assert.equal(useSystemHotkey('miniSizeUpHotkey', key, false), false);
  }
  assert.equal(keyFromCode('Minus'), '-');
  assert.equal(keyFromCode('Equal'), '=');
  assert.equal(eventShortcut('-', {ctrlKey:true, shiftKey:true}), 'Control+Shift+-');
  assert.equal(useSystemHotkey('bigMapHotkey', 'F7', true), true);
  assert.equal(useSystemHotkey('ocrHotkey', 'F3', true), false);
  const main = read('main.js');
  assert.match(main, /handleLetterHotkey\(e\)/);
  assert.match(main, /if \(observable && !system\) registerLetterHotkey/);
});

test('非拦截监听失败关闭，识物保留鼠标解锁判断', () => {
  const main = read('main.js');
  const fn = main.slice(main.indexOf('async function handleLetterHotkey('), main.indexOf('// Aquamap 键盘入口'));
  assert.match(fn, /await gameForegroundNow\(\) !== true/);
  assert.match(fn, /aquamapFocused\(\)/);
  assert.match(fn, /entry.name === 'ocrHotkey' && await mouseLockedForHotkey\(\) === true/);
  assert.match(fn, /entry.lastAt/);
  assert.match(main, /function mouseLockedForHotkey\(\) \{ return mouseLockedNow\(\); \}/);
  assert.match(main, /function mouseLockedNow\(\) \{ return readWindowState\('mouse'\); \}/);
});
