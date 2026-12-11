'use strict';
// Opt-in: node tools/audit-quest-log-sample.js <authorized root> [--mode]
// Python 3 guards real reads (including Windows reparse attributes). Parsers
// run with a memory-only fs. Only counts and session time order reach stdout.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const cp = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const root = path.resolve(repo, '__virtual_sample__');
const BASELINE = 'fd09699';

function readSample(sampleRoot, includeMode = false) {
  const result = cp.spawnSync('python', ['-I', path.join(__dirname, 'audit-quest-log-sample-reader.py')], {
    input: JSON.stringify({ root: sampleRoot, includeMode }), encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error('sample reader failed or rejected scope');
  const sample = JSON.parse(result.stdout);
  const latest = Object.keys(sample.sessions).at(-1);
  for (const read of sample.reads) {
    assert(Object.hasOwn(sample.sessions, read.session));
    assert(/^push-notifications_\d+\.log$/.test(read.logical) || (
      includeMode && read.session === latest && ['application_000.log', 'backend_000.log'].includes(read.logical)));
  }
  return sample;
}

function memoryFS() {
  const dirs = new Map([[root, []]]), data = new Map(), handles = new Map(), fileTimes = new Map();
  const reads = [], denied = [];
  let tick = 1, fd = 10;
  const fail = (p, access = false) => { if (access) denied.push(p); throw Object.assign(Error('virtual missing'), { code: 'ENOENT' }); };
  const stat = p => {
    if (dirs.has(p)) return { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, size: 0, mtimeMs: tick, ino: 1 };
    if (data.has(p)) return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: data.get(p).length, mtimeMs: fileTimes.get(p), ino: 2, birthtimeMs: 1 };
    return fail(p);
  };
  const mem = {
    readdirSync(p, opts) {
      if (!dirs.has(p)) return fail(p);
      return dirs.get(p).map(name => opts?.withFileTypes ? { name, ...stat(path.join(p, name)) } : name);
    },
    statSync: stat, lstatSync: stat, realpathSync: p => { stat(p); return p; },
    existsSync: p => dirs.has(p) || data.has(p),
    openSync(p, flags) { assert.equal(flags, 'r'); if (!data.has(p)) return fail(p, true); handles.set(++fd, p); return fd; },
    fstatSync(f) { return stat(handles.get(f)); },
    readSync(f, buffer, offset, length, position) {
      const p = handles.get(f); assert(data.has(p));
      const source = data.get(p); assert(position >= 0 && length >= 0 && position <= source.length);
      const got = source.copy(buffer, offset, position, position + length);
      reads.push({ session: path.basename(path.dirname(p)), file: path.basename(p), position, bytes: got });
      return got;
    },
    closeSync(f) { handles.delete(f); },
    readFileSync(p, options) {
      if (!data.has(p)) return fail(p, true);
      const b = data.get(p); reads.push({ session: path.basename(path.dirname(p)), file: path.basename(p), position: 0, bytes: b.length });
      return typeof options === 'string' ? b.toString(options) : Buffer.from(b);
    },
  };
  mem.realpathSync.native = mem.realpathSync;
  return { mem, reads, denied, add(session, files) {
    const dir = path.join(root, session);
    if (!dirs.has(dir)) { dirs.get(root).push(session); dirs.set(dir, []); }
    for (const [name, content] of Object.entries(files)) {
      const p = path.join(dir, name);
      if (!data.has(p)) dirs.get(dir).push(name);
      const bytes = Buffer.from(content, 'base64');
      if (!data.has(p) || !data.get(p).equals(bytes)) fileTimes.set(p, tick);
      data.set(p, bytes);
    }
    tick++;
  } };
}

function loadModules(memory, revision) {
  const modules = new Map();
  function load(name) {
    assert(/^[a-z0-9-]+$/.test(name));
    if (modules.has(name)) return modules.get(name).exports;
    const mod = { exports: {} }; modules.set(name, mod);
    const rel = `src/${name}.js`;
    const code = revision ? cp.execFileSync('git', ['show', `${revision}:${rel}`], { cwd: repo, encoding: 'utf8' }) : fs.readFileSync(path.join(repo, rel), 'utf8');
    vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: rel })(specifier => {
      if (specifier === 'fs' || specifier === 'node:fs') return memory.mem;
      if (specifier.startsWith('./')) return load(specifier.slice(2).replace(/\.js$/, ''));
      if (['path', 'node:path', 'events', 'node:events', 'string_decoder', 'node:string_decoder', 'util', 'node:util', 'assert', 'node:assert', 'crypto', 'node:crypto', 'os', 'node:os'].includes(specifier)) return require(specifier);
      throw Error('unexpected replay module');
    }, mod, mod.exports);
    return mod.exports;
  }
  return { quest: load('quest-events'), Watcher: load('quest-log-watcher').QuestLogWatcher };
}

const tally = (items, select) => Object.fromEntries(items.reduce((map, item) => {
  const k = select(item); map.set(k, (map.get(k) || 0) + 1); return map;
}, new Map()));
const key = event => event.eventId || `${event.questId}|${event.status}|${event.dt}`;
const summarize = events => ({ count: events.length, unique: new Set(events.map(key)).size,
  status: tally(events, e => e.status), mode: tally(events, e => e.mode || 'unassigned') });

function replay(sample, revision) {
  const memory = memoryFS(); const { quest, Watcher } = loadModules(memory, revision);
  const all = [], objects = [], live = [], sessions = [];
  let rawQuest = 0, truncated = 0, badJson = 0;
  const watcher = new Watcher(root, events => live.push(...events));
  for (const [session, files] of Object.entries(sample.sessions)) {
    memory.add(session, files);
    const events = [];
    for (const [name, b64] of Object.entries(files)) {
      if (!/(?:^| )push-notifications_\d+\.log$/.test(name)) continue;
      const text = Buffer.from(b64, 'base64').toString('utf8');
      const stats = { truncated: 0, badJson: 0 };
      const source = quest.extractNewMessageObjects(text, stats);
      truncated += stats.truncated; badJson += stats.badJson;
      objects.push(...source);
      rawQuest += source.filter(quest.questEventFromNotification).length;
      events.push(...quest.parseQuestEvents(text).map(event => ({ ...event, session })));
    }
    all.push(...events);
    sessions.push({ session, ...summarize(events) });
    watcher.scan();
    // Allow bounded incremental reads to finish before the next simulated restart.
    for (let i = 0; i < 16; i++) watcher.scan();
  }
  // Simulate a real restart racing the final notification write: expose the
  // old session first, then publish its notifications only after the next session exists.
  const lateMemory = memoryFS();
  const lateModules = loadModules(lateMemory, revision);
  const late = [];
  const lateWatcher = new lateModules.Watcher(root, events => late.push(...events));
  const pair = Object.entries(sample.sessions).filter(([name]) => name.startsWith("log_2026.02.01_"));
  if (pair.length >= 2) {
    const [oldSession, oldFiles] = pair[0];
    lateMemory.add(oldSession, Object.fromEntries(Object.entries(oldFiles).map(([name]) => [name, ""])));
    lateWatcher.scan();
    lateMemory.add(pair[1][0], pair[1][1]);
    lateMemory.add(oldSession, oldFiles);
    for (let i = 0; i < 16; i++) lateWatcher.scan();
  }
  const lateHistory = lateModules.quest.scanLogRoot(root, { maxSessions: 12 }).events;
  assert.equal(lateMemory.denied.length, 0);
  const newest = [];
  new Watcher(root, events => newest.push(...events)).scan();
  const history = quest.scanLogRoot(root, { maxSessions: 12 }).events;
  const unlimited = quest.scanLogRoot(root, { maxSessions: 10000 }).events;
  const latest = Object.keys(sample.sessions).at(-1);
  const latestMode = latest ? quest.sessionModeTimeline(path.join(root, latest)).map(e => e.mode) : [];
  const historyKeys = new Set(history.map(key));
  const missing = all.filter(e => !historyKeys.has(key(e)));
  assert.equal(memory.denied.length, 0, 'parser attempted read outside memory whitelist');
  const allowed = new Set(sample.reads.map(r => `${r.session}/${r.logical}`));
  for (const r of memory.reads) {
    const logical = r.file.replace(/^\d{4}\.\d{1,2}\.\d{1,2}_\d{1,2}-\d{1,2}-\d{1,2}_\d+(?:\.\d+)+ /, '');
    assert(allowed.has(`${r.session}/${logical}`));
  }
  return {
    notificationObjects: objects.length, notificationTypes: tally(objects, o => Number.isSafeInteger(o.message?.type) ? String(o.message.type) : 'other'),
    questShapes: tally(objects.filter(quest.questEventFromNotification), o => {
      const e = quest.questEventFromNotification(o);
      return [e.type, e.status, o.message.text === 'quest started' ? 'quest started' : 'other', e.eventId ? 'eventId' : 'no eventId', e.dt ? 'dt' : 'no dt'].join('/');
    }),
    rawQuest, truncated, badJson, latestMode, sessions, all: summarize(all), chronologicalLive: summarize(live),
    newestLive: summarize(newest), lateWriteLive: summarize(late), lateWriteHistory: summarize(lateHistory), history12: summarize(history), historyAll: summarize(unlimited),
    missingFromHistory12: summarize(missing), missingSessions: tally(missing, e => e.session),
    readFiles: tally(memory.reads, r => /push-notifications_\d+\.log$/.test(r.file) ? 'notifications' : 'mode'),
    readOps: memory.reads.length, readBytes: memory.reads.reduce((sum, r) => sum + r.bytes, 0),
  };
}

if (require.main === module) {
  try {
    const [sampleRoot, ...options] = process.argv.slice(2);
    assert(sampleRoot && options.every(o => o === '--mode'));
    const sample = readSample(sampleRoot, options.includes('--mode'));
    const result = { scope: { files: tally(sample.reads, r => r.logical), bytes: sample.reads.reduce((a, r) => a + r.bytes, 0) },
      baseline: replay(sample, BASELINE), candidate: replay(sample) };
    console.log(JSON.stringify(result, null, 2));
  } catch { console.error('sample audit failed a read-range or replay assertion'); process.exitCode = 1; }
}
module.exports = { readSample, memoryFS, loadModules, replay, BASELINE, root };
