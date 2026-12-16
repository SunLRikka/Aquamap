'use strict';

const { treasureMarks, createHealthCooldown } = require('./raid-mascots');
const { createHealthCycle } = require('./health-page');

const { centeredCanvas } = require('./ocr-frame');

const BACKPACK_HUD_MIN_WIDTH = 360;
const BACKPACK_HUD_MIN_HEIGHT = 180;

function savedBackpackHudBounds(bounds) {
  if (!bounds) return null;
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every(value => Number.isInteger(value) && Math.abs(value) <= 0x7fffffff)
      || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function backpackHudBounds(workArea, preferred = {}) {
  const { x, y, width, height } = preferred;
  const margin = 16;
  const restoredWidth = Math.min(workArea.width, Math.max(BACKPACK_HUD_MIN_WIDTH, width ?? 544));
  const restoredHeight = Math.min(workArea.height, Math.max(BACKPACK_HUD_MIN_HEIGHT, height ?? 335));
  const right = workArea.x + workArea.width - restoredWidth;
  const bottom = workArea.y + workArea.height - restoredHeight;
  return {
    width: restoredWidth, height: restoredHeight,
    x: Math.max(workArea.x, Math.min(right, x ?? right - margin)),
    y: Math.max(workArea.y, Math.min(bottom, y ?? bottom - margin)),
  };
}

function backpackGridLayout(client, original, display, origin) {
  if (!savedBackpackHudBounds(client) || client.width !== original.width || client.height !== original.height) return null;
  const { bounds, scaleFactor } = display;
  const x = client.x - origin.x, y = client.y - origin.y;
  // A single transparent window cannot follow two different monitor DPIs.
  if (x < -2 || y < -2 || x + client.width > bounds.width * scaleFactor + 2
      || y + client.height > bounds.height * scaleFactor + 2) return null;
  return { bounds, offset: { x: x + centeredCanvas(original.width, original.height).offsetX, y },
    client: { x, y, width: client.width, height: client.height } };
}

function backpackDismissKey(code, keys, settings, altKey = false) {
  return code === keys.Escape || (keys.Tab != null && code === keys.Tab && !altKey && settings.backpackCloseOnTab !== false);
}

function createBackpackHud({ createWindow, createGridWindow, eligible, pageUrl, gridUrl, channel, log, isGameForeground }) {
  const windows = new Map();
  let current = null;
  let provisional = null;
  let revision = 0;
  let gridRevision = 0;
  let gridClearedAt = -Infinity;
  const cycle = createHealthCycle();
  const cooldown = createHealthCooldown(() => performance.now());
  let mascotTimer;
  let mascotUntil = 0;

  function destroy(kind) {
    const window = windows.get(kind);
    windows.delete(kind);
    if (!window) return;
    clearTimeout(window.focusTimer);
    if (!window.win.isDestroyed()) window.win.destroy();
  }

  function clearGrid() {
    clearTimeout(mascotTimer);
    mascotUntil = 0;
    gridRevision++;
    gridClearedAt = Date.now();
    destroy('grid');
  }

  function containsHudPoint(point) {
    const win = windows.get('hud')?.win;
    if (!win || win.isDestroyed() || !win.isVisible()) return false;
    const { x, y, width, height } = win.getBounds();
    return point.x >= x && point.y >= y && point.x < x + width && point.y < y + height;
  }

  function close({ invalidate = true, keepCycle = false } = {}) {
    if (!keepCycle) cycle.reset();
    clearTimeout(mascotTimer);
    mascotUntil = 0;
    if (invalidate) {
      revision++;
      clearGrid();
    }
    current = null;
    provisional = null;
    for (const kind of windows.keys()) destroy(kind);
  }

  function send(window, kind) {
    if (windows.get(kind) !== window || window.win.isDestroyed() || !current || !eligible(current.context)) return;
    if (!window.shown && provisional?.context === current.context && provisional !== current
        && current.payload.phase === 'final') {
      window.win.webContents.send(channel, forDisplay(provisional.payload));
    }
    // 窗口可显示时才扣冷却。健康页仍按部位轮换。
    if (kind === 'grid' && current.payload.status === 'health') {
      if (window.shown) return;
      const { healthTargets, alerts, display, ...payload } = current.payload;
      const available = cooldown.available(healthTargets || alerts || [], display);
      if (!available.length) return close({ invalidate: false, keepCycle: true });
      const shown = healthTargets ? [cycle.next(available, current.context)] : available.slice(0, 6);
      window.win.webContents.send(channel, { ...payload, display, alerts: shown });
      window.shown = true;
      window.win.showInactive();
      cooldown.record(shown);
      mascotTimer = setTimeout(() => close({ invalidate: false, keepCycle: true }), 5500);
      mascotTimer.unref?.();
      return;
    }
    window.win.webContents.send(channel, forDisplay(current.payload));
    if (!window.shown) {
      window.shown = true;
      window.win.showInactive();
    }
  }

  function forDisplay(payload) {
    const { display } = current.payload;
    const result = display ? { ...payload, display } : payload;
    if (!payload.rows?.some(row => row.insuredLow)) return result;
    const rows = payload.rows.map(row => row.insuredLow
      ? { ...row, advice: display?.backpackIgnoreInsured ? 'value' : 'low' } : row);
    return { ...result, rows, totals: { ...payload.totals, lowRows: rows.filter(row => row.advice === 'low').length } };
  }

  async function watchGridForeground(window) {
    const foreground = await isGameForeground();
    if (windows.get('grid') !== window) return;
    if (foreground === false) {
      clearGrid();
      return;
    }
    if (!window.ready) {
      window.ready = true;
      send(window, 'grid');
    }
    window.focusTimer = setTimeout(() => watchGridForeground(window), 100);
    window.focusTimer.unref();
  }

  function update(kind, enabled, create, url) {
    if (!enabled || !create) { destroy(kind); return; }
    const existing = windows.get(kind);
    if (existing) {
      if (existing.ready) send(existing, kind);
      return;
    }
    const win = create(current.payload, current.context);
    if (!win) return;
    const window = { win, ready: false, shown: false };
    windows.set(kind, window);
    win.setAlwaysOnTop(true, 'screen-saver');
    if (kind === 'grid') win.setIgnoreMouseEvents(true);
    win.once('closed', () => {
      if (windows.get(kind) !== window) return;
      if (kind === 'hud') close();
      else destroy(kind);
    });
    win.webContents.once('did-finish-load', () => {
      if (windows.get(kind) !== window) return;
      if (kind === 'grid' && isGameForeground) {
        void watchGridForeground(window);
        return;
      }
      window.ready = true;
      send(window, kind);
    });
    win.loadURL(url).catch(() => {
      if (windows.get(kind) !== window) return;
      log?.(kind === 'grid' ? '格子标记页面加载失败' : '浮窗页面加载失败');
      destroy(kind);
    });
  }

  function show(result) {
    if (!eligible(result.context)) return;
    const { payload } = result;
    if (payload.status === 'health' && (!payload.display?.mascotHealth ||
        !cooldown.available(payload.healthTargets || payload.alerts || [], payload.display).length)) return;
    if (current && current.context !== result.context) {
      destroy('grid');
      provisional = null;
    }
    if (!result.payload.healthTargets) cycle.reset();
    if (result.payload.phase === 'provisional') provisional = result;
    clearTimeout(mascotTimer);
    mascotUntil = 0;
    if (result.payload.display?.mascotTreasure && result.payload.status !== 'health' && result.payload.phase !== 'provisional') {
      mascotUntil = Date.now() + 5500;
      mascotTimer = setTimeout(() => {
        if (current?.context !== result.context) return;
        mascotUntil = 0;
        refresh(current.payload.display);
      }, 5500);
      mascotTimer.unref?.();
    }
    current = result;
    refresh(result.payload.display);
  }

  function refresh(display = {}) {
    if (!current) return;
    current = { ...current, payload: { ...current.payload, ...(current.payload.display ? { display } : {}) } };
    // 滚动前已拍摄的图可能在文件监听节流或 OCR 队列里，不能恢复旧格子。
    const { gridRevision: capturedRevision = 0, fileCreatedAt = Infinity } = current.context;
    const gridValid = capturedRevision === gridRevision && fileCreatedAt >= gridClearedAt;
    const health = current.payload.status === 'health';
    const active = gridValid && Date.now() < mascotUntil;
    const treasure = active ? treasureMarks(current.payload, display) : [];
    if (treasure.length || current.payload.treasure) current.payload.treasure = treasure;
    const showGrid = health ? display.mascotHealth : display.backpackGridEnabled === true || treasure.length > 0;
    update('grid', gridValid && showGrid, createGridWindow, gridUrl);
    update('hud', !health && display.backpackHudEnabled !== false, createWindow, pageUrl);
  }

  function sentByHud(event) {
    const win = windows.get('hud')?.win;
    return win && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
      && event.senderFrame?.url === pageUrl;
  }
  function manualPriceTarget(event, itemId) {
    if (!sentByHud(event) || !itemId || !current?.payload.rows?.some(row => row.itemId === itemId)) return null;
    return { mode: current.context.mode, itemId };
  }
  function dismissFrom(event) {
    if (sentByHud(event)) close();
  }

  function closeIfIneligible() {
    if (current && !eligible(current.context)) close();
  }

  return { show, close, clearGrid, containsHudPoint, dismissFrom, manualPriceTarget, closeIfIneligible, refresh, revision: () => revision,
    gridRevision: () => gridRevision };
}

module.exports = {
  BACKPACK_HUD_MIN_WIDTH, BACKPACK_HUD_MIN_HEIGHT, backpackHudBounds, savedBackpackHudBounds,
  backpackGridLayout, backpackDismissKey, createBackpackHud,
};
