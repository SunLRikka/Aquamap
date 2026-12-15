'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { digest, restoreZip } = require('../src/update-delta');
const { downloadRelease, normalizeRelease, proxyConfig, downloadAsset } = require('../src/update-check');
const { buildDelta } = require('../tools/make-release-delta');
const { walk, writeZip } = require('../tools/make-release-zip');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-delta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'installed'), next = path.join(dir, 'candidate');
  for (const target of [root, next]) {
    fs.mkdirSync(path.join(target, 'resources', 'app.asar.unpacked'), { recursive: true });
    fs.writeFileSync(path.join(target, 'main.dll'), Buffer.alloc(16384, 5));
    fs.writeFileSync(path.join(target, 'resources', 'app.asar.unpacked', 'fresh.js'), target === next ? 'new' : 'old');
  }
  const src = path.join(dir, 'source.zip'), dest = path.join(dir, 'out.zip'), delta = path.join(dir, 'offer.delta');
  writeZip(walk(next), src);
  const zip = fs.readFileSync(src);
  const from = '2.7.0', to = '2.8.0';
  const manifest = buildDelta(root, src, from, to, delta);
  assert.ok(manifest.files.every(f => f.after.length === 64));
  const patch = fs.readFileSync(delta);
  const asset = (name, data) => ({ name, size: data.length, browser_download_url: 'https://github.com/SunLRikka/SunMap/releases/download/v2.8.0/' + name });
  const assets = [asset('SunMap-2.7.0-to-2.8.0-win-x64.delta', patch), asset('SunMap-2.8.0-win-x64.zip', zip)];
  const meta = { tag_name: 'v' + to, assets, body: `${digest(zip)}  ${assets[1].name}\n${digest(patch)}  ${assets[0].name}` };
  return { root, next, dest, delta, from, to, zip, patch, meta, release: normalizeRelease(meta, from), size: zip.length, sha256: digest(zip) };
}

test('delta rebuilds the exact ZIP and only matches the intended source and target', async t => {
  const f = fixture(t);
  assert.equal(normalizeRelease(f.meta, '2.6.9').delta, undefined);
  assert.equal(normalizeRelease({ ...f.meta, body: f.meta.body.split('\n')[0] }, f.from).delta, undefined);
  const result = await downloadRelease(f.release, f.dest, f.root, { netFetch: async url => {
    assert.match(url, /\.delta$/);
    return new Response(f.patch);
  } });
  assert.equal(result.incremental, true);
  assert.deepEqual(fs.readFileSync(f.dest), f.zip);
  assert.equal(fs.existsSync(f.dest + '.delta'), false);
  assert.equal(fs.readFileSync(path.join(f.root, 'resources/app.asar.unpacked/fresh.js'), 'utf8'), 'old');
});

test('installation root aliases work while a nested link outside the root is rejected', async t => {
  const f = fixture(t);
  const alias = path.join(path.dirname(f.root), 'installation-link');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(f.root, alias, linkType);
  await restoreZip({ ...f, root: alias });
  assert.deepEqual(fs.readFileSync(f.dest), f.zip);
  const outside = path.join(path.dirname(f.root), 'outside');
  const resources = path.join(f.root, 'resources');
  fs.renameSync(resources, outside);
  fs.symlinkSync(outside, resources, linkType);
  await assert.rejects(restoreZip({ ...f, root: alias }), /delta-base/);
});

test('changed runtime, corrupted delta and wrong local base fail closed or fall back to verified full ZIP', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'main.dll'), 'changed');
  assert.equal(buildDelta(f.root, path.join(path.dirname(f.dest), 'source.zip'), f.from, f.to, f.delta), null);
  await assert.rejects(restoreZip(f), /delta-base/);
  for (const patch of [f.patch, Buffer.from('broken')]) {
    const urls = [];
    const result = await downloadRelease(f.release, f.dest, f.root, { netFetch: async url => {
      urls.push(url); return new Response(url.endsWith('.delta') ? patch : f.zip);
    } });
    assert.equal(result.ok, true);
    assert.deepEqual(urls.map(u => path.extname(u)), ['.delta', '.zip']);
    assert.deepEqual(fs.readFileSync(f.dest), f.zip);
  }
});

test('mirror verifies the ZIP and falls back to GitHub when its contents differ', async t => {
  const f = fixture(t);
  const original = f.release.asset.browser_download_url;
  const mirror = 'https://ghfast.top/' + original;
  for (const valid of [true, false]) {
    const seen = [];
    const result = await downloadRelease(f.release, f.dest, null, { mirror: true, netFetch: async url => {
      seen.push(url);
      return new Response(url === mirror && !valid ? Buffer.alloc(f.size) : f.zip);
    } });
    assert.equal(result.ok, true);
    assert.deepEqual(seen, valid ? [mirror] : [mirror, original]);
    assert.deepEqual(fs.readFileSync(f.dest), f.zip);
  }
});

test('cancel clears temporary files, never triggers full fallback, retry reports speed', async t => {
  const f = fixture(t), ctrl = new AbortController();
  const seen = [];
  const result = await downloadRelease(f.release, f.dest, f.root, { signal: ctrl.signal,
    netFetch: async url => { seen.push(url); return new Response(f.patch); }, onProgress: () => ctrl.abort() });
  assert.equal(result.error, 'cancelled');
  assert.equal(seen.length, 1);
  assert.ok(!fs.existsSync(f.dest + '.delta.part'));
  let speed;
  const retry = await downloadAsset(f.release.asset.browser_download_url, f.dest, { expectedSha256: f.sha256,
    netFetch: async () => new Response(f.zip, { headers: { 'content-length': String(f.size) } }),
    onProgress: p => { speed = p.speed; } });
  assert.equal(retry.ok, true);
  assert.ok(speed > 0);
});

test('update proxy modes reject credentials, paths, and malformed rules', () => {
  assert.deepEqual(proxyConfig(), { mode: 'system' });
  assert.deepEqual(proxyConfig('direct'), { mode: 'direct' });
  for (const address of ['http://127.0.0.1:7897', 'socks5://localhost:1080', 'https://[::1]:443']) {
    assert.deepEqual(proxyConfig('manual', address), { mode: 'fixed_servers', proxyRules: address });
  }
  for (const address of ['http://name:pw@host:80', 'file://host:10', 'http://host:0', 'http://host:99999', 'http://x:80/path', '']) {
    assert.throws(() => proxyConfig('manual', address), /invalid-proxy/);
  }
});

test('换图标后复用平移的相同资源，真实变化超过上限仍退回全包', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunmap-resource-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'installed'), candidate = path.join(dir, 'candidate');
  fs.mkdirSync(root);
  fs.mkdirSync(candidate);
  const src = path.join(dir, 'release.zip'), delta = path.join(dir, 'release.delta');
  const tail = Buffer.alloc(2 * 1024 * 1024);
  for (let i = 0; i < tail.length; i++) tail[i] = i % 251;
  const exe = path.join(candidate, 'SunMap.exe');
  fs.writeFileSync(path.join(root, 'SunMap.exe'), tail);
  fs.writeFileSync(exe, Buffer.concat([Buffer.alloc(83001, 2), tail]));
  writeZip(walk(candidate), src);
  const from = '3.0.0', to = '3.1.0';
  const manifest = buildDelta(root, src, from, to, delta);
  assert.ok(manifest && fs.statSync(delta).size < tail.length / 2);
  const dest = path.join(dir, 'restored.zip');
  await restoreZip({ root, from, to, delta, dest, sha256: manifest.sha256, size: manifest.size });
  assert.equal(digest(fs.readFileSync(dest)), digest(fs.readFileSync(src)));
  fs.writeFileSync(exe, Buffer.alloc(tail.length + 83001, 1));
  const other = path.join(dir, 'other.zip');
  writeZip(walk(candidate), other);
  assert.equal(buildDelta(root, other, from, to, delta), null);
});
