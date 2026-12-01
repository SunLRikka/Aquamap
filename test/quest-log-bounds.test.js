'use strict';

/**
 * 日志读取必须有上限（用户 2026-12-01 反馈的"整合包玩家一录路径就闪退"）。
 *
 * 现场：离线版塔科夫（SPT）+ 一堆 mod 的玩家，
 *   - 2.6.4 完成一个模组商人的任务后闪退，重启也不好；
 *   - 2.6.5 录完日志路径继续崩，第二次启动能进但路径是空的；
 *   - 2.6.6 不在游戏里时录路径直接闪退，进游戏后再录才行；之后交原版商人任务卡顿、第二个崩；
 *   - 删掉 `Aquamap_data` 才能再启动。
 *
 * 根因：`sessionModeTimeline()` 原来把 `application_*.log` / `backend_*.log`
 * **整个 readFileSync 成字符串**再 `split(/\r?\n/)`；`scanLogRoot()` 读通知日志也一样。
 * 整合包的这些日志动辄几百 MB～GB，字符串 + 行数组直接把主进程内存顶爆，进程被系统杀掉，
 * 连 app.log 都来不及写 —— 看起来就是"闪退"。删数据目录能好，是因为 logsPath 清空后
 * 启动时不再扫日志；重新录入路径 → 又扫 → 又崩。
 *
 * 这里钉住三件事：读的量有上限、尾部读不会拿到半条、大文件里该找到的东西还能找到。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const qe = require('../src/quest-events');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aquamap-logbounds-'));

/** 造一个 size 字节的文件：head + 填充 + tail */
function makeFile(file, head, size, tail) {
  const pad = 'x'.repeat(1024 * 1024);
  const fd = fs.openSync(file, 'w');
  try {
    if (head) fs.writeSync(fd, head);
    let left = Math.max(0, size - (head || '').length - (tail || '').length);
    while (left > 0) {
      const n = Math.min(left, pad.length);
      fs.writeSync(fd, pad.slice(0, n));
      left -= n;
    }
    if (tail) fs.writeSync(fd, tail);
  } finally { fs.closeSync(fd); }
}

test('readLogHead：大文件只读头部，读的量有上限', () => {
  const dir = tmp();
  const f = path.join(dir, 'application_1.log');
  makeFile(f, '2026-12-01 10:00:00.000| Session mode: Pve\n', 6 * 1024 * 1024, '');
  const text = qe.readLogHead(f);
  assert.ok(text.length > 0, '头部应该读到内容');
  assert.ok(text.length <= qe.MAX_HEAD_BYTES, `读了 ${text.length} 字节，超过上限 ${qe.MAX_HEAD_BYTES}`);
  assert.ok(text.includes('Session mode: Pve'), '头部那行模式应该在里面');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readLogTail：大文件只读尾部，且丢掉被截断的第一行', () => {
  const dir = tmp();
  const f = path.join(dir, 'push-notifications_1.log');
  // 尾部第一行故意不带换行开头，模拟"从中间切断"
  makeFile(f, '', 6 * 1024 * 1024, '\n{"tail":"ok"}\n');
  const text = qe.readLogTail(f);
  assert.ok(text.length > 0, '尾部应该读到内容');
  assert.ok(text.length <= qe.MAX_TAIL_BYTES, `读了 ${text.length} 字节，超过上限 ${qe.MAX_TAIL_BYTES}`);
  assert.ok(text.includes('{"tail":"ok"}'), '尾部那条应该在里面');
  assert.ok(!/^x+/.test(text), '开头的半截填充行应该被丢掉');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scanLogRoot：6MB 的通知日志也能从尾部认出任务事件（不被文件大小挡住）', () => {
  const dir = tmp();
  const ses = path.join(dir, 'log_2026.12.01_10-00-00');
  fs.mkdirSync(ses, { recursive: true });
  fs.writeFileSync(path.join(ses, 'application_1.log'), '2026-12-01 10:00:00.000| Session mode: Pve\n');
  const qid = 'a'.repeat(24);
  const note = JSON.stringify({
    type: 'new_message', eventId: 'ev-1', dialogId: 'trader-1',
    message: { type: 12, templateId: `${qid} successMessageText`, dt: 1796000000, _id: 'm1' },
  });
  makeFile(path.join(ses, 'push-notifications_1.log'), '', 6 * 1024 * 1024, `\n${note}\n`);

  const r = qe.scanLogRoot(dir, { maxSessions: 5 });
  const hit = r.events.find((e) => e.questId === qid);
  assert.ok(hit, '尾部那条完成通知应该被认出来');
  assert.strictEqual(hit.status, 'completed');
  assert.strictEqual(hit.mode, 'pve', '模式应该按会话里的 Session mode 归到 pve');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sessionModeTimeline：6MB 的 application 日志里也能找到 Session mode', () => {
  const dir = tmp();
  makeFile(path.join(dir, 'application_1.log'),
    '2026-12-01 10:00:00.000| Session mode: PvpSeason\n', 6 * 1024 * 1024, '');
  const tl = qe.sessionModeTimeline(dir);
  assert.strictEqual(tl.length, 1, `应该只解析出一条模式，实际 ${JSON.stringify(tl)}`);
  assert.strictEqual(tl[0].mode, 'pvps');
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * 下面三条是"别为了不崩就牺牲普通用户"的护栏。
 *
 * 定量读取的代价是**可能漏读**，漏读的表现是任务进度悄悄少一截，用户根本查不出来。
 * 所以：位置不确定的关键行（Session mode）必须头尾都看；
 * 历史扫描的尾部上限要按"从零重建状态"这个用途来定，不能沿用实时监听的 4MB；
 * 万一真截断了，必须写进 app.log。
 */

test('sessionModeTimeline：模式切换写在中后段也要认（只读头部会标错模式）', () => {
  qe.clearModeTimelineCache();
  const dir = tmp();
  // 10MB：开头是 PVE，切到赛季的那行写在最后
  makeFile(path.join(dir, 'application_1.log'),
    '2026-12-01 10:00:00.000| Session mode: Pve\n',
    10 * 1024 * 1024,
    '\n2026-12-01 12:00:00.000| Session mode: PvpSeason\n');
  const tl = qe.sessionModeTimeline(dir);
  const modes = tl.map((e) => e.mode);
  assert.deepStrictEqual(modes, ['pve', 'pvps'], `头尾两条模式都要在，实际 ${JSON.stringify(tl)}`);
  assert.ok(tl[0].ts < tl[1].ts, '时间线必须按时间升序');
  // 事件落在切换之后 -> 取赛季；落在切换之前 -> 取 pve
  assert.strictEqual(qe.modeAt(tl, tl[1].ts + 10), 'pvps');
  assert.strictEqual(qe.modeAt(tl, tl[0].ts + 10), 'pve');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scanLogRoot：历史扫描上限远大于实时监听的 4MB，老事件不丢', () => {
  qe.clearModeTimelineCache();
  const dir = tmp();
  const ses = path.join(dir, 'log_2026.12.01_10-00-00');
  fs.mkdirSync(ses, { recursive: true });
  fs.writeFileSync(path.join(ses, 'application_1.log'), '2026-12-01 10:00:00.000| Session mode: Pve\n');
  const qid = 'b'.repeat(24);
  const note = JSON.stringify({
    type: 'new_message', eventId: 'ev-old', dialogId: 'trader-1',
    message: { type: 12, templateId: `${qid} successMessageText`, dt: 1796000000, _id: 'm2' },
  });
  // 12MB 的通知日志，事件写在最开头 —— 离尾部 12MB，4MB 的尾部窗口根本看不到
  const file = path.join(ses, 'push-notifications_1.log');
  makeFile(file, `${note}\n`, 12 * 1024 * 1024, '\n');
  assert.ok(!qe.readLogTail(file).includes(qid), '前提：4MB 尾部窗口看不到这条（否则这条测试没意义）');

  const r = qe.scanLogRoot(dir, { maxSessions: 5 });
  assert.ok(r.events.find((e) => e.questId === qid), '12MB 里的老事件在历史扫描里必须还能认出来');
  assert.strictEqual(qe.MAX_HISTORY_TAIL_BYTES, 32 * 1024 * 1024, '历史扫描上限不应被悄悄改回 4MB');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scanLogRoot：真被上限截断时要写日志，不能静默少数据', () => {
  qe.clearModeTimelineCache();
  const dir = tmp();
  const ses = path.join(dir, 'log_2026.12.01_10-00-00');
  fs.mkdirSync(ses, { recursive: true });
  fs.writeFileSync(path.join(ses, 'application_1.log'), '2026-12-01 10:00:00.000| Session mode: Pve\n');
  makeFile(path.join(ses, 'push-notifications_1.log'), '', 6 * 1024 * 1024, '\n');

  const lines = [];
  qe.scanLogRoot(dir, { maxSessions: 5, log: (m) => lines.push(m), maxTailBytes: 1024 * 1024 });
  assert.strictEqual(lines.length, 1, `应该有一条截断告警，实际 ${JSON.stringify(lines)}`);
  assert.match(lines[0], /超过本次读取上限/);
  assert.match(lines[0], /push-notifications_1\.log/);

  // 没超上限时不许乱叫
  const quiet = [];
  qe.scanLogRoot(dir, { maxSessions: 5, log: (m) => quiet.push(m) });
  assert.deepStrictEqual(quiet, [], `没截断不该有告警：${JSON.stringify(quiet)}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 造一个"通知一条挨一条"的文件：每条固定步长，方便让事件落在各种块边界上 */
function makeNotesFile(file, count, stride = 397, padBefore = 0) {
  const parts = [];
  if (padBefore) parts.push('x'.repeat(padBefore));
  const ids = [];
  for (let i = 0; i < count; i++) {
    const qid = i.toString(16).padStart(24, '0');
    ids.push(qid);
    const note = JSON.stringify({
      type: 'new_message', eventId: `ev-${i}`, dialogId: 'trader-1',
      message: { type: 12, templateId: `${qid} successMessageText`, dt: 1796000000 + i, _id: `m${i}` },
    });
    parts.push(note);
    parts.push('x'.repeat(Math.max(1, stride - note.length)));
  }
  fs.writeFileSync(file, parts.join(''));
  return ids;
}

test('scanLogTailChunked：事件落在任何块边界上都读得到（靠块间重叠兜住）', () => {
  const dir = tmp();
  const f = path.join(dir, 'push-notifications_1.log');
  // 100 条、步长 397 字节，配合 4096/1024 的块，边界必然切在不少条中间
  const ids = makeNotesFile(f, 100, 397, 53);
  const r = qe.scanLogTailChunked(f, { maxBytes: 10 * 1024 * 1024, chunkBytes: 4096, overlapBytes: 1024 });
  const got = new Set(r.events.map((e) => e.questId));
  const missing = ids.filter((id) => !got.has(id));
  assert.deepStrictEqual(missing, [], `${missing.length} 条被块边界切丢了：${missing.slice(0, 3)}`);
  assert.strictEqual(r.events.length, ids.length, '不许因为重叠区把同一条数两遍');
  assert.strictEqual(r.truncated, false);
  // 读的量不该远超文件本身（每块最多多读一次 overlap）
  const size = fs.statSync(f).size;
  assert.ok(r.readBytes < size + 64 * 1024, `读了 ${r.readBytes} 字节，文件才 ${size}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scanLogTailChunked：几 G 的日志也只按预算读，内存不随文件长大', () => {
  const dir = tmp();
  const f = path.join(dir, 'push-notifications_1.log');
  // 40MB 文件：默认预算 32MB 只读尾部，前面的 8MB 不碰
  makeFile(f, '', 40 * 1024 * 1024, '\n');
  const r = qe.scanLogTailChunked(f);
  assert.strictEqual(r.size, 40 * 1024 * 1024);
  assert.strictEqual(r.truncated, true, '超过预算要报截断');
  // 预算 32MB + 每块多读的 overlap（32 块 × 64KB ≈ 2MB），再留点余量
  assert.ok(r.readBytes <= qe.MAX_HISTORY_TAIL_BYTES + 4 * 1024 * 1024,
    `读了 ${r.readBytes} 字节，超过预算 ${qe.MAX_HISTORY_TAIL_BYTES} 太多（每块多读的 overlap 应该只有 64KB）`);
  assert.ok(qe.HISTORY_CHUNK_BYTES <= 1024 * 1024, '分块大小必须小，否则一次性 alloc 又回来了');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('scanLogRoot：总预算用完就停，并写日志说明哪些会话没扫', () => {
  qe.clearModeTimelineCache();
  const dir = tmp();
  const mk = (name, qid) => {
    const ses = path.join(dir, name);
    fs.mkdirSync(ses, { recursive: true });
    fs.writeFileSync(path.join(ses, 'application_1.log'), '2026-12-01 10:00:00.000| Session mode: Pve\n');
    const note = JSON.stringify({
      type: 'new_message', eventId: `ev-${name}`, dialogId: 'trader-1',
      message: { type: 12, templateId: `${qid} successMessageText`, dt: 1796000000, _id: 'm' },
    });
    makeFile(path.join(ses, 'push-notifications_1.log'), '', 6 * 1024 * 1024, `\n${note}\n`);
    return qid;
  };
  const newer = mk('log_2026.12.01_12-00-00', 'c'.repeat(24));
  const older = mk('log_2026.12.01_10-00-00', 'd'.repeat(24));

  const lines = [];
  const r = qe.scanLogRoot(dir, { maxSessions: 5, log: (m) => lines.push(m), totalBytes: 1024 * 1024 });
  assert.ok(r.events.find((e) => e.questId === newer), '新的会话先拿额度，必须扫到');
  assert.ok(!r.events.find((e) => e.questId === older), '预算用完后的老会话应该没扫');
  assert.ok(lines.some((m) => /总预算/.test(m) && /没有扫描/.test(m)),
    `应该有一条"预算用完"的说明，实际 ${JSON.stringify(lines)}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sessionModeTimeline：日志追加后缓存要失效（实时监听每来一条通知都会问一次）', () => {
  qe.clearModeTimelineCache();
  const dir = tmp();
  const f = path.join(dir, 'application_1.log');
  fs.writeFileSync(f, '2026-12-01 10:00:00.000| Session mode: Pve\n');
  assert.deepStrictEqual(qe.sessionModeTimeline(dir).map((e) => e.mode), ['pve']);

  fs.appendFileSync(f, '2026-12-01 12:00:00.000| Session mode: PvpSeason\n');
  assert.deepStrictEqual(
    qe.sessionModeTimeline(dir).map((e) => e.mode),
    ['pve', 'pvps'],
    '文件变了必须重新解析，不能返回旧缓存',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('整包扫一遍不会因为日志大而抛错（回归：整合包日志把主进程顶爆）', () => {
  const dir = tmp();
  const ses = path.join(dir, 'log_2026.12.01_11-00-00');
  fs.mkdirSync(ses, { recursive: true });
  makeFile(path.join(ses, 'application_1.log'), '2026-12-01 11:00:00.000| Session mode: Pve\n', 3 * 1024 * 1024, '');
  makeFile(path.join(ses, 'backend_1.log'), 'https://gw-pve.escapefromtarkov.com/x\n', 3 * 1024 * 1024, '');
  makeFile(path.join(ses, 'output_1.log'), '', 3 * 1024 * 1024, '');
  makeFile(path.join(ses, 'push-notifications_1.log'), '', 3 * 1024 * 1024, '\n');
  assert.doesNotThrow(() => qe.scanLogRoot(dir, { maxSessions: 5 }));
  fs.rmSync(dir, { recursive: true, force: true });
});
