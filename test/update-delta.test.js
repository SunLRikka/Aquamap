'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync, sign } = require('node:crypto');
const { MANIFEST_NAME } = require('../src/update-signature');
const { digest, restoreZip } = require('../src/update-delta');
const { checkHistory, downloadRelease, normalizeRelease, proxyConfig, downloadAsset } = require('../src/update-check');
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
    fs.writeFileSync(path.join(target, 'resources', 'LICENSE-SunMap.txt'), target === next ? 'updated credits' : 'old credits');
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
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const payload = JSON.stringify({ schema: 1, version: to, assets: assets.map(({ name, size }, i) =>
    ({ name, size, sha256: digest(i ? zip : patch) })) });
  const envelope = { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') };
  const transport = (fetch, opts = {}) => ({
    acceleration: false, verificationKey: publicKey, ...opts,
    netFetch: (url, request) => url.endsWith(MANIFEST_NAME) ? Response.json(envelope) : fetch(url, request),
  });
  return { root, next, dest, delta, from, to, zip, patch, meta, envelope, transport,
    release: normalizeRelease(meta, from), size: zip.length, sha256: digest(zip) };
}

test('signed delta carries updated license text and only matches the intended source and target', async t => {
  const f = fixture(t);
  assert.equal(normalizeRelease(f.meta, '2.6.9').delta, undefined);
  assert.equal(normalizeRelease({ ...f.meta, body: f.meta.body.split('\n')[0] }, f.from).delta, undefined);
  const result = await downloadRelease(f.release, f.dest, f.root, f.transport(async url => {
    assert.match(url, /\.delta$/);
    return new Response(f.patch);
  }));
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
  // Some local Windows runtimes create the junction but deny traversing it.
  // Check the fixture before invoking restoreZip. GitHub Actions must exercise both assertions.
  if (process.platform === 'win32' && !process.env.GITHUB_ACTIONS) {
    try {
      await fs.promises.realpath(alias);
    } catch (error) {
      if (error.code !== 'UNKNOWN') throw error;
      t.skip('Windows runtime cannot traverse the newly created directory junction');
      return;
    }
  }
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
    const result = await downloadRelease(f.release, f.dest, f.root, f.transport(async url => {
      urls.push(url); return new Response(url.endsWith('.delta') ? patch : f.zip);
    }));
    assert.equal(result.ok, true);
    assert.deepEqual(urls.map(u => path.extname(u)), ['.delta', '.zip']);
    assert.deepEqual(fs.readFileSync(f.dest), f.zip);
  }
});

test('concurrent probes choose the fastest ZIP source, skip HTML, and fail over after a stall', async t => {
  const f = fixture(t);
  const original = f.release.asset.browser_download_url;
  const mirror = 'https://ghfast.top/' + original;
  const fake = 'https://gh-proxy.com/' + original;
  const seen = [], probed = [];
  let releaseProbes;
  const allStarted = new Promise(resolve => { releaseProbes = resolve; });
  const html = () => new Response('<html>Access denied</html>');
  const result = await downloadRelease(f.release, f.dest, null, f.transport(async (url, { headers, signal }) => {
    if (headers.Range) {
      probed.push(url);
      if (probed.length === 4) releaseProbes();
      await allStarted;
      if (url === mirror) return new Response(f.zip);
      if (url === original) {
        await new Promise(resolve => setTimeout(resolve, 30));
        return new Response(f.zip);
      }
      return html();
    }
    seen.push(url);
    if (url === fake) return html();
    if (url === original) return new Response(f.zip);
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(f.zip.subarray(0, 8));
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    } }));
  }, { acceleration: true, idleTimeoutMs: 65 }));
  assert.equal(result.ok, true);
  assert.equal(probed.length, 4);
  assert.deepEqual(seen, [mirror, original]);
  await result.verifyReady(f.dest);
  assert.deepEqual(fs.readFileSync(f.dest), f.zip);
});

test('one altered byte in a signed ZIP stops installation and removes the partial file', async t => {
  const f = fixture(t);
  const changed = Buffer.from(f.zip);
  changed[changed.length - 1] ^= 1;
  const valid = await downloadRelease(f.release, f.dest, null, f.transport(async () => new Response(f.zip)));
  assert.equal(valid.ok, true);
  await valid.verifyReady(f.dest);
  fs.writeFileSync(f.dest, changed);
  await assert.rejects(valid.verifyReady(f.dest), /signature-file-mismatch/);
  fs.unlinkSync(f.dest);
  const corrupt = await downloadRelease(f.release, f.dest, null, f.transport(async () => new Response(changed)));
  assert.equal(corrupt.error, 'signature-file-mismatch');
  assert.equal(fs.existsSync(f.dest + '.part'), false);
  assert.equal(fs.existsSync(f.dest), false);
});

test('回退的签名和完整包可从 GitHub 资产 API 下载，短探测失败仍可验签安装', async t => {
  const f = fixture(t);
  const zip = { ...f.release.asset, id: 102 };
  const signature = { name: MANIFEST_NAME, size: 455, id: 101,
    browser_download_url: zip.browser_download_url.replace(zip.name, MANIFEST_NAME) };
  const meta = { ...f.meta, draft: false, prerelease: false, assets: [zip, signature] };
  const history = await checkHistory({ currentVersion: '2.9.0', requireSignature: true,
    acceleration: false, netFetch: async () => Response.json([meta]) });
  const [release] = history.versions;
  const binary = [];
  const result = await downloadRelease(release, f.dest, f.root, {
    acceleration: false,
    verificationKey: f.transport().verificationKey,
    netFetch: async (url, { headers }) => {
      if (url === signature.browser_download_url || url === zip.browser_download_url) {
        return new Response(null, { status: 503 });
      }
      assert.match(url, /^https:\/\/api\.github\.com\/repos\/SunLRikka\/SunMap\/releases\/assets\/10[12]$/);
      assert.equal(headers.Accept, 'application/octet-stream');
      if (url.endsWith('/101')) return Response.json(f.envelope);
      if (headers.Range) return new Response(null, { status: 416 });
      binary.push(url);
      return new Response(f.zip);
    },
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(binary.length, 1);
  await result.verifyReady(f.dest);
  assert.deepEqual(fs.readFileSync(f.dest), f.zip);
});

test('常规更新在签名链接失败及全部短探测超时后仍可从官方源完成校验', async t => {
  const f = fixture(t);
  const zip = { ...f.release.asset, id: 102 };
  const signature = { name: MANIFEST_NAME, size: 455, id: 101,
    browser_download_url: zip.browser_download_url.replace(zip.name, MANIFEST_NAME) };
  const release = normalizeRelease({ ...f.meta, assets: [zip, signature] }, f.from);
  const result = await downloadRelease(release, f.dest, null, {
    acceleration: true,
    verificationKey: f.transport().verificationKey,
    netFetch: async (url, { headers }) => {
      if (url === signature.browser_download_url) return new Response(null, { status: 502 });
      if (url.endsWith('/101')) return Response.json(f.envelope);
      if (headers.Range) throw new Error('timeout');
      assert.equal(url, zip.browser_download_url);
      return new Response(f.zip);
    },
  });
  assert.equal(result.ok, true, result.error);
  await result.verifyReady(f.dest);
  assert.deepEqual(fs.readFileSync(f.dest), f.zip);
});

test('slow transfers and HTML returned after a successful probe both switch sources', async t => {
  const f = fixture(t);
  const direct = f.release.asset.browser_download_url;
  const first = 'https://ghfast.top/' + direct;
  const second = 'https://gh-proxy.com/' + direct;
  const downloads = [], failures = [];
  const result = await downloadRelease(f.release, f.dest, null, f.transport(async (url, { headers }) => {
    if (headers.Range) {
      if (!url.startsWith('https://gh-proxy.org/')) {
        const delay = url === first ? 0 : url === second ? 20 : 60;
        await new Promise(resolve => setTimeout(resolve, delay));
        return new Response(f.zip);
      }
      return new Response(null, { status: 503 });
    }
    downloads.push(url);
    if (url === direct) return new Response(f.zip);
    if (url === second) return new Response('<html>Download failed</html>');
    let timer;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(f.zip.subarray(0, 5));
        timer = setInterval(() => controller.enqueue(Buffer.from([0])), 8);
      },
      cancel() { clearInterval(timer); },
    }));
  }, { acceleration: true, speedWindowMs: 55, idleTimeoutMs: 250,
    onMirrorFallback: (_source, error) => failures.push(error) }));
  assert.equal(result.ok, true);
  assert.deepEqual(downloads, [first, second, direct]);
  assert.deepEqual(failures, ['source-too-slow', 'invalid-asset-content']);
  assert.equal(fs.existsSync(f.dest + '.part'), false);
});

test('missing, malformed and invalid signatures stop before requesting the ZIP', async t => {
  const f = fixture(t);
  for (const [error, response] of [
    ['signature-missing', () => new Response(null, { status: 404 })],
    ['signature-format', () => Response.json({ signature: 'malformed' })],
    ['signature-invalid', () => Response.json({ ...f.envelope, payload: f.envelope.payload + ' ' })],
  ]) {
    const result = await downloadRelease(f.release, f.dest, null, {
      ...f.transport(async () => {}),
      netFetch: async url => {
        assert.ok(url.endsWith(MANIFEST_NAME));
        return response();
      },
    });
    assert.equal(result.error, error);
    assert.equal(fs.existsSync(f.dest + '.part'), false);
  }
});

test('cancel clears temporary files, never triggers full fallback, retry reports speed', async t => {
  const f = fixture(t), ctrl = new AbortController();
  const seen = [];
  const result = await downloadRelease(f.release, f.dest, f.root,
    f.transport(async url => { seen.push(url); return new Response(f.patch); },
      { signal: ctrl.signal, onProgress: p => { if (p.got) ctrl.abort(); } }));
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
