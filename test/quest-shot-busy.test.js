const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf-8');

/** 取某个函数体（从签名到下一个顶层 function 之前） */
function fnBody(name) {
  const start = main.indexOf(`function ${name}(`);
  assert.ok(start > 0, `main.js 里找不到 ${name}`);
  const next = main.indexOf('\nfunction ', start + 10);
  const nextAsync = main.indexOf('\nasync function ', start + 10);
  const ends = [next, nextAsync].filter((n) => n > 0);
  return main.slice(start, ends.length ? Math.min(...ends) : main.length);
}

test('同入口防重复，任务与藏身处独立占用，复用 OCR 串行管道', () => {
  const recognize = fnBody('questShotRecognize');
  assert.match(recognize, /entry = questShot\.mode === 'hideout' \? 'hideout' : 'task'/);
  assert.match(recognize, /if \(ocrScanEntries\.has\(entry\)\)/);
  assert.match(recognize, /ocrScanEntries\.add\(entry\)/);
  assert.match(recognize, /finally \{\s*ocrScanEntries\.delete\(entry\)/);
  assert.match(fnBody('previewStashShot'), /if \(ocrScanEntries\.has\('stash'\)\)/);
  assert.doesNotMatch(fnBody('triggerOcrPrice'), /ocrScanEntries|questShotBusy/);
  assert.match(fnBody('paddleRequest'), /paddleChain\.then\(run, run\)/);
});

test('提示浮窗走独立分支：不渲染价格区，高度固定', () => {
  const h = fnBody('ocrPriceHeight');
  assert.ok(/if \(payload && payload\.notice\) return \d+;/.test(h), '提示浮窗没有固定高度');

  // render 里 notice 分支必须早退，别继续渲染 match 字段
  const renderStart = main.indexOf('function render(p){');
  assert.ok(renderStart > 0, '找不到浮窗 render');
  const renderBody = main.slice(renderStart, renderStart + 900);
  const noticeAt = renderBody.indexOf('if (p.notice)');
  assert.ok(noticeAt > 0, 'render 没有 notice 分支');
  assert.ok(noticeAt < renderBody.indexOf('var m=p.match'), 'notice 分支必须在渲染价格之前');
  assert.ok(/return;/.test(renderBody.slice(noticeAt, noticeAt + 400)), 'notice 分支没有早退');
});

test('识别提交先卸下采集会话，后续 stop 不删除正在读取的批次', () => {
  const recognize = fnBody('questShotRecognize');
  assert.ok(recognize.indexOf('detachQuestShot()') < recognize.indexOf('await initPaddleOcr()'));
  assert.match(fnBody('detachQuestShot'), /questShot = null/);
  assert.match(recognize, /finally \{[^}]*disposeScanCapture\(capture\)/s);
  assert.match(fnBody('questShotStop'), /questShotCleanup\(\)/);
});

test('前端也挡住：识别中确认/取消都不许再触发', () => {
  const js = fs.readFileSync(path.join(ROOT, 'renderer/map.js'), 'utf-8');
  for (const fn of ['qsConfirm', 'qsCancel']) {
    const start = js.indexOf(`async function ${fn}()`);
    assert.ok(start > 0, `找不到 ${fn}`);
    const head = js.slice(start, start + 220);
    assert.match(head, /if \(questShot\.busy \|\| questShot\.switching[^;]*\) return;/, `${fn} 没有挡住识别中或切换中的重复调用`);
  }
});
