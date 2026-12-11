'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createBackpackHud, backpackHudBounds } = require('../src/backpack-hud');

const url = 'app://renderer/backpack-value-overlay.html';

function fixture() {
  const windows = [];
  const createWindow = () => {
    const win = new EventEmitter();
    win.webContents = new EventEmitter();
    win.webContents.mainFrame = { url };
    win.sent = [];
    win.webContents.send = (...args) => win.sent.push(args);
    win.setAlwaysOnTop = (...args) => { win.zOrder = args; };
    win.loadURL = async () => {};
    win.showInactive = () => { win.visible = true; };
    win.isDestroyed = () => !!win.destroyed;
    win.destroy = () => { win.destroyed = true; win.emit('closed'); };
    windows.push(win);
    return win;
  };
  const hud = createBackpackHud({ createWindow, pageUrl: url, channel: 'bag', eligible: c => c?.revision === hud.revision() });
  const show = () => hud.show({ payload: { rows: [1] }, context: { revision: hud.revision() } });
  return { windows, hud, show };
}

test('HUD 在包含负坐标的显示器右下工作区且不溢出小屏', () => {
  assert.deepEqual(backpackHudBounds({ x: -1920, y: -20, width: 1920, height: 1040 }), {
    x: -560, y: 669, width: 544, height: 335,
  });
  assert.deepEqual(backpackHudBounds({ x: 0, y: 40, width: 500, height: 200 }), {
    x: 0, y: 40, width: 500, height: 200,
  });
});

test('HUD 始终非激活显示，失焦和无关 IPC 不收起，手动关闭只接受 HUD 主 frame', () => {
  const { windows, hud, show } = fixture();
  show();
  const [win] = windows;
  win.webContents.emit('did-finish-load');
  assert.deepEqual(win.zOrder, [true, 'screen-saver']);
  assert.deepEqual(win.sent, [['bag', { rows: [1] }]]);
  assert.equal(win.visible, true);
  win.emit('blur');
  hud.dismissFrom({ sender: win.webContents, senderFrame: { url } });
  assert.equal(win.isDestroyed(), false);
  hud.dismissFrom({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  assert.equal(win.isDestroyed(), true);
});

test('在 HUD 加载前按 Esc 后旧分析与旧页面都无法重新弹出', () => {
  const { windows, hud, show } = fixture();
  show();
  const previous = hud.revision();
  hud.close();
  windows[0].webContents.emit('did-finish-load');
  assert.equal(windows[0].visible, undefined);
  hud.show({ payload: {}, context: { revision: previous } });
  assert.equal(windows.length, 1);
  show();
  windows[1].webContents.emit('did-finish-load');
  assert.equal(windows[1].visible, true);
});

test('Tab 可独立禁用且不拦截 Alt+Tab，Esc 始终收起', () => {
  const { backpackDismissKey } = require('../src/backpack-hud');
  const keys = { Escape: 1, Tab: 15 };
  assert.equal(backpackDismissKey(keys.Tab, keys, {}), true);
  assert.equal(backpackDismissKey(keys.Tab, keys, { backpackCloseOnTab: false }), false);
  assert.equal(backpackDismissKey(keys.Tab, keys, {}, true), false);
  assert.equal(backpackDismissKey(keys.Escape, keys, { backpackCloseOnTab: false }), true);
  assert.equal(backpackDismissKey(99, keys, {}), false);
});

test('格子层需要全屏截图大小与 DPI 一致', () => {
  const { backpackGridBounds } = require('../src/backpack-hud');
  const bounds = { x: -1280, y: 8, width: 1280, height: 720 };
  const display = { bounds, scaleFactor: 1.5 };
  assert.deepEqual(backpackGridBounds(display, { width: 1920, height: 1080 }), bounds);
  assert.equal(backpackGridBounds(display, { width: 1910, height: 1080 }), null);
  assert.equal(backpackGridBounds(display, { width: 1920, height: 900 }), null);
  assert.deepEqual(backpackHudBounds(bounds, { width: 600, height: 400 }), {
    x: -616, y: 312, width: 600, height: 400,
  });
});

test('两种显示独立启用，格子层穿透，首屏加载较慢时仍按顺序交付两个阶段', () => {
  const windows = [];
  const create = kind => () => {
    const win = new EventEmitter();
    win.webContents = new EventEmitter();
    win.sent = [];
    win.webContents.send = (_, payload) => win.sent.push(payload.phase);
    win.setAlwaysOnTop = () => {};
    win.setIgnoreMouseEvents = ignored => { win.ignored = ignored; };
    win.showInactive = () => {};
    win.loadURL = async () => {};
    win.isDestroyed = () => !!win.destroyed;
    win.destroy = () => { win.destroyed = true; win.emit('closed'); };
    windows.push({ kind, win });
    return win;
  };
  const hud = createBackpackHud({ createWindow: create('hud'), createGridWindow: create('grid'),
    eligible: () => true, pageUrl: url, gridUrl: 'app://renderer/backpack-value-grid.html', channel: 'bag' });
  const context = {};
  const display = { backpackHudEnabled: false, backpackGridEnabled: true };
  hud.show({ context, payload: { phase: 'provisional', display } });
  hud.show({ context, payload: { phase: 'final', display } });
  assert.deepEqual(windows.map(entry => entry.kind), ['grid']);
  const grid = windows[0].win;
  assert.equal(grid.ignored, true);
  grid.webContents.emit('did-finish-load');
  assert.deepEqual(grid.sent, ['provisional', 'final']);
  hud.refresh({ backpackHudEnabled: true, backpackGridEnabled: false });
  assert.equal(grid.destroyed, true);
  assert.deepEqual(windows.map(entry => entry.kind), ['grid', 'hud']);
  hud.refresh({ backpackHudEnabled: true, backpackGridEnabled: true });
  hud.close();
  assert.equal(windows.every(({ win }) => win.destroyed), true);
});
