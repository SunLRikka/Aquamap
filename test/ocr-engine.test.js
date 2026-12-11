'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const main = read('main.js');

test('失败后可重试（一次探测超时不该让整场都用不了 OCR）', () => {
  assert.match(main, /const PADDLE_RETRY_MS = 2 \* 60 \* 1000/, '没有重试间隔');
  assert.match(main, /paddleRetryAt = Date\.now\(\) \+ PADDLE_RETRY_MS/, '失败后没排重试时间');
  assert.match(main, /paddleInitPromise = null;/, '失败后没清缓存（重试会直接拿旧 promise）');
  // runOcr 里的重试条件（切片到下一个函数为止）
  const fn = main.slice(main.indexOf('async function runOcr'), main.indexOf('async function runOcrFile'));
  assert.match(fn, /Date\.now\(\) >= paddleRetryAt/, 'runOcr 不会重试初始化');
});

test('引擎不可用要说出来：日志 + 浮窗提示（已经不再降级到 Windows OCR）', () => {
  // 只剩 PaddleOCR 一个引擎。Windows 自带 OCR 整条删掉了 —— 它把「惩罚者」认成
  // 「危、讠刂者」，错字比没有更坑。这里钉住"降级路径不许复活"。
  assert.ok(!/OCR_HELPER/.test(main), '还有 ocr-helper.exe 的路径常量');
  assert.ok(!/runOcrExe/.test(main), '还有调用 Windows OCR 的函数');
  assert.ok(!/ocrFallbackLogged/.test(main), '还有"降级只记一次日志"的控制变量');
  assert.ok(!/本次使用 Windows 自带 OCR/.test(main), '还有降级日志');

  // 不可用时要写清原因（三种：缺 paddleocr / 没有 Python / 模型加载失败）
  assert.match(main, /ONNX OCR.*模型加载失败|fail\('模型加载失败'\)/, '引擎不可用没有日志');

  // 查价：引擎没就绪要弹提示，不能显示成「未识别到文字」（那会被当成自己截歪了）
  assert.match(main, /showOcrNotice\('OCR 引擎未就绪，查价暂不可用'\)/, '查价没有提示引擎不可用');

  // 截图识别：直接报错，别让用户干等一分钟收获一堆"识别失败"
  assert.match(main, /OCR 引擎未就绪（ONNX OCR 加载失败），稍后再试/, '任务识别没有报错');

  // 浮窗上那个"低精度"角标也删了（永远不会有低精度引擎了）
  assert.ok(!/id="eng"/.test(main), '浮窗还留着引擎角标');
  assert.ok(!/payload\.engine/.test(main), 'payload 还带着 engine 字段');
});

test('只启动已发布的 ONNX helper，开发和打包路径与构建合同一致', () => {
  assert.match(main, /path\.join\(RES_DIR, 'ocr_onnx', 'AquamapOcr.exe'\)/);
  assert.match(main, /path\.join\(REPO_ROOT, 'ocr-helper', 'onnx', 'out', 'AquamapOcr.exe'\)/);
  const fn = main.slice(main.indexOf('function initPaddleOcr'), main.indexOf('function runPaddleOcr'));
  assert.match(fn, /spawn\(ONNX_OCR_BIN, \[\], \{ windowsHide: true/);
  assert.doesNotMatch(fn, /findPython|runOcrExe|PADDLE_PDX|paddle-cache/);
});

test('模型还在加载时按快捷键：先弹「正在加载」，别让用户以为快捷键没生效', () => {
  // 首次加载模型要 1~15 秒（机器不同），空闲回收后重新拉起也要 1.5 秒左右。
  // 这段时间按 Ctrl+Alt+Q 以前是**什么都不出来**，用户只会以为快捷键坏了。
  const fn = main.slice(main.indexOf('async function triggerOcrPrice'), main.indexOf('function setupIpc'));
  assert.match(fn, /if \(!paddleReady\) showOcrNotice\('OCR 正在加载，请稍候…'\);/, '没有"正在加载"提示');
  // 提示要在真正开始识别之前弹（否则等识别完才弹就没意义了）
  const noticeAt = fn.indexOf("showOcrNotice('OCR 正在加载，请稍候…')");
  const runAt = fn.indexOf('await runOcr(');
  assert.ok(noticeAt > 0 && runAt > noticeAt, '「正在加载」应该在开始识别之前弹出');

  // 加载完要用查价结果**覆盖**那句提示：浮窗是复用的，但建窗时 send 会被丢掉，
  // 所以 did-finish-load 必须补发"最新一份"，否则慢机器上会被旧提示盖回去。
  assert.match(main, /let ocrPricePayload = null;/, '没有记住"最新一份内容"');
  const show = main.slice(main.indexOf('function showOcrPriceWin'), main.indexOf('function ocrPriceHtml'));
  assert.match(show, /ocrPricePayload = payload;/, 'showOcrPriceWin 没更新最新内容');
  assert.match(show, /send\('ocr:result', ocrPricePayload\)/, 'did-finish-load 没补发最新内容（会被旧提示盖掉）');
});

test('readHead 必须存在（Session mode 写在日志开头，只读 tail 会漏）', () => {
  // 2026-11-15 踩过：只加了调用、忘了加函数定义 → 每次模式判定都抛
  // ReferenceError: readHead is not defined，被 catch 吞掉后返回 null，
  // 界面上永远显示「模式: PVE（默认）」。
  const js = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf-8');
  assert.match(js, /function readHead\(/, 'main.js 里没有 readHead 定义');
  assert.match(js, /readHead\(path\.join\(d\.full/, 'detectGameMode 没用 readHead 读日志开头');
});
