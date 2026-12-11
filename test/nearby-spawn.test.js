const test = require('node:test');
const assert = require('node:assert/strict');

const nearby = import('../renderer/common/nearby-spawn.js');
const p = (spawnKey, x, y) => ({ spawnKey, x, y, z: 0, label: spawnKey });
const detail = { svgLayer: 'Ground', layers: [{ name: 'Second Level', svgLayer: 'Upper', extents: [{ height: [4, 8] }] }] };

test('附近刷点优先同层，过滤过远和重复点位，使用当前位置重算排序', async () => {
  const { nearbyTaskSpawns } = await nearby;
  const points = [p('same-far', 20, 6), p('same-near', 12, 6), p('off-floor', 0, 0), p('very-far', 200, 6), p('same-near', 12, 6)];
  const rank = position => nearbyTaskSpawns({ position, detail, points }).map(({ spawnKey }) => spawnKey);
  assert.deepEqual(rank(p('player', 0, 6)), ['same-near', 'same-far', 'off-floor']);
  assert.deepEqual(rank(p('player', 22, 6)), ['same-far', 'same-near', 'off-floor']);
  assert.deepEqual(rank(p('player', 0, 0)), ['off-floor', 'same-near', 'same-far']);
  assert.deepEqual(rank(null), []);
});

class Element {
  constructor(tag, doc) { this.tag = tag; this.ownerDocument = doc; this.classList = new Set(); this.listeners = {}; this.children = []; }
  setAttribute() {}
  append(...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const node of this.children) node.parentNode = null; this.children = []; this.append(...nodes); }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  dispatch(name) { this.listeners[name]?.({ preventDefault() {}, stopPropagation() {} }); }
}

test('附近卡片可切换和放大对应的图，实时刷新不会丢失已选点位', async () => {
  const { createNearbySpawnCard } = await nearby;
  const doc = { createElement: tag => new Element(tag, doc) };
  const root = doc.createElement('aside');
  const inspected = [], opened = [], skipped = [], skippedTask = [];
  const card = createNearbySpawnCard(root, { onInspect: point => inspected.push(point), openImage: (...args) => opened.push(args),
    onSkip: point => skipped.push(point), onSkipTask: point => skippedTask.push(point) });
  const photo = 'app://data/task-shots/example.webp';
  const [a, b] = [{ ...p('A', 1, 0), meters: 1, imageUrl: 'javascript:bad' }, { ...p('B', 2, 0), meters: 2, imageUrl: photo }];
  const [, label, meta, media, actions] = root.children;
  assert.equal(root.hidden, true);
  card.update([a, b]);
  assert.equal(label.textContent, 'A');
  assert.equal(media.children[0].tag, 'span');
  actions.children[1].dispatch('click');
  const image = media.children[0];
  assert.equal(image.src, photo);
  image.dispatch('click');
  assert.deepEqual(opened, [[photo, 'B', image]]);
  card.update([{ ...b, meters: 31, sameFloor: true }, a]);
  assert.equal(label.textContent, 'B');
  assert.match(meta.textContent, /31 米 · 同层$/);
  assert.equal(media.children[0], image);
  actions.children[2].dispatch('click');
  assert.equal(inspected[0].spawnKey, 'B');
  actions.children[3].dispatch('click');
  actions.children[4].dispatch('click');
  assert.deepEqual([skipped[0].spawnKey, skippedTask[0].spawnKey], ['B', 'B']);
  image.dispatch('error');
  assert.equal(media.children[0].tag, 'span');
  card.update([]);
  assert.equal(root.hidden, true);
});
