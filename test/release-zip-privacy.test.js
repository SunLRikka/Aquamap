'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { REQUIRED, HARD_LIMIT, pins, models } = require('../tools/verify-ocr-runtime');
const { execFileSync } = require('node:child_process');
const { readZipEntries, extractEntry, PROTECTED } = require('../src/update-apply');
const root = path.resolve(__dirname, '..');

test('真实发行 ZIP 入口排除运行过的便携目录和旧备份，保留助手原字节', t => {
  const tempRoot = path.resolve(os.tmpdir());
  const fixture = fs.mkdtempSync(path.join(tempRoot, 'sunmap-zip-private-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(fixture)), tempRoot);
    assert.ok(path.basename(fixture).startsWith('sunmap-zip-private-'));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  function put(rel, content) {
    const file = path.join(fixture, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  for (const rel of ['tools/make-release-zip.js', 'tools/verify-ocr-runtime.js', 'src/update-apply.js']) {
    put(rel, fs.readFileSync(path.join(root, rel)));
  }
  const version = '0.0.0-private-fixture';
  put('package.json', JSON.stringify({ version }));
  const prefix = 'dist/win-unpacked/';
  const helper = fs.readFileSync(path.join(root, 'resources/SunMapWindowState.exe'));
  const publicFiles = new Map([
    ['SunMap.exe', Buffer.from('synthetic application')],
    ['resources/LICENSE-SunMap.txt', fs.readFileSync(path.join(root, 'LICENSE'))],
    ['resources/app.asar', Buffer.from('synthetic app archive')],
    ['resources/SunMapWindowState.exe', helper],
    ['resources/updater/sunmap-updater.exe', Buffer.from('synthetic updater')],
    ...REQUIRED.map(name => [`resources/ocr_onnx/${name}`, Buffer.from(`synthetic OCR: ${name}`)]),
  ]);
  for (const [rel, bytes] of publicFiles) put(prefix + rel, bytes);
  // 使用合成资源和独立锁定文件，走真实 ZIP 的缺件和 SHA256 守卫。
  const fixturePin = asset => ({ ...asset, sha256: createHash('sha256')
    .update(publicFiles.get(`resources/ocr_onnx/${asset.name}`)).digest('hex') });
  put('tools/ocr-runtime.lock.json', JSON.stringify({ ...pins,
    licenses: pins.licenses.filter(asset => !asset.appendToNotice).map(fixturePin), contents: pins.contents.map(fixturePin) }));
  put('ocr-helper/onnx/models.lock.json', JSON.stringify({ ...models, assets: models.assets.map(fixturePin) }));
  const sentinel = 'SYNTHETIC-PRIVATE-SENTINEL-NEVER-IN-RELEASE';
  for (const name of [...PROTECTED, 'tarkov-offline-map']) {
    // Windows 目录名不区分大小写，混合大小写的历史目录同样要排除。
    const dir = name.toUpperCase();
    for (const file of ['settings.json', 'annotations.json', 'state.json', 'quest-inventory.json', 'app.log',
      'backups/quest-inventory-v1/source-0/settings.json', 'backups/quest-inventory-v1.tmp-partial/manifest.json',
      'diagnostics/old/child.log']) put(`${prefix}${dir}/${file}`, sentinel);
    put(`${prefix}${dir}.quest-inventory-backup-v1/source-0/settings.json`, sentinel);
    put(`${prefix}${dir}.quest-inventory-backup-v1.tmp-partial/manifest.json`, sentinel);
  }
  put(`${prefix}custom-userdata.quest-inventory-backup-v1/source-0/settings.json`, sentinel);
  put(`${prefix}resources/app.asar.sunmap-local-original`, sentinel);
  put(`${prefix}chromium-debug.log`, sentinel);
  for (const rel of ['output/phase1-regression/result.txt', 'resources/test-artifacts/check.txt', 'resources/temp/stale.txt', 'resources/backups/old.json', 'resources/app.asar.unpacked/data/custom-quest-progress.json', 'resources/nested/last.log', 'resources/nested/file.tmp', 'resources/nested/SunMap_data/settings.json']) put(prefix + rel, sentinel);
  const env = { ...process.env };
  delete env.GITHUB_OUTPUT;
  const args = [path.join(fixture, 'tools/make-release-zip.js'), '--notes', 'synthetic privacy regression'];
  const run = () => execFileSync(process.execPath, args, { cwd: fixture, env, encoding: 'utf8', stdio: 'pipe' });
  const zipPath = path.join(fixture, 'dist', `SunMap-${version}-win-x64.zip`);
  const fatal = expected => {
    assert.throws(run, error => error.status === 1 && expected.test(error.stderr));
    assert.equal(fs.existsSync(zipPath), false);
  };
  const model = 'resources/ocr_onnx/rec.onnx';
  fs.unlinkSync(path.join(fixture, prefix, model));
  fatal(/OCR 运行时缺件/);
  put(prefix + model, 'changed model');
  fatal(/SHA256 不匹配/);
  put(prefix + model, publicFiles.get(model));
  const legacy = 'resources/PADDLE_OCR_MODELS';
  fs.mkdirSync(path.join(fixture, prefix, legacy));
  fatal(/仍含旧 PaddleOCR/);
  fs.rmdirSync(path.join(fixture, prefix, legacy));
  const extra = 'resources/ocr_onnx/oversized.bin';
  put(prefix + extra, '');
  fs.truncateSync(path.join(fixture, prefix, extra), HARD_LIMIT.bytes + 1);
  fatal(/超过 120 MB \/ 150 文件上限/);
  fs.unlinkSync(path.join(fixture, prefix, extra));
  const ocrExtras = Array.from({ length: HARD_LIMIT.files + 1 - REQUIRED.length },
    (_, i) => `resources/ocr_onnx/extra-${i}.bin`);
  for (const rel of ocrExtras) put(prefix + rel, 'extra');
  fatal(/超过 120 MB \/ 150 文件上限/);
  for (const rel of ocrExtras) fs.unlinkSync(path.join(fixture, prefix, rel));
  const extras = Array.from({ length: 501 - publicFiles.size }, (_, i) => `resources/install-${i}.bin`);
  for (const rel of extras) put(prefix + rel, 'extra');
  fatal(/超过 500 文件上限/);
  for (const rel of extras) fs.unlinkSync(path.join(fixture, prefix, rel));
  run();
  const bytes = fs.readFileSync(zipPath);
  const entries = readZipEntries(zipPath);
  assert.deepEqual(entries.map(e => e.name).sort(), [...publicFiles.keys()].sort());
  for (const entry of entries) assert.deepEqual(extractEntry(bytes, entry), publicFiles.get(entry.name));
  assert.equal(bytes.includes(sentinel), false);
  // 文件清单过滤不能清理运行目录本身。
  assert.equal(fs.readFileSync(path.join(fixture, prefix, 'AQUAMAP_DATA', 'settings.json'), 'utf8'), sentinel);
  const latest = JSON.parse(fs.readFileSync(path.join(fixture, 'dist', 'latest.json'), 'utf8'));
  assert.equal(latest.file, path.basename(zipPath));
});
