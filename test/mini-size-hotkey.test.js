'use strict';

/** 雷达大小快捷调节（用户 2026-11-23）：默认小键盘 + / -，一次 20px。 */
const test = require('node:test');
const assert = require('node:assert');
const { isHotkeyEnabled, hotkeyEnabledPatch, mergeHotkeyEnabled } = require('../src/hotkey-enabled');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');

test('主进程：两个槽位 + 默认小键盘 + / - + 走 resizeMiniBy', () => {
  const main = read('main.js');
  assert.match(main, /miniSizeUpHotkey: \{ label: '雷达变大'/, '缺变大槽位');
  assert.match(main, /miniSizeDownHotkey: \{ label: '雷达变小'/, '缺变小槽位');
  assert.match(main, /miniSizeUpHotkey: '='/, '默认不是小键盘 +');
  assert.match(main, /miniSizeDownHotkey: '-'/, '默认不是小键盘 -');
  assert.match(main, /function applyMiniSizeHotkeys\(\)/, '没有统一的注册函数');
  assert.match(main, /applyMiniSizeHotkeys\(\);/, '启动没调用');
  assert.match(main, /applyHotkey\('miniSizeUpHotkey', settings && settings\.miniSizeUpHotkey, '=', \(\) => \{ resizeMiniBy\(-1\); \}\)/, '变大没注册');
  assert.match(main, /applyHotkey\('miniSizeDownHotkey', settings && settings\.miniSizeDownHotkey, '-', \(\) => \{ resizeMiniBy\(1\); \}\)/, '变小没注册');
  // 和 Alt+滚轮同一个步长（20px）
  assert.match(main, /const step = Number\(deltaY\) < 0 \? 20 : -20;/, '步长被改了');
  assert.match(main, /ipcMain\.handle\('mini:set-size-hotkeys'/, '没有改键接口');
});

test('界面：两行设置 + 回填 + 捕获', () => {
  const html = read('renderer/map.html');
  for (const id of ['set-mini-size-up', 'set-mini-size-down', 'set-mini-size-up-capture', 'set-mini-size-down-capture']) {
    assert.ok(html.includes('id="' + id + '"'), '缺 ' + id);
  }
  const js = read('renderer/map.js');
  assert.ok(js.includes('set-mini-size-keys\').checked = c.miniSizeHotkeys === true'), '没回填');
  assert.ok(js.includes('set-mini-size-keys\').checked = c.miniSizeHotkeys === true'), '没回填');
  assert.match(js, /api\.miniSetSizeHotkeys\(\{/, '捕获后没下发');
  const p = read('preload.js');
  assert.match(p, /miniSetSizeHotkeys: \(patch\) => ipcRenderer\.invoke\('mini:set-size-hotkeys', patch\)/, 'preload 没暴露');
});

test('雷达大小键在旧配置沿用总开关，新配置可以独立开关，并保留总控批量切换', () => {
  const main = read('main.js');
  const names = ['miniSizeUpHotkey', 'miniSizeDownHotkey'];
  assert.ok(main.includes('miniSizeHotkeys: false'));
  assert.deepStrictEqual(names.map(key => isHotkeyEnabled({}, key)), [false, false]);
  assert.deepStrictEqual(names.map(key => isHotkeyEnabled({ miniSizeHotkeys: true }, key)), [true, true]);
  const oldSettings = { miniSizeHotkeys: true };
  assert.deepStrictEqual(hotkeyEnabledPatch({ hotkeyEnabled: { miniSizeUpHotkey: false } }, oldSettings), {
    miniSizeUpHotkey: false, miniSizeDownHotkey: true,
  });
  const settings = { hotkeyEnabled: { miniSizeUpHotkey: true, bigMapHotkey: false } };
  assert.deepStrictEqual(names.map(key => isHotkeyEnabled(settings, key)), [true, false]);
  settings.hotkeyEnabled = mergeHotkeyEnabled(settings.hotkeyEnabled, hotkeyEnabledPatch({ miniSizeHotkeys: false }));
  assert.deepStrictEqual(settings.hotkeyEnabled, { miniSizeUpHotkey: false, miniSizeDownHotkey: false, bigMapHotkey: false });
  assert.match(main, /function clearGameHotkey[\s\S]*?foregroundHotkeyGate\?\.release\(name\)[\s\S]*?clearLetterHotkey\(name\)/);
});
