// 自动更新里"解压 / 生成替换计划"这一层（用户 2026-12-01）。
//
// 这一层直接决定"往用户磁盘的哪些路径写什么"。写错一次就是灾难：
// 覆盖掉用户的任务进度、标注、日志，或者被一个畸形 zip 写到程序目录外面去。
// 所以测试重点不是"能不能解压"，而是**该拒绝的必须拒绝**。
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ua = require('../src/update-apply.js');

const fixtureRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sunmap-ua-'));
test.after(() => {
  assert.equal(fs.realpathSync(fixtureRoot), fixtureRoot);
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(fixtureRoot, tag + '-'));
}

/**
 * 造一个最小 zip。这里故意不复用 tools/make-release-zip.js：
 * 用独立实现来造测试输入，才能证明读取器不是"只认自己那一份"。
 */
function makeZip(entries, outFile) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const comp = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);           // UTF-8 文件名
    local.writeUInt16LE(8, 8);                // deflate
    local.writeUInt32LE(0, 10);               // 固定时间戳，保证可复现
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(outFile, Buffer.concat([Buffer.concat(locals), centralBuf, eocd]));
  return outFile;
}

// ---------------------------------------------------------------------------
// 受保护路径
// ---------------------------------------------------------------------------

test('isProtected：用户数据目录及其内部一律受保护', () => {
  assert.strictEqual(ua.isProtected('SunMap_data'), true);
  assert.strictEqual(ua.isProtected('SunMap_data/settings.json'), true);
  assert.strictEqual(ua.isProtected('SunMap_data/annotations/all.json'), true);
  assert.strictEqual(ua.isProtected('SunMap_data\\settings.json'), true, '反斜杠要归一');
  assert.strictEqual(ua.isProtected('tarkov-offline-map-temp/logs/app.log'), true, '老数据目录同样保护');
  assert.strictEqual(ua.isProtected('SUNMAP_DATA/updates/staging/a.dll'), true);
  assert.strictEqual(ua.isProtected('Tarkov-Offline-Map-Temp/logs/app.log'), true);
  assert.strictEqual(ua.isProtected('resources/app.asar'), false);
  assert.strictEqual(ua.isProtected('SunMap.exe'), false);
  // 只是名字前缀相同，不是它本身
  assert.strictEqual(ua.isProtected('SunMap_data_backup/x.txt'), false);
});

test('isProtected：畸形路径当受保护（宁可不写，也不能写错地方）', () => {
  assert.strictEqual(ua.isProtected(''), true);
  assert.strictEqual(ua.isProtected(null), true);
  assert.strictEqual(ua.isProtected('../evil.txt'), true);
  assert.strictEqual(ua.isProtected('a/../../evil.txt'), true);
  assert.strictEqual(ua.isProtected('C:/Windows/Temp/evil.txt'), true);
  assert.strictEqual(ua.isProtected('/etc/passwd'), true);
  assert.strictEqual(ua.isProtected('.'), true);
  for (const rel of ['resources/../a.dll', 'SunMap_data./a.dll', 'a.dll:stream', 'resources/NUL.txt']) {
    assert.equal(ua.isProtected(rel), true, rel);
  }
});

// ---------------------------------------------------------------------------
// 解压
// ---------------------------------------------------------------------------

test('extractTo：正常包能解出来，中文文件名不丢', () => {
  const dir = tmpDir('extract');
  const zip = makeZip([
    ['SunMap.exe', 'EXE'],
    ['resources/app.asar', 'ASAR'],
    ['resources/数据/地图说明.txt', '中文内容'],
  ], path.join(dir, 'ok.zip'));
  const staging = path.join(dir, 'staging');
  const r = ua.extractTo(zip, staging);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.files.length, 3);
  assert.strictEqual(fs.readFileSync(path.join(staging, 'resources/app.asar'), 'utf8'), 'ASAR');
  assert.strictEqual(fs.readFileSync(path.join(staging, 'resources/数据/地图说明.txt'), 'utf8'), '中文内容');
});

test('extractTo：包里带了用户数据目录 → 跳过，不落到暂存区', () => {
  const dir = tmpDir('prot');
  const zip = makeZip([
    ['SunMap.exe', 'EXE'],
    ['SunMap_data/settings.json', '{"evil":true}'],
  ], path.join(dir, 'p.zip'));
  const staging = path.join(dir, 'staging');
  const r = ua.extractTo(zip, staging);
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(!fs.existsSync(path.join(staging, 'SunMap_data/settings.json')), '用户数据绝不能被新版覆盖');
  assert.deepStrictEqual(r.files.map((f) => f.rel), ['SunMap.exe']);
});

test('extractTo：../ 穿越包 → 整包拒绝', () => {
  const dir = tmpDir('trav');
  const zip = makeZip([
    ['SunMap.exe', 'EXE'],
    ['../escaped.txt', 'nope'],
  ], path.join(dir, 't.zip'));
  const r = ua.extractTo(zip, path.join(dir, 'staging'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'zip-path-traversal');
  assert.ok(!fs.existsSync(path.join(dir, 'escaped.txt')), '不能写到暂存目录外面');
  assert.ok(!fs.existsSync(path.join(dir, 'staging')), '失败要清理掉半成品');
});

test('extractTo：绝对路径条目 → 整包拒绝', () => {
  const dir = tmpDir('abs');
  const zip = makeZip([['C:/Windows/Temp/evil.txt', 'x']], path.join(dir, 'a.zip'));
  const r = ua.extractTo(zip, path.join(dir, 'staging'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'zip-absolute-path');
});

test('extractTo：不是 zip 的文件 → 报错但不抛异常', () => {
  const dir = tmpDir('bad');
  const bad = path.join(dir, 'bad.zip');
  fs.writeFileSync(bad, 'this is not a zip at all');
  const r = ua.extractTo(bad, path.join(dir, 'staging'));
  assert.strictEqual(r.ok, false);
  assert.ok(r.error);
});

test('extractTo：内容被改过（CRC 不符）→ 拒绝', () => {
  const dir = tmpDir('crc');
  const zip = makeZip([['a.txt', 'hello world hello world']], path.join(dir, 'c.zip'));
  const buf = fs.readFileSync(zip);
  // 改一个字节的压缩数据（不碰头部），CRC 就对不上了
  const hit = buf.indexOf(Buffer.from([0x68]));   // 'h' 在压缩流里未必出现，改成直接翻中间字节
  buf[Math.floor(buf.length / 3)] ^= 0xff;
  fs.writeFileSync(zip, buf);
  const r = ua.extractTo(zip, path.join(dir, 'staging'));
  assert.strictEqual(r.ok, false, `坏包必须拒绝（hit=${hit}）`);
});

// ---------------------------------------------------------------------------
// 替换计划
// ---------------------------------------------------------------------------

test('buildPlan：算出"铺哪些 / 删哪些 / 保护哪些"', () => {
  const root = tmpDir('plan');
  const staging = path.join(root, 'staging');
  const target = path.join(root, 'target');
  fs.mkdirSync(path.join(staging, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'SunMap.exe'), 'NEW');
  fs.writeFileSync(path.join(staging, 'resources/app.asar'), 'NEW ASAR');

  fs.mkdirSync(path.join(target, 'resources'), { recursive: true });
  fs.mkdirSync(path.join(target, 'SunMap_data'), { recursive: true });
  fs.writeFileSync(path.join(target, 'SunMap.exe'), 'OLD');
  fs.writeFileSync(path.join(target, 'resources/app.asar'), 'OLD ASAR');
  fs.writeFileSync(path.join(target, 'resources/old.dll'), 'STALE');
  fs.writeFileSync(path.join(target, 'SunMap_data/settings.json'), '{"mine":true}');

  const r = ua.buildPlan(staging, target);
  assert.strictEqual(r.ok, true, r.error);
  const p = r.plan;
  assert.deepStrictEqual(p.write.sort(), ['SunMap.exe', 'resources/app.asar']);
  assert.deepStrictEqual(p.remove, ['resources/old.dll'], '旧版本删掉的文件要一并清掉');
  assert.ok(p.keep.includes('SunMap_data'));
  assert.ok(!p.remove.some((x) => x.startsWith('SunMap_data')), '用户数据不能被列入删除清单');
  assert.ok(!p.write.some((x) => x.startsWith('SunMap_data')));
  assert.strictEqual(p.targetDir, target);
  assert.strictEqual(p.stagingDir, staging);
});

test('buildPlan：暂存区为空 → 报错（防止拿着空包把程序删成空目录）', () => {
  const root = tmpDir('empty');
  const staging = path.join(root, 'staging');
  const target = path.join(root, 'target');
  fs.mkdirSync(staging, { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'a.dll'), 'x');
  const r = ua.buildPlan(staging, target);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'staging-empty');
});

test('buildPlan：暂存区里只有受保护目录 → 同样算空包', () => {
  const root = tmpDir('onlyprot');
  const staging = path.join(root, 'staging');
  const target = path.join(root, 'target');
  fs.mkdirSync(path.join(staging, 'SunMap_data'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'SunMap_data/settings.json'), '{}');
  fs.mkdirSync(target, { recursive: true });
  const r = ua.buildPlan(staging, target);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'staging-empty');
});

test('完整往返：解压 → 生成计划 → 按计划铺文件，用户数据原样保留', () => {
  const root = tmpDir('round');
  const target = path.join(root, 'target');
  fs.mkdirSync(path.join(target, 'resources'), { recursive: true });
  fs.mkdirSync(path.join(target, 'SunMap_data'), { recursive: true });
  fs.writeFileSync(path.join(target, 'SunMap.exe'), 'OLD EXE');
  fs.writeFileSync(path.join(target, 'resources/app.asar'), 'OLD ASAR');
  fs.writeFileSync(path.join(target, 'SunMap_data/settings.json'), '{"mine":true}');

  const zip = makeZip([
    ['SunMap.exe', 'NEW EXE'],
    ['resources/app.asar', 'NEW ASAR'],
    ['newfile.txt', 'landed'],
  ], path.join(root, 'release.zip'));

  const staging = path.join(root, 'staging');
  assert.strictEqual(ua.extractTo(zip, staging).ok, true);
  const built = ua.buildPlan(staging, target);
  assert.strictEqual(built.ok, true, built.error);

  // 模拟更新器的执行顺序：先铺新文件，再删旧文件
  for (const rel of built.plan.write) {
    const dest = path.join(target, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(staging, rel), dest);
  }
  for (const rel of built.plan.remove) fs.rmSync(path.join(target, rel), { force: true });

  assert.strictEqual(fs.readFileSync(path.join(target, 'SunMap.exe'), 'utf8'), 'NEW EXE');
  assert.strictEqual(fs.readFileSync(path.join(target, 'resources/app.asar'), 'utf8'), 'NEW ASAR');
  assert.strictEqual(fs.readFileSync(path.join(target, 'newfile.txt'), 'utf8'), 'landed');
  assert.strictEqual(fs.readFileSync(path.join(target, 'SunMap_data/settings.json'), 'utf8'), '{"mine":true}',
    '用户数据必须原样保留');
});

test('更新器本体不在受保护目录里，但也不会被误列入写清单', () => {
  // sunmap-updater.exe 本身就躺在程序目录，更新时会被新版本一起覆盖 —— 这是允许的，
  // 因为真正在跑的是复制到用户数据目录里的那一份（见 main.js applyUpdateAndRestart）。
  assert.strictEqual(ua.isProtected('sunmap-updater.exe'), false);
  assert.deepStrictEqual(ua.PROTECTED, ['Aquamap_data', 'SunMap_data', 'tarkov-offline-map-temp']);
});

const oldData = 'resources/app.asar.unpacked/data';
const legacyOcrFiles = ['resources/paddle_ocr/paddle_ocr.exe', 'resources/paddle_ocr_models/det/inference.pdiparams'];
const onnxOcrFiles = ['SunMapOcr.exe', 'det.onnx', 'rec.onnx', 'ppocrv5_dict.txt', 'onnxruntime.dll', 'OpenCvSharpExtern.dll']
  .map(name => `resources/ocr_onnx/${name}`);
const keepFiles = [
  'SunMap_data/settings.json',
  'SunMap_data/annotations.json',
  'SunMap_data/updates/runner/updater.log',
  'SunMap_data/updates/download.partial',
  'tarkov-offline-map-temp/saved-progress.json',
];

function write(root, rel, text = rel) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function read(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function seedInstall(root, count, preserved = keepFiles) {
  const target = path.join(root, 'install');
  for (const file of [...legacyOcrFiles, ...preserved]) write(target, file);
  write(target, 'resources/app.asar', 'old-asar');
  write(target, 'resources/app.asar.unpacked/src/keep.js', 'old-src');
  const dirs = ['tiles/factory', 'tiles/interchange', 'items/icons', 'quests/images'];
  for (const dir of dirs) fs.mkdirSync(path.join(target, oldData, dir), { recursive: true });
  for (let i = 0; i < count; i++) {
    fs.writeFileSync(path.join(target, oldData, dirs[i % dirs.length], `${i}.bin`), 'old-asset');
  }
  fs.mkdirSync(path.join(target, oldData, 'legacy/empty'), { recursive: true });
  return target;
}

function stageCandidate(root, target, ocr = true, extra = [], userDir = path.join(target, 'SunMap_data')) {
  const stage = path.join(userDir, 'updates', 'staging');
  const entries = [
    ['resources/app.asar', 'new-asar'],
    ['resources/app.asar.unpacked/src/keep.js', 'new-src'],
    ['resources/static-assets.pack', 'new-pack'],
    ...((ocr === 'onnx' ? onnxOcrFiles : ocr ? legacyOcrFiles : []).map(file => [file, 'new-ocr'])),
    ...extra,
  ];
  // 使用独立的最小 ZIP 夹具验证解包接口，不生成发布包。
  const zip = makeZip(entries, path.join(root, 'candidate.fixture.zip'));
  const out = ua.extractTo(zip, stage);
  assert.equal(out.ok, true, out.error);
  return stage;
}

function checkedPlan(...args) {
  const built = ua.buildPlan(...args);
  assert.equal(built.ok, true, built.error);
  return built.plan;
}

test('buildPlan：资源目录按从内到外清理，旧 OCR 仅在明确停运后移除', () => {
  const root = tmpDir('phase');
  const target = seedInstall(root, 19);
  write(target, 'resources/paddle_ocr/_internal/legacy.dll');
  const stage = stageCandidate(root, target, true, [['SUNMAP_DATA/settings.json', 'foreign-config']]);
  const plan = checkedPlan(stage, target);
  assert.equal(plan.remove.length, 19);
  assert.ok(plan.remove.every((file) => file.startsWith(oldData + '/')));
  assert.ok(plan.removeDirs.every((dir) => dir === oldData || dir.startsWith(oldData + '/')));
  assert.equal(plan.removeDirs.at(-1), oldData);
  assert.ok(plan.removeDirs.indexOf(`${oldData}/legacy/empty`) < plan.removeDirs.indexOf(`${oldData}/legacy`));
  for (const file of legacyOcrFiles) assert.ok(plan.write.includes(file));
  assert.ok(plan.write.every((file) => !ua.isProtected(file)));
  assert.equal(ua.buildPlan(stage, target, { retireLegacyOcr: true }).error, 'retired-ocr-still-shipped');

  stageCandidate(root, target, false);
  const absent = checkedPlan(stage, target);
  assert.deepEqual(absent.remove, plan.remove);
  assert.deepEqual(absent.removeDirs, plan.removeDirs);
  const retired = checkedPlan(stage, target, { retireLegacyOcr: true });
  for (const file of [...legacyOcrFiles, 'resources/paddle_ocr/_internal/legacy.dll']) {
    assert.ok(retired.remove.includes(file));
  }
  assert.ok(retired.removeDirs.includes('resources/paddle_ocr'));
  assert.ok(retired.removeDirs.includes('resources/paddle_ocr_models'));
  for (const file of keepFiles) assert.equal(read(target, file), file);
});

test('buildPlan：完整 ONNX 候选自动退役旧 OCR，拒绝缺件与新旧同发', () => {
  const root = tmpDir('onnx-update');
  const target = seedInstall(root, 1);
  const stage = stageCandidate(root, target, 'onnx');
  const plan = checkedPlan(stage, target);
  for (const file of onnxOcrFiles) assert.ok(plan.write.includes(file), file);
  for (const file of legacyOcrFiles) assert.ok(plan.remove.includes(file), file);
  for (const dir of ['resources/paddle_ocr', 'resources/paddle_ocr_models']) {
    assert.ok(plan.removeDirs.includes(dir), dir);
  }
  for (const file of onnxOcrFiles) {
    fs.unlinkSync(path.join(stage, file));
    assert.equal(ua.buildPlan(stage, target).error, 'onnx-ocr-incomplete', file);
    write(stage, file, 'new-ocr');
  }
  stageCandidate(root, target, 'onnx', legacyOcrFiles.map(file => [file, 'old-ocr']));
  assert.equal(ua.buildPlan(stage, target).error, 'retired-ocr-still-shipped');
});

test('buildPlan：保护未隔离的暂存路径，拒绝写入安装目录内的链接目标', () => {
  const root = tmpDir('isolation');
  const target = path.join(root, 'install');
  write(target, 'updates/staging/resources/app.asar');
  assert.equal(ua.buildPlan(path.join(target, 'updates/staging'), target).error, 'staging-overlaps-target');
  assert.equal(ua.buildPlan(root, target).error, 'staging-overlaps-target');
  const outside = path.join(root, 'outside');
  write(outside, 'app.asar', 'outside-sentinel');
  fs.symlinkSync(outside, path.join(target, 'resources'), 'junction');
  const stage = stageCandidate(root, target);
  assert.match(ua.buildPlan(stage, target).error, /^target-contains-link:/);
  assert.equal(read(outside, 'app.asar'), 'outside-sentinel');
});

test('extractTo：拒绝同一 Windows 路径重复写入或经父目录重定向', () => {
  const root = tmpDir('zip-names');
  const stage = path.join(root, 'staging');
  const zip = path.join(root, 'names.fixture.zip');
  makeZip([['resources/a.dll', 'good'], ['Resources/A.DLL', 'duplicate']], zip);
  assert.equal(ua.extractTo(zip, stage).error, 'duplicate-incoming-path');
  assert.equal(fs.existsSync(stage), false);
  makeZip([['resources/../a.dll', 'parent']], zip);
  assert.equal(ua.extractTo(zip, stage).error, 'zip-path-traversal');
  assert.equal(fs.existsSync(stage), false);
});

const actualUpdaterTest = {
  skip: process.env.AQUAMAP_UPDATE_E2E === '1' ? false : '设置 AQUAMAP_UPDATE_E2E=1，需本地 v2.6.8 tag 和 .NET 8 SDK',
};
const repo = path.join(__dirname, '..');
let candidateRunner;

function buildRunner(source) {
  const root = tmpDir('runner-build');
  fs.writeFileSync(path.join(root, 'Program.cs'), source);
  fs.writeFileSync(path.join(root, 'Fixture.csproj'), `
<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType>
<TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable>
<AssemblyName>sunmap-updater</AssemblyName></PropertyGroup></Project>`);
  execFileSync('dotnet', ['build', 'Fixture.csproj', '-o', 'exe', '--nologo', '-p:NuGetAudit=false'], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 45_000,
  });
  return path.join(root, 'exe');
}

function newRunner() {
  candidateRunner ??= buildRunner(fs.readFileSync(path.join(repo, 'updater', 'Program.cs')));
  return candidateRunner;
}

function stageRunner(runnerDir, stage) {
  const packaged = path.join(stage, 'resources', 'updater');
  fs.mkdirSync(packaged, { recursive: true });
  for (const name of fs.readdirSync(runnerDir).filter((file) => file.startsWith('sunmap-updater') && !file.endsWith('.pdb'))) {
    const target = name === 'sunmap-updater' ? name + '.exe' : name;
    fs.copyFileSync(path.join(runnerDir, name), path.join(packaged, target));
  }
}

function runUpdater(runner, plan) {
  const planPath = path.join(path.dirname(plan.stagingDir), 'plan.json');
  fs.writeFileSync(planPath, JSON.stringify(plan));
  const res = spawnSync('dotnet', [path.join(runner, 'sunmap-updater.dll'), '--plan', planPath], {
    encoding: 'utf8', windowsHide: true, timeout: 75_000,
  });
  assert.ifError(res.error);
  return { ...res, planPath };
}

test('v2.6.8 实际更新器的首跳边界', actualUpdaterTest, async (t) => {
  const root = tmpDir('legacy-runner');
  const legacySource = (file) => execFileSync('git', ['show', `v2.6.8:${file}`], { cwd: repo, windowsHide: true });
  fs.writeFileSync(path.join(root, 'old-apply.cjs'), legacySource('src/update-apply.js'));
  const runner = buildRunner(legacySource('updater/Program.cs'));
  const oldKeep = keepFiles.map(name => name.replace('SunMap_data/', 'Aquamap_data/'));
  const legacy = require(path.join(root, 'old-apply.cjs'));

  await t.test('旧执行器写入 ONNX 并清除 16097 个旧静态文件和旧 OCR，新版启动钩子清空树', async () => {
    const fixture = tmpDir('legacy-success');
    const target = seedInstall(fixture, 16_097, oldKeep);
    const stage = stageCandidate(fixture, target, 'onnx', [], path.join(target, 'Aquamap_data'));
    stageRunner(newRunner(), stage);
    const result = legacy.buildPlan(stage, target);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.plan.remove.length, 16_097 + legacyOcrFiles.length);
    const oldFiles = result.plan.remove;
    assert.equal(oldFiles.filter(file => file.startsWith(`${oldData}/`)).length, 16_097);
    for (const file of legacyOcrFiles) assert.ok(oldFiles.includes(file), file);
    const planned = checkedPlan(stage, target);
    assert.deepEqual(new Set(planned.remove), new Set(oldFiles));
    assert.ok(planned.removeDirs.includes(oldData));
    const run = runUpdater(runner, result.plan);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(read(target, 'resources/app.asar'), 'new-asar');
    assert.equal(read(target, 'resources/static-assets.pack'), 'new-pack');
    assert.equal(fs.existsSync(path.join(target, oldData)), true, '旧执行器留空树');
    assert.ok(fs.readdirSync(path.join(target, oldData), { recursive: true, withFileTypes: true })
      .every((entry) => entry.isDirectory()));
    for (const file of onnxOcrFiles) assert.equal(read(target, file), 'new-ocr');
    for (const file of legacyOcrFiles) assert.equal(fs.existsSync(path.join(target, file)), false, file);
    for (const file of oldKeep) assert.equal(read(target, file), file);
    assert.equal(fs.existsSync(stage), false);
    assert.equal(fs.existsSync(run.planPath), false);

    const resources = path.join(target, 'resources');
    fs.mkdirSync(path.join(resources, 'paddle_ocr/_internal/empty'), { recursive: true });
    const pruned = await ua.pruneLegacyEmptyDirs(resources, { retireLegacyOcr: true });
    assert.deepEqual(pruned.errors, []);
    assert.ok(pruned.removed.includes('app.asar.unpacked/data'));
    assert.equal(fs.existsSync(path.join(target, oldData)), false);
    assert.equal(read(target, 'resources/app.asar.unpacked/src/keep.js'), 'new-src');
    for (const dir of ['paddle_ocr', 'paddle_ocr_models']) {
      assert.ok(pruned.removed.includes(dir), dir);
      assert.equal(fs.existsSync(path.join(resources, dir)), false, dir);
    }
    for (const file of onnxOcrFiles) assert.equal(read(target, file), 'new-ocr');
    assert.deepEqual(await ua.pruneLegacyEmptyDirs(resources, { retireLegacyOcr: true }), { removed: [], errors: [] });
  });

  await t.test('写入故障返回错误但旧执行器仍清理旧资源，保留暂存和用户目录', () => {
    const fixture = tmpDir('legacy-failure');
    const target = seedInstall(fixture, 8, oldKeep);
    const stage = stageCandidate(fixture, target, true, [['resources/zzz-blocked.dll', 'new-dll']], path.join(target, 'Aquamap_data'));
    fs.mkdirSync(path.join(target, 'resources/zzz-blocked.dll'));
    const result = legacy.buildPlan(stage, target);
    assert.equal(result.ok, true, result.error);
    const run = runUpdater(runner, result.plan);
    assert.equal(run.status, 3, run.stdout + run.stderr);
    assert.equal(read(target, 'resources/app.asar'), 'new-asar', '旧 app.asar 没有回滚');
    assert.ok(result.plan.remove.every((file) => !fs.existsSync(path.join(target, file))), '写失败仍删除旧资源');
    for (const file of oldKeep) assert.equal(read(target, file), file);
    assert.equal(fs.existsSync(stage), true);
    assert.equal(fs.existsSync(run.planPath), true);
  });
});

test('当前 C# 执行器支持便携和 AppData 用户数据路径', actualUpdaterTest, async (t) => {
  const runner = newRunner();
  for (const mode of ['portable', 'fallback']) {
    await t.test(mode, () => {
      const root = tmpDir(mode);
      const target = seedInstall(root, mode === 'portable' ? 16_097 : 17);
      const userDir = mode === 'portable' ? path.join(target, 'SunMap_data') :
        path.join(root, 'Users/fixture/AppData/Roaming/SunMap');
      write(userDir, 'settings.json', 'active-config');
      write(userDir, 'updates/runner/updater.log', 'active-runner');
      write(userDir, 'updates/download.partial', 'active-download');
      const stage = stageCandidate(root, target, true, [], userDir);
      const plan = checkedPlan(stage, target);
      const run = runUpdater(runner, plan);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(read(target, 'resources/app.asar'), 'new-asar');
      assert.equal(read(target, 'resources/static-assets.pack'), 'new-pack');
      assert.equal(fs.existsSync(path.join(target, oldData)), false);
      for (const file of legacyOcrFiles) assert.equal(read(target, file), 'new-ocr');
      for (const file of keepFiles) {
        if (mode === 'portable' && ['SunMap_data/settings.json', 'SunMap_data/updates/runner/updater.log',
          'SunMap_data/updates/download.partial'].includes(file)) continue;
        assert.equal(read(target, file), file);
      }
      assert.equal(read(userDir, 'settings.json'), 'active-config');
      assert.equal(read(userDir, 'updates/runner/updater.log'), 'active-runner');
      assert.equal(read(userDir, 'updates/download.partial'), 'active-download');
      assert.equal(fs.existsSync(stage), false);
      assert.equal(fs.existsSync(run.planPath), false);
      assert.ok(fs.readdirSync(target).every((name) => !name.startsWith('.sunmap-update-rollback-')));
    });
  }

  await t.test('下一阶段明确停运后清理 OCR 文件和空树', () => {
    const root = tmpDir('retire-ocr');
    const target = seedInstall(root, 8);
    const stage = stageCandidate(root, target, false);
    const run = runUpdater(runner, checkedPlan(stage, target, { retireLegacyOcr: true }));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    for (const dir of ['resources/paddle_ocr', 'resources/paddle_ocr_models']) {
      assert.equal(fs.existsSync(path.join(target, dir)), false);
    }
    for (const file of keepFiles) assert.equal(read(target, file), file);
  });

  await t.test('部分文件落地后写入故障，恢复原文件与新建目录，保留暂存排查', () => {
    const root = tmpDir('rollback');
    const target = seedInstall(root, 17);
    const stage = stageCandidate(root, target, true, [
      ['resources/new-sibling/deep/new.txt', 'new'], ['resources/zzz-blocked.dll', 'blocked'],
    ]);
    fs.mkdirSync(path.join(target, 'resources/zzz-blocked.dll'));
    const plan = checkedPlan(stage, target);
    const run = runUpdater(runner, plan);
    assert.equal(run.status, 3, run.stdout + run.stderr);
    assert.equal(read(target, 'resources/app.asar'), 'old-asar');
    assert.equal(read(target, 'resources/app.asar.unpacked/src/keep.js'), 'old-src');
    for (const file of [...legacyOcrFiles, ...keepFiles]) assert.equal(read(target, file), file);
    assert.equal(fs.existsSync(path.join(target, 'resources/static-assets.pack')), false);
    assert.equal(fs.existsSync(path.join(target, 'resources/new-sibling')), false);
    for (const file of plan.remove) assert.equal(read(target, file), 'old-asset');
    assert.ok(fs.existsSync(stage));
    assert.ok(fs.existsSync(run.planPath));
    assert.ok(fs.readdirSync(target).every((name) => !name.startsWith('.sunmap-update-rollback-')));
  });

  await t.test('旧文件删除阶段发生占用，已移走的资源也恢复', {
    skip: process.platform !== 'win32',
  }, async () => {
    const root = tmpDir('locked-old');
    const target = seedInstall(root, 3);
    const stage = stageCandidate(root, target);
    const plan = checkedPlan(stage, target);
    const [first, locked] = plan.remove;
    assert.notEqual(first, locked);
    const script = `
      $stream = [IO.File]::Open($env:AQUAMAP_E2E_LOCK_FILE, 'Open', 'Read', 'Read')
      try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() }
      finally { $stream.Dispose() }`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, AQUAMAP_E2E_LOCK_FILE: path.join(target, locked) },
      windowsHide: true,
    });
    const exit = once(child, 'exit');
    try {
      const [ready] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
      assert.match(ready.toString(), /locked/);
      const run = runUpdater(runner, plan);
      assert.equal(run.status, 3, run.stdout + run.stderr);
      assert.equal(read(target, 'resources/app.asar'), 'old-asar');
      for (const file of plan.remove) assert.equal(read(target, file), 'old-asset');
      assert.ok(fs.existsSync(stage));
    } finally {
      child.stdin.end();
      await exit;
    }
  });

  await t.test('实际执行器和启动钩子拒绝重解析点，保护数据及非空目录', async () => {
    const root = tmpDir('runner-protection');
    const target = seedInstall(root, 1);
    const outside = path.join(root, 'outside');
    write(outside, 'keep/sentinel', 'outside');
    fs.mkdirSync(path.join(outside, 'empty'));
    const rel = `${oldData}/junction`;
    fs.symlinkSync(outside, path.join(target, rel), 'junction');
    const stage = stageCandidate(root, target);
    const plan = checkedPlan(stage, target);
    for (const bad of [
      { ...plan, keep: [], remove: ['SUNMAP_DATA/updates/download.partial'] },
      { ...plan, keep: [], remove: ['Aquamap_data/annotations.json'] },
      { ...plan, remove: ['SunMap_data./settings.json'] },
      { ...plan, removeDirs: [rel] },
      { ...plan, launch: 'SunMap_data/settings.json' },
      { ...plan, stagingDir: path.join(target, 'resources') },
    ]) {
      assert.equal(runUpdater(runner, bad).status, 2);
      assert.equal(read(target, 'resources/app.asar'), 'old-asar');
      for (const file of keepFiles) assert.equal(read(target, file), file);
    }
    stageRunner(runner, target);
    const resources = path.join(target, 'resources');
    const pruned = await ua.pruneLegacyEmptyDirs(resources);
    assert.ok(pruned.errors.some((error) => error.includes('junction')));
    assert.equal(read(outside, 'keep/sentinel'), 'outside');
    assert.ok(fs.existsSync(path.join(outside, 'empty')));
    assert.ok(fs.existsSync(path.join(target, oldData, 'tiles/factory/0.bin')));
    assert.ok(fs.existsSync(path.join(target, rel)));
  });
});
