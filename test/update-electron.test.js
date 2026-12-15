'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const asar = require('@electron/asar');
const { prepareBridge } = require('../tools/prepare-update-bridge');
const { walk, writeZip } = require('../tools/make-release-zip');
const { buildDelta } = require('../tools/make-release-delta');
const { restoreZip } = require('../src/update-delta');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('Electron 解压原生 ASAR，旧版可写入兼容 ZIP，首次启动恢复原文件，增量可精确重建', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'original'), next = path.join(dir, 'next');
  const resources = path.join(next, 'resources'), archive = path.join(resources, 'app.asar');
  const src = path.join(dir, 'src'), zip = path.join(dir, 'bridge.zip'), normal = path.join(dir, 'normal.zip');
  const meta = { name: 'sunmap-test', productName: '测试', version: '3.1.1', main: 'main.js' };
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'main.js'), 'module.exports = 1;');
  fs.writeFileSync(path.join(src, 'data.bin'), Buffer.alloc(16384, 7));
  for (const [target, version] of [[root, '3.0.0'], [next, meta.version]]) {
    fs.mkdirSync(path.join(target, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ ...meta, version }));
    await asar.createPackage(src, path.join(target, 'resources', 'app.asar'));
  }
  writeZip(walk(next), normal);
  const bytes = fs.readFileSync(archive);
  assert.throws(() => prepareBridge(resources, { ...meta, version: '0.0.0' }), /mismatch/);
  prepareBridge(resources, meta);
  prepareBridge(resources, meta);
  assert.equal(fs.existsSync(archive), false);
  const entry = JSON.parse(fs.readFileSync(path.join(resources, 'app/package.json')));
  assert.deepEqual(entry, { ...meta, main: 'boot.cjs' });
  writeZip(walk(next), zip);

  // 真正的 Electron fs 在写 .asar 时会按虚拟目录解释。覆盖新旧两条解压路径。
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ELECTRON_NO_ASAR;
  const probe = `
    const fs = require('fs'), raw = require('original-fs'), assert = require('node:assert/strict');
    const path = require('node:path');
    const { extractTo, readZipEntries, extractEntry, buildPlan } = require(${JSON.stringify(require.resolve('../src/update-apply'))});
    const result = extractTo('normal.zip', 'fresh');
    assert.ok(result.ok, result.error);
    assert.throws(() => fs.writeFileSync('legacy.asar', Buffer.from('invalid')));
    const input = raw.readFileSync('bridge.zip');
    for (const item of readZipEntries(input)) {
      const dest = path.join('staging', item.name);
      fs.mkdirSync(path.dirname(dest), {recursive: true});
      fs.writeFileSync(dest, extractEntry(input, item));
    }
    const built = buildPlan('staging', 'original');
    assert.ok(built.ok, built.error);
    assert.deepEqual(built.plan.remove, ['resources/app.asar']);
    assert(built.plan.write.includes('resources/app.pak'));
    assert.deepEqual(raw.readFileSync('fresh/resources/app.asar'), raw.readFileSync('staging/resources/app.pak'));
  `;
  const child = spawnSync(require('electron'), ['-e', probe], { cwd: dir, env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
  assert.equal(child.status, 0, child.stderr || String(child.error));

  const delta = path.join(dir, 'offer.delta'), dest = path.join(dir, 'restored.zip');
  const { files, from, to, sha256, size } = buildDelta(root, zip, '3.0.0', meta.version, delta);
  assert.ok(files.some(f => f.name === 'resources/app.asar' && f.before && f.before !== f.after));
  await restoreZip({ root, dest, delta, from, to, sha256, size });
  assert.deepEqual(fs.readFileSync(dest), fs.readFileSync(zip));
  const calls = [];
  const boot = () => vm.runInNewContext(fs.readFileSync(path.join(resources, 'app', entry.main), 'utf8'), {
    process: { resourcesPath: resources },
    require(id) {
      if (id === 'original-fs') return fs;
      if (id === 'node:path') return path;
      if (id === 'electron') return { app: { setAppPath: p => calls.push(p) } };
      calls.push(id);
    },
  });
  fs.writeFileSync(archive, 'unrelated');
  assert.throws(boot, /多个版本/);
  assert.equal(fs.readFileSync(archive, 'utf8'), 'unrelated');
  fs.unlinkSync(archive);
  boot();
  assert.deepEqual(fs.readFileSync(archive), bytes);
  assert.deepEqual(calls, [archive, path.join(archive, 'main.js')]);
});

function applyHarness() {
  const code = source('main.js');
  const fn = code.slice(code.indexOf('async function applyUpdateAndRestart()')).split('\n}\n')[0] + '\n}';
  const child = new EventEmitter();
  child.unref = () => {};
  const update = { ready: 'release.zip', verifyReady: async () => {} };
  const mock = {
    update, updateState: () => ({ ...update }), pushUpdateState() {}, appLog() {}, path,
    app: { isPackaged: true }, process: { execPath: 'SunMap.exe', resourcesPath: 'resources' },
    UPDATE_DIR: 'updates', fs: { existsSync: () => true, mkdirSync() {}, copyFileSync() {}, writeFileSync() {}, promises: { unlink: async () => {} } },
    updateApply: { extractTo: () => ({ ok: true, files: [] }), buildPlan: () => ({ ok: true, plan: { write: [], remove: [], keep: [] } }) },
    require: name => name === 'child_process' ? { spawn: () => child } : { hashFile: async () => 'digest' },
    setTimeout: () => { mock.scheduled = true; },
  };
  return { apply: vm.runInNewContext(`(${fn})`, mock), child, mock, update };
}

test('更新器启动失败时不退出或泄露路径，再次启动成功后保持安装锁', async () => {
  const { apply, child, mock, update } = applyHarness();
  const failed = apply();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mock.scheduled, undefined);
  child.emit('error', new Error('private path'));
  assert.equal((await failed).error, 'runner-failed');
  assert.equal(update.applying, false);
  assert.equal(mock.scheduled, undefined);
  const retry = apply();
  await new Promise(resolve => setImmediate(resolve));
  child.emit('spawn');
  assert.equal((await retry).ok, true);
  assert.equal(mock.scheduled, true);
  assert.equal((await apply()).error, 'busy');
});

test('安装前签名校验失败会删除候选包并阻止解压', async () => {
  const { apply, mock, update } = applyHarness();
  update.verifyReady = async () => { throw new Error('signature-file-mismatch'); };
  let removed;
  mock.fs.promises.unlink = async file => { removed = file; };
  mock.updateApply.extractTo = () => assert.fail('验签失败后不应解压');
  assert.equal((await apply()).error, 'signature-file-mismatch');
  assert.equal(removed, 'release.zip');
  assert.equal(update.ready, null);
});

test('下载文件丢失时清除待安装状态，解压失败时允许重试', async () => {
  const { apply, mock, update } = applyHarness();
  mock.updateApply.extractTo = () => ({ ok: false, error: 'private path' });
  assert.equal((await apply()).error, 'extract-failed');
  assert.equal(update.ready, 'release.zip');
  mock.fs.existsSync = () => false;
  assert.equal((await apply()).error, 'not-downloaded');
  assert.equal(update.ready, null);
});

test('点击确认后处理 IPC 返回的失败，状态行不再用“已校验”遮住错误', async () => {
  const code = source('renderer/map.js');
  const part = code.slice(code.indexOf('const UPDATE_ERROR_TEXT ='), code.indexOf('async function applyMainState('));
  const elements = {}, notices = [], state = { update: { ready: true, latest: '3.1.1' } };
  const render = vm.runInNewContext(part + '\n({renderUpdateState, onUpdateDownloadClick})', {
    state, $: selector => elements[selector] ??= { dataset: {}, replaceChildren() {}, removeAttribute() {} }, confirm: () => true,
    alert: msg => notices.push(msg), api: { applyUpdate: async () => ({ ok: false, error: 'extract-failed', state: { ...state.update, error: 'extract-failed' } }) },
  });
  await render.onUpdateDownloadClick();
  assert.match(notices[0], /解压/);
  assert.equal(elements['#upd-status'].textContent, notices[0]);
  assert.equal(elements['#upd-download'].disabled, false);
  render.renderUpdateState({ ...state.update, error: 'private path' });
  assert.equal(elements['#upd-status'].className, 'hint warn');
  assert.doesNotMatch(elements['#upd-status'].textContent, /private path|校验通过/);
});

test('检查失败保留页面并可重试，取消回退不会安装', async () => {
  const code = source('renderer/map.js');
  const part = code.slice(code.indexOf('const UPDATE_ERROR_TEXT ='), code.indexOf('async function applyMainState('));
  let attempts = 0, prompt = '', applied = false;
  const elements = {}, state = {};
  const ui = vm.runInNewContext(part + '\n({queryVersions, onUpdateDownloadClick})', {
    state, $: selector => elements[selector] ??= { dataset: {}, replaceChildren() {}, removeAttribute() {} },
    confirm: msg => { prompt = msg; return false; },
    api: { checkUpdate: async () => {
      if (!attempts++) throw new Error('offline');
      return { current: '3.2.2', lastResult: 'no-update' };
    }, applyUpdate: async () => { applied = true; } },
  });
  await ui.queryVersions(false);
  assert.match(elements['#upd-status'].textContent, /重试/);
  assert.equal(elements['#upd-check'].disabled, false);
  await ui.queryVersions(false);
  assert.match(elements['#upd-status'].textContent, /最新版本/);
  state.update = { ready: true, rollback: true, current: '3.2.2', latest: '3.2.0' };
  await ui.onUpdateDownloadClick();
  assert.match(prompt, /3\.2\.2.*3\.2\.0/);
  assert.equal(applied, false);
});
