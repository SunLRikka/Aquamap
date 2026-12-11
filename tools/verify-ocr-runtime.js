'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pins = require('./ocr-runtime.lock.json');
const models = require('../ocr-helper/onnx/models.lock.json');

const OCR_DIR = 'ocr_onnx';
const LEGACY_DIRS = new Set(['paddle_ocr', 'paddle_ocr_models']);
const HARD_LIMIT = { bytes: 120_000_000, files: 150 };
const PREFERRED = { bytes: 80_000_000, files: 30 };

const pinnedFiles = new Map([
  ...models.assets.map(asset => [asset.name, asset.sha256]),
  ...pins.licenses.filter(asset => !asset.appendToNotice).map(asset => [asset.name, asset.sha256]),
  ...pins.contents.map(asset => [asset.name, asset.sha256]),
]);
const REQUIRED = Object.freeze(['AquamapOcr.exe', 'THIRD-PARTY-NOTICES.txt', ...pinnedFiles.keys()]);

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function verifyRuntime(dir) {
  const root = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!root?.isDirectory()) throw new Error(`缺少 OCR 运行时目录或路径被重定向 ${dir}`);
  let bytes = 0;
  let files = 0;
  const seen = new Set();
  function scan(parent) {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      const file = path.join(parent, entry.name);
      const key = path.relative(dir, file).replace(/\\/g, '/').toLowerCase();
      if (seen.has(key)) throw new Error(`OCR 运行时含大小写冲突路径 ${file}`);
      seen.add(key);
      if (entry.isDirectory()) {
        scan(file);
      } else if (entry.isFile()) {
        bytes += fs.statSync(file).size;
        files++;
        if (bytes > HARD_LIMIT.bytes || files > HARD_LIMIT.files) {
          throw new Error(`OCR 运行时超过 120 MB / 150 文件上限 (${bytes} 字节 / ${files} 文件)`);
        }
      } else {
        throw new Error(`OCR 运行时含链接或特殊文件 ${file}`);
      }
    }
  }
  scan(dir);
  for (const name of REQUIRED) {
    const file = path.join(dir, name);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st?.isFile() || !st.size) throw new Error(`OCR 运行时缺件或文件为空 ${file}`);
    const expected = pinnedFiles.get(name);
    if (expected && (!/^[a-f0-9]{64}$/.test(expected) || sha256(file) !== expected)) {
      throw new Error(`OCR 文件 SHA256 不匹配 ${file}`);
    }
  }
  return { bytes, files, preferred: bytes <= PREFERRED.bytes && files <= PREFERRED.files };
}

function verifyOcrResources(resources) {
  if (!fs.lstatSync(resources, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`缺少打包资源目录或路径被重定向 ${resources}`);
  }
  for (const name of fs.readdirSync(resources)) {
    if (LEGACY_DIRS.has(name.toLowerCase())) throw new Error(`产物仍含旧 PaddleOCR 资源 ${name}`);
  }
  return verifyRuntime(path.join(resources, OCR_DIR));
}

function formatRuntimeSize({ bytes, files, preferred }) {
  return `ONNX OCR ${(bytes / 1_000_000).toFixed(2)} MB / ${files} 文件`
    + (preferred ? '' : '（超过 80 MB / 30 文件优选目标）');
}

module.exports = { OCR_DIR, LEGACY_DIRS, REQUIRED, HARD_LIMIT, pins, models, sha256,
  verifyRuntime, verifyOcrResources, formatRuntimeSize };
