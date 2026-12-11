'use strict';

/**
 * PaddleOCR 模型缓存目录。
 *
 * 中文用户名（C:\Users\老实人）会让 Paddle Inference 的 C++ Config 打不开模型
 * JSON，报 `parse_error.101 ... empty input`。这里钉住：缓存必须走纯 ASCII、
 * 不在 C:\Users 下的目录，供历史 Paddle helper 使用。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const {
  isAsciiPath,
  isUnderWindowsUsers,
  resolvePaddleCacheDir,
  ensurePaddleCacheDir,
  pickPaddleCacheDir,
} = require('../src/paddle-cache');

test('默认缓存目录在 ProgramData，不在 C:\\Users', () => {
  const dir = resolvePaddleCacheDir({ ProgramData: 'C:\\ProgramData' });
  assert.strictEqual(dir, 'C:\\ProgramData\\AquaMap\\paddlex');
  assert.ok(!/^C:\\Users\\/i.test(dir), '缓存不能落在用户目录');
  assert.ok(isAsciiPath(dir));
});

test('ProgramData 自身含中文时退回纯 ASCII 根目录', () => {
  const dir = resolvePaddleCacheDir({ ProgramData: 'C:\\程序数据' });
  assert.strictEqual(dir, 'C:\\AquaMapCache\\paddlex');
  assert.ok(isAsciiPath(dir));
});

test('中文路径判定为不安全，ASCII 路径判定为安全', () => {
  assert.strictEqual(isAsciiPath('C:\\Users\\老实人\\.paddlex'), false);
  assert.strictEqual(isAsciiPath('C:\\ProgramData\\AquaMap\\paddlex'), true);
});

test('C:\\Users 下即使纯 ASCII 也不接受', () => {
  assert.strictEqual(isUnderWindowsUsers('C:\\Users\\Public\\AquaMap\\paddlex'), true);
  assert.strictEqual(isUnderWindowsUsers('C:\\ProgramData\\AquaMap\\paddlex'), false);
  const dir = resolvePaddleCacheDir({ ProgramData: 'C:\\Users\\Public' });
  assert.strictEqual(dir, 'C:\\AquaMapCache\\paddlex');
});

test('pickPaddleCacheDir 会建目录并确认可写', () => {
  const root = fs.mkdtempSync(path.join('C:\\ProgramData', 'aquamap-paddle-test-'));
  try {
    const dir = pickPaddleCacheDir({ ProgramData: root });
    assert.ok(dir, '没有选出可写目录');
    assert.ok(fs.existsSync(dir), '目录没有创建');
    assert.ok(fs.statSync(dir).isDirectory());
    assert.ok(!isUnderWindowsUsers(dir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('主进程使用包内 ONNX 助手，不再初始化旧 Paddle 模型缓存', () => {
  const main = read('main.js');
  assert.ok(/path\.join\(RES_DIR, 'ocr_onnx', 'AquamapOcr\.exe'\)/.test(main), '缺少包内 ONNX 助手路径');
  assert.ok(/path\.join\(REPO_ROOT, 'ocr-helper', 'onnx', 'out', 'AquamapOcr\.exe'\)/.test(main), '缺少开发目录 ONNX 助手路径');
  assert.ok(!/src\/paddle-cache|PADDLE_PDX_CACHE_HOME|seedPaddleModels/.test(main), '仍初始化旧模型缓存');
});

test('helper 自己也会拒绝用户目录/非 ASCII 路径（手动运行也安全）', () => {
  const py = read('ocr-helper/paddle_ocr.py');
  assert.match(py, /def _configure_paddle_cache\(\)/, 'helper 没有缓存路径兜底');
  assert.match(py, /PADDLE_PDX_CACHE_HOME/, 'helper 没设置 PaddleX 缓存环境变量');
  assert.match(py, /def _is_under_windows_users\(/, 'helper 没拒绝 C:\\Users');
  assert.match(py, /AquaMap", "paddlex"/, 'helper 没有 ProgramData 候选目录');
  assert.match(py, /_PADDLE_CACHE_DIR = _configure_paddle_cache\(\)/, 'helper 没执行缓存配置');
  assert.ok(
    py.indexOf('_PADDLE_CACHE_DIR = _configure_paddle_cache()') < py.indexOf('def get_ocr()'),
    '缓存环境变量必须在 import paddleocr 之前设置',
  );
});

// ---------------------------------------------------------------------------
// 内置模型铺缓存（用户 2026-11-21：「OCR 识物一直在加载」——助手去下载模型卡住了）
// ---------------------------------------------------------------------------
const fsx = require('node:fs');
const osx = require('node:os');
const pathx = require('node:path');

/** 造一份"看起来完整"的模型目录 */
function fakeModel(dir, marker) {
  fsx.mkdirSync(dir, { recursive: true });
  fsx.writeFileSync(pathx.join(dir, 'inference.json'), 'x'.repeat(2048) + (marker || ''));
  fsx.writeFileSync(pathx.join(dir, 'inference.pdiparams'), 'p'.repeat(1024 * 1024 + 10));
}

test('modelDirOk：半截缓存不算完整（PaddleX 会误用，然后报 empty input）', async () => {
  const { modelDirOk } = await import('../src/paddle-cache.js');
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'pcm-'));
  const okDir = pathx.join(tmp, 'ok');
  fakeModel(okDir);
  assert.strictEqual(modelDirOk(okDir), true);

  const half = pathx.join(tmp, 'half');
  fsx.mkdirSync(half, { recursive: true });
  fsx.writeFileSync(pathx.join(half, 'inference.json'), '{}');            // 太小
  fsx.writeFileSync(pathx.join(half, 'inference.pdiparams'), 'p');        // 太小
  assert.strictEqual(modelDirOk(half), false);
  assert.strictEqual(modelDirOk(pathx.join(tmp, 'nope')), false);
});

test('seedPaddleModels：空缓存 -> 从内置目录铺好', async () => {
  const { seedPaddleModels, PADDLE_MODEL_NAMES } = await import('../src/paddle-cache.js');
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'seed-'));
  const src = pathx.join(tmp, 'src');
  for (const n of PADDLE_MODEL_NAMES) fakeModel(pathx.join(src, n));
  const cache = pathx.join(tmp, 'cache');
  const r = seedPaddleModels(cache, src);
  assert.deepStrictEqual(r.copied, PADDLE_MODEL_NAMES);
  assert.deepStrictEqual(r.failed, []);
  for (const n of PADDLE_MODEL_NAMES) {
    assert.ok(fsx.existsSync(pathx.join(cache, 'official_models', n, 'inference.json')), n + ' 没铺过去');
  }
});

test('seedPaddleModels：已有好缓存不动，半截缓存会被换掉', async () => {
  const { seedPaddleModels, PADDLE_MODEL_NAMES } = await import('../src/paddle-cache.js');
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'seed2-'));
  const src = pathx.join(tmp, 'src');
  for (const n of PADDLE_MODEL_NAMES) fakeModel(pathx.join(src, n), '-SRC');
  const cache = pathx.join(tmp, 'cache');
  const good = pathx.join(cache, 'official_models', PADDLE_MODEL_NAMES[0]);
  fakeModel(good, '-MINE');                                   // 用户已有的好缓存
  const bad = pathx.join(cache, 'official_models', PADDLE_MODEL_NAMES[1]);
  fsx.mkdirSync(bad, { recursive: true });
  fsx.writeFileSync(pathx.join(bad, 'inference.json'), '');   // 半截缓存

  const r = seedPaddleModels(cache, src);
  assert.deepStrictEqual(r.skipped, [PADDLE_MODEL_NAMES[0]], '好缓存应该跳过');
  assert.deepStrictEqual(r.copied, [PADDLE_MODEL_NAMES[1]], '半截缓存应该重铺');
  assert.ok(fsx.readFileSync(pathx.join(good, 'inference.json'), 'utf-8').endsWith('-MINE'), '好缓存被覆盖了');
});

test('seedPaddleModels：包里没带模型时不炸，交给原来的下载逻辑', async () => {
  const { seedPaddleModels, PADDLE_MODEL_NAMES } = await import('../src/paddle-cache.js');
  const tmp = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'seed3-'));
  const r = seedPaddleModels(pathx.join(tmp, 'cache'), pathx.join(tmp, 'empty-src'));
  assert.deepStrictEqual(r.copied, []);
  assert.deepStrictEqual(r.failed, PADDLE_MODEL_NAMES);
});

test('打包：模型由 ONNX 运行时准备脚本固定来源和 SHA256，旧 Paddle 模型不随包', () => {
  const root = pathx.join(__dirname, '..');
  const models = JSON.parse(fsx.readFileSync(pathx.join(root, 'ocr-helper/onnx/models.lock.json'), 'utf-8'));
  assert.deepEqual(models.assets.map(asset => asset.name).sort(), ['det.onnx', 'ppocrv5_dict.txt', 'rec.onnx']);
  for (const asset of models.assets) {
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.match(asset.url, /^https:\/\/.*\/v3\.\d+\.\d+\//);
  }
  const pkg = JSON.parse(fsx.readFileSync(pathx.join(root, 'package.json'), 'utf-8'));
  assert.ok(!(pkg.build.extraResources || []).some(resource => /paddle_ocr|ocr-helper\/models/i.test(JSON.stringify(resource))));
});
