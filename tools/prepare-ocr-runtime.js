#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { models, pins, sha256, verifyRuntime, formatRuntimeSize } = require('./verify-ocr-runtime');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'ocr-helper', 'onnx');
const output = path.join(source, 'out');
const cache = path.join(root, 'tmp-onnx-validation');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} 失败 (${result.status ?? result.signal})`);
}

function checked(asset, file) {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()
      || sha256(file) !== asset.sha256) {
    throw new Error(`SHA256 不匹配或文件不可用 ${file}`);
  }
  return file;
}

function download(bucket, asset) {
  const dir = path.join(cache, bucket);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, asset.name);
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return checked(asset, file);
  const partial = `${file}.${randomUUID()}.partial`;
  try {
    run('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '30',
      '--proto', '=https', '--proto-redir', '=https', '--output', partial, asset.url]);
    checked(asset, partial);
    if (!fs.existsSync(file)) fs.renameSync(partial, file);
    return checked(asset, file);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

function lockedArchives(project, feed) {
  const lock = JSON.parse(fs.readFileSync(path.join(project, 'packages.lock.json'), 'utf8'));
  for (const group of Object.values(lock.dependencies)) {
    for (const [id, item] of Object.entries(group)) {
      const pin = pins.nuget[id.toLowerCase()];
      if (item.resolved !== pin?.version || !/^[A-Za-z0-9+/]{86}==$/.test(item.contentHash)) {
        throw new Error(`NuGet 缺少匹配的版本或 SHA512 内容锁 ${id}@${item.resolved}`);
      }
    }
  }
  const archives = new Map();
  for (const [id, pin] of Object.entries(pins.nuget)) {
    const name = `${id}.${pin.version}.nupkg`;
    const url = `https://api.nuget.org/v3-flatcontainer/${id}/${pin.version}/${name}`;
    const file = download('nuget-downloads', { ...pin, name, url });
    const pinned = path.join(feed, name);
    // 校验实际交给 NuGet 的文件，避免构建继续使用全局 NuGet 缓存的解包文件。
    fs.copyFileSync(file, pinned);
    archives.set(id, checked(pin, pinned));
  }
  return archives;
}

function extractMember(archive, asset, destination) {
  const fd = fs.openSync(destination, 'wx');
  try {
    run('tar.exe', ['-xOf', archive, asset.entry], { stdio: ['ignore', fd, 'inherit'] });
  } finally {
    fs.closeSync(fd);
  }
  checked(asset, destination);
}

function cleanup(dir, parent, prefix) {
  if (!fs.existsSync(dir)) return;
  const resolved = fs.realpathSync(dir);
  if (path.dirname(resolved) !== fs.realpathSync(parent) || !path.basename(resolved).startsWith(prefix)) {
    throw new Error(`拒绝清理准备目录以外的路径 ${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function installOutput(staged) {
  const previous = path.join(source, `out.previous-${randomUUID()}`);
  const existing = fs.lstatSync(output, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) throw new Error(`OCR 输出目录不是常规目录 ${output}`);
  if (existing) fs.renameSync(output, previous);
  try {
    fs.renameSync(staged, output);
  } catch (error) {
    if (existing) fs.renameSync(previous, output);
    throw error;
  }
  cleanup(previous, source, 'out.previous-');
}

function smokeTest(staged, scratch) {
  const image = path.join(scratch, 'blank.ppm');
  fs.writeFileSync(image, Buffer.concat([Buffer.from('P6\n32 32\n255\n'), Buffer.alloc(32 * 32 * 3, 255)]));
  const probe = spawnSync(path.join(staged, 'AquamapOcr.exe'), [], {
    cwd: scratch, windowsHide: true, encoding: 'utf8', timeout: 30_000,
    input: `${JSON.stringify({ file: image })}\nq\n`,
  });
  if (probe.error) throw probe.error;
  const [json, end] = (probe.stdout || '').trim().split(/\r?\n/);
  if (probe.status !== 0 || !/^ready$/m.test(probe.stderr || '') || end !== '__OCR_END__') {
    throw new Error(`OCR 离线文件自检失败 (${probe.status}): ${probe.stderr || probe.stdout}`);
  }
  const reply = JSON.parse(json);
  if (reply.text !== '' || !Array.isArray(reply.lines) || reply.lines.length !== 0) {
    throw new Error(`OCR 空白文件识别结果无效: ${json}`);
  }
}

function prepare() {
  if (process.platform !== 'win32') throw new Error('Windows x64 OCR 需在 Windows 上构建');
  fs.mkdirSync(cache, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(cache, 'prepare-'));
  try {
    const project = path.join(scratch, 'project');
    const feed = path.join(scratch, 'feed');
    const publish = path.join(scratch, 'publish');
    const staged = path.join(scratch, 'out');
    const notice = path.join(staged, 'THIRD-PARTY-NOTICES.txt');
    for (const dir of [project, feed, staged]) fs.mkdirSync(dir);
    fs.copyFileSync(path.join(__dirname, 'ocr-third-party-notices.txt'), notice);
    // .NET SDK 从工作目录寻找 global.json，固定 SDK 又不影响仓库中的 updater/launcher。
    fs.writeFileSync(path.join(scratch, 'global.json'), JSON.stringify({ sdk: { version: pins.sdk, rollForward: 'disable' } }));
    for (const name of fs.readdirSync(source)) {
      if (/\.(?:cs|csproj)$/.test(name) || name === 'packages.lock.json') {
        fs.copyFileSync(path.join(source, name), path.join(project, name));
      }
    }
    const archives = lockedArchives(project, feed);
    const vc = download('license-downloads', pins.vcCrt);
    archives.set('vc-crt', vc);
    for (const [bucket, assets] of [['model-downloads', models.assets], ['license-downloads', pins.licenses]]) {
      for (const asset of assets) {
        const downloaded = download(bucket, asset);
        if (asset.appendToNotice) {
          fs.appendFileSync(notice, `\n\n${asset.name}\n\n`);
          fs.appendFileSync(notice, fs.readFileSync(downloaded));
        } else {
          const target = path.join(staged, asset.name);
          fs.copyFileSync(downloaded, target);
          checked(asset, target);
        }
      }
    }
    const csproj = path.join(project, 'AquamapOcr.csproj');
    // Resolve SDK packs from the SHA-256-pinned feed even when the local SDK has them preinstalled.
    const packs = path.join(scratch, 'packs');
    fs.mkdirSync(packs);
    const platform = ['-r', 'win-x64', `-p:RuntimeFrameworkVersion=${pins.runtimeFramework}`,
      `-p:NetCoreTargetingPackRoot=${packs}`];
    const opts = { cwd: scratch, env: { ...process.env, NUGET_PACKAGES: path.join(scratch, 'packages'),
      DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false' } };
    run('dotnet', ['restore', csproj, ...platform, '--locked-mode', '--no-cache', '--source', feed,
      '-p:NuGetAudit=false'], opts);
    run('dotnet', ['publish', csproj, ...platform, '-c', 'Release', '--self-contained', '--no-restore', '-o', publish], opts);
    fs.copyFileSync(path.join(publish, 'AquamapOcr.exe'), path.join(staged, 'AquamapOcr.exe'));
    for (const asset of pins.contents) {
      extractMember(archives.get(asset.package), asset, path.join(staged, asset.name));
    }
    const result = verifyRuntime(staged);
    smokeTest(staged, scratch);
    installOutput(staged);
    console.log(formatRuntimeSize(result));
  } finally {
    cleanup(scratch, cache, 'prepare-');
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--verify') console.log(formatRuntimeSize(verifyRuntime(output)));
  else if (args.length === 0) prepare();
  else throw new Error('用法 npm run prepare:ocr 或 npm run verify:ocr');
} catch (error) {
  console.error(`OCR 运行时准备失败 (${error.message})`);
  process.exitCode = 1;
}
