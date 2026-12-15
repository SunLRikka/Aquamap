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
    assert.strictEqual(w.files.get(file).offset, size, '偏移要推到文件末尾');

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
    // Keep the initial event valid but make the file strictly larger than its
    // replacement. Equal-sized writes within one filesystem timestamp tick
    // cannot exercise the truncation branch deterministically on Windows CI.
    fs.appendFileSync(file, '\n'.repeat(128));
    const originalSize = fs.statSync(file).size;
    const events = [];
    const w = new QuestLogWatcher(root, (evs) => events.push(...evs));
    w.scan();
    assert.strictEqual(events.length, 1);

    fs.writeFileSync(file, note(9));
    assert.ok(fs.statSync(file).size < originalSize, '轮转后的文件必须严格变小');
    w.scan();
    assert.strictEqual(events.length, 2, '清空后新写的那条要读到');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('文件等长重写且修改时间变化后能重新从头读', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-watch-'));
  try {
    const { file } = makeSession(root);
    const oldStat = fs.statSync(file);
    const events = [];
    const watcher = new QuestLogWatcher(root, batch => events.push(...batch));
    watcher.scan();
    fs.writeFileSync(file, note(9));
    fs.utimesSync(file, oldStat.atime, new Date(oldStat.mtimeMs + 10_000));
    const newStat = fs.statSync(file);
    assert.strictEqual(newStat.size, oldStat.size);
    assert.notStrictEqual(newStat.mtimeMs, oldStat.mtimeMs);
    watcher.scan();
    assert.strictEqual(events.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixtureSession(root, hour, suffix = '00-00') {
  const ses = path.join(root, `log_2026.02.01_${hour}-${suffix}_1.0.0.0.1`);
  fs.mkdirSync(ses);
  return ses;
}

function usingRoot(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-phase2-'));
  try { fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('四个同日会话切换，上一会话迟到事件与新会话轮转均能增量读取', () => usingRoot(root => {
  const sessions = ['17-38-36', '19-58-09', '20-06-20', '20-40-07'];
  const directoryTime = new Date('2026-02-01T12:00:00Z');
  const events = [];
  const watcher = new QuestLogWatcher(root, batch => events.push(...batch));
  let previous;
  for (const [i, stamp] of sessions.entries()) {
    const ses = fixtureSession(root, stamp.slice(0, 2), stamp.slice(3));
    const file = path.join(ses, 'push-notifications_000.log');
    fs.writeFileSync(file, note(i + 1));
    if (previous) fs.appendFileSync(previous, note(i + 10));
    // 模拟 Windows 连续建目录时，监听之间观察到相同的根目录修改时间。
    fs.utimesSync(root, directoryTime, directoryTime);
    watcher.scan();
    assert.equal(watcher.getDiagnosticSnapshot().session, path.basename(ses));
    assert.equal(watcher.getDiagnosticSnapshot().filePath, file);
    previous = file;
  }
  const rotated = path.join(path.dirname(previous), 'push-notifications_001.log');
  fs.writeFileSync(rotated, note(20));
  watcher.scan();
  fs.appendFileSync(previous, note(21));
  watcher.scan();
  assert.equal(events.length, 9);
  assert.equal(new Set(events.map(e => e.eventId)).size, 9);
  assert.equal(watcher.files.get(rotated).offset, fs.statSync(rotated).size);
  assert.equal(watcher.getDiagnosticSnapshot().lastEvent.questId, qid(21));
  assert.equal(require('../src/quest-events').scanLogRoot(root).events.length, 9);
}));

test('UTF-8 split, short read, busy file recovery and diagnosis', () => usingRoot(root => {
  const ses = fixtureSession(root, '8');
  const file = path.join(ses, 'push-notifications_000.log');
  const data = Buffer.from(note(1).replace('"text": ""', '"text": "测试🧪"'));
  fs.writeFileSync(file, data);
  const events = [];
  const watcher = new QuestLogWatcher(root, batch => events.push(...batch));
  const originalOpen = fs.openSync;
  const originalRead = fs.readSync;
  let busy = true;
  let zero = false;
  const changes = [];
  watcher.on('diagnostic', snapshot => changes.push(snapshot));
  fs.openSync = function(p, ...args) {
    if (p === file && busy) throw Object.assign(new Error('synthetic lock'), { code: 'EBUSY' });
    return originalOpen.call(fs, p, ...args);
  };
  fs.readSync = function(fd, buffer, offset, length, position) {
    if (zero) { zero = false; return 0; }
    zero = true;
    return originalRead.call(fs, fd, buffer, offset, Math.min(length, 3), position);
  };
  try {
    watcher.scan();
    assert.equal(watcher.getDiagnosticSnapshot().state, 'blocked');
    assert.equal(watcher.getDiagnosticSnapshot().lastError.code, 'EBUSY');
    assert.equal(watcher.getDiagnosticSnapshot().filePath, file);
    busy = false;
    watcher.scan();
    assert.equal(watcher.getDiagnosticSnapshot().state, 'recovered');
    assert.equal(watcher.files.get(file).offset, 3);
    for (let i = 0; i < data.length; i++) watcher.scan();
    assert.equal(watcher.files.get(file).offset, data.length);
    assert.equal(events.length, 1);
    assert.equal(watcher.getDiagnosticSnapshot().lastEvent.questId, qid(1));
    assert.ok(watcher.getDiagnosticSnapshot().lastReadAt > 0);
    assert.ok(changes.some(d => d.state === 'recovered'));
    assert.equal(watcher.getDiagnosticSnapshot().lastError, null);
  } finally { fs.openSync = originalOpen; fs.readSync = originalRead; }
}));

test('mode logs arriving after notification upgrade the event and cache tracks prefixed files', () => usingRoot(root => {
  const ses = fixtureSession(root, '9');
  const file = path.join(ses, 'push-notifications_000.log');
  const application = path.join(ses, '2026.02.01_9-00-00_1.0.0.0.1 application_000.log');
  const events = [];
  const watcher = new QuestLogWatcher(root, batch => events.push(...batch));
  fs.writeFileSync(file, note(1));
  watcher.scan();
  assert.equal(events[0].mode, 'unknown');
  fs.writeFileSync(application, '2026-02-01 09:00:00.000|1.0.0.0.1|Info|application|Session mode: Pve\n');
  watcher.scan();
  assert.equal(events[1].mode, 'pve');
  assert.equal(events[1].eventId, events[0].eventId);
  fs.appendFileSync(application, '2026-02-01 10:00:00.000|1.0.0.0.1|Info|application|Session mode: Regular\n');
  fs.appendFileSync(file, note(2));
  watcher.scan();
  assert.equal(events[2].mode, 'regular');
  assert.equal(require('../src/quest-events').scanLogRoot(root).events.length, 2);
}));

test('historical and live session enumeration share chronological order and mtime fallback', () => usingRoot(root => {
  const early = fixtureSession(root, '2');
  const late = fixtureSession(root, '20');
  const fallback = path.join(root, 'modded-session');
  fs.mkdirSync(fallback);
  for (const [n, ses] of [early, late, fallback].entries()) {
    fs.writeFileSync(path.join(ses, 'push-notifications_000.log'), note(n + 1));
  }
  const fallbackFile = path.join(fallback, 'push-notifications_000.log');
  const time = new Date(2026, 1, 1, 21, 0, 0);
  fs.utimesSync(fallbackFile, time, time);
  const watcher = new QuestLogWatcher(root);
  assert.equal(watcher.latestSession().full, fallback);
  const { scanLogRoot } = require('../src/quest-events');
  assert.equal(scanLogRoot(root, { maxSessions: 1 }).events[0].questId, qid(3));
  assert.deepEqual(require('../src/log-watcher').listSessionDirs(root).map(d => d.full), [fallback, late, early]);
}));

test('file open for writing concurrently remains readable', () => usingRoot(root => {
  const ses = fixtureSession(root, '2');
  const file = path.join(ses, 'push-notifications_000.log');
  const events = [];
  const watcher = new QuestLogWatcher(root, batch => events.push(...batch));
  const writer = fs.openSync(file, 'a');
  try {
    fs.writeSync(writer, note(1));
    watcher.scan();
    fs.writeSync(writer, note(2));
    watcher.scan();
    assert.deepEqual(events.map(e => e.questId), [qid(1), qid(2)]);
    assert.equal(watcher.getDiagnosticSnapshot().state, 'watching');
  } finally { fs.closeSync(writer); }
}));
