'use strict';

/**
 * 实时监听必须**增量**读（用户 2026-12-01）：
 * 「日志识别任务不要一直读取，只在重新开关、接取或完成任务的时候才读取日志进行更新」。
 *
 * 原来的实现是"文件大小或 mtime 一变，就把尾部 4MB 整个重读 + 全量重解析"。
 * 一局打下来几十条通知 = 几十次 4MB 读 + 几十次全量正则，纯属白烧，
 * 而且文件越大越慢。现在记住读到哪个字节了，只读新增的那一小段。
 *
 * 这里直接盯着 fs.readSync 数"读了几次、读了多少字节"，别的断言都是虚的。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { QuestLogWatcher } = require('../src/quest-log-watcher');

const qid = (n) => n.toString(16).padStart(24, '0');

/** 一条完成通知（SPT 的字段顺序：type 在最后） */
function note(n) {
  return JSON.stringify({
    dialogId: '58330581ace78e27b8b10cee',
    message: {
      _id: `m-${n}`, type: 12, dt: 1796115000 + n,
      templateId: `${qid(n)} successMessageText`, text: '', hasRewards: true,
    },
    type: 'new_message',
    eventId: `ev-${n}`,
  }, null, 2) + '\n';
}

/** 包一层 fs.readSync，统计监听器到底读了多少 */
function spyReads() {
  const orig = fs.readSync;
  const stat = { calls: 0, bytes: 0 };
  fs.readSync = function (fd, buf, off, len, pos) {
    stat.calls += 1;
    stat.bytes += len;
    return orig.call(fs, fd, buf, off, len, pos);
  };
  stat.restore = () => { fs.readSync = orig; };
  stat.reset = () => { stat.calls = 0; stat.bytes = 0; };
  return stat;
}

function makeSession(root) {
  const ses = path.join(root, 'log_2026.12.01_10-00-00_1.0.0.0.1');
  fs.mkdirSync(ses, { recursive: true });
  const file = path.join(ses, '2026.12.01_10-00-00_1.0.0.0.1 push-notifications_000.log');
  fs.writeFileSync(file, note(1));
  return { ses, file };
}

test('没有新内容时一个字节都不读', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-watch-'));
  const spy = spyReads();
  try {
    const { file } = makeSession(root);
    const events = [];
    const w = new QuestLogWatcher(root, (evs) => events.push(...evs));
    w.scan();
    assert.strictEqual(events.length, 1, '第一次要读到那条通知');

    const size = fs.statSync(file).size;
    assert.strictEqual(w.offset, size, '偏移要推到文件末尾');

    spy.reset();
    for (let i = 0; i < 5; i++) w.scan();
    assert.strictEqual(spy.calls, 0, `文件没变还读了 ${spy.calls} 次`);
    assert.strictEqual(spy.bytes, 0, `文件没变还读了 ${spy.bytes} 字节`);
    assert.strictEqual(events.length, 1, '不该重复上报');
  } finally {
    spy.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('追加一条通知时只读新增的那一小段，不是整个文件', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-watch-'));
  const spy = spyReads();
  try {
    // 先铺一份"打了一晚上"的日志：300 条，几十 KB。文件越大，"增量 vs 全量"差别越明显
    const ses = path.join(root, 'log_2026.12.01_10-00-00_1.0.0.0.1');
    fs.mkdirSync(ses, { recursive: true });
    const file = path.join(ses, '2026.12.01_10-00-00_1.0.0.0.1 push-notifications_000.log');
    let body = '';
    for (let i = 1; i <= 300; i++) body += note(i);
    fs.writeFileSync(file, body);

    const events = [];
    const w = new QuestLogWatcher(root, (evs) => events.push(...evs));
    w.scan();
    assert.strictEqual(events.length, 300, '第一次要读到全部 300 条');

    const before = fs.statSync(file).size;
    const extra = note(301);
    fs.appendFileSync(file, extra);

    spy.reset();
    w.scan();
    assert.strictEqual(events.length, 301, '新那条要读到');
    assert.ok(spy.bytes <= extra.length + 64,
      `只该读新增的 ${extra.length} 字节，实际读了 ${spy.bytes}`);
    assert.ok(spy.bytes < before, `不该把整个 ${before} 字节的文件重读一遍`);

    spy.reset();
    w.scan();
    assert.strictEqual(spy.calls, 0, '读完之后又没新内容了，不该再读');
  } finally {
    spy.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('增量读不会把同一条通知数两遍（重叠区靠 eventId 去重）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-watch-'));
  try {
    const { file } = makeSession(root);
    const events = [];
    const w = new QuestLogWatcher(root, (evs) => events.push(...evs));
    w.scan();
    // 连着追加三条，每条都触发一次扫描：重叠区会把上一条再送进来一次
    for (const n of [2, 3, 4]) {
      fs.appendFileSync(file, note(n));
      w.scan();
    }
    assert.strictEqual(events.length, 4, `应该正好 4 条，实际 ${events.length}（多了就是没去重）`);
    assert.strictEqual(new Set(events.map((e) => e.eventId)).size, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('文件被清空/轮转后能重新从头读', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-watch-'));
  try {
    const { file } = makeSession(root);
    const events = [];
    const w = new QuestLogWatcher(root, (evs) => events.push(...evs));
    w.scan();
    assert.strictEqual(events.length, 1);

    fs.writeFileSync(file, note(9));   // 变小 = 轮转/清空
    w.scan();
    assert.strictEqual(events.length, 2, '清空后新写的那条要读到');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
