'use strict';

function backpackHudBounds(workArea, size = { width: 544, height: 335 }) {
  const margin = 16;
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    width, height,
    x: Math.max(workArea.x, workArea.x + workArea.width - width - margin),
    y: Math.max(workArea.y, workArea.y + workArea.height - height - margin),
  };
}

function backpackGridBounds(display, imageSize) {
  const { bounds, scaleFactor } = display;
  if (!imageSize || !Number.isFinite(scaleFactor) || scaleFactor <= 0) return null;
  // Coordinates are only known for a screenshot that covers this display.
  if (Math.abs(bounds.width * scaleFactor - imageSize.width) > 2
      || Math.abs(bounds.height * scaleFactor - imageSize.height) > 2) return null;
  return { ...bounds };
}

function backpackDismissKey(code, keys, settings, altKey = false) {
  return code === keys.Escape || (keys.Tab != null && code === keys.Tab && !altKey && settings.backpackCloseOnTab !== false);
}

function createBackpackHud({ createWindow, createGridWindow, eligible, pageUrl, gridUrl, channel, log }) {
  const windows = new Map();
  let current = null;
  let provisional = null;
  let revision = 0;

  function destroy(kind) {
    const window = windows.get(kind);
    windows.delete(kind);
    if (window && !window.win.isDestroyed()) window.win.destroy();
  }

  function close({ invalidate = true } = {}) {
    if (invalidate) revision++;
    current = null;
    provisional = null;
    for (const kind of windows.keys()) destroy(kind);
  }

  function send(window, kind) {
    if (windows.get(kind) !== window || window.win.isDestroyed() || !current || !eligible(current.context)) return;
    if (!window.shown && provisional?.context === current.context && provisional !== current
        && current.payload.phase === 'final') {
      window.win.webContents.send(channel, { ...provisional.payload, display: current.payload.display });
    }
    window.win.webContents.send(channel, current.payload);
    if (!window.shown) {
      window.shown = true;
      window.win.showInactive();
    }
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
    if (current && current.context !== result.context) {
      destroy('grid');
      provisional = null;
    }
    if (result.payload.phase === 'provisional') provisional = result;
    current = result;
    refresh(result.payload.display);
  }

  function refresh(display = {}) {
    if (!current) return;
    current = { ...current, payload: { ...current.payload, ...(current.payload.display ? { display } : {}) } };
    update('grid', display.backpackGridEnabled === true, createGridWindow, gridUrl);
    update('hud', display.backpackHudEnabled !== false, createWindow, pageUrl);
  }

  function dismissFrom(event) {
    const win = windows.get('hud')?.win;
    if (win && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
        && event.senderFrame?.url === pageUrl) close();
  }

  function closeIfIneligible() {
    if (current && !eligible(current.context)) close();
  }

  return { show, close, dismissFrom, closeIfIneligible, refresh, revision: () => revision };
}

module.exports = { backpackHudBounds, backpackGridBounds, backpackDismissKey, createBackpackHud };
