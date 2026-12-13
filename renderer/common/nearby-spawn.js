import { isRoutePoint } from './route-planner-contract.js';
import { routeFloorKey } from './radar-navigation.js';
import { safeWikiImage, wireLightboxImage } from './phase6-map-ui.js';

/** Rank unchecked task spots on the active map; prefer the current floor. */
export function nearbyTaskSpawns({ position, detail, points = [], radius = 90, limit = 5 } = {}) {
  if (!isRoutePoint(position)) return [];
  const floor = routeFloorKey(detail, position);
  const seen = new Set();
  return points.flatMap(point => {
    if (!point?.spawnKey || seen.has(point.spawnKey) || !isRoutePoint(point)) return [];
    const meters = Math.hypot(point.x - position.x, point.z - position.z);
    if (meters > radius) return [];
    seen.add(point.spawnKey);
    const sameFloor = floor != null && floor === routeFloorKey(detail, point);
    return [{ ...point, meters, sameFloor }];
  }).sort((a, b) => Number(b.sameFloor) - Number(a.sameFloor) || a.meters - b.meters).slice(0, limit);
}

/** Keep the selected image and focused controls stable across player updates. */
export function createNearbySpawnCard(root, { openImage, onInspect, onSkip, onSkipTask, onSnooze, onDisable } = {}) {
  const doc = root.ownerDocument;
  function make(tag, className, text) {
    const el = doc.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }
  const heading = make('strong', 'nearby-spawn-heading', '附近刷点');
  const label = make('div', 'nearby-spawn-label');
  const meta = make('div', 'nearby-spawn-meta');
  const media = make('div', 'nearby-spawn-media');
  const actions = make('div', 'nearby-spawn-actions');
  const prev = make('button', 'nearby-spawn-prev', '‹');
  const next = make('button', 'nearby-spawn-next', '›');
  const inspect = make('button', 'nearby-spawn-inspect', '已排查');
  const skip = make('button', 'nearby-spawn-skip', '本局略过此点');
  const skipTask = make('button', 'nearby-spawn-skip-task', '我已找到');
  for (const button of [prev, next, inspect, skip, skipTask]) button.type = 'button';
  prev.setAttribute('aria-label', '上一个附近刷点');
  next.setAttribute('aria-label', '下一个附近刷点');
  actions.append(prev, next, inspect);
  if (typeof onSkip === 'function') actions.append(skip);
  if (typeof onSkipTask === 'function') actions.append(skipTask);
  skip.title = '尚未排查，本局不再导航到这个位置';
  skipTask.title = '本局不再提示该任务的刷点，不会完成任务';
  for (const [label, handler] of [['暂停 1 分钟', onSnooze], ['关闭提醒', onDisable]]) {
    if (!handler) continue;
    const button = make('button', 'nearby-spawn-dismiss', label);
    button.type = 'button';
    button.addEventListener('click', handler);
    actions.append(button);
  }
  root.replaceChildren(heading, label, meta, media, actions);
  let items = [];
  let selectedKey = null;
  let previewKey = null;

  function draw() {
    root.hidden = !items.length;
    const index = Math.max(0, items.findIndex(point => point.spawnKey === selectedKey));
    const point = items[index];
    if (!point) {
      selectedKey = previewKey = null;
      media.replaceChildren();
      return;
    }
    if (selectedKey && point.spawnKey !== selectedKey) selectedKey = null;
    label.textContent = point.label;
    meta.textContent = `${index + 1}/${items.length} · ${Math.round(point.meters)} 米${point.sameFloor ? ' · 同层' : ''}`;
    prev.disabled = next.disabled = items.length < 2;
    inspect.disabled = typeof onInspect !== 'function';
    const src = safeWikiImage(point.imageUrl);
    const key = JSON.stringify([point.spawnKey, src, point.label]);
    if (key === previewKey) return;
    previewKey = key;
    const empty = () => make('span', 'nearby-spawn-no-image', '暂无此刷点的示意图');
    if (!src) {
      media.replaceChildren(empty());
      return;
    }
    const img = make('img', 'nearby-spawn-image');
    img.alt = point.label || '刷点示意图';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => { if (img.parentNode === media) media.replaceChildren(empty()); }, { once: true });
    if (typeof openImage === 'function') wireLightboxImage(img, openImage, img.alt);
    img.src = src;
    media.replaceChildren(img);
  }
  function cycle(step) {
    if (!items.length) return;
    const current = Math.max(0, items.findIndex(point => point.spawnKey === selectedKey));
    selectedKey = items[(current + step + items.length) % items.length].spawnKey;
    draw();
  }
  prev.addEventListener('click', () => cycle(-1));
  next.addEventListener('click', () => cycle(1));
  function bindAction(button, action) {
    button.addEventListener('click', () => {
      const point = items.find(item => item.spawnKey === selectedKey) || items[0];
      if (point) action?.(point);
    });
  }
  bindAction(inspect, onInspect);
  bindAction(skip, onSkip);
  bindAction(skipTask, onSkipTask);
  draw();
  return { update(points) { items = points; draw(); } };
}

// 同一个攻略经常先介绍钥匙，再介绍目标物。只用同图、同目标段落内的图，歧义时保留空态。
export function guideSpawnImage(html, mapId, text, ordinal, count) {
  if (!html || !text) return null;
  const compact = value => value.replace(/<[^>]+>|&nbsp;|[\s\p{P}]/gu, '');
  const hits = [];
  const blocks = html.split(/(?=<p\b[^>]*>(?:(?!<\/p>)[\s\S])*?data-marker=")/i);
  for (const block of blocks) {
    const heading = block.split('</p>')[0];
    if (!heading.includes(`data-map="${mapId}"`) || !compact(heading).includes(compact(text))) continue;
    const shots = [...block.matchAll(/data-shot="([\w-]+)"/g)].map(m => m[1]);
    if (shots.length) hits.push(shots);
  }
  const id = hits.length === 1 && count === 1 ? hits[0][0] : hits.length === count ? hits[ordinal - 1]?.[0] : null;
  return id ? `app://data/task-shots/${id}.webp` : null;
}
