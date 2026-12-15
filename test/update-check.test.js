// 自动更新的"判断"部分（用户 2026-12-01：用 GitHub 做自动更新）。
//
// 这里只测纯函数：版本比较、资产挑选、SHA256 提取、Release 归一化。
// 不测网络 —— 网络失败本来就被设计成"什么都不影响"，用真请求测只会引入不稳定。
//
// 为什么版本比较值得单测：本项目真实出现过 `2.6.6测试版` 这种 tag，
// 以及 `2.6.10` 与 `2.6.9` 这种"字符串比会反"的情况。这两类错都会直接影响
// "要不要提示用户升级" —— 判反了就是无限提示升级 / 永远不提示。
const test = require('node:test');
const assert = require('node:assert');

const uc = require('../src/update-check.js');

test('parseVersion：容忍 v 前缀、缺位补 0、中文"测试版"后缀', () => {
  assert.deepStrictEqual(
    (({ major, minor, patch, isPre }) => ({ major, minor, patch, isPre }))(uc.parseVersion('2.6.7')),
    { major: 2, minor: 6, patch: 7, isPre: false },
  );
  const v = uc.parseVersion('v2.6.7');
  assert.strictEqual(v.major, 2);
  assert.strictEqual(v.isPre, false);
  const short = uc.parseVersion('2.6');
  assert.strictEqual(short.patch, 0);
  // 中文后缀必须当成预发布：否则 "2.6.6测试版" 会被认为与 2.6.6 同级甚至更高
  const cn = uc.parseVersion('2.6.6测试版');
  assert.strictEqual(cn.patch, 6);
  assert.strictEqual(cn.isPre, true, '中文后缀要识别为预发布');
  assert.strictEqual(uc.parseVersion(''), null);
  assert.strictEqual(uc.parseVersion(null), null);
});

test('compareVersions：逐段按数字比，2.6.10 > 2.6.9', () => {
  assert.ok(uc.compareVersions('2.6.10', '2.6.9') > 0, '字符串直接比会得到相反的结论');
  assert.ok(uc.compareVersions('2.6.9', '2.6.10') < 0);
  assert.ok(uc.compareVersions('2.6.7', '2.6.7') === 0);
  assert.ok(uc.compareVersions('v2.7.0', '2.6.9') > 0);
  assert.ok(uc.compareVersions('3.0.0', '2.99.99') > 0);
});

test('compareVersions：预发布低于同号正式版', () => {
  assert.ok(uc.compareVersions('2.6.6-beta', '2.6.6') < 0);
  assert.ok(uc.compareVersions('2.6.6', '2.6.6-beta') > 0);
  // 中文"测试版"同理 —— 这正是本项目发版时的真实写法
  assert.ok(uc.compareVersions('2.6.6测试版', '2.6.6') < 0, '中文测试版不能高于正式版');
  assert.ok(uc.compareVersions('2.6.7测试版', '2.6.6') > 0, '但主版本更高就该算更新');
});

test('compareVersions：预发布之间按段比（数字段按数字）', () => {
  assert.ok(uc.compareVersions('2.6.6-beta.2', '2.6.6-beta.1') > 0);
  assert.ok(uc.compareVersions('2.6.6-beta.10', '2.6.6-beta.9') > 0);
  assert.ok(uc.compareVersions('2.6.6-beta', '2.6.6-beta.1') < 0, '段少的一方更低');
  // semver：数字标识优先级低于字母标识
  assert.ok(uc.compareVersions('1.0.0-1', '1.0.0-alpha') < 0);
});

test('compareVersions：解析失败时按"更旧"处理，不抛异常', () => {
  assert.strictEqual(uc.compareVersions('', ''), 0);
  assert.ok(uc.compareVersions('abc', '1.0.0') < 0);
  assert.ok(uc.compareVersions('1.0.0', 'abc') > 0);
});

test('pickWindowsAsset：优先 win-x64 的 zip', () => {
  const assets = [
    { name: 'SHA256SUMS.txt' },
    { name: 'latest.yml' },
    { name: 'SunMap-2.6.7-win-x64.zip' },
    { name: 'src.zip' },
  ];
  const pick = uc.pickWindowsAsset(assets);
  assert.strictEqual(pick.name, 'SunMap-2.6.7-win-x64.zip');
});

test('pickWindowsAsset：排除服务端/源码包，非 zip 一律不选', () => {
  const pick = uc.pickWindowsAsset([
    { name: 'sunmap-server-win-x64.zip' },
    { name: 'source-code.zip' },
    { name: 'SunMap-2.6.7-win-x64.zip' },
    { name: 'sunmap.exe' },
  ]);
  assert.strictEqual(pick.name, 'SunMap-2.6.7-win-x64.zip');
  assert.strictEqual(uc.pickWindowsAsset([{ name: 'a.exe' }]), null);
  assert.strictEqual(uc.pickWindowsAsset([]), null);
  assert.strictEqual(uc.pickWindowsAsset(null), null);
});

test('pickWindowsAsset：只有一个不完美的 zip 时也要能用（宁可给，也比没有强）', () => {
  const pick = uc.pickWindowsAsset([{ name: '2.6.7测试版.zip' }]);
  assert.ok(pick, '历史上手工传过中文名 zip，不能因为名字不规矩就完全放弃');
  assert.strictEqual(pick.name, '2.6.7测试版.zip');
});

test('findSha256：支持"<hex>  文件名"与"文件名: <hex>"两种写法', () => {
  const h = 'a'.repeat(64);
  const name = 'SunMap-2.6.7-win-x64.zip';
  assert.strictEqual(uc.findSha256(`${h}  ${name}`, name), h);
  assert.strictEqual(uc.findSha256(`${name}: ${h}`, name), h);
  // 大小写归一
  assert.strictEqual(uc.findSha256(`${h.toUpperCase()}  ${name}`, name), h);
  // 不能把别的文件的摘要当成自己的
  const other = 'b'.repeat(64);
  assert.strictEqual(uc.findSha256(`${other}  another.zip\n${h}  ${name}`, name), h);
  assert.strictEqual(uc.findSha256('没有任何摘要', name), null);
  // 长度不对的 hex 不认
  assert.strictEqual(uc.findSha256(`${'c'.repeat(40)}  ${name}`, name), null);
});

test('normalizeRelease：当前已是最新 → hasUpdate=false', () => {
  const r = uc.normalizeRelease({
    tag_name: 'v2.6.7',
    body: '修了一些 bug',
    assets: [{ name: 'SunMap-2.6.7-win-x64.zip', browser_download_url: 'https://github.com/x/y.zip', size: 100 }],
  }, '2.6.7');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.latest, '2.6.7');
  assert.strictEqual(r.hasUpdate, false);
  assert.ok(r.asset, '即使不用更新，也应该带上资产信息');
});

test('normalizeRelease：有新版 → hasUpdate=true 并挑出资产', () => {
  const r = uc.normalizeRelease({
    tag_name: '2.6.8',
    body: `${'d'.repeat(64)}  SunMap-2.6.8-win-x64.zip`,
    assets: [{ name: 'SunMap-2.6.8-win-x64.zip', browser_download_url: 'https://github.com/x/y.zip', size: 2048 }],
  }, '2.6.7');
  assert.strictEqual(r.hasUpdate, true);
  assert.strictEqual(r.latest, '2.6.8');
  assert.strictEqual(r.sha256, 'd'.repeat(64));
  assert.strictEqual(r.asset.name, 'SunMap-2.6.8-win-x64.zip');
});

test('2.6.9 测试包可识别 2.7.0 正式版的 Windows 目录包及校验值，更新后不再提示', () => {
  const name = 'AquaMap-2.7.0-win-x64.zip';
  const digest = 'b'.repeat(64);
  const release = { tag_name: 'v2.7.0', draft: false, prerelease: false, body: `${digest}  ${name}`,
    assets: [{ name: 'latest.json' }, { name: 'SHA256SUMS.txt' }, { name, browser_download_url: `https://github.com/SunLRikka/SunMap/releases/download/v2.7.0/${name}` }] };
  const offer = uc.normalizeRelease(release, '2.6.9');
  assert.ok(offer.hasUpdate);
  assert.strictEqual(offer.asset.name, name);
  assert.strictEqual(offer.sha256, digest);
  assert.strictEqual(uc.normalizeRelease(release, '2.7.0').hasUpdate, false);
});

test('normalizeRelease：用户没开预发布 → 预发布版本直接跳过', () => {
  const r = uc.normalizeRelease({
    tag_name: '2.7.0-beta.1',
    assets: [{ name: 'SunMap-2.7.0-beta.1-win-x64.zip', browser_download_url: 'https://github.com/x/y.zip' }],
  }, '2.6.7');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.hasUpdate, false, '普通用户不该被推测试版');
  assert.strictEqual(r.skipped, 'prerelease');
});

test('normalizeRelease：用户开了预发布 → 预发布也算更新', () => {
  const r = uc.normalizeRelease({
    tag_name: '2.7.0-beta.1',
    assets: [{ name: 'SunMap-2.7.0-beta.1-win-x64.zip', browser_download_url: 'https://github.com/x/y.zip' }],
  }, '2.6.7', { allowPrerelease: true });
  assert.strictEqual(r.hasUpdate, true);
});

test('normalizeRelease：脏数据不抛异常', () => {
  assert.strictEqual(uc.normalizeRelease(null, '2.6.7').ok, false);
  assert.strictEqual(uc.normalizeRelease({}, '2.6.7').ok, false);
  assert.strictEqual(uc.normalizeRelease({ tag_name: '这不是版本号' }, '2.6.7').ok, false);
});

test('仓库地址只有一个来源，且能按环境变量覆盖（换仓库只改一处）', () => {
  assert.ok(uc.API_LATEST.includes(`/repos/${uc.OWNER}/${uc.REPO}/releases/latest`));
  assert.strictEqual(uc.RELEASES_PAGE, `https://github.com/${uc.OWNER}/${uc.REPO}/releases`);
  // main.js 的兜底链接必须来自这里 —— 否则换了仓库会出现"检查走新仓库、兜底链接还指老仓库"
  const fs = require('node:fs');
  const path = require('node:path');
  const MAIN = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(/const UPDATE_PAGE = updateCheck\.RELEASES_PAGE;/.test(MAIN),
    'main.js 的 UPDATE_PAGE 必须引用 update-check 里的 RELEASES_PAGE');
  assert.ok(!/const UPDATE_PAGE = 'https:\/\/github\.com/.test(MAIN),
    'main.js 里不该再写死第二份发布页地址');
});

test('update check uses Electron with no credentials and validates each redirect target', async () => {
  const responses = [];
  const netFetch = async (url, opts) => {
    responses.push(url);
    assert.equal(opts.redirect, 'manual');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.bypassCustomProtocolHandlers, true);
    if (responses.length === 1) return new Response(null, { status: 302, headers: { location: '/validated' } });
    return Response.json({ tag_name: 'v2.6.9' });
  };
  const result = await uc.checkLatest({ currentVersion: '2.6.8', netFetch });
  assert.equal(result.hasUpdate, true);
  assert.deepEqual(responses, [uc.API_LATEST, 'https://api.github.com/validated']);
  for (const [location, error] of [['http://github.com/', 'not-https'],
    ['https://github.com.example.org/', 'host-not-allowed:github.com.example.org'],
    ['https://user@github.com/', 'invalid-update-authority']]) {
    const response = await uc.checkLatest({
      netFetch: async () => new Response(null, { status: 302, headers: { location } }),
    });
    assert.deepEqual(response, { ok: false, error });
  }
});

test('update check uses verified Node HTTPS after Electron transport failure, not HTTP status', async t => {
  const https = require('node:https');
  const { Readable } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const nodeRequest = t.mock.method(https, 'request', (url, options, callback) => {
    assert.equal(url.href, uc.API_LATEST);
    assert.equal(options.rejectUnauthorized, true);
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = () => queueMicrotask(() => {
      const res = Readable.from([Buffer.from('{"tag_name":"v2.6.9"}')]);
      Object.assign(res, { statusCode: 200, headers: {} });
      callback(res);
    });
    return req;
  });
  assert.equal((await uc.checkLatest()).ok, true);
  assert.deepEqual(await uc.checkLatest({ netFetch: async () => { throw new Error('ERR_CERT_AUTHORITY_INVALID'); } }),
    { ok: false, error: 'ERR_CERT_AUTHORITY_INVALID' });
  assert.deepEqual(await uc.checkLatest({ netFetch: async () => new Response(null, { status: 404 }) }), { ok: false, error: 'no-release' });
  assert.equal(nodeRequest.mock.callCount(), 1);
});

test('download follows verified release CDN and removes partial files on failed integrity', async () => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const hash = require('node:crypto').createHash('sha256').update('content').digest('hex');
  const scratch = await fs.mkdtemp(path.join(__dirname, 'tmp-update-'));
  const dest = path.join(scratch, 'payload.zip');
  const src = 'https://github.com/owner/repo/releases/download/v1/app.zip';
  const cdn = 'https://release-assets.githubusercontent.com/fake-asset';
  const netFetch = async url => url === src ? new Response(null, { status: 302, headers: { location: cdn } })
    : new Response('content', { headers: { 'content-length': '7' } });
  try {
    assert.equal((await uc.downloadAsset(src, dest, { netFetch, expectedSha256: hash })).ok, true);
    assert.equal(await fs.readFile(dest, 'utf8'), 'content');
    const mismatch = await uc.downloadAsset(src, dest, { netFetch, expectedSha256: '0'.repeat(64) });
    assert.equal(mismatch.error, 'sha256-mismatch');
    assert.deepEqual(await fs.readdir(scratch), ['payload.zip']);
  } finally {
    await fs.unlink(dest).catch(() => {});
    await fs.rmdir(scratch);
  }
});


test('Electron 33 redirect fallback uses ClientRequest and revalidates the target', async () => {
  const { EventEmitter } = require('node:events');
  const src = 'https://github.com/owner/project/releases/download/v1.0.0/latest.json';
  const accepted = 'https://release-assets.githubusercontent.com/blob';
  const calls = [];
  const netFetch = async url => {
    calls.push(url);
    if (url === src) throw new Error('net::ERR_FAILED');
    return Response.json({ tag_name: 'v2.6.9' });
  };
  const fallback = location => opts => {
    assert.equal(opts.redirect, 'manual');
    assert.equal(opts.credentials, 'omit');
    const req = new EventEmitter();
    req.abort = () => {};
    req.end = () => queueMicrotask(() => req.emit('redirect', 302, 'GET', location));
    return req;
  };
  assert.equal((await uc.checkLatest({ apiUrl: src, netFetch, netRequest: fallback(accepted) })).ok, true);
  assert.deepEqual(calls, [src, accepted]);
  assert.deepEqual(await uc.checkLatest({ apiUrl: src, netFetch, netRequest: fallback('https://example.com/') }),
    { ok: false, error: 'host-not-allowed:example.com' });
});

test('更新网络每次重新读取系统代理，两个 Electron 请求入口共用更新会话', async t => {
  const calls = [];
  const isolated = {
    setProxy: async config => calls.push(['setProxy', config]),
    forceReloadProxyConfig: async () => calls.push(['reload']),
    closeAllConnections: async () => calls.push(['close']),
    fetch() { return this; },
  };
  const request = t.mock.fn(options => options);
  const transport = uc.createUpdateTransport(() => isolated, request);
  const system = await transport('system');
  assert.equal(system.netFetch(), isolated);
  assert.equal(system.netRequest({ url: uc.API_LATEST }).session, isolated);
  await transport('system');
  await transport('manual', 'http://127.0.0.1:7897');
  await transport('manual', 'http://127.0.0.1:7897');
  await transport('direct');
  assert.deepEqual(calls, [
    ['setProxy', { mode: 'system' }],
    ['reload'],
    ['reload'],
    ['close'],
    ['setProxy', { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:7897' }],
    ['close'],
    ['setProxy', { mode: 'direct' }],
    ['close'],
  ]);
});

test('检查更新保留代理错误和超时，避免用同一代理再次请求', async t => {
  const netRequest = t.mock.fn(() => { throw new Error('unexpected retry'); });
  for (const error of ['net::ERR_PROXY_CONNECTION_FAILED', 'net::ERR_TUNNEL_CONNECTION_FAILED']) {
    const netFetch = async () => { throw new Error(error); };
    assert.deepEqual(await uc.checkLatest({ netFetch, netRequest }), { ok: false, error });
  }
  const netFetch = async (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  assert.deepEqual(await uc.checkLatest({ netFetch, netRequest, timeoutMs: 10 }), { ok: false, error: 'timeout' });
  assert.equal(netRequest.mock.callCount(), 0);
});

test('检查更新跳过 HTML 和缺少必填字段的 JSON，使用有效的发布数据', async () => {
  const seen = [];
  const result = await uc.checkLatest({
    currentVersion: '3.3.2',
    acceleration: true,
    requireSignature: true,
    netFetch: async url => {
      seen.push(new URL(url).hostname);
      if (seen.length === 1) return new Response('<html>Bad upstream</html>', { headers: { 'Content-Type': 'text/html' } });
      if (seen.length === 2) return Response.json({ tag_name: 'v99.0.0' });
      return Response.json({ tag_name: 'v3.3.3', body: '', assets: [], draft: false, prerelease: false });
    },
  });
  assert.equal(result.latest, '3.3.3');
  assert.deepEqual(seen, ['api.github.com', 'ghfast.top', 'gh-proxy.com']);
});

test('镜像配置去重并保留停用和删除，官方源始终独立', async () => {
  assert.deepEqual(uc.configuredMirrors([], 'https://old.example/'), []);
  assert.equal(uc.configuredMirrors(undefined, 'https://old.example')[0].url, 'https://old.example/');
  assert.throws(() => uc.normalizeMirrors([{ url: 'https://github.com/', enabled: false }]), /invalid-mirror/);
  assert.deepEqual(uc.normalizeMirrors([
    { url: ' https://example.test ', enabled: false },
    { url: 'https://example.test/', enabled: true },
  ]), [{ url: 'https://example.test/', enabled: false }]);
  const seen = [];
  await uc.checkLatest({
    acceleration: true,
    mirrors: [{ url: 'https://disabled.test/', enabled: false }, { url: 'https://enabled.test/', enabled: true }],
    netFetch: async url => {
      seen.push(new URL(url).hostname);
      return new Response(null, { status: 502 });
    },
  });
  assert.deepEqual(seen, ['api.github.com', 'enabled.test']);
});

test('新旧包同时发布时首选 SunMap，兼容旧 ZIP，排除服务端、源码和错误架构', () => {
  const old = { name: 'AquaMap-2.8.0-win-x64.zip' };
  const current = { name: 'SunMap-2.9.0-win-x64.zip' };
  const others = ['sunmap-server-win-x64', 'source', 'SunMap-linux-x64', 'SunMap-win-arm64', 'SunMap-darwin-x64'].map(name => ({ name: name + '.zip' }));
  assert.equal(uc.pickWindowsAsset(others), null);
  assert.equal(uc.pickWindowsAsset([old, ...others]), old);
  assert.equal(uc.pickWindowsAsset([old, ...others, current]), current);
  assert.equal(uc.pickWindowsAsset([{ name: 'SunMap-2.8.1-win-x64.zip' }, current], '2.9.0'), current);
});

test('回退只列有可校验完整包的旧正式版，按版本倒序，排除跨品牌和摘要不符的包', async () => {
  const hash = 'a'.repeat(64);
  function release(v, extra = {}) {
    const name = `SunMap-${v}-win-x64.zip`;
    return { tag_name: `v${v}`, body: `${hash}  ${name}`, assets: [{ name, size: 1024,
      browser_download_url: `https://github.com/SunLRikka/SunMap/releases/download/v${v}/${name}` }], ...extra };
  }
  const bad = release('3.1.5');
  bad.assets[0].digest = 'sha256:' + 'b'.repeat(64);
  const other = release('2.8.0');
  other.assets[0].name = 'AquaMap-2.8.0-win-x64.zip';
  const fetchList = rows => uc.checkHistory({ currentVersion: '3.2.2', netFetch: async () => new Response(JSON.stringify(rows)) });
  const excluded = [bad, other, release('3.2.2'), release('3.3.0'), release('3.1.0', { draft: true }),
    release('3.1.1', { prerelease: true }), release('3.1.2-beta'), release('3.1.3', { body: '' })];
  assert.equal((await fetchList(excluded)).error, 'no-history');
  const result = await fetchList([...excluded, release('3.1.9'), release('3.2.1'), release('3.1.10')]);
  assert.deepStrictEqual(result.versions.map(v => v.latest), ['3.2.1', '3.1.10', '3.1.9']);
  assert.ok(result.versions.every(v => v.rollback && !v.hasUpdate && !v.delta));
});

test('界面更新说明优先使用标记区，旧正文过滤发布资产和校验信息', () => {
  const release = { tag_name: 'v3.2.4', published_at: '2026-12-15T08:00:00Z' };
  const marked = uc.normalizeRelease({ ...release, body: [
    '发布资产与构建参数', '<!-- CHANGELOG:START -->', '## 3.2.4',
    '- **恢复标题栏**', '- [更新说明](https://example.test)', '<!-- CHANGELOG:END -->', '开发者备注',
  ].join('\n') }, '3.2.3');
  assert.deepEqual(marked.notes, ['恢复标题栏', '更新说明']);
  assert.equal(marked.publishedAt, release.published_at);
  const legacy = uc.normalizeRelease({ ...release, body: [
    '## 变更', '- 新增手动导入', 'SHA256: ' + 'a'.repeat(64), 'SunMap-3.2.4-win-x64.zip',
  ].join('\n') }, '3.2.3');
  assert.deepEqual(legacy.notes, ['新增手动导入']);
});
