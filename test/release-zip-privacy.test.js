'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { readZipEntries, extractEntry, PROTECTED } = require('../src/update-apply');
const root = path.resolve(__dirname, '..');

test('真实发行 ZIP 入口排除运行过的便携目录和旧备份，保留助手原字节', t => {
  const tempRoot = path.resolve(os.tmpdir());
  const fixture = fs.mkdtempSync(path.join(tempRoot, 'aquamap-zip-private-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(fixture)), tempRoot);
    assert.ok(path.basename(fixture).startsWith('aquamap-zip-private-'));
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  function put(rel, content) {
    const file = path.join(fixture, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  for (const rel of ['tools/make-release-zip.js', 'src/update-apply.js']) {
    put(rel, fs.readFileSync(path.join(root, rel)));
  }
  const version = '0.0.0-private-fixture';
  put('package.json', JSON.stringify({ version }));
  const prefix = 'dist/win-unpacked/';
  const helper = fs.readFileSync(path.join(root, 'resources/AquamapWindowState.exe'));
  const publicFiles = new Map([
    ['AquaMap.exe', Buffer.from('synthetic application')],
    ['resources/app.asar', Buffer.from('synthetic app archive')],
    ['resources/AquamapWindowState.exe', helper],
    ['resources/updater/aquamap-updater.exe', Buffer.from('synthetic updater')],
    ['resources/paddle_ocr/paddle_ocr.exe', Buffer.from('synthetic ocr')],
    ['resources/paddle_ocr/_internal/base_library.zip', Buffer.from('synthetic bundled library')],
  ]);
  for (const [rel, bytes] of publicFiles) put(prefix + rel, bytes);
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
  put(`${prefix}resources/app.asar.aquamap-local-original`, sentinel);
  put(`${prefix}chromium-debug.log`, sentinel);
  for (const rel of ['output/phase1-regression/result.txt', 'resources/test-artifacts/check.txt', 'resources/temp/stale.txt', 'resources/backups/old.json', 'resources/app.asar.unpacked/data/custom-quest-progress.json', 'resources/nested/last.log', 'resources/nested/file.tmp', 'resources/nested/Aquamap_data/settings.json']) put(prefix + rel, sentinel);
  const env = { ...process.env };
  delete env.GITHUB_OUTPUT;
  execFileSync(process.execPath, [path.join(fixture, 'tools/make-release-zip.js'), '--notes', 'synthetic privacy regression'],
    { cwd: fixture, env, encoding: 'utf8' });
  const zipPath = path.join(fixture, 'dist', `AquaMap-${version}-win-x64.zip`);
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
