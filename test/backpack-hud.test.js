'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createBackpackHud, backpackHudBounds, savedBackpackHudBounds } = require('../src/backpack-hud');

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
    win.isVisible = () => !!win.visible;
    win.getBounds = () => ({ x: -560, y: 669, width: 544, height: 335 });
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

test('HUD 恢复四项窗口坐标，并将拔掉副屏后的窗口约束到当前工作区', () => {
  const saved = { x: -1340, y: 30, width: 680, height: 420 };
  const secondary = { x: -1920, y: 0, width: 1920, height: 1040 };
  const primary = { x: 0, y: 20, width: 1280, height: 700 };
  assert.deepEqual(backpackHudBounds(secondary, savedBackpackHudBounds(saved)), saved);
  assert.deepEqual(backpackHudBounds(primary, savedBackpackHudBounds(saved)), { ...saved, x: 0 });
  assert.deepEqual(backpackHudBounds(primary, { x: 1200, y: 690, width: 3000, height: 200 }),
    { x: 0, y: 520, width: 1280, height: 200 });
  assert.equal(savedBackpackHudBounds({ width: 600, height: 350 }), null);
  assert.equal(savedBackpackHudBounds({ ...saved, x: Infinity }), null);
  assert.equal(savedBackpackHudBounds({ ...saved, height: -350 }), null);
  assert.deepEqual(backpackHudBounds(primary, savedBackpackHudBounds(null) ?? undefined),
    { x: 720, y: 369, width: 544, height: 335 });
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

test('滚轮命中只接受已显示估值窗口内的屏幕坐标', () => {
  const { windows, hud, show } = fixture();
  const inside = { x: -560, y: 669 };
  show();
  assert.equal(hud.containsHudPoint(inside), false);
  windows[0].webContents.emit('did-finish-load');
  assert.equal(hud.containsHudPoint(inside), true);
  assert.equal(hud.containsHudPoint({ x: -16, y: 669 }), false);
  assert.equal(hud.containsHudPoint({ x: -560, y: 1004 }), false);
  hud.close();
  assert.equal(hud.containsHudPoint(inside), false);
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

test('格子层保留负坐标副屏、窗口客户区和超宽截图裁切偏移，拒绝跨屏与过时尺寸', () => {
  const { backpackGridLayout } = require('../src/backpack-hud');
  const bounds = { x: -1280, y: 8, width: 1280, height: 720 };
  const display = { bounds, scaleFactor: 1.5 };
  const origin = { x: -1920, y: 12 };
  const client = { ...origin, width: 1920, height: 1080 };
  assert.deepEqual(backpackGridLayout(client, client, display, origin), {
    bounds, offset: { x: 0, y: 0 }, client: { x: 0, y: 0, width: 1920, height: 1080 },
  });
  const wide = { x: -1813, y: 73, width: 1600, height: 720 };
  assert.deepEqual(backpackGridLayout(wide, wide, display, origin).offset, { x: 267, y: 61 });
  assert.equal(backpackGridLayout(wide, client, display, origin), null);
  assert.equal(backpackGridLayout({ ...wide, x: -1100 }, wide, display, origin), null);
  assert.deepEqual(backpackHudBounds(bounds, { width: 600, height: 400 }), {
    x: -616, y: 312, width: 600, height: 400,
  });
});

function gridFixture(isGameForeground) {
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
    eligible: () => true, pageUrl: url, gridUrl: 'app://renderer/backpack-value-grid.html', channel: 'bag', isGameForeground });
  return { windows, hud };
}

test('两种显示独立启用，格子层穿透，首屏加载较慢时仍按顺序交付两个阶段', () => {
  const { windows, hud } = gridFixture();
  const context = { gridRevision: hud.gridRevision() };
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

test('滚动只清除格子，旧图的 OCR 和延迟发现的文件都不能重绘，新截图可恢复', () => {
  const { windows, hud } = gridFixture();
  const display = { backpackHudEnabled: true, backpackGridEnabled: true };
  const previous = { gridRevision: hud.gridRevision() };
  const show = (context, phase) => hud.show({ context, payload: { display, phase } });
  show(previous, 'provisional');
  const [grid, hudWindow] = windows.map(({ win }) => win);
  hudWindow.webContents.emit('did-finish-load');

  hud.clearGrid();
  assert.equal(grid.destroyed, true);
  grid.webContents.emit('did-finish-load');
  assert.deepEqual(grid.sent, []);
  assert.equal(hudWindow.destroyed, undefined);
  show(previous, 'final');
  hud.refresh(display);
  assert.deepEqual(hudWindow.sent.slice(0, 2), ['provisional', 'final']);
  assert.equal(windows.length, 2);

  show({ gridRevision: hud.gridRevision(), fileCreatedAt: 0 }, 'final');
  assert.equal(windows.length, 2);
  show({ gridRevision: hud.gridRevision(), fileCreatedAt: Date.now() }, 'final');
  const replacement = windows[2].win;
  replacement.webContents.emit('did-finish-load');
  assert.deepEqual(replacement.sent, ['final']);
  assert.equal(hudWindow.destroyed, undefined);
  hud.close();
});

test('前台切换后清除已显示的格子，迟到的前台检查不能关闭后续截图的格子', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reads = [];
  const { windows, hud } = gridFixture(() => new Promise(resolve => reads.push(resolve)));
  const display = { backpackGridEnabled: true };
  const show = () => hud.show({ context: { gridRevision: hud.gridRevision() }, payload: { display, phase: 'final' } });
  show();
  const [firstGrid, hudWindow] = windows.map(({ win }) => win);
  firstGrid.webContents.emit('did-finish-load');
  reads.shift()(true);
  await Promise.resolve();
  assert.deepEqual(firstGrid.sent, ['final']);

  t.mock.timers.tick(100);
  reads.shift()(false);
  await Promise.resolve();
  assert.equal(firstGrid.destroyed, true);
  assert.equal(hudWindow.destroyed, undefined);

  show();
  const oldGrid = windows[2].win;
  oldGrid.webContents.emit('did-finish-load');
  hud.clearGrid();
  show();
  const newGrid = windows[3].win;
  newGrid.webContents.emit('did-finish-load');
  reads.shift()(false);
  reads.shift()(true);
  await Promise.resolve();
  assert.equal(newGrid.destroyed, undefined);
  assert.deepEqual(newGrid.sent, ['final']);
  hud.close();
});
