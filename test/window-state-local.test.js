'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createWindowState } = require('../src/window-state.local');

function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = () => { child.killed = true; child.emit('exit', 0); };
  return child;
}

test('只读窗口状态协议按请求 ID 分发、同命令合并、未知状态返回 null', async () => {
  const child = fakeProcess();
  const requests = [];
  child.stdin.on('data', chunk => requests.push(String(chunk)));
  const state = createWindowState({ executable: 'fake.exe', log: () => {}, spawnProcess: (exe, args, opts) => {
    assert.equal(exe, 'fake.exe');
    assert.deepEqual(args, []);
    assert.equal(opts.windowsHide, true);
    return child;
  }});
  const fg = state.read('foreground');
  assert.equal(state.read('foreground'), fg);
  const mouse = state.read('mouse');
  assert.equal(await state.read('press'), null);
  assert.deepEqual(requests, ['1 foreground\n', '2 mouse\n']);
  child.stdout.write('invalid\n2 ?\n1 1\n');
  assert.equal(await fg, true);
  assert.equal(await mouse, null);
  const ctrl = state.read('ctrl');
  child.stdout.write('3 0\n');
  assert.equal(await ctrl, false);
  const pending = state.read('ping');
  state.stop();
  assert.equal(await pending, null);
  assert.equal(await state.read('ctrl'), null);
  assert.equal(child.killed, true);
});

test('子进程退出后退避，权限错误阻止重复启动', async () => {
  let now = 0;
  let starts = 0;
  let child;
  const state = createWindowState({ executable: 'fake.exe', log: () => {}, now: () => now, spawnProcess: () => {
    if (++starts === 2) throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return child = fakeProcess();
  }});
  const pending = state.read('mouse');
  child.emit('exit', 1);
  assert.equal(await pending, null);
  assert.equal(await state.read('mouse'), null);
  assert.equal(starts, 1);
  now = 10000;
  assert.equal(await state.read('mouse'), null);
  now = 100000;
  assert.equal(await state.read('mouse'), null);
  assert.equal(starts, 2);
  state.stop();
});
