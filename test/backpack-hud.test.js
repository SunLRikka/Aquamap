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
