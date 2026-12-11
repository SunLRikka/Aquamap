'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REFRESH_FILES = new Set([
  'economy-dump.json', 'price-index.json', 'market-dump.json',
  'quests-dump.json', 'bosses-dump.json', 'bosses-live.json',
]);

// 用户目录中的刷新结果只覆盖运行时可更新的资源，其他数据始终使用随包快照。
function refreshOverlayPath(refreshDir, relativePath) {
  if (!refreshDir) return null;
  if (REFRESH_FILES.has(relativePath) || /^boss-portraits\/[\w-]+\.webp$/.test(relativePath)) {
    return path.join(refreshDir, relativePath);
  }
  return null;
}

function resolveRefreshFile(dataDir, refreshDir, relativePath) {
  const overlay = refreshOverlayPath(refreshDir, relativePath);
  return overlay && fs.existsSync(overlay) ? overlay : path.join(dataDir, relativePath);
}

async function readRefreshOverlay(file) {
  try {
    return await fs.promises.readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

// 打包版子进程可能是系统 Node。由主进程读取 ASAR 快照并走 stdin，避免在磁盘上复制大文件。
async function readRefreshInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function isPng(bytes) {
  return bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

module.exports = { isPng, refreshOverlayPath, readRefreshOverlay, resolveRefreshFile, readRefreshInput };
