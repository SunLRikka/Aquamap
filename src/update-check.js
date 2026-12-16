'use strict';

/**
 * 自动更新：检查 / 下载 / 校验（2026-12-01）。
 *
 * ## 为什么不用 electron-updater
 *
 * 本项目只发**免安装目录版**（zip 解压即用），既不是 nsis 安装包、也不是 squirrel。
 * electron-updater 的"下载完自动替换、重启即新版"依赖它自己的安装器/替换脚本，
 * 对目录版没有对应路径；而且它会往应用目录写 `latest.yml`，等于给发布流程加一份
 * 必须和 Release 严格同步的额外资产。这里改为直连 GitHub Release 的公开 API，
 * 依赖面更小，也便于单独单测。
 *
 * ## 这套东西做哪几步
 *
 *   1. `checkLatest()`   取最新 Release，比较版本，挑出本平台的 zip 资产
 *   2. `downloadRelease()` 验证签名清单、探测下载源并比对下载文件的摘要
 *   3. 安装前用同一份签名清单重新验证 ZIP
 *
 * 替换文件的那一步**不在这里** —— 正在运行的 exe 删不掉自己也覆盖不了自己
 * （实测：改名 OK、放新文件 OK、删旧文件 EPERM），必须交给外部进程在退出后做，
 * 见 `src/update-apply.js` 与 `launcher/Program.cs`。
 *
 * ## 边界
 *
 * - 只读 GitHub 公开接口，不带任何用户标识；不采集、不上传。
 * - 只处理 HTTPS，每一跳限于 GitHub 白名单或为当前请求选定的镜像源。
 * - 任何错误都以 `{ ok: false, error }` 返回，不抛异常给调用方 —— 更新检查失败绝不能影响启动。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { Readable } = require('node:stream');
const crypto = require('crypto');
const { URL } = require('url');

// 更新源。全项目只有这一处写死仓库地址（main.js 的 UPDATE_PAGE 从这里的
// RELEASES_PAGE 取，不另写一份，避免两处不一致）。
//
// 运行时可覆盖更新源，兼容旧的本地测试脚本。正式包使用固定的 SunMap 发布地址。
const REPO_OVERRIDE = String(process.env.SUNMAP_UPDATE_REPO || process.env.AQUAMAP_UPDATE_REPO || '').trim();
const DEFAULT_REPO = 'SunLRikka/SunMap';
const [OWNER, REPO] = (() => {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(REPO_OVERRIDE);
  return m ? [m[1], m[2]] : DEFAULT_REPO.split('/');
})();
const API_LATEST = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
const API_ASSETS = `https://api.github.com/repos/${OWNER}/${REPO}/releases/assets/`;
const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases`;
const USER_AGENT = 'SunMap-UpdateCheck';

/** 允许的重定向/请求主机（github 的下载会 302 到 objects.githubusercontent.com） */
const ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);
const SUNMAP_ASSET_PATH = /^https:\/\/github\.com\/SunLRikka\/SunMap\/releases\/download\/[\w.+-]+\/[\w.+-]+$/;
const { MANIFEST_NAME, VERSION, verifyManifest, verifySignedFile } = require('./update-signature');
const MIRROR_PREFIXES = ['https://ghfast.top/', 'https://gh-proxy.com/', 'https://gh-proxy.org/'];
const PROBE_BYTES = 65536;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function mirrorPrefix(value) {
  if (!value) return '';
  let url;
  try { url = new URL(typeof value === 'string' ? value.trim() : value); } catch { throw new Error('invalid-mirror'); }
  if (typeof value !== 'string' || value.length > 256 || url.protocol !== 'https:' ||
      url.username || url.password || url.port || url.search || url.hash || !url.hostname.includes('.')) {
    throw new Error('invalid-mirror');
  }
  return url.href.replace(/\/?$/, '/');
}

function normalizeMirrors(value) {
  if (!Array.isArray(value) || value.length > 20) throw new Error('invalid-mirror-list');
  const entries = new Map();
  for (const row of value) {
    const url = mirrorPrefix(row?.url);
    if (!url || typeof row.enabled !== 'boolean' || ALLOWED_HOSTS.has(new URL(url).hostname)) {
      throw new Error('invalid-mirror');
    }
    if (!entries.has(url)) entries.set(url, { url, enabled: row.enabled });
  }
  return [...entries.values()];
}

function defaultMirrors() {
  return MIRROR_PREFIXES.map(url => ({ url, enabled: true }));
}

function configuredMirrors(value, legacy) {
  if (Array.isArray(value)) return normalizeMirrors(value);
  try {
    const custom = mirrorPrefix(legacy);
    if (custom) return normalizeMirrors([{ url: custom, enabled: true }, ...defaultMirrors()]);
  } catch {}
  return defaultMirrors();
}

function updateSources(official, opts, assetId) {
  const sources = [{ url: official }];
  if (Number.isSafeInteger(assetId) && assetId > 0) sources.push({ url: API_ASSETS + assetId });
  if (opts.acceleration === false) return sources;
  return [...sources, ...configuredMirrors(opts.mirrors, opts.customMirror)
    .filter(row => row.enabled).map(({ url }) => ({ url: url + official, mirrorOrigin: new URL(url).origin }))];
}

/**
 * 解析语义化版本，容忍常见的版本噪声。
 *
 * 版本号在本项目里出现过这些形态：`2.6.7`、`v2.6.7`、`2.6.6测试版`、`2.6.7-beta.1`。
 * 直接字符串比较会得到 `2.6.10 < 2.6.9` 这种错误结论，所以必须逐段比数字。
 *
 * @param {string} raw
 * @returns {{major:number,minor:number,patch:number,pre:string[],isPre:boolean}|null}
 */
function parseVersion(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^v/i, '');
  if (!s) return null;
  // 主段：数字.数字.数字（缺位补 0）；其后允许任意分隔符接预发布/构建信息
  const m = s.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(.*)$/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2] || 0);
  const patch = Number(m[3] || 0);
  if (![major, minor, patch].every(Number.isFinite)) return null;
  // 预发布标识：`-beta.1` 这种按 semver 处理；`测试版` 这类中文后缀整体当作预发布，
  // 否则 `2.6.6测试版` 会被认为等于甚至高于 `2.6.6`（2.6.6 正式版才是最终形态）。
  const rest = (m[4] || '').trim();
  const pre = rest
    ? rest.replace(/^[-+.\s]+/, '').split(/[.\-+]/).filter(Boolean)
    : [];
  return { major, minor, patch, pre, isPre: pre.length > 0 };
}

/**
 * 语义化版本比较（返回 >0 表示 a 更新）。
 *
 * 预发布版本低于同号正式版：`2.6.6-beta` < `2.6.6`。
 * 预发布之间按段比较，数字段按数字比，其它按字符串比（semver 的简化实现）。
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va && !vb) return 0;
  if (!va) return -1;
  if (!vb) return 1;
  for (const k of ['major', 'minor', 'patch']) {
    if (va[k] !== vb[k]) return va[k] > vb[k] ? 1 : -1;
  }
  if (va.isPre !== vb.isPre) return va.isPre ? -1 : 1;   // 有预发布标识的更低
  if (!va.isPre) return 0;
  const n = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = va.pre[i];
    const y = vb.pre[i];
    if (x === undefined) return -1;   // 段少的一方更低（2.6.6-beta < 2.6.6-beta.1）
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d) return d > 0 ? 1 : -1;
    } else if (nx !== ny) {
      // semver：数字标识的优先级**低于**字母标识（1.0.0-1 < 1.0.0-alpha）
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/**
 * 从 Release 资产里挑出目录版 zip。
 *
 * 发布资产名由 CI 生成，形如 `SunMap-2.6.7-win-x64.zip`；
 * 但历史上手工上传过中文名（`2.6.7测试版.zip`、`无糖红茶.zip`），所以匹配要宽容：
 *   - 必须是 `.zip`（排除 `.exe`、`.yml`、`SHA256SUMS.txt`）
 *   - 优先匹配当前发布标签的 SunMap Windows x64 包，兼容历史命名
 *   - 完全匹配不到就返回 null，由调用方退回“打开 Release 页”
 *
 * @param {Array<{name:string,size:number,browser_download_url:string}>} assets
 * @returns {object|null}
 */
function pickWindowsAsset(assets, version = '') {
  const list = (Array.isArray(assets) ? assets : [])
    .filter((a) => a && typeof a.name === 'string' && /\.zip$/i.test(a.name)
      && !/(?:server|source|src|darwin|linux|macos|arm64|ia32|win32|x86(?![_-]64))/i.test(a.name));
  if (!list.length) return null;
  const score = (name) => {
    const n = name.toLowerCase();
    if (version && n === `sunmap-${version.toLowerCase()}-win-x64.zip`) return 110;
    if (/^sunmap-(?:v?\d+\.\d+\.\d+-)?win-x64\.zip$/.test(n)) return 100;
    if (/^aquamap-(?:v?\d+\.\d+\.\d+-)?win-x64\.zip$/.test(n)) return 90;
    let s = 0;
    if (/win/.test(n)) s += 4;
    if (/x64|amd64/.test(n)) s += 2;
    if (/portable/.test(n)) s -= 1;      // 已停止发布 portable，万一还在也不优先
    return s;
  };
  list.sort((a, b) => score(b.name) - score(a.name));
  return list[0];
}

/**
 * 从 RELEASES 正文里提取 SHA256（CI 生成的 SHA256SUMS.txt 会被贴进正文或单独上传）。
 *
 * 支持的写法（大小写不敏感、hex 长度必须 64）：
 *   <64hex>  SunMap-2.6.7-win-x64.zip
 *   SunMap-2.6.7-win-x64.zip: <64hex>
 *
 * @param {string} body
 * @param {string} assetName
 * @returns {string|null} 小写 hex
 */
function findSha256(body, assetName) {
  const text = String(body || '');
  const target = String(assetName || '');
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const hex = line.match(/\b([0-9a-f]{64})\b/i);
    if (!hex) continue;
    // 行里点名了资产就只认这一行；没点名则视为通用摘要
    if (!target || line.includes(target) || !/\.\w{2,5}\b/.test(line)) {
      return hex[1].toLowerCase();
    }
  }
  return null;
}

/**
 * 把 GitHub Release JSON 归一化成内部结构。纯函数，便于单测。
 *
 * @param {object} release
 * @param {string} currentVersion
 * @param {{allowPrerelease?:boolean}} [opts]
 * @returns {{ok:boolean, error?:string, latest?:string, current?:string,
 *            hasUpdate?:boolean, asset?:object|null, sha256?:string|null,
 *            notes?:string, pageUrl?:string, publishedAt?:string}}
 */
function releaseNotes(body) {
  const text = String(body || '');
  const marked = text.match(/<!--\s*CHANGELOG:START\s*-->([\s\S]*?)<!--\s*CHANGELOG:END\s*-->/i);
  const source = marked ? marked[1] : text;
  return source.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(?:#{1,6}\s|<!--|[~\x60]{3}|[-=_*]{3,}$)/.test(line))
    .filter(line => !/sha\s*-?\s*256|[a-f0-9]{64}|[^\s]+\.zip\b|(?:electron-builder|GitHub Actions|\b(?:latest|files)\.json\b)/i.test(line))
    .map(line => line.replace(/^[-*+]\s+/, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/(\*\*|__|\x60)/g, ''))
    .slice(0, 40);
}

function normalizeRelease(release, currentVersion, opts) {
  const allowPre = !!(opts && opts.allowPrerelease);
  if (!release || typeof release !== 'object') return { ok: false, error: 'empty-release' };
  const tag = String(release.tag_name || release.name || '').trim();
  const latest = tag.replace(/^v/i, '');
  if (!latest) return { ok: false, error: 'no-version' };
  const current = String(currentVersion || '').replace(/^v/i, '');

  const vLatest = parseVersion(latest);
  if (!vLatest) return { ok: false, error: 'bad-version' };
  // 用户不接收预发布版本：本程序自己发的“测试版”不该推给普通用户
  if (vLatest.isPre && !allowPre) {
    return { ok: true, latest, current, hasUpdate: false, asset: null, sha256: null,
      notes: releaseNotes(release.body), pageUrl: release.html_url || RELEASES_PAGE,
      publishedAt: release.published_at || '', skipped: 'prerelease' };
  }

  const asset = pickWindowsAsset(release.assets, latest);
  const deltaName = `SunMap-${current}-to-${latest}-win-x64.delta`;
  const delta = Array.isArray(release.assets) && release.assets.find(a => a?.name === deltaName && a.size > 0 && a.size < asset?.size);
  const deltaHash = delta && findSha256(String(release.body || '').split('\n').filter(l => l.includes(deltaName)).join('\n'), deltaName);
  return {
    ok: true,
    latest,
    current,
    hasUpdate: compareVersions(latest, current) > 0,
    asset: asset || null,
    ...(deltaHash ? { delta: { ...delta, sha256: deltaHash } } : {}),
    // CI 以后会单独上传 latest.json；拿不到就从正文里找
    sha256: findSha256(release.body, asset && asset.name),
    notes: releaseNotes(release.body),
    pageUrl: release.html_url || RELEASES_PAGE,
    publishedAt: release.published_at || '',
  };
}

function validateUpdateUrl(target, base, mirrorOrigin) {
  let url;
  try { url = new URL(target, base); } catch { throw new Error('bad-url'); }
  if (url.protocol !== 'https:') throw new Error('not-https');
  if (!ALLOWED_HOSTS.has(url.hostname) && url.origin !== mirrorOrigin) throw new Error(`host-not-allowed:${url.hostname}`);
  if (url.username || url.password || url.port) throw new Error('invalid-update-authority');
  return url;
}

function requestNode(url, headers, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', headers, signal, rejectUnauthorized: true }, res => {
      clearTimeout(timer);
      resolve({ statusCode: res.statusCode, headers: res.headers, body: res });
    });
    const expire = () => req.destroy(new Error('timeout'));
    const timer = setTimeout(expire, timeoutMs);
    req.setTimeout(timeoutMs, expire);
    req.on('error', error => { clearTimeout(timer); reject(error); });
    req.end();
  });
}

async function requestElectron(netFetch, url, headers, timeoutMs, signal) {
  const controller = new AbortController();
  const resetTimeout = () => setTimeout(() => controller.abort(), timeoutMs);
  let timer = resetTimeout();
  let response;
  try {
    response = await netFetch(url.href, { method: 'GET', headers, redirect: 'manual',
      credentials: 'omit', cache: 'no-store', bypassCustomProtocolHandlers: true, signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
    if (!response.status) throw new Error('opaque-response');
  } catch (error) {
    clearTimeout(timer);
    if (controller.signal.aborted) throw new Error('timeout', { cause: error });
    throw error;
  }
  const stream = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
  return {
    statusCode: response.status,
    headers: Object.fromEntries(response.headers),
    body: Readable.from((async function* () {
      try {
        for await (const chunk of stream) {
          clearTimeout(timer);
          timer = resetTimeout();
          yield chunk;
        }
      } catch (error) {
        if (controller.signal.aborted) throw new Error('timeout', { cause: error });
        throw error;
      }
    })()).once('close', () => {
      clearTimeout(timer);
      stream.destroy();
    }),
  };
}

/** 每一跳都验证白名单。传入 Electron net.fetch 时优先走 Chromium 系统代理及证书链。 */
// Electron 33 的 fetch 无法取得部分 manual 重定向响应。ClientRequest 的 redirect
// 事件能在发送下一跳之前拿到 Location，仍使用 Windows 信任链与代理。
function requestElectronRedirect(netRequest, url, headers, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const req = netRequest({ url: url.href, method: 'GET', redirect: 'manual',
      credentials: 'omit', useSessionCookies: false, headers });
    let timer;
    let reply;
    const abort = () => {
      clearTimeout(timer);
      const error = new Error('cancelled');
      if (reply) reply.destroy(error);
      else reject(error);
      req.abort();
    };
    signal?.addEventListener('abort', abort, { once: true });
    req.once('close', () => signal?.removeEventListener('abort', abort));
    const expire = () => {
      const error = new Error('timeout');
      if (reply) reply.destroy(error);
      else reject(error);
      req.abort();
    };
    const resetTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(expire, timeoutMs);
    };
    req.once('error', error => {
      clearTimeout(timer);
      if (reply) reply.destroy(error);
      else reject(error);
    });
    req.once('redirect', (statusCode, _method, location) => {
      clearTimeout(timer);
      resolve({ statusCode, headers: { location }, body: Readable.from([]) });
      req.abort();
    });
    req.once('response', response => {
      reply = Readable.from((async function* () {
        try {
          for await (const chunk of response) {
            resetTimeout();
            yield chunk;
          }
        } finally { clearTimeout(timer); }
      })());
      reply.once('close', () => { clearTimeout(timer); req.abort(); });
      resolve({ statusCode: response.statusCode, headers: response.headers, body: reply });
    });
    resetTimeout();
    req.end();
  });
}

async function request(target, { netFetch, netRequest, signal, timeoutMs = 15000, mirrorOrigin, range } = {}) {
  let url = validateUpdateUrl(target, undefined, mirrorOrigin);
  const headers = {
    'User-Agent': USER_AGENT,
    Accept: url.href.startsWith(API_ASSETS)
      ? 'application/octet-stream'
      : 'application/vnd.github+json, application/octet-stream',
    ...(range ? { Range: range } : {}),
  };
  for (let hops = 0; ; hops++) {
    signal?.throwIfAborted();
    let response;
    if (netFetch) {
      try { response = await requestElectron(netFetch, url, headers, timeoutMs, signal); }
      catch (error) {
        // Electron 33 可能把手动重定向报告为 ERR_FAILED。已知网络错误和超时无需重复发起原请求。
        if (!netRequest || signal?.aborted ||
            !/^(?:opaque-response|(?:net::)?ERR_FAILED)$/.test(error?.message)) throw error;
        response = await requestElectronRedirect(netRequest, url, headers, timeoutMs, signal);
      }
    }
    response ??= await requestNode(url, headers, timeoutMs, signal);
    const { statusCode, body } = response;
    if (statusCode < 300 || statusCode >= 400 || !response.headers.location) return response;
    body.destroy();
    if (hops >= 5) throw new Error('too-many-redirects');
    url = validateUpdateUrl(response.headers.location, url, mirrorOrigin);
  }
}

/** 读一个小 JSON 响应（Release 元信息），带上限防止被塞爆内存。 */
async function readJson(body, limitBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limitBytes) throw new Error('response-too-large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('bad-json'); }
}

function isHtml(headers) {
  return /(?:text\/html|application\/xhtml\+xml)/i.test(String(headers['content-type'] || ''));
}

function validBinaryPrefix(prefix, kind) {
  if (kind === 'delta') {
    const length = prefix.readUInt32LE(0);
    return length > 0 && length <= 4 * 1024 * 1024 && prefix[4] === 0x7b;
  }
  return prefix.subarray(0, 4).equals(ZIP_MAGIC);
}

function validateReleaseMetadata(release, strict) {
  return release && typeof release.tag_name === 'string' && VERSION.test(release.tag_name.replace(/^v/, '')) &&
    (!strict || (typeof release.body === 'string' && Array.isArray(release.assets) &&
      typeof release.draft === 'boolean' && typeof release.prerelease === 'boolean')) &&
    (release.body == null || typeof release.body === 'string') &&
    (release.assets === undefined || (Array.isArray(release.assets) && release.assets.every(asset =>
      asset && typeof asset.name === 'string' && Number.isSafeInteger(asset.size) && asset.size >= 0 &&
      typeof asset.browser_download_url === 'string')));
}

/**
 * 查最新版本。
 *
 * 网络错误一律转成 `{ok:false, error}`：调用方据此静默跳过，不打扰用户。
 *
 * @param {{currentVersion:string, allowPrerelease?:boolean, timeoutMs?:number, apiUrl?:string, netFetch?:Function}} opts
 */
async function checkLatest(opts = {}) {
  return checkReleases(API_LATEST, opts, json => normalizeRelease(json, opts.currentVersion, opts));
}

async function checkHistory(opts = {}) {
  return checkReleases(`https://api.github.com/repos/${OWNER}/${REPO}/releases?per_page=30`, opts, json => {
    if (!Array.isArray(json)) return { ok: false, error: 'bad-json' };
    const versions = [];
    for (const item of json) {
      if (item?.draft || item?.prerelease || !/^v?\d+\.\d+\.\d+$/.test(item?.tag_name)) continue;
      const r = normalizeRelease(item, opts.currentVersion);
      if (!r.ok || compareVersions(r.latest, opts.currentVersion) >= 0 ||
          (opts.requireSignature && !item.assets?.some(asset => asset.name === MANIFEST_NAME)) ||
          r.asset?.name !== `SunMap-${r.latest}-win-x64.zip` || !r.asset.browser_download_url || !r.sha256) continue;
      if (r.asset.digest && r.asset.digest !== `sha256:${r.sha256}`) continue;
      try { validateUpdateUrl(r.asset.browser_download_url); } catch { continue; }
      const signatureAsset = item.assets?.find(asset => asset.name === MANIFEST_NAME);
      versions.push({ ...r, rollback: true, delta: undefined, signatureAssetId: signatureAsset?.id });
    }
    versions.sort((a, b) => compareVersions(b.latest, a.latest));
    return versions.length ? { ok: true, versions } : { ok: false, error: 'no-history' };
  });
}

async function checkReleases(endpoint, opts, normalize) {
  const sources = opts.acceleration === true && !opts.apiUrl ? updateSources(endpoint, opts) : [{ url: opts.apiUrl || endpoint }];
  let firstError;
  for (const source of sources) {
    let res;
    try {
      res = await request(source.url, { ...opts, mirrorOrigin: source.mirrorOrigin });
      if (res.statusCode === 404 && !source.mirrorOrigin) return { ok: false, error: 'no-release' };
      if (res.statusCode !== 200) throw new Error('http-' + res.statusCode);
      if (isHtml(res.headers)) throw new Error('bad-json');
      const json = await readJson(res.body);
      const validRelease = release => validateReleaseMetadata(release, opts.requireSignature);
      if (!(Array.isArray(json) ? json.every(validRelease) : validRelease(json))) {
        throw new Error('bad-json');
      }
      const result = normalize(json);
      if (result.error !== 'bad-json') return result;
      firstError ??= result.error;
    } catch (e) {
      firstError ??= e?.message || 'network';
    } finally {
      res?.body.destroy();
    }
  }
  return { ok: false, error: firstError || 'bad-json' };
}

/**
 * 下载到一个 `.part` 临时文件，边下边算 SHA256，校验通过才改名成正式文件名。
 *
 * **为什么必须先落 .part**：断点没断好、或者杀软中途拦截，留下的半截 zip 会被
 * 下次启动当成"已下载好"直接拿去替换 —— 那就是把软件替换成坏文件。
 *
 * @param {string} url
 * @param {string} dest 最终文件路径
 * @param {{expectedSha256?:string|null, onProgress?:Function, timeoutMs?:number, netFetch?:Function}} [opts]
 * @returns {Promise<{ok:boolean, error?:string, path?:string, sha256?:string, size?:number}>}
 */
async function downloadAsset(url, dest, opts = {}) {
  const part = dest + '.part';
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch {}
  try { fs.rmSync(part, { force: true }); } catch {}
  let fh = null;
  try {
    const res = await request(url, { ...opts, timeoutMs: opts.timeoutMs || 30000 });
    if (res.statusCode !== 200) {
      res.body.destroy();
      return { ok: false, error: 'http-' + res.statusCode };
    }
    const total = res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity'
      ? 0 : Number(res.headers['content-length']) || 0;
    const hash = crypto.createHash('sha256');
    let got = 0, lastGot = 0, lastAt = Date.now(), speed = 0;
    let prefix = Buffer.alloc(0);
    let windowBytes = 0;
    let windowStart = performance.now();
    const lowSpeedTimer = opts.minBytesPerSecond && setInterval(() => {
      const elapsed = performance.now() - windowStart;
      if ((got - windowBytes) * 1000 / elapsed < opts.minBytesPerSecond) {
        res.body.destroy(new Error('source-too-slow'));
      }
      windowStart = performance.now();
      windowBytes = got;
    }, opts.speedWindowMs || 10000);
    const cancel = () => res.body.destroy(new Error('cancelled'));
    opts.signal?.addEventListener('abort', cancel, { once: true });
    try {
      opts.signal?.throwIfAborted();
      if (opts.kind && isHtml(res.headers)) throw new Error('invalid-asset-content');
      fh = fs.openSync(part, 'w');
      for await (const chunk of res.body) {
        opts.signal?.throwIfAborted();
        if (opts.kind && prefix.length < 5) {
          prefix = Buffer.concat([prefix, chunk.subarray(0, 5 - prefix.length)]);
          if (prefix.length === 5 && !validBinaryPrefix(prefix, opts.kind)) throw new Error('invalid-asset-content');
        }
        got += chunk.length;
        const now = Date.now();
        if (now - lastAt >= 350 || got === total) {
          speed = Math.round((got - lastGot) * 1000 / Math.max(1, now - lastAt));
          lastGot = got;
          lastAt = now;
        }
        if ((opts.expectedSize && got > opts.expectedSize) || (total && got > total * 1.05 + 1024)) throw new Error('size-mismatch');
        hash.update(chunk);
        let offset = 0;
        while (offset < chunk.length) {
          const written = fs.writeSync(fh, chunk, offset, chunk.length - offset);
          if (!written) throw new Error('write-failed');
          offset += written;
        }
        if (onProgress) {
          try { onProgress({ got, total, speed }); } catch {}
        }
      }
    } finally {
      clearInterval(lowSpeedTimer);
      opts.signal?.removeEventListener('abort', cancel);
      res.body.destroy();
    }
    opts.signal?.throwIfAborted();
    if (opts.kind && prefix.length < 5) throw new Error('invalid-asset-content');
    if ((total && got !== total) || (opts.expectedSize && got !== opts.expectedSize)) throw new Error('size-mismatch');
    fs.closeSync(fh);
    fh = null;
    const sha256 = hash.digest('hex');
    const expected = (opts.expectedSha256 || '').toLowerCase();
    if (expected && sha256 !== expected) {
      try { fs.rmSync(part, { force: true }); } catch {}
      return { ok: false, error: 'sha256-mismatch', sha256 };
    }
    fs.renameSync(part, dest);
    return { ok: true, path: dest, sha256, size: got };
  } catch (e) {
    if (fh !== null) { try { fs.closeSync(fh); } catch {} }
    try { fs.rmSync(part, { force: true }); } catch {}
    return { ok: false, error: opts.signal?.aborted ? 'cancelled' : (e && e.message) || 'download-failed' };
  }
}

/**
 * 复算一个已存在文件的 SHA256（用于"上次下到一半就被关掉"的续用校验）。
 *
 * @param {string} file
 * @returns {string|null} 小写 hex；读不到返回 null
 */
function verifyFile(file) {
  try {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(file));
    return hash.digest('hex');
  } catch { return null; }
}

function proxyConfig(mode = 'system', address = '') {
  if (mode === 'system' || mode === 'direct') return { mode };
  const text = String(address).trim();
  if (mode !== 'manual' || !/^(?:https?|socks5):\/\/(?:\[[\da-f:]+\]|[\w.-]+):\d{1,5}\/?$/i.test(text)) throw new Error('invalid-proxy');
  let url;
  try { url = new URL(text); } catch { throw new Error('invalid-proxy'); }
  const port = Number(text.match(/:(\d+)\/?$/)[1]);
  if (!port || port > 65535) throw new Error('invalid-proxy');
  return { mode: 'fixed_servers', proxyRules: `${url.protocol}//${url.hostname}:${port}` };
}

function createUpdateTransport(getSession, netRequest) {
  let activeProxy;
  return async (mode, address) => {
    const isolated = getSession();
    const proxy = proxyConfig(mode, address);
    const key = JSON.stringify(proxy);
    const changed = key !== activeProxy;
    if (changed) await isolated.setProxy(proxy);
    // 系统代理可能在程序运行期间变化，即使应用内设置仍是「跟随系统代理」。
    if (proxy.mode === 'system') await isolated.forceReloadProxyConfig();
    if (activeProxy !== undefined && (changed || proxy.mode === 'system')) {
      await isolated.closeAllConnections();
    }
    activeProxy = key;
    return {
      netFetch: isolated.fetch.bind(isolated),
      netRequest: options => netRequest({ ...options, session: isolated }),
    };
  };
}

async function fetchSignature(url, version, opts, assetId) {
  let error = 'signature-missing';
  for (const source of updateSources(url, opts, assetId)) {
    let response;
    try {
      response = await request(source.url, { ...opts, mirrorOrigin: source.mirrorOrigin, timeoutMs: 5000 });
      if (response.statusCode !== 200 || isHtml(response.headers)) continue;
      const envelope = await readJson(response.body, 32768);
      // GitHub may return release asset metadata instead of bytes on the API endpoint.
      if (source.url.startsWith(API_ASSETS) && envelope?.id === assetId && envelope.name === MANIFEST_NAME) continue;
      const entries = verifyManifest(envelope, version, opts.verificationKey);
      return { envelope, entries };
    } catch (cause) {
      if (cause.message.startsWith('signature-')) throw cause;
      if (cause.message === 'bad-json' || cause.message === 'response-too-large') error = 'signature-format';
      opts.signal?.throwIfAborted();
    } finally {
      response?.body.destroy();
    }
  }
  throw new Error(error);
}

async function probeSource(source, kind, opts) {
  const timeoutMs = opts.probeTimeoutMs ?? 4000;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const start = performance.now();
  let response;
  try {
    response = await request(source.url, { ...opts, mirrorOrigin: source.mirrorOrigin, signal, timeoutMs,
      range: 'bytes=0-' + (PROBE_BYTES - 1) });
    if (![200, 206].includes(response.statusCode) || isHtml(response.headers) ||
        (response.statusCode === 206 && !/^bytes 0-\d+\/\d+$/.test(String(response.headers['content-range'])))) return null;
    let bytes = 0;
    let prefix = Buffer.alloc(0);
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (prefix.length < 5) {
        prefix = Buffer.concat([prefix, chunk.subarray(0, 5 - prefix.length)]);
        if (prefix.length === 5 && !validBinaryPrefix(prefix, kind)) return null;
      }
      if (bytes >= PROBE_BYTES) break;
    }
    if (prefix.length < 5) return null;
    return { ...source, rate: Math.min(bytes, PROBE_BYTES) / Math.max(1, performance.now() - start) };
  } catch {
    return null;
  } finally {
    response?.body.destroy();
  }
}

async function downloadSignedAsset(url, entry, target, layer, opts, assetId) {
  const kind = layer === 'delta' ? 'delta' : 'zip';
  const sources = updateSources(url, opts, assetId);
  const ranked = sources.length === 1 ? sources : (await Promise.all(sources.map(source => probeSource(source, kind, opts))))
    .filter(Boolean).sort((a, b) => b.rate - a.rate);
  // Historical GitHub assets can fail the short Range probe while a normal GET succeeds.
  if (assetId && !ranked.some(source => source.url === API_ASSETS + assetId)) {
    const fallback = sources.find(source => source.url === API_ASSETS + assetId);
    if (fallback) ranked.push(fallback);
  }
  let error = 'no-update-source';
  for (const source of ranked) {
    if (opts.signal?.aborted) return { ok: false, error: 'cancelled' };
    opts.onProgress?.({ got: 0, total: entry.size, layer });
    const result = await downloadAsset(source.url, target, {
      ...opts, mirrorOrigin: source.mirrorOrigin, kind, expectedSha256: entry.sha256, expectedSize: entry.size,
      timeoutMs: opts.idleTimeoutMs ?? 9000, minBytesPerSecond: opts.minBytesPerSecond ?? 50 * 1024,
      onProgress: p => opts.onProgress?.({ ...p, total: p.total || entry.size, layer }),
    });
    if (result.ok || result.error === 'cancelled') return result;
    if (result.error === 'sha256-mismatch') return { ok: false, error: 'signature-file-mismatch' };
    error = result.error;
    opts.onMirrorFallback?.(new URL(source.url).hostname, error);
  }
  return { ok: false, error: opts.signal?.aborted ? 'cancelled' : error };
}

async function downloadRelease(release, dest, root, opts = {}) {
  const { restoreZip } = require('./update-delta');
  const { asset, current: from, latest: to } = release;
  try {
    const official = asset?.browser_download_url;
    if (!VERSION.test(to) || !SUNMAP_ASSET_PATH.test(official) ||
        asset.name !== `SunMap-${to}-win-x64.zip` ||
        !official.endsWith(`/v${to}/${asset.name}`)) throw new Error('bad-release-asset');
    const base = official.slice(0, -asset.name.length);
    const { envelope, entries } = await fetchSignature(base + MANIFEST_NAME, to, opts,
      release.rollback ? release.signatureAssetId : undefined);
    const full = entries.get(asset.name);
    const verifyReady = file => verifySignedFile(file, envelope, to, asset.name, opts.verificationKey);
    const delta = entries.get(`SunMap-${from}-to-${to}-win-x64.delta`);
    if (!release.rollback && delta && root && delta.size < full.size) {
      const patch = dest + '.delta';
      try {
        const result = await downloadSignedAsset(base + delta.name, delta, patch, 'delta', opts);
        if (!result.ok && ['signature-file-mismatch', 'cancelled'].includes(result.error)) return result;
        if (!result.ok) throw new Error(result.error);
        opts.onProgress?.({ layer: 'verify' });
        await restoreZip({ delta: patch, dest, root, from, to, sha256: full.sha256, size: full.size, signal: opts.signal });
        return { ok: true, path: dest, sha256: full.sha256, size: full.size, incremental: true, verifyReady };
      } catch (error) {
        if (opts.signal?.aborted) return { ok: false, error: 'cancelled' };
        opts.onFallback?.(error.message);
      } finally { await fs.promises.unlink(patch).catch(() => {}); }
    }
    const result = await downloadSignedAsset(official, full, dest, 'full', opts,
      release.rollback ? asset.id : undefined);
    return result.ok ? { ...result, verifyReady } : result;
  } catch (error) {
    return { ok: false, error: opts.signal?.aborted ? 'cancelled' : error.message };
  }
}

module.exports = {
  proxyConfig, createUpdateTransport, downloadRelease, mirrorPrefix, normalizeMirrors, configuredMirrors, defaultMirrors,
  OWNER, REPO, API_LATEST, RELEASES_PAGE,
  parseVersion, compareVersions, pickWindowsAsset, findSha256,
  normalizeRelease, checkLatest, checkHistory, downloadAsset, verifyFile,
};
