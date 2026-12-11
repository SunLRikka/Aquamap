const test = require('node:test');
const assert = require('node:assert/strict');

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = {};
    const classes = () => new Set((this.getAttribute('class') || '').split(' ').filter(Boolean));
    this.classList = {
      contains: name => classes().has(name),
      toggle: (name, force = !classes().has(name)) => {
        const updated = classes();
        if (force) updated.add(name);
        else updated.delete(name);
        this.setAttribute('class', [...updated].join(' '));
      },
      add: name => this.classList.toggle(name, true),
      remove: name => this.classList.toggle(name, false),
    };
  }
  set innerHTML(html) {
    this.replaceChildren();
    if (html.includes('mapstage-svg')) {
      for (const name of ['mapstage-svg', 'world', 'mapstage-overlay']) {
        const node = new Node('g');
        node.classList.add(name);
        this.appendChild(node);
      }
    }
  }
  get isConnected() { return !!this.parentNode; }
  get firstChild() { return this.children[0] || null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  removeAttribute(name) { this.attrs.delete(name); }
  appendChild(node) { return this.insertBefore(node, null); }
  insertBefore(node, before) {
    if (node.tag === '#fragment') {
      for (const child of [...node.children]) this.insertBefore(child, before);
      return node;
    }
    node.remove();
    const index = before ? this.children.indexOf(before) : this.children.length;
    assert.ok(index >= 0);
    this.children.splice(index, 0, node);
    node.parentNode = this;
    return node;
  }
  remove() {
    if (!this.parentNode) return;
    const children = this.parentNode.children;
    children.splice(children.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    for (const node of nodes) this.appendChild(node);
  }
  contains(target) { return this === target || this.children.some(child => child.contains(target)); }
  matches(list) {
    return list.split(',').map(s => s.trim()).some(s => {
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      if (s.startsWith('#')) return this.getAttribute('id') === s.slice(1);
      return this.tag === s;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector); }
  querySelectorAll(selector) {
    return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, fn) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), fn]);
  }
  dispatch(type, props) {
    const event = {
      target: this,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      ...props,
    };
    for (const fn of this.listeners.get(type) || []) fn(event);
    return event;
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 200 }; }
}

const floors = [{ name: 'Upper', svgLayer: 'upper', extents: [{ height: [5, 15] }] }];
const map = (id, base = 'ground') => ({
  id, key: id, svgLayer: base, layers: floors, bounds: [[-100, -100], [100, 100]], transform: [1, 0, -1, 0],
  extracts: [{ id: 'upper-exit', name: 'Upper exit', faction: 'pmc', position: { x: 20, z: 20, y: 8 } }],
});

async function fixture(t, extractFixtures) {
  const { MapView } = await import('../renderer/common/map-view.js');
  const win = new Node('window');
  const pending = new Map();
  let frame = 0;
  const globals = {
    window: win,
    Element: Node,
    document: {
      createElement: tag => new Node(tag),
      createElementNS: (_, tag) => new Node(tag),
      createDocumentFragment: () => new Node('#fragment'),
    },
    requestAnimationFrame: fn => { pending.set(++frame, fn); return frame; },
    cancelAnimationFrame: id => pending.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const before = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (before === undefined) delete globalThis[key]; else globalThis[key] = before; });
  }
  const view = new MapView(new Node('div'));
  view.loadIcons = async () => {};
  t.after(() => clearTimeout(view._overlayTimer));
  const flush = () => {
    for (const [id, render] of [...pending]) {
      if (pending.delete(id)) render();
    }
  };
  const load = async (id, base) => {
    const detail = map(id, base);
    if (extractFixtures) detail.extracts = extractFixtures;
    await view.setMap(detail, null);
    view.setViewport({ cx: 0, cy: 0, scale: 1, rot: 0 });
    flush();
  };
  await load('fictional-map');
  const pointer = (x, y, button, target = view.el) => ({ clientX: x + 100, clientY: y + 100, button, target });
  const down = (x, y, button = 0) => view.el.dispatch('mousedown', pointer(x, y, button));
  const up = (x, y, button = 0, target) => win.dispatch('mouseup', pointer(x, y, button, target));
  const move = (x, y) => win.dispatch('mousemove', pointer(x, y, 0));
  const key = (key, target) => win.dispatch('keydown', { key, target });
  const routeLayer = () => view.overlaySvg.querySelector('.route-planner-layer');
  const steps = () => routeLayer().querySelectorAll('text').map(node => node.textContent);
  return { view, load, flush, down, up, move, key, routeLayer, steps };
}

test('MapView paints its own layer, retains route numbering across floors, and reprojects on view change', async t => {
  const { view, load, flush, routeLayer, steps } = await fixture(t);
  const points = [
    { x: 0, z: 0, floor: 'ground' },
    { x: 12, z: 20, y: 1, floor: '' },
    { x: 20, z: 25, y: 8, floor: 'Localized upper floor' },
  ];
  assert.equal(view.setRoute({ points }), true);
  const layer = routeLayer();
  assert.equal(layer.getAttribute('pointer-events'), 'none');
  assert.ok(view.overlaySvg.children.indexOf(layer) < view.overlaySvg.children.indexOf(view.annoLayer));
  assert.ok(view.overlaySvg.children.indexOf(layer) < view.overlaySvg.children.indexOf(view.peerLayer));
  assert.deepEqual(steps(), ['1', '2']);
  assert.equal(layer.querySelectorAll('line').length, 1);
  assert.equal(layer.querySelector('line').getAttribute('x2'), '112');
  view.setViewport({ cx: 0, cy: 0, scale: 2, rot: Math.PI / 2 });
  flush();
  assert.equal(layer.querySelector('line').getAttribute('x2'), '60');
  assert.equal(layer.querySelector('line').getAttribute('y2'), '124');
  view.setFloor('upper');
  flush();
  assert.deepEqual(steps(), ['3']);
  assert.equal(layer.querySelectorAll('line').length, 0);
  view.setFloor('auto');
  flush();
  assert.deepEqual(steps(), ['1', '2']);
  await load('fictional-map');
  assert.notEqual(routeLayer(), layer);
  assert.deepEqual(steps(), ['1', '2']);
  view.follow = false;
  view.setPlayer({ x: 20, z: 25, y: 8 });
  flush();
  assert.deepEqual(steps(), ['3']);
});

test('start pick is a one-shot blank left click and preserves measurement, markers and drags', async t => {
  const { view, flush, down, up, move, key } = await fixture(t);
  const picked = [], cancelled = [];
  view.setFloor('upper');
  view.setMeasureMode(true);
  assert.equal(view.beginRouteStartPick(point => picked.push(point), reason => cancelled.push(reason)), true);
  const exits = [];
  view.onMarkerClick = marker => exits.push(marker);
  flush();
  const upperExit = () => view.markerLayer.querySelectorAll('.map-marker')
    .find(marker => marker.getAttribute('data-group') === 'extract_pmc');
  const marker = upperExit();
  assert.ok(marker);
  down(20, 20); up(20, 20, 0, marker);
  marker.dispatch('click');
  assert.equal(exits.length, 1);
  assert.equal(view.el.classList.contains('route-start-pick'), true);
  down(10, 10, 1); up(10, 10, 1);
  down(10, 10); move(30, 20); up(30, 20);
  down(10, 10); up(10, 10, 0, new Node('outside'));
  assert.deepEqual(picked, []);
  view.setViewport({ cx: 3, cy: 4, scale: 2, rot: 0 });
  flush();
  key('Escape', { tagName: 'INPUT' });
  assert.equal(view.el.classList.contains('route-start-pick'), true);
  down(10, 12); up(10, 12);
  assert.deepEqual(picked, [{ x: 8, z: 10, floor: 'upper' }]);
  assert.deepEqual(cancelled, []);
  assert.deepEqual(view.measurePoints, []);
  assert.equal(view.el.classList.contains('route-start-pick'), false);
  assert.equal(view.setRoute({ points: [picked[0], { x: 20, z: 20, y: 8 }] }), true);
  assert.equal(upperExit().dispatch('click').propagationStopped, true);
  assert.deepEqual(exits.map(({ group, x, z, y }) => ({ group, x, z, y })),
    Array.from({ length: 2 }, () => ({ group: 'extract_pmc', x: 20, z: 20, y: 8 })));
  down(12, 12); up(12, 12);
  assert.equal(picked.length, 1);
  assert.deepEqual(view.measurePoints, [{ x: 9, z: 10 }]);
});

test('Escape and map changes clear route callbacks, picking cursor and only the route layer', async t => {
  const { view, load, flush, key, routeLayer } = await fixture(t);
  const reasons = [];
  const arm = () => {
    view.setRoute({ points: [{ x: 1, z: 2 }] }, { onCancel: reason => reasons.push(['route', reason]) });
    view.beginRouteStartPick(() => assert.fail('unexpected start pick'), reason => reasons.push(['pick', reason]));
  };
  const annos = view.annoLayer;
  const peers = view.peerLayer;
  arm();
  view.setDrawMode({ tool: 'pen' });
  assert.deepEqual(reasons, [['pick', 'draw-mode']]);
  assert.equal(key('Escape').defaultPrevented, true);
  assert.ok(routeLayer());
  assert.equal(view.drawMode, null);
  view.beginRouteStartPick(() => {}, reason => reasons.push(['pick', reason]));
  assert.equal(key('Escape').defaultPrevented, true);
  assert.deepEqual(reasons.slice(1), [['pick', 'escape'], ['route', 'escape']]);
  assert.equal(routeLayer(), null);
  assert.equal(view.annoLayer, annos);
  assert.equal(view.peerLayer, peers);
  flush();
  assert.equal(routeLayer(), null);
  arm();
  await load('another-fictional-map');
  assert.deepEqual(reasons.slice(-2), [['pick', 'map-change'], ['route', 'map-change']]);
  assert.equal(routeLayer(), null);
  assert.equal(view.el.classList.contains('route-start-pick'), false);
});


test('合并的撤离点保留条件、点击与两个阵营的 ID，全队纯绿只在人人可撤时出现', async t => {
  const door = { id: 'pmc-exit', name: 'Door', faction: 'pmc', condition: '电源接通后撤离', conditionShort: '需供电',
    position: { x: 20, z: 20, y: 8 } };
  const scavDoor = { ...door, id: 'scav-exit', faction: 'scav', position: { x: 22, z: 20, y: 8 } };
  const { view, flush } = await fixture(t, [door, scavDoor]);
  view.setFloor('upper');
  const peer = { id: 'peer', nick: '小队友', map: 'fictional-map', memberColor: '#c080a0' };
  const raidExtracts = { mapId: 'fictional-map', entries: [{ id: 'scav-exit', status: 'available' }] };
  const exits = () => view.overlaySvg.querySelectorAll('.map-marker').filter(el => el.getAttribute('data-group') === 'extract_shared');
  const marker = () => exits()[0];
  const dotColors = () => marker().querySelectorAll('.raid-extract-dot').map(el => el.getAttribute('fill'));
  view.setPeers([peer], { raidExtracts, memberColor: '#010203' });
  flush();
  assert.equal(exits().length, 1);
  assert.equal(marker().getAttribute('data-raid-extract'), 'available');
  assert.deepEqual(dotColors(), ['#010203']);
  assert.match(marker().querySelector('title').textContent, /电源接通后撤离.*本局可撤离/);
  view.setPeers([{ ...peer, extracts: ['pmc-exit'] }]);
  flush();
  assert.deepEqual(dotColors(), ['#00ff00']);
  assert.match(marker().querySelector('title').textContent, /全队可撤离/);
  let clicked;
  view.onMarkerClick = mark => { clicked = mark; };
  marker().dispatch('click');
  assert.deepEqual(clicked.extractIds, ['pmc-exit', 'scav-exit']);
  assert.equal(clicked.condition, door.condition);
  assert.equal(clicked.shortLabel, 'Door · 需供电');
  view.setPeers([{ ...peer, extracts: ['pmc-exit'] }, { id: 'different-map', map: 'other', extracts: ['pmc-exit'] }]);
  flush();
  assert.deepEqual(dotColors(), ['#010203', '#c080a0']);
  view.setPeers([], { raidExtracts: { ...raidExtracts, entries: [] } });
  flush();
  assert.equal(marker().getAttribute('data-raid-extract'), 'absent');
  view.setPeers([], { raidExtracts: null });
  flush();
  assert.equal(marker().getAttribute('data-raid-extract'), null);
  assert.match(marker().querySelector('title').textContent, /电源接通后撤离/);
});
