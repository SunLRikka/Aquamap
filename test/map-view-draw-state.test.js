const test = require('node:test');
const assert = require('node:assert/strict');

// Exercise the actual MapView event handlers without launching Electron or a window.
class FakeNode {
  constructor() {
    this.listeners = new Map();
    this.children = new Map();
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, props = {}) {
    const event = { button: 0, clientX: 100, clientY: 100, target: this,
      preventDefault() { this.defaultPrevented = true; }, ...props };
    for (const fn of this.listeners.get(type) || []) fn(event);
    return event;
  }
  appendChild(node) { return node; }
  querySelector(key) {
    if (!this.children.has(key)) this.children.set(key, new FakeNode());
    return this.children.get(key);
  }
  setAttribute() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 200 }; }
}

async function fixture(t) {
  const { MapView } = await import('../renderer/common/map-view.js');
  const win = new FakeNode();
  const globals = { window: win, document: { createElement: () => new FakeNode(),
    createElementNS: () => new FakeNode() }, requestAnimationFrame: () => 1 };
  for (const [key, value] of Object.entries(globals)) {
    const original = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (original === undefined) delete globalThis[key]; else globalThis[key] = original; });
  }
  const view = new MapView(new FakeNode());
  t.after(() => clearTimeout(view._overlayTimer));
  view.proj = { project: (x, z) => ({ x, y: z }), unproject: (x, y) => ({ x, z: y }) };
  const changes = [], modes = [];
  view.onAnnoChange = list => changes.push(list);
  view.onDrawModeChange = mode => modes.push(mode);
  const down = (x, y, button = 0) => view.el.dispatch('mousedown', { button, clientX: x + 100, clientY: y + 100 });
  const move = (x, y, props = {}) => win.dispatch('mousemove', { clientX: x + 100, clientY: y + 100, ...props });
  const up = (x, y, props = {}) => win.dispatch('mouseup', { clientX: x + 100, clientY: y + 100, ...props });
  const click = (x, y) => { down(x, y); up(x, y); };
  const key = (key, props = {}) => win.dispatch('keydown', { key, ...props });
  const tool = tool => view.setDrawMode({ tool });
  return { view, changes, modes, down, move, up, click, key, tool };
}

test('path uses confirmed vertices only and finishes once on double-click, Enter, right-click or tool change', async t => {
  const { view, changes, click, move, down, up, key, tool } = await fixture(t);
  for (const finish of [
    () => { click(20, 10); view.el.dispatch('dblclick'); },
    () => key('Enter'),
    () => { down(70, 70, 2); up(70, 70, { button: 2 }); },
    () => tool('line'),
    () => view.setDrawMode(null),
  ]) {
    tool('path');
    click(0, 0);
    click(20, 10);
    move(40, 50);
    const count = changes.length;
    finish();
    assert.equal(changes.length, count + 1);
    assert.deepEqual(view.annos.at(-1).pts, [{ x: 0, z: 0 }, { x: 20, z: 10 }]);
    assert.ok(view.annos.at(-1).id);
    assert.equal(view.finishDraw(), false);
  }
  assert.equal(new Set(view.annos.map(s => s.id)).size, 5);
  assert.equal(view.rightPin, null);
  tool('path'); click(0, 0); move(20, 20); key('Enter');
  assert.equal(view.annos.length, 5, 'hover is not a second confirmed vertex');
});

test('Escape and cancel discard drafts, restore follow and clear location once', async t => {
  const { view, changes, modes, click, down, move, up, key, tool } = await fixture(t);
  const saved = { id: 'saved', kind: 'line', color: '#f87171', width: 4, pts: [{ x: 0, z: 0 }, { x: 20, z: 20 }] };
  view.setAnnotations([saved]);
  const focus = [];
  view.onQuestFocusChange = p => focus.push(p);
  view.setQuestFocus({ x: 10, z: 20, taskId: 'a' });
  view.setQuests([]);
  assert.equal(view.questFocus.taskId, 'a');
  tool('path'); click(0, 0); click(40, 40);
  assert.equal(view.follow, false);
  const event = key('Escape');
  assert.equal(event.defaultPrevented, true);
  assert.equal(view.questFocus.taskId, 'a'); // drawing takes priority over location
  assert.equal(view.drawMode, null);
  key('Escape');
  assert.equal(view.questFocus, null);
  assert.deepEqual(focus, [{ x: 10, z: 20, taskId: 'a' }, null]);
  assert.equal(view.follow, true);
  assert.equal(modes.at(-1), null);
  assert.deepEqual(view.annos, [saved]);
  tool('pen'); down(0, 0); move(20, 0); view.cancelDraw();
  tool('line'); up(20, 0); key('Enter');
  assert.deepEqual(view.annos, [saved]);
  assert.equal(changes.length, 0);
  const guard = key('Escape', { target: { tagName: 'INPUT' } });
  assert.equal(guard.defaultPrevented, undefined);
  assert.equal(view.drawMode.tool, 'line');
});

test('pen and shapes commit actual endpoint on release or valid partial stroke on finish', async t => {
  const { view, changes, down, move, up, key, tool } = await fixture(t);
  for (const kind of ['pen', 'line', 'arrow', 'ellipse', 'rect']) {
    tool(kind); down(0, 0); up(0, 0);
    const count = view.annos.length;
    down(0, 0); up(20, 10, { shiftKey: kind === 'ellipse' });
    assert.equal(view.annos.length, count + 1);
    assert.equal(view.annos.at(-1).kind, kind);
    assert.deepEqual(view.annos.at(-1).pts.at(-1), { x: 20, z: kind === 'ellipse' ? 20 : 10 });
    down(25, 25); move(45, 45); key('Enter'); up(80, 80);
    assert.equal(view.annos.length, count + 2);
    assert.deepEqual(view.annos.at(-1).pts.at(-1), { x: 45, z: 45 });
  }
  assert.equal(changes.length, 10);
  tool('rect'); down(0, 0); up(20, 0);
  assert.equal(changes.length, 10, 'zero-area rect is discarded');
});

test('undo and clear discard drafts, erase only local saved strokes, and changes report complete ID snapshots', async t => {
  const { view, changes, click, tool } = await fixture(t);
  const one = { id: 'one', kind: 'line', color: '#fff000', width: 4, pts: [{ x: 0, z: 0 }, { x: 20, z: 20 }] };
  const two = { ...one, id: 'two', pts: [{ x: 40, z: 40 }, { x: 60, z: 60 }] };
  const peer = { ...one, id: 'remote', owner: 'peer' };
  view.setAnnotations([one, two]);
  view.setPeerAnnos([peer]);
  tool('path'); click(0, 0); click(10, 10);
  assert.equal(view.undoAnno(), true);
  assert.deepEqual(view.annos.map(s => s.id), ['one', 'two']);
  assert.equal(changes.length, 0);
  assert.equal(view.finishDraw(), false);
  tool('erase'); click(10, 10);
  assert.deepEqual(changes.at(-1).map(s => s.id), ['two']);
  assert.deepEqual(view.peerAnnos, [peer]);
  assert.equal(view.undoAnno(), true);
  assert.deepEqual(changes.at(-1), []);
  view.setAnnotations([one]);
  tool('path'); click(0, 0); click(40, 40); view.clearAnnos();
  assert.deepEqual(changes.at(-1), []);
  assert.equal(view.finishDraw(), false);
  assert.equal(changes.length, 3);
});
