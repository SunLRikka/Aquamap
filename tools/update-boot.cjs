'use strict';

// 3.0.0 / 3.1.0 无法写入以 .asar 结尾的条目。首次启动只做同目录改名，
// 此后 Electron 优先加载 app.asar。保留原有 app.asar.unpacked 相对路径。
const fs = require('original-fs');
const path = require('node:path');
const { app } = require('electron');
const archive = path.join(process.resourcesPath, 'app.asar');
const payload = path.join(process.resourcesPath, 'app.pak');
if (fs.existsSync(payload)) {
  if (fs.existsSync(archive)) throw new Error('检测到多个版本，请将完整 ZIP 解压到新的空目录。');
  try {
    fs.renameSync(payload, archive);
  } catch (error) {
    // 另一个同时启动的进程可能已先完成改名。
    if (error.code !== 'ENOENT' || !fs.existsSync(archive)) {
      throw new Error('无法准备程序文件，请将完整 ZIP 解压到可写的空目录。', { cause: error });
    }
  }
}
app.setAppPath(archive);
require(path.join(archive, 'main.js'));
