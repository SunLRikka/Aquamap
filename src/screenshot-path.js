'use strict';

const os = require('node:os');
const path = require('node:path');

/** 主进程传入 app.getPath('documents')，包括 OneDrive/系统重定向的文档目录。 */
function defaultScreenshotDir(documents) {
  const root = typeof documents === 'string' && path.isAbsolute(documents)
    ? documents : path.join(os.homedir(), 'Documents');
  return path.join(root, 'Escape from Tarkov', 'Screenshots');
}

/** 监听、定位、估值、清理与自动截图共用设置项。 */
function resolveScreenshotDir(settings, documents) {
  const configured = settings?.screenshotsPath;
  return typeof configured === 'string' && configured.trim() ? path.resolve(configured) : defaultScreenshotDir(documents);
}

module.exports = { defaultScreenshotDir, resolveScreenshotDir };
