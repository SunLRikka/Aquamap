'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
const build = pkg.build || {};

/** extraResources 支持字符串和 {from,to} 两种写法，统一取出 from */
function extraNames() {
  return (build.extraResources || []).map((it) => (typeof it === 'string' ? it : it && it.from)).filter(Boolean);
}

test('extraResources 将自包含 ONNX OCR 目录放到 resources/ocr_onnx', () => {
  const ocr = (build.extraResources || []).filter(it => /ocr/i.test(JSON.stringify(it)));
  assert.deepStrictEqual(ocr, [{ from: 'ocr-helper/onnx/out', to: 'ocr_onnx' }]);
});

test('不许再把 ocr-helper（Windows 自带 OCR）打进包', () => {
  // 那个引擎会把「惩罚者」认成「危、讠刂者」，整条功能已删。
  // 这 6 个文件加起来约 25MB，留着纯浪费体积。
  const names = extraNames();
  for (const f of [
    'ocr-helper.exe',
    'ocr-helper.dll',
    'ocr-helper.deps.json',
    'ocr-helper.runtimeconfig.json',
    'Microsoft.Windows.SDK.NET.dll',
    'WinRT.Runtime.dll',
  ]) {
    assert.ok(!names.includes(f), `extraResources 还带着 ${f}（Windows OCR 已经删了）`);
  }
});

test('build 配置里不许出现 "//" 注释键（electron-builder 的 schema 是严格的）', () => {
  // 2026-12-01 踩到：JSON 没有注释，于是用 `"//": "说明文字"` 这种约定俗成的写法
  // 在 extraResources 和 win 里各留了一条说明。npm test 完全查不出来，
  // 直到 CI 跑 `npm run dist` 才炸：
  //   - configuration.extraResources[2] has an unknown property '//'.
  //     These properties are valid: object { filter?, from?, to? }
  //   - configuration.win has an unknown property '//artifactName'.
  // 单测阶段就能拦住，别等打包。
  const bad = [];
  (function walk(node, at) {
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${at}[${i}]`));
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('//')) bad.push(`${at}.${k}`);
      walk(v, `${at}.${k}`);
    }
  })(build, 'build');
  assert.deepStrictEqual(bad, [],
    `这些注释键会被 electron-builder 拒绝：${bad.join(', ')}。说明写到注释里（如 docs/ 或 HANDOFF.md），别塞进 package.json`);
});

test('本地和 CI 在构建目录版前校验 OCR，CI 在生成 ZIP 前验 ASAR', () => {
  for (const name of ['dist', 'dist:dir', 'dist:ci']) {
    assert.equal(pkg.scripts[`pre${name}`], 'npm run verify:ocr');
  }
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/build.yml'), 'utf-8');
  const steps = ['npm run prepare:ocr', 'npm run dist', 'node tools/verify-asar.js', 'node tools/prepare-update-bridge.js', 'node tools/make-release-zip.js'];
  const offsets = steps.map(step => ci.indexOf(step));
  assert.ok(offsets.every((offset, i) => offset >= 0 && (i === 0 || offset > offsets[i - 1])));
});

test('后台刷新工具物理解包，随包数据留在 ASAR', () => {
  const unpacked = build.asarUnpack || [];
  assert.ok(unpacked.includes('tools/**'), 'tools/ 不在 asarUnpack：后台刷新价格会读不到脚本');
  assert.ok(!unpacked.some(pattern => pattern.startsWith('data/')), '随包快照不应被解包');
});

test('files 必须包含主进程与前端入口（缺了会打出一个空白包）', () => {
  const files = build.files || [];
  for (const f of ['main.js', 'preload.js', 'src/**/*', 'renderer/**/*', 'data/**/*']) {
    assert.ok(files.includes(f), `build.files 缺 ${f}`);
  }
});

test('npmRebuild 必须为 false（否则 uiohook-napi 触发本地 node-gyp 编译失败）', () => {
  assert.strictEqual(build.npmRebuild, false);
});
