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
  get innerHTML() { return this.html; }
  set innerHTML(html) {
    this.html = html;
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
  cloneNode() {
    const clone = new Node(this.tag);
    clone.attrs = new Map(this.attrs);
    return clone;
  }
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

test('route draws above dense markers, remains visible across floors, and reprojects on both maps', async t => {
  const { view, load, flush, routeLayer, steps } = await fixture(t);
  const points = [
    { x: 0, z: 0, floor: 'ground' },
    { x: 12, z: 20, y: 1, floor: '' },
    { x: 20, z: 25, y: 8, floor: 'Localized upper floor' },
    { x: 20, z: 25, y: 1 },
  ];
  assert.equal(view.setRoute({ points }), true);
  flush();
  const layer = routeLayer();
  const legs = () => routeLayer().querySelectorAll('.route-planner-leg');
  const offFloor = () => routeLayer().querySelectorAll('.route-planner-step').map(step => step.classList.contains('route-other-floor'));
  assert.equal(layer.getAttribute('pointer-events'), 'none');
  assert.ok(view.overlaySvg.children.indexOf(layer) > view.overlaySvg.children.indexOf(view.questMarkLayer));
  assert.ok(view.overlaySvg.children.indexOf(layer) < view.overlaySvg.children.indexOf(view.peerLayer));
  assert.deepEqual(steps(), ['1', '2', '3', '4']);
  assert.deepEqual(offFloor(), [false, false, true, false]);
  assert.equal(legs().length, 2);
  assert.equal(legs()[0].getAttribute('x2'), '112');
  const labels = layer.querySelectorAll('.route-planner-step');
  assert.notEqual(labels[2].getAttribute('transform'), labels[3].getAttribute('transform'));
  view.setViewport({ cx: 0, cy: 0, scale: 2, rot: Math.PI / 2 });
  flush();
  assert.equal(legs()[0].getAttribute('x2'), '60');
  assert.equal(legs()[0].getAttribute('y2'), '124');
  view.setFloor('upper');
  flush();
  assert.deepEqual(steps(), ['1', '2', '3', '4']);
  assert.deepEqual(offFloor(), [true, true, false, true]);
  assert.equal(legs().length, 2);
  view.setFloor('auto');
  flush();
  assert.deepEqual(offFloor(), [false, false, true, false]);
  await load('fictional-map');
  assert.notEqual(routeLayer(), layer);
  assert.deepEqual(steps(), ['1', '2', '3', '4']);
  view.follow = false;
  view.setPlayer({ x: 20, z: 25, y: 8 });
  flush();
  assert.deepEqual(offFloor(), [true, true, false, true]);
  view.mini = true;
  assert.equal(view.setRoute({ points }), true);
  flush();
  assert.deepEqual(steps(), ['1', '2', '3', '4']);
  view.clearRoute();
  assert.equal(routeLayer(), null);
});

test('radar self marker survives teammate updates and can place a bounded avatar on top', async t => {
  const { view, flush } = await fixture(t);
  view.mini = true;
  view.setMarkerToggles({ player: false });
  view.setPlayer({ x: 5, y: 1, z: 6 });
  view.setPeers([{ id: 'mate', nick: 'Mate', map: 'fictional-map', pos: { x: 5, y: 1, z: 6 } }]);
  flush();
  assert.deepEqual(view.player, { x: 5, y: 1, z: 6 });
  assert.match(view.playerEl.innerHTML, /<path/);
  assert.equal(view.overlaySvg.children.at(-1), view.playerEl);
  view.setPlayerMarkerPreferences({ miniPlayerStyle: 'avatar', playerAvatar: 'data:image/webp;base64,YQ==' });
  flush();
  assert.match(view.playerEl.innerHTML, /<image href="data:image\/webp;base64,YQ=="/);
  assert.match(view.playerEl.innerHTML, /width="18" height="18"/);
  view.setPlayerMarkerPreferences({ miniPlayerOnTop: false });
  flush();
  assert.ok(view.overlaySvg.children.indexOf(view.playerEl) < view.overlaySvg.children.indexOf(view.peerLayer));
});

test('radar renderer tracks Training and PVP before auxiliary loads finish, and paints the route and arrow', async t => {
  const { flush } = await fixture(t);
  const nodes = new Map();
  document.getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, new Node('div'));
    return nodes.get(id);
  };
  document.body = new Node('body');
  let receive;
  let viewportSync;
  const startup = Promise.withResolvers();
  const mapsFetch = Promise.withResolvers();
  const questsFetch = Promise.withResolvers();
  const mapIds = ['training-map', 'pvp-map'];
  const beforeFetch = global.fetch;
  global.fetch = async url => ({ json: async () => {
    if (url.includes('maps-dump')) return mapsFetch.promise;
    if (url.includes('quests-dump')) return questsFetch.promise;
    return {};
  } });
  t.after(() => { global.fetch = beforeFetch; });
  window.localStorage = { getItem: () => JSON.stringify({ 'training-map': 2, 'pvp-map': 3 }) };
  window.api = {
    onState: fn => { receive = fn; }, getState: () => startup.promise,
    onViewportSync: fn => { viewportSync = fn; },
    onMiniPanBegin() {}, onMiniPanEnd() {}, onMiniPan() {}, onMiniWheel() {}, onLockHot() {},
    listMaps: async () => [], setMiniOpacity() {}, miniUnlockRect() {}, miniCenterRect() {},
    getAnnotations: async () => ({}), miniProbe() {},
  };
  await import('../renderer/minimap.js');
  const view = window.__view;
  t.after(() => clearTimeout(view._overlayTimer));
  const tick = async () => { await new Promise(resolve => setImmediate(resolve)); flush(); };
  const position = (x, y = 0) => ({ x, y, z: 0 });
  const push = (gameMode, mapId, x, other = {}) => receive({ gameMode, mapId, position: position(x), positionAt: x, ...other });
  const route = { mapId: 'training-map', points: [position(20), position(38), position(140, 8)] };
  push('Training', 'training-map', 10, { config: { miniAutoCenter: true }, localRoute: route });
  push('Training', 'training-map', 20, { headingDeg: 90, localRoute: route });
  mapsFetch.resolve({ maps: mapIds.map(id => ({ detail: map(id) })) });
  await tick();
  const overlay = selector => view.overlaySvg.querySelector(selector);
  const nav = document.getElementById('mini-nav');
  assert.equal(view.player.x, 20);
  assert.equal(view.heading.yawDeg, 90);
  assert.equal(view.getViewport().scale, 2);
  assert.equal(view.getViewport().cx, view.proj.project(20, 0).x);
  assert.equal(overlay('.route-planner-layer'), null);
  assert.equal(document.getElementById('mini-nav-line').style.display, '');
  assert.equal(nav.hidden, false);
  assert.equal(document.getElementById('mini-nav-arrow').style.display, 'none');
  push('Training', 'training-map', 38, { headingDeg: 180, localRoute: route });
  await tick();
  assert.equal(view.getViewport().cx, view.proj.project(38, 0).x);
  assert.equal(view.heading.yawDeg, 180);
  assert.equal(document.getElementById('mini-nav-arrow').style.display, 'none');
  assert.match(document.getElementById('mini-nav-caption').textContent, /^0m/);
  const nextRoute = { ...route, points: route.points.slice(1) };
  push('Training', 'training-map', 38, { headingDeg: 180, localRoute: nextRoute });
  await tick();
  assert.equal(document.getElementById('mini-nav-arrow').style.display, '');
  assert.match(document.getElementById('mini-nav-caption').textContent, /^102m · ↑/);
  startup.resolve({ mapId: 'training-map', position: position(3) });
  push('PVP', 'pvp-map', 57, { quaternion: [0, 0, 0, 1], localRoute: route });
  await tick();
  assert.equal(view.detail.id, 'pvp-map');
  assert.equal(view.getViewport().scale, 3);
  assert.equal(view.getViewport().cx, view.proj.project(57, 0).x);
  assert.equal(overlay('.route-planner-layer'), null);
  assert.equal(nav.hidden, true);
  const before = view.getViewport();
  push('PVP', 'pvp-map', 75, { headingDeg: 270, config: { miniAutoCenter: false } });
  viewportSync({});
  await tick();
  assert.equal(view.player.x, 75);
  assert.equal(view.heading.yawDeg, 270);
  assert.equal(view.getViewport().cx, before.cx);
  questsFetch.resolve({ tasks: [] });
  await tick();
  const auto = { miniMapAutoZoom: true, miniMapDefaultZoom: 1, miniMapIndoorZoom: 1.8 };
  push('PVP', 'pvp-map', 75, { config: auto });
  await tick();
  const baseScale = view.getViewport().scale;
  push('PVP', 'pvp-map', 75, { position: position(75, 8), config: auto });
  await tick();
  assert.ok(Math.abs(view.getViewport().scale / baseScale - 1.8) < 1e-8);
  push('PVP', 'pvp-map', 75, { position: position(75, 8), config: { ...auto, miniMapAutoZoom: false } });
  await tick();
  assert.equal(view.getViewport().scale, 3);
});

test('门锁与钥匙刷点在信息卡和图例共用正确的资源', async t => {
  const { view } = await fixture(t);
  view.iconSet = new Set(['key', 'lock', 'wiki_key']);
  assert.equal(view.keyMarkerIcon('lock'), 'lock.png');
  assert.equal(view.keyMarkerIcon('wikiKey'), 'key.png');
  assert.equal(view.keyMarkerIcon('extract_pmc'), null);
  view.iconSet.delete('lock');
  assert.equal(view.keyMarkerIcon('lock'), null);
});

test('map and radar annotations use each author’s live color, including drafts and saved paths', async t => {
  const { view, flush, down, move, up } = await fixture(t);
  const pts = [{ x: 1, z: 5 }, { x: 7, z: 5 }];
  const oldAnno = { id: 'own', kind: 'path', color: '#ff0000', pts };
  const peerAnno = { id: 'peer', kind: 'line', color: '#00ff00', owner: 'mate', pts };
  view.setPeers([{ id: 'mate', memberColor: '#d97706' }], { memberColor: '#6040e1' });
  view.setAnnotations([oldAnno]);
  view.setPeerAnnos([peerAnno]);
  view.setDrawMode({ tool: 'pen', width: 4 });
  down(35, 45);
  move(65, 45);
  flush();
  const stroke = className => view.annoLayer.querySelector(`.${className}`).getAttribute('stroke');
  assert.equal(stroke('anno-item'), '#6040e1');
  assert.equal(stroke('anno-draft'), '#6040e1');
  assert.equal(stroke('peer-anno'), '#d97706');
  up(65, 45);
  flush();
  assert.equal(view.annos.at(-1).color, '#6040e1');
  view.setPeers([{ id: 'mate', memberColor: '#e11d48' }], { memberColor: '#22aaff' });
  flush();
  assert.equal(stroke('anno-item'), '#22aaff');
  assert.equal(stroke('peer-anno'), '#e11d48');
  assert.equal(oldAnno.color, '#ff0000');
  assert.equal(peerAnno.color, '#00ff00');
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
  flush();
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
  assert.equal(clicked.shortLabel, 'Door');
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

test('范围默认关闭，反复平移缩放只留当前帧，关掉范围保留图钉', async t => {
  const { view, flush } = await fixture(t);
  view.setMapPreferences({});
  view.markerCache = ['boss', 'cultist'].map(group => ({ group, bossInfo: group === 'boss', x: 0, z: 0, label: group }));
  view.setMarkerToggles({ boss: true, cultist: true });
  flush();
  const zones = () => view.overlaySvg.querySelectorAll('.boss-area');
  assert.equal(zones().length, 0);
  view.setMapPreferences({ bossAreas: { boss: true, cultist: true } });
  flush();
  assert.equal(zones().length, 2);
  const before = zones()[0].getAttribute('points');
  for (let i = 1; i <= 30; i++) {
    view.setViewport({ cx: i, cy: i, scale: 1 + i / 20, rot: 0 });
    flush();
    assert.equal(zones().length, 2);
  }
  assert.notEqual(zones()[0].getAttribute('points'), before);
  view.setMapPreferences({ bossAreas: {} });
  flush();
  assert.equal(zones().length, 0);
  assert.equal(view.markerLayer.querySelectorAll('.map-marker').length, 2);
});
