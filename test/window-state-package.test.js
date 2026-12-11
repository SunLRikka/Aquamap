'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { walk, writeZip } = require('../tools/make-release-zip');
const root = path.join(__dirname, '..');

test('历史助手使用同一原始字节，按 extraResources 进入目录与发行 ZIP', () => {
  const mapping = require('../package.json').build.extraResources.find(x => x.to === 'AquamapWindowState.exe');
  assert.ok(mapping);
  const source = fs.readFileSync(path.join(root, mapping.from));
  assert.equal(crypto.createHash('sha256').update(source).digest('hex'), 'e717a6c0835e06b3f659e7f88c78f456d5f24579e66b6be36023cd3b8bf10cd4');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.ok(main.includes("path.join(process.resourcesPath, 'AquamapWindowState.exe')"));
  assert.ok(main.includes("path.join(__dirname, 'resources', 'AquamapWindowState.exe')"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquamap-resource-test-'));
  const unpacked = path.join(dir, 'win-unpacked');
  const resources = path.join(unpacked, 'resources');
  const exe = path.join(resources, mapping.to);
  const zip = path.join(dir, 'test.zip');
  try {
    fs.mkdirSync(resources, { recursive: true });
    fs.copyFileSync(path.join(root, mapping.from), exe);
    assert.deepEqual(fs.readFileSync(exe), source);
    const files = walk(unpacked);
    assert.deepEqual(files.map(f => f.rel), ['resources/AquamapWindowState.exe']);
    writeZip(files, zip);
    const data = fs.readFileSync(zip);
    const end = data.length - 22;
    assert.equal(data.readUInt32LE(end), 0x06054b50);
    assert.equal(data.readUInt16LE(end + 10), 1);
    const central = data.readUInt32LE(end + 16);
    assert.equal(data.readUInt32LE(central), 0x02014b50);
    assert.equal(data.subarray(central + 46, central + 46 + data.readUInt16LE(central + 28)).toString(), files[0].rel);
    assert.equal(data.readUInt32LE(0), 0x04034b50);
    const start = 30 + data.readUInt16LE(26) + data.readUInt16LE(28);
    const body = data.subarray(start, start + data.readUInt32LE(18));
    assert.equal(data.readUInt16LE(8), 0);
    assert.deepEqual(body, source);
  } finally {
    if (fs.existsSync(zip)) fs.unlinkSync(zip);
    if (fs.existsSync(exe)) fs.unlinkSync(exe);
    if (fs.existsSync(resources)) fs.rmdirSync(resources);
    if (fs.existsSync(unpacked)) fs.rmdirSync(unpacked);
    fs.rmdirSync(dir);
  }
});
