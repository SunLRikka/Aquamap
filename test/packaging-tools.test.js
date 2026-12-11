'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { FileMatcher } = require('app-builder-lib/out/fileMatcher');
const { isPng, resolveRefreshFile } = require('../src/refresh-data');

const ROOT = path.join(__dirname, '..');
const { build } = require('../package.json');
const lock = require('../package-lock.json');
const selectsUnpack = new FileMatcher(ROOT, ROOT, p => p, build.asarUnpack).createFilter();
const selectsAppFile = new FileMatcher(ROOT, ROOT, p => p, build.files).createFilter();
const scripts = ['fetch-economy', 'fetch-market', 'fetch-quests', 'fetch-bosses', 'update-bosses'];

function matches(filter, relativePath) {
  const absolute = path.join(ROOT, relativePath);
  return filter(absolute, fs.statSync(absolute));
}

test('只解包五个更新工具、价格 worker 及纯 Node 需要的实际依赖', () => {
  const seen = new Set();
  function verify(entry) {
    if (seen.has(entry)) return;
    seen.add(entry);
    assert.ok(matches(selectsAppFile, entry), `${entry} 缺少 build.files`);
    assert.ok(matches(selectsUnpack, entry), `${entry} 未物理解包`);
    const code = fs.readFileSync(path.join(ROOT, entry), 'utf8');
    for (const [, request] of code.matchAll(/\brequire\(['"](\.[^'"]+)['"]\)/g)) {
      const resolved = require.resolve(path.resolve(ROOT, path.dirname(entry), request));
      verify(path.relative(ROOT, resolved));
    }
  }
  for (const script of scripts) verify(`tools/${script}.js`);
  verify('src/econ-worker.js');

  const deps = new Set(['socket.io-client']);
  for (const name of deps) {
    const prefix = `node_modules/${name}`;
    const pkg = lock.packages[prefix];
    assert.ok(pkg, `锁文件缺 ${name}`);
    const entry = path.relative(ROOT, require.resolve(path.join(ROOT, prefix)));
    assert.ok(matches(selectsUnpack, `${prefix}/package.json`), `${name} 缺物理包入口`);
    assert.ok(matches(selectsUnpack, entry), `${entry} 未物理解包`);
    for (const dependency of Object.keys(pkg.dependencies || {})) deps.add(dependency);
  }
  for (const entry of ['data/maps-dump.json', 'data/price-index.json', 'src/constants.js', 'renderer/map.html']) {
    assert.ok(matches(selectsAppFile, entry), `${entry} 缺少 build.files`);
    assert.ok(!matches(selectsUnpack, entry), `${entry} 应留在 ASAR`);
  }
});

test('刷新目录只覆盖约定快照及 Boss 头像，缺省时回退至包内 data', t => {
  const refresh = fs.mkdtempSync(path.join(ROOT, 'build', 'refresh-data-test-'));
  const created = [];
  t.after(() => {
    for (const file of created) fs.unlinkSync(file);
    fs.rmdirSync(refresh);
  });
  const bundled = path.join(ROOT, 'data');
  const price = 'economy-dump.json';
  assert.equal(resolveRefreshFile(bundled, refresh, price), path.join(bundled, price));
  for (const entry of [price, 'maps-dump.json']) {
    const output = path.join(refresh, entry);
    fs.writeFileSync(output, '{}');
    created.push(output);
  }
  assert.equal(resolveRefreshFile(bundled, refresh, price), path.join(refresh, price));
  assert.equal(resolveRefreshFile(bundled, null, price), path.join(bundled, price));
  assert.equal(resolveRefreshFile(bundled, refresh, 'maps-dump.json'), path.join(bundled, 'maps-dump.json'));
  assert.equal(resolveRefreshFile(bundled, refresh, 'boss-portraits/../economy-dump.json'), path.join(bundled, price));
});

test('纯 Node 子进程从管道读快照，支持中文及多块输入', () => {
  const input = { label: '价格快照'.repeat(16384) };
  const program = "require('./src/refresh-data').readRefreshInput().then(x => console.log(x.label.length))";
  const result = spawnSync(process.execPath, ['-e', program], {
    cwd: ROOT, encoding: 'utf8', input: JSON.stringify(input), windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  assert.equal(Number(result.stdout.trim()), input.label.length);
});

test('同为 .webp URL 的 Boss 头像按 PNG 标识区分响应类型', () => {
  const portraits = fs.readdirSync(path.join(ROOT, 'data/boss-portraits')).map(file =>
    fs.readFileSync(path.join(ROOT, 'data/boss-portraits', file)));
  assert.ok(portraits.some(isPng));
  assert.ok(portraits.some(body => !isPng(body) && body.toString('ascii', 8, 12) === 'WEBP'));
  assert.equal(isPng(Buffer.from([0x89, 0x50])), false);
});

test('五个更新脚本以纯 Node 运行，接收 stdin 并只写临时刷新目录', t => {
  const refresh = fs.mkdtempSync(path.join(ROOT, 'build', 'refresh-tools-test-'));
  const removeFixture = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const dest = path.join(dir, entry.name);
      if (entry.isDirectory()) removeFixture(dest);
      else fs.unlinkSync(dest);
    }
    fs.rmdirSync(dir);
  };
  t.after(() => removeFixture(refresh));
  const fakeUpstream = String.raw`
    const { EventEmitter } = require('node:events');
    const socket = new EventEmitter();
    socket.disconnect = () => {};
    socket.close = () => {};
    socket.timeout = () => socket;
    socket.emitWithAck = (event) => Promise.resolve({ data: event.endsWith('iMGetMapList')
      ? [{ id: 'fixture-map' }] : { bosses: [{ id: 'fixture-boss' }], spawns: [] } });
    require('socket.io-client').io = () => { queueMicrotask(() => socket.emit('connect')); return socket; };
    globalThis.fetch = async (address) => {
      const url = new URL(address);
      if (url.host === 'portrait.invalid') throw new Error('随包头像应该跳过');
      if (url.pathname === '/') return new Response('static/1.2.3/');
      if (url.pathname === '/api/tarkov/boss/list') {
        return Response.json({ data: { data: [{ id: 'fixture-boss', imagePortraitLink: 'https://portrait.invalid/', portrait: 'fixture-boss.webp' }] } });
      }
      if (url.host !== 'json.tarkov.dev') throw new Error('unexpected URL: ' + url);
      const name = url.pathname.split('/').pop();
      if (name === 'barters') return Response.json({ data: [{ id: 'fixture-barter', requiredItems: [{ item: 'fixture', count: 2 }] }] });
      if (name === 'crafts') return Response.json({ data: [] });
      if (name === 'tasks') return Response.json({ data: { tasks: [{ id: 'fixture-quest', traderRequirements: [{
        requirementType: 'level', compareMethod: '>=', value: url.pathname.startsWith('/pve/') ? 3 : 2,
        trader: '54cb57776803fa99248b456e',
      }] }] } });
      return Response.json({ data: {} });
    };
  `;
  const mockFile = path.join(refresh, 'mock-upstream.cjs');
  fs.writeFileSync(mockFile, fakeUpstream);
  const map = { id: 'fixture-map', name: '测试图', detail: { id: 'fixture-map', bosses: [], spawns: [] } };
  const inputs = {
    'fetch-market': { items: [{ id: 'fixture', p: { regular: { avg: 123 } } }] },
    'fetch-bosses': ['fixture-boss.webp'],
    'fetch-quests': { maps: [map] },
    'update-bosses': { maps: [map] },
  };
  for (const script of scripts) {
    const result = spawnSync(process.execPath, ['--require', mockFile, path.join(ROOT, 'tools', `${script}.js`), '--refresh'], {
      env: { ...process.env, TARKOV_REFRESH_DIR: refresh, TARKOV_NO_CACHE: '1' },
      cwd: ROOT, input: JSON.stringify(inputs[script] || null), encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    assert.equal(result.status, 0, `${script}: ${result.stdout}\n${result.stderr}\n${result.error || ''}`);
    assert.doesNotMatch(result.stderr, /随包头像应该跳过/);
  }
  fs.unlinkSync(mockFile);
  const read = name => JSON.parse(fs.readFileSync(path.join(refresh, name), 'utf8'));
  for (const name of ['economy-dump.json', 'price-index.json', 'market-dump.json',
    'quests-dump.json', 'bosses-dump.json', 'bosses-live.json']) assert.ok(read(name).fetchedAt, name);
  const gates = read('quests-dump.json').tasks.find(task => task.id === 'fixture-quest').traderLevelsByMode;
  assert.equal(gates.regular[0].level, 2);
  assert.equal(gates.pve[0].level, 3);
  assert.equal(read('market-dump.json').barters.find(b => b.mode === 'regular').sourcePrice, 246);
  assert.equal(read('bosses-live.json').maps[map.id].bosses[0].id, 'fixture-boss');
  assert.deepEqual(fs.readdirSync(refresh).sort(), ['boss-update.log', 'bosses-dump.json', 'bosses-live.json',
    'economy-dump.json', 'market-dump.json', 'price-index.json', 'quests-dump.json']);
});
