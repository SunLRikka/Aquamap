'use strict';

const fs = require('fs');
const { EventEmitter } = require('events');
const {
  QuestEventStream, identifyQuestEvent, pushNotificationFiles,
  sessionModeTimeline, modeAt, normalizeMode,
} = require('./quest-events');
const { listSessionDirs } = require('./log-watcher');
const {
  QUEST_LOG_DIAGNOSTIC_EVENT, QUEST_LOG_STATES: S,
  emptyQuestLogDiagnostic, questLogDiagnosticEvent,
} = require('./quest-log-contract');

const MAX_READ_BYTES = 4 * 1024 * 1024;
const READ_SLICE = 256 * 1024;
const POLL_MS = 800;
const MAX_ACTIVE_SESSIONS = 12;
const BLOCKED_CODES = new Set(['EACCES', 'EPERM', 'EBUSY', 'EAGAIN', 'ETXTBSY']);

class QuestLogWatcher extends EventEmitter {
  constructor(root, onEvents, onStatus, log) {
    super();
    this.root = root;
    this.onEvents = onEvents || (() => {});
    this.onStatus = onStatus || (() => {});
    this.log = typeof log === 'function' ? log : (() => {});
    this.timer = null;
    this.reset();
  }

  reset() {
    this.session = null;
    this.files = new Map();
    this.seen = new Set();
    this.activeSessions = new Set();
    this.pendingMode = new Map();
    this.firstTimestamp = null;
    this.dirCache = null;
    this.nextFile = 0;
    this.diagnostic = emptyQuestLogDiagnostic();
  }

  getDiagnosticSnapshot() {
    const { lastEvent, lastError, ...rest } = this.diagnostic;
    return { ...rest, lastEvent: lastEvent && { ...lastEvent }, lastError: lastError && { ...lastError } };
  }

  publish(patch) {
    const next = { ...this.diagnostic, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.diagnostic)) return;
    this.diagnostic = next;
    try { this.emit(QUEST_LOG_DIAGNOSTIC_EVENT, this.getDiagnosticSnapshot()); }
    catch { this.log('[questlog] diagnostic callback failed'); }
  }

  start() {
    if (this.timer) return;
    this.scan();
    this.timer = setInterval(() => this.scan(), POLL_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.publish({ state: S.STOPPED, lastError: null });
  }

  setRoot(root) {
    this.stop();
    this.root = root;
    this.reset();
    this.start();
  }

  sessionDirs() {
    if (!this.root) return [];
    const { mtimeMs } = fs.statSync(this.root);
    if (this.dirCache && this.dirCache.mtimeMs === mtimeMs) return this.dirCache.list;
    const list = listSessionDirs(this.root);
    this.dirCache = list.some((d) => !d.version) ? null : { mtimeMs, list };
    return list;
  }

  latestSession() {
    try { return this.sessionDirs()[0] || null; } catch { return null; }
  }

  errorInfo(err, operation) {
    return { code: typeof err.code === 'string' ? err.code : 'UNKNOWN', operation };
  }

  newCursor() {
    return { offset: 0, size: -1, mtimeMs: -1, identity: null, stream: new QuestEventStream(this.log) };
  }

  /** 每个文件的游标独立，短读时只递增实际读取的字节。 */
  readFile(file, budget) {
    let cursor = this.files.get(file);
    if (!cursor) { cursor = this.newCursor(); this.files.set(file, cursor); }
    const st = fs.statSync(file);
    const identity = `${st.ino}:${st.birthtimeMs}`;
    if (cursor.identity !== identity || st.size < cursor.offset ||
        (st.size === cursor.size && st.mtimeMs !== cursor.mtimeMs)) {
      cursor = this.newCursor();
      this.files.set(file, cursor);
    }
    cursor.identity = identity;
    cursor.size = st.size;
    cursor.mtimeMs = st.mtimeMs;
    if (st.size <= cursor.offset || budget <= 0) return { bytes: 0, events: [] };
    const fd = fs.openSync(file, 'r');
    try {
      const current = fs.fstatSync(fd);
      // stat/open 之间替换文件：下一轮会重新 stat，避免把两个文件的字节拼接。
      if (`${current.ino}:${current.birthtimeMs}` !== identity) return { bytes: 0, events: [] };
      const want = Math.min(budget, READ_SLICE, current.size - cursor.offset);
      if (want <= 0) return { bytes: 0, events: [] };
      const buffer = Buffer.allocUnsafe(want);
      const got = fs.readSync(fd, buffer, 0, want, cursor.offset);
      if (!got) return { bytes: 0, events: [] };
      cursor.offset += got;
      return { bytes: got, events: cursor.stream.push(buffer.subarray(0, got)) };
    } finally { fs.closeSync(fd); }
  }

  scan() {
    const patch = {};
    let error = null;
    let dirs;
    try { dirs = this.sessionDirs(); }
    catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') dirs = [];
      else { error = this.errorInfo(err, 'list-sessions'); dirs = null; }
    }
    if (!dirs || !dirs.length) {
      if (dirs) { this.session = null; this.activeSessions.clear(); this.files.clear(); this.pendingMode.clear(); this.firstTimestamp = null; }
      this.finishDiagnostic(dirs ? emptyQuestLogDiagnostic() : patch, error, false, false);
      return;
    }
    const latest = dirs[0];
    if (this.firstTimestamp == null) this.firstTimestamp = latest.timestamp;
    if (latest.full !== this.session) {
      this.session = latest.full;
      Object.assign(patch, emptyQuestLogDiagnostic(), { session: latest.name });
      try { this.onStatus({ state: 'watching', session: latest.name }); } catch { this.log('[questlog] status callback failed'); }
    }
    // 只追踪启动时的最新会话、以及运行期间出现的新会话；旧会话尾段继续读。
    const active = dirs.filter((d) => d.timestamp >= this.firstTimestamp || this.activeSessions.has(d.full)).slice(0, MAX_ACTIVE_SESSIONS);
    this.activeSessions = new Set(active.map((d) => d.full));
    const entries = [];
    let currentFile = null;
    for (const session of active) {
      try {
        const files = pushNotificationFiles(session.full);
        if (session.full === latest.full) currentFile = files[0] || null;
        for (const file of files) entries.push({ file, session });
      } catch (err) {
        if (err.code !== 'ENOENT') error ||= this.errorInfo(err, 'list-notifications');
      }
    }
    const paths = new Set(entries.map((e) => e.file));
    for (const file of this.files.keys()) if (!paths.has(file)) this.files.delete(file);
    patch.filePath = currentFile;
    let budget = MAX_READ_BYTES;
    const events = [];
    const timelines = new Map();
    const timelineFor = (session) => {
      if (!timelines.has(session.full)) timelines.set(session.full, sessionModeTimeline(session.full));
      return timelines.get(session.full);
    };
    for (const [id, pending] of this.pendingMode) {
      if (!this.activeSessions.has(pending.session.full)) { this.pendingMode.delete(id); continue; }
      const mode = normalizeMode(modeAt(timelineFor(pending.session), pending.event.dt));
      if (mode !== "unknown") {
        events.push({ ...pending.event, mode, session: pending.session.name });
        this.pendingMode.delete(id);
      }
    }
    // 轮转起点，避免某个大文件独占每轮预算；每轮至少检查每个文件一次。
    const start = entries.length ? this.nextFile % entries.length : 0;
    for (let i = 0; i < entries.length; i++) {
      const { file, session } = entries[(start + i) % entries.length];
      try {
        // 单个文件可占剩余预算，多文件时每次最多读取公平份额。
        let remaining = Math.ceil(budget / (entries.length - i));
        while (remaining > 0) {
          const result = this.readFile(file, remaining);
          if (!result.bytes) break;
          budget -= result.bytes;
          remaining -= result.bytes;
          if (session.full === latest.full) {
            patch.filePath = file;
            patch.lastReadAt = Date.now();
          }
          if (!result.events.length) continue;
          const timeline = timelineFor(session);
          for (const raw of result.events) {
            const ev = identifyQuestEvent(raw);
            if (this.seen.has(ev.eventId)) continue;
            this.seen.add(ev.eventId);
            const mode = normalizeMode(modeAt(timeline, ev.dt));
            events.push({ ...ev, mode, session: session.name });
            if (mode === "unknown") this.pendingMode.set(ev.eventId, { event: ev, session });
            if (session.full === latest.full) patch.lastEvent = questLogDiagnosticEvent(ev);
          }
        }
      } catch (err) {
        if (err.code !== 'ENOENT') {
          error ||= this.errorInfo(err, 'read-notifications');
          if (session.full === latest.full) patch.filePath = file;
        }
      }
    }
    if (entries.length) this.nextFile = (start + 1) % entries.length;
    if (events.length) {
      // 主进程会逐 mode/cutoff 合并。避免回调修改 diagnostic 使用的 Unix 秒。
      try { this.onEvents(events); } catch (err) {
        error ||= this.errorInfo(err, "event-callback");
        this.log('[questlog] event callback failed');
      }
    }
    // 无内容变化时保留实际跟随的文件，防止多文件 idle 时路径来回跳。
    if (!patch.lastReadAt && !error && paths.has(this.diagnostic.filePath) && latest.name === this.diagnostic.session) {
      patch.filePath = this.diagnostic.filePath;
    }
    this.finishDiagnostic(patch, error, !!currentFile, !!patch.lastReadAt);
  }

  finishDiagnostic(patch, error, hasFile, read) {
    if (error) {
      patch.state = BLOCKED_CODES.has(error.code) ? S.BLOCKED : S.ERROR;
      patch.lastError = error;
    } else {
      patch.lastError = null;
      if (this.diagnostic.lastError && hasFile) patch.state = S.RECOVERED;
      else if (!hasFile) patch.state = S.WAITING;
      else if (this.diagnostic.state === S.RECOVERED && !read) patch.state = S.RECOVERED;
      else patch.state = S.WATCHING;
    }
    this.publish(patch);
  }
}

module.exports = { QuestLogWatcher, POLL_MS, MAX_READ_BYTES };
