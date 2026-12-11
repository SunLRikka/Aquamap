'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');
const main = read('main.js');

/** 取一个函数体（从 function 头到下一个顶层 function / 空行+注释块） */
function bodyOf(name) {
  const start = main.indexOf('function ' + name);
  assert.ok(start > 0, `main.js 里找不到 ${name}`);
  const rest = main.slice(start + 10);
  const end = rest.search(/\n\}\n/);
  assert.ok(end > 0, `${name} 的函数体切不出来`);
  return main.slice(start, start + 10 + end + 3);
}

test('ONNX helper 直接从部署目录启动，旧解包目录仅限迁移清理', () => {
  assert.match(main, /const OCR_TMP_DIR = path\.join\(app\.getPath\('userData'\), 'ocr-tmp'\);/);
  const init = bodyOf('initPaddleOcr');
  assert.doesNotMatch(init, /OCR_TMP_DIR|DOTNET_BUNDLE_EXTRACT_BASE_DIR|PADDLE_PDX_CACHE_HOME/);
  assert.match(read('ocr-helper/onnx/AquamapOcr.csproj'), /<IncludeNativeLibrariesForSelfExtract>false<\//);
});

test('清理只扫自己的目录、只删 _MEI 目录，绝不碰系统 %TEMP%', () => {
  const fn = bodyOf('cleanOcrTmpLeftovers');
  // 目录范围：只读 OCR_TMP_DIR
  assert.match(fn, /readdirSync\(OCR_TMP_DIR/, '清理没有限定在自己的临时目录里');
  // 前缀范围：只删 PyInstaller 解出来的 _MEI*
  assert.match(fn, /!ent\.name\.startsWith\('_MEI'\)/, '没按 _MEI 前缀过滤，会误删别人的东西');
  // 绝对不能出现系统 temp 路径（那是"害别人"的那条路）
  assert.ok(!/os\.tmpdir\(\)/.test(fn), 'cleanOcrTmpLeftovers 用了 os.tmpdir() —— 会扫到系统临时目录');
  assert.ok(!/process\.env\.TEMP/.test(fn), 'cleanOcrTmpLeftovers 读了系统 TEMP —— 会扫到系统临时目录');
});

test('正在用的不动：2 分钟内的目录跳过', () => {
  const fn = bodyOf('cleanOcrTmpLeftovers');
  assert.match(fn, /now - fs\.statSync\(p\)\.mtimeMs < 2 \* 60 \* 1000/, '没有"刚创建的可能正在用"的保护');
  assert.match(fn, /continue;/, '命中保护后没有跳过');
});

test('删除是异步的（同步删 880MB 会把窗口卡死）', () => {
  const fn = bodyOf('cleanOcrTmpLeftovers');
  assert.match(fn, /await fs\.promises\.rm\(/, '没有用异步删除');
  assert.ok(!/fs\.rmSync\(/.test(fn), '还在用同步删除（主进程会卡几秒）');
  assert.match(fn, /maxRetries/, '没给重试（文件刚释放时容易删不掉）');
  // 删不掉的目录要吞掉异常，不能把启动流程带崩
  assert.match(fn, /catch \{ \/\* 被占用就下次再说/, '被占用时没兜住异常');
});

test('启动时清理旧版残留，再拉起 ONNX OCR', () => {
  // 启动：先扫残留再拉起 OCR（2.5.4 起不再延迟 3 秒，软件一打开就开始加载）
  assert.match(main, /await cleanOcrTmpLeftovers\(\); \} catch \{\}\s*\n\s*initPaddleOcr\(\)\.catch/,
    '启动时没有"先清残留、再拉起 OCR"');
  const cleanAt = main.indexOf('await cleanOcrTmpLeftovers(); } catch {}');
  const initAt = main.indexOf('initPaddleOcr().catch(() => {});');
  assert.ok(cleanAt > 0 && initAt > cleanAt, '清理应该在拉起 OCR 之前');
  assert.ok(!/setTimeout\(\(\) => \{ initPaddleOcr\(\)/.test(main), 'OCR 初始化又被打回延迟启动了');

});

test('日志：清掉了多少要说清楚（不然用户以为没生效）', () => {
  const fn = bodyOf('cleanOcrTmpLeftovers');
  assert.match(fn, /OCR 解包残留：清掉 \$\{count\} 个/, '没有记日志');
  assert.match(fn, /\(bytes \/ 1048576\)\.toFixed\(0\)/, '日志里没报清掉了多少 MB');
});
