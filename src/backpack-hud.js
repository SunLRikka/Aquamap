'use strict';

function backpackHudBounds(workArea) {
  const margin = 16;
  const width = Math.min(544, workArea.width);
  const height = Math.min(335, workArea.height);
  return {
    width, height,
    x: Math.max(workArea.x, workArea.x + workArea.width - width - margin),
    y: Math.max(workArea.y, workArea.y + workArea.height - height - margin),
  };
}

function createBackpackHud({ createWindow, eligible, pageUrl, channel, log }) {
  let win = null;
  let context = null;
  let revision = 0;

  function close({ invalidate = true } = {}) {
    if (invalidate) revision++;
    const previous = win;
    win = null;
    context = null;
    if (previous && !previous.isDestroyed()) previous.destroy();
  }

  function show({ payload, context: next }) {
    if (!eligible(next)) return;
    close({ invalidate: false });
    const current = createWindow();
    win = current;
    context = next;
    current.setAlwaysOnTop(true, 'screen-saver');
    current.once('closed', () => {
      if (current === win) close();
    });
    current.webContents.once('did-finish-load', () => {
      if (current !== win || current.isDestroyed()) return;
      if (!eligible(next)) { close(); return; }
      current.webContents.send(channel, payload);
      current.showInactive();
    });
    current.loadURL(pageUrl).catch(() => {
      if (current !== win) return;
      log?.('浮窗页面加载失败');
      close();
    });
  }

  function dismissFrom(event) {
    if (event.sender === win?.webContents && event.senderFrame === event.sender.mainFrame
        && event.senderFrame?.url === pageUrl) close();
  }

  function closeIfIneligible() {
    if (win && !eligible(context)) close();
  }

  return { show, close, dismissFrom, closeIfIneligible, revision: () => revision };
}

module.exports = { backpackHudBounds, createBackpackHud };
