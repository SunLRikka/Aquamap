'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { createRoomServer } = require('../server');
const P = require('../protocol');
const { RoomClient } = require('../../src/room-client');

const ENTRY = { id: 'a1', map: 'woods', name: ' 木屋  二楼 ', x: 1.239, y: 2, z: -3, floor: 'Second_Floor', target: 'label-abc' };

async function legacyPeer(url, room, pid, t) {
  const ws = new WebSocket(url);
  t.after(() => ws.terminate());
  const frames = [];
  ws.on('message', message => frames.push(JSON.parse(message)));
  await once(ws, 'open');
  const send = message => ws.send(JSON.stringify(message));
  send({ t: 'hello', v: 2, room: P.roomKey(room), pid });
  await eventually(() => frames.find(frame => frame.t === 'welcome'));
  return { ws, frames, send, welcome: frames.find(frame => frame.t === 'welcome') };
}

async function eventually(check) {
  for (let i = 0; i < 150; i++) {
    const result = check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('等待房间消息或状态超时');
}

test('报点协议限定地图、坐标、名称和可选楼层/别名目标，只保留公开字段', () => {
  assert.deepEqual(P.sanitizeCallout({ ...ENTRY, privateNote: '本机唯一' }), { ...ENTRY, x: 1.24, name: '木屋 二楼' });
  for (const malformed of [
    { x: null }, { y: '2' }, { x: 100001 }, { z: Infinity }, { map: '/' },
    { name: 'a'.repeat(33) }, { name: ' ' }, { name: '字\u202e' }, { floor: 'L/2' }, { target: '<' },
  ]) assert.equal(P.sanitizeCallout({ ...ENTRY, ...malformed }), null);
});

test('协议 v2 兼容，房主连接独占写入，替换/退房后清空且不串房', async t => {
  const srv = createRoomServer({ host: '127.0.0.1', port: 0, logLevel: 'error' });
  const port = await new Promise(resolve => srv.start(resolve));
  t.after(() => srv.close());
  const url = `ws://127.0.0.1:${port}/ws`;
  const host = new RoomClient({ WebSocketImpl: WebSocket });
  t.after(() => host.disconnect());
  host.applyConfig({ enabled: true, url, roomId: 'A', nick: '房主' });
  await eventually(() => host.state.status === 'online');
  const scope = host.snapshot().calloutScope;
  const old = await legacyPeer(url, 'A', 'legacy', t);
  const other = await legacyPeer(url, 'B', 'other', t);
  assert.equal(old.welcome.proto, 2);
  assert.equal(old.welcome.hostId, host.state.self.id);
  old.send({ t: 'callout', op: 'set', callout: ENTRY, hostId: host.state.self.id });
  old.send({ t: 'ping' });
  await eventually(() => old.frames.some(frame => frame.t === 'pong'));
  assert.deepEqual(host.state.callouts, []);
  assert.equal(host.sendCallout('stale', { op: 'set', callout: ENTRY }), false);
  assert.equal(host.sendCallout(scope, { op: 'set', callout: ENTRY }), true);
  await eventually(() => host.state.callouts.length === 1 && old.frames.some(frame => frame.t === 'room-callouts'));
  assert.equal(host.state.callouts[0].floor, ENTRY.floor);
  assert.equal(host.state.callouts[0].target, ENTRY.target);
  const late = await legacyPeer(url, 'A', 'late', t);
  assert.deepEqual(late.welcome.callouts, host.state.callouts);
  assert.deepEqual(other.welcome.callouts, []);
  assert.ok(!other.frames.some(frame => frame.t === 'room-callouts'));
  assert.equal(host.sendCallout(scope, { op: 'del', id: ENTRY.id }), true);
  await eventually(() => old.frames.some(frame => frame.t === 'room-callouts' && frame.callouts.length === 0));
  assert.equal(host.sendCallout(scope, { op: 'set', callout: ENTRY }), true);
  await eventually(() => host.state.callouts.length === 1);
  const replacement = await legacyPeer(url, 'A', host.state.self.id, t);
  assert.equal(replacement.welcome.hostId, 'legacy');
  assert.deepEqual(replacement.welcome.callouts, []);
  await eventually(() => host.state.status === 'error');
  assert.deepEqual(host.state.callouts, []);
  old.send({ t: 'callout', op: 'set', callout: ENTRY });
  await eventually(() => late.frames.some(frame => frame.t === 'room-callouts' && frame.hostId === 'legacy' && frame.callouts.length === 1));
  old.ws.close();
  await eventually(() => late.frames.some(frame => frame.t === 'room-callouts' && frame.hostId === 'late' && frame.callouts.length === 0));
});
