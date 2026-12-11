'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

function createWindowState({ executable, log, spawnProcess = spawn, now = Date.now, timeout = 750 }) {
  const retryDelays = [10000, 30000, 60000];
  const permissionsErrors = new Set(['EPERM', 'EACCES', 'ENOENT']);
  const commands = new Set(['ping', 'foreground', 'mouse', 'ctrl']);
  const inflight = new Map();
  let session;
  let nextId = 1;
  let nextStart = 0;
  let failures = 0;
  let stopped = false;

  function release(child) {
    if (session !== child) return false;
    session = undefined;
    child.lines.close();
    for (const finish of child.waiting.values()) finish(null);
    child.waiting.clear();
    try { child.process.stdin.end(); } catch {}
    try { child.process.kill(); } catch {}
    return true;
  }

  function failure(error) {
    const permanent = permissionsErrors.has(error.code);
    const delay = retryDelays[Math.min(failures++, retryDelays.length - 1)];
    nextStart = permanent ? Infinity : now() + delay;
    log(`[local-window-state] ${error.code || error.message}，${permanent ? '本次运行暂停启动' : `${delay / 1000} 秒后允许重试`}`);
  }

  function start() {
    let process;
    try {
      process = spawnProcess(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (error) {
      failure(error);
      return;
    }
    const child = { process, lines: createInterface({ input: process.stdout }), waiting: new Map(), ready: false };
    session = child;
    const died = (error) => { if (release(child)) failure(error); };
    child.died = died;
    process.on('error', died);
    process.stdin.on('error', died);
    process.stdout.on('error', died);
    process.once('exit', (code) => died(new Error(`exit ${code}`)));
    child.lines.on('line', (line) => {
      const reply = /^(\d+) ([01?])$/.exec(line.trim());
      if (!reply) return;
      const id = Number(reply[1]);
      const finish = child.waiting.get(id);
      if (!finish) return;
      child.waiting.delete(id);
      if (!child.ready) {
        child.ready = true;
        failures = 0;
        log('[local-window-state] 只读助手已就绪');
      }
      finish(reply[2] === '?' ? null : reply[2] === '1');
    });
    return child;
  }

  function read(command) {
    if (stopped || !commands.has(command) || now() < nextStart) return Promise.resolve(null);
    if (inflight.has(command)) return inflight.get(command);
    const child = session || start();
    if (!child) return Promise.resolve(null);
    const id = nextId++;
    const pending = new Promise((resolve) => {
      const timer = setTimeout(() => child.died(new Error('查询超时')), timeout);
      child.waiting.set(id, (value) => { clearTimeout(timer); resolve(value); });
      try { child.process.stdin.write(`${id} ${command}\n`); }
      catch (error) { child.died(error); }
    }).finally(() => inflight.delete(command));
    inflight.set(command, pending);
    return pending;
  }

  return {
    read,
    stop() { stopped = true; if (session) release(session); },
  };
}

module.exports = { createWindowState };
