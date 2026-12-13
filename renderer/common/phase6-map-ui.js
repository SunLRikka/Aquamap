import { isEditableKeyEvent } from './keyboard-input.js';
// UI 数据适配：不依赖主进程或地图全局状态。
import { locationsByMap, mapBringList } from './quest-filter.js';
import { peerColor } from './room.js';

export function safeWikiLink(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function safeWikiImage(value) {
  const remote = safeWikiLink(value);
  if (remote) return remote;
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    // app://data 是离线地图资源域，限制为图片路径。
    if (url.protocol === 'app:' && url.host === 'renderer' && !url.username && !url.password &&
        /^\/(?:guide|(?:mascots|guides)\/[\w-]+)\.(?:png|webp)$/i.test(url.pathname)) return url.href;
    if (url.protocol === 'app:' && url.hostname === 'data' && !url.port && !url.username && !url.password &&
        /\.(?:png|jpe?g|webp|gif|avif)$/i.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

export function appendWikiDetails(card, details, openExternal, openImage, openItem) {
  if (!details || typeof details !== 'object') return;
  const doc = card.ownerDocument;
  const section = doc.createElement('section');
  section.className = 'wiki-details';
  if (typeof details.description === 'string' && details.description.trim()) {
    const description = doc.createElement('div');
    description.className = 'row desc wiki-description';
    description.textContent = details.description;
    section.append(description);
  }
  const images = Array.isArray(details.images) ? details.images : [];
  const urls = new Set([...images, details.imageUrl].map(safeWikiImage).filter(Boolean));
  for (const imageUrl of urls) {
    const image = doc.createElement('img');
    image.className = 'wiki-details-image';
    image.alt = '刷点参考图片';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = imageUrl;
    if (openImage) wireLightboxImage(image, openImage);
    section.append(image);
  }
  if (openItem && Array.isArray(details.items)) {
    const linked = new Set();
    for (const item of details.items) {
      if (!/^[a-f0-9]{24}$/i.test(item?.id) || !item.name || linked.has(item.id)) continue;
      linked.add(item.id);
      const link = doc.createElement('button');
      link.type = 'button';
      link.className = 'wiki-linked-item';
      link.textContent = `${item.name}  ↗`;
      link.title = '查看关联物品';
      link.addEventListener('click', () => openItem(item.id));
      section.append(link);
    }
  }
  for (const [label, raw] of [['中文 Wiki', details.wikiZh], ['英文 Wiki', details.wikiEn]]) {
    const url = safeWikiLink(raw);
    if (!url) continue;
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => openExternal(url));
    section.append(button);
  }
  if (section.childNodes.length) card.append(section);
}

// tarkov.dev 的日夜／等级变体在任务数据里是不同 ID，但本软件共用一张底图。
const QUEST_MAP_ALIASES = {
  '65b8d6f5cdde2479cb2a3125': 'ground-zero', 'ground-zero-21': 'ground-zero',
  '59fc81d786f774390775787e': 'factory', 'night-factory': 'factory',
  '6a294a5b5eb5f9a1700417b7': 'the-lab', 'the-lab-dark': 'the-lab',
};
const MAP_KEYWORDS = {
  'ground-zero': ['中心区', '零号地区', '零号地带'], 'streets-of-tarkov': ['塔科夫街区', '街区'],
  interchange: ['立交桥', '商场'], reserve: ['储备站', '储备基地'], 'the-lab': ['实验室'],
  shoreline: ['海岸线', '海岸'], customs: ['海关'], woods: ['森林'], factory: ['工厂'],
  lighthouse: ['灯塔'], 'the-labyrinth': ['迷宫'], icebreaker: ['破冰船'], terminal: ['码头'],
};

/** 精确地图 ID 优先；别把主图别名误导到共享 key 的活动图。 */
export function createQuestMapResolver(questMaps = {}, available = []) {
  const exact = new Map();
  const aliases = new Map();
  const words = new Map();
  for (const map of [...available, ...Object.entries(questMaps).map(([id, value]) => ({ ...value, id }))]) {
    if (!map?.id) continue;
    exact.set(map.id, map.id);
    const key = map.key || map.normalizedName;
    if (!aliases.has(key) || !String(map.id).startsWith('halloween-')) {
      for (const alias of [key, map.normalizedName, map.name]) if (alias) aliases.set(String(alias).toLowerCase(), map.id);
    }
    if (map.name) words.set(map.name, map.id);
  }
  for (const [key, names] of Object.entries(MAP_KEYWORDS)) {
    const id = aliases.get(key);
    if (id) for (const name of names) if (!words.has(name)) words.set(name, id);
  }
  const resolve = value => {
    if (!value) return null;
    const id = String(value).trim();
    return exact.get(id) || aliases.get((QUEST_MAP_ALIASES[id] || id).toLowerCase()) || null;
  };
  const fromText = text => {
    let remaining = String(text || '');
    const ids = new Set();
    for (const [word, id] of [...words].sort(([a], [b]) => b.length - a.length)) {
      if (remaining.includes(word)) { ids.add(id); remaining = remaining.split(word).join(' '); }
    }
    return [...ids];
  };
  return { resolve, fromText };
}

/** 只在任务前端快照归一化，所有筛选、绘图及目标明细便使用同一套地图 ID。 */
export function normalizeQuestMaps(dump, available) {
  const { resolve, fromText } = createQuestMapResolver(dump.maps, available);
  const canonical = ids => [...new Set((ids || []).map(resolve).filter(Boolean))];
  for (const task of dump.tasks || []) {
    const declaredMaps = canonical(task.maps);
    const taskMaps = new Set(declaredMaps);
    for (const objective of task.objectives || []) {
      if (!objective) continue;
      const maps = new Set(canonical(objective.maps));
      const allPoints = [...(objective.zones || []), ...(objective.spots || [])];
      for (const point of allPoints) {
        const id = resolve(point?.map);
        if (id) { point.map = id; maps.add(id); }
      }
      if (!maps.size) for (const id of fromText(objective.text)) maps.add(id);
      // 无地图的坐标只允许在唯一归属时补全，不能猜测跨图坐标。
      const inferred = maps.size === 1 ? [...maps][0] : !maps.size && declaredMaps.length === 1 ? declaredMaps[0] : null;
      for (const point of allPoints) if (point && !resolve(point.map) && inferred && Number.isFinite(point.x) && Number.isFinite(point.z)) {
        point.map = inferred;
        maps.add(inferred);
      }
      objective.maps = [...maps];
      for (const id of maps) taskMaps.add(id);
    }
    task.maps = [...taskMaps];
  }
  return dump;
}

/** 当前图优先，多图任务仅在当前组出现一次；其它任务可从其关联地图导航。 */
export function groupTasksByMap(tasks, currentMap, { showKill = false } = {}) {
  const current = [], general = [], others = new Map();
  for (const task of tasks || []) {
    const maps = new Set(Array.isArray(task.maps) ? task.maps.filter(Boolean) : []);
    const locations = locationsByMap(task, { showKill });
    for (const location of locations) maps.add(location.mapId);
    if (currentMap && maps.has(currentMap)) {
      current.push(task);
    } else if (!maps.size) {
      general.push(task);
    } else {
      // 单个任务只渲染一行，避免非重绘式更新时重复行的状态不一致。
      // 优先归入实际可定位点最多的地图；没有坐标时用任务声明的首张地图。
      const mapId = locations[0]?.mapId || maps.values().next().value;
      if (!others.has(mapId)) others.set(mapId, []);
      others.get(mapId).push(task);
    }
  }
  return { current, general, others };
}

/** 任务目标归属同时采信声明的地图及实际点位，保留纯文字目标供展开查看。 */
export function questObjectiveModel(task, currentMap) {
  const maps = new Map();
  const ensureMap = (id) => {
    if (!maps.has(id)) maps.set(id, { id, entries: [] });
    return maps.get(id);
  };
  for (const id of Array.isArray(task.maps) ? task.maps : []) if (id) ensureMap(id);
  const entries = (Array.isArray(task.objectives) ? task.objectives : []).flatMap((objective, index) => {
    if (!objective) return [];
    const mapIds = new Set(Array.isArray(objective.maps) ? objective.maps.filter(Boolean) : []);
    const points = [];
    for (const [kind, values] of [['区域', objective.zones], ['刷新点', objective.spots]]) {
      for (const point of Array.isArray(values) ? values : []) {
        if (!point?.map) continue;
        mapIds.add(point.map);
        if (Number.isFinite(point.x) && Number.isFinite(point.z)) points.push({ point, kind });
      }
    }
    const entry = { objective, index, maps: [...mapIds], points };
    for (const id of mapIds) ensureMap(id).entries.push(entry);
    return [entry];
  });
  return {
    entries,
    current: currentMap ? entries.filter(entry => entry.maps.includes(currentMap)) : [],
    maps: [...maps.values()].sort((a, b) => Number(b.id === currentMap) - Number(a.id === currentMap)),
  };
}

/** 地图点可能来自重建后的图层。先认原引用，再在当前图内按唯一标识或坐标找原始目标。 */
export function resolveQuestPoint(model, mapId, hit, kind = null) {
  if (!hit || !mapId || (hit.map && hit.map !== mapId)) return null;
  const candidates = model.entries.flatMap(entry => entry.points.map(({ point, kind }) => ({ entry, point, kind })))
    .filter(candidate => candidate.point.map === mapId && (!kind || candidate.kind === kind));
  const direct = candidates.filter(candidate => candidate.point === hit);
  if (direct.length === 1) return direct[0];
  if (direct.length > 1) return null;
  const ids = [hit.id, hit.markerId].filter(Boolean);
  if (ids.length) {
    const matches = candidates.filter(({ point }) => ids.includes(point.id) || ids.includes(point.markerId));
    if (matches.length === 1) return matches[0];
  }
  if (!Number.isFinite(hit.x) || !Number.isFinite(hit.z)) return null;
  const matches = candidates.filter(({ point }) => Math.hypot(point.x - hit.x, point.z - hit.z) <= 0.01 &&
    ['y', 'top', 'bottom'].every(key => !Number.isFinite(hit[key]) ||
      (Number.isFinite(point[key]) && Math.abs(point[key] - hit[key]) <= 0.01)));
  return matches.length === 1 ? matches[0] : null;
}

/** 当前图的未完成目标直接显示，其他目标按地图独立展开。跨图目标在每个关联图都有入口。 */
export function objectiveMapGroups(model, currentMap, completed, focusedIndex = null) {
  const remaining = model.current.filter(entry => entry.index !== focusedIndex);
  const active = remaining.filter(entry => !completed(entry));
  const current = focusedIndex == null ? active : [];
  const collapsed = [];
  if (focusedIndex != null && active.length) collapsed.push({ mapId: currentMap, entries: active });
  const done = remaining.filter(completed);
  if (done.length) collapsed.push({ mapId: currentMap, completed: true, entries: done });
  for (const map of model.maps) {
    if (map.id !== currentMap && map.entries.length) {
      collapsed.push({ mapId: map.id, entries: map.entries });
    }
  }
  const general = model.entries.filter(entry => !entry.maps.length);
  if (general.length) collapsed.push({ mapId: null, entries: general });
  return { current, collapsed };
}

/** 优先使用明确地图深链和目标原文；长关键词唯一命中才能用于定位。 */
export function matchGuideObjective(model, mapId, text, marker) {
  const entries = model.entries.filter(entry => !mapId || entry.maps.includes(mapId));
  if (marker) {
    const matches = entries.filter(entry => entry.objective.id === marker || entry.points.some(({ point }) =>
      point.id === marker || point.markerId === marker));
    if (matches.length === 1) return matches[0];
  }
  const clean = value => String(value || '').replace(/📍在地图上查看|[\s\p{P}\p{S}]/gu, '').toLowerCase();
  const needle = clean(text);
  if (!needle) return null;
  const scored = entries.map(entry => {
    const name = clean(entry.objective.text);
    if (!name) return { entry, score: 0 };
    if (needle === name) return { entry, score: 1000 + name.length };
    if (Math.min(name.length, needle.length) >= 4 && (needle.includes(name) || name.includes(needle))) return { entry, score: Math.min(name.length, needle.length) + 100 };
    // 攻略标题偶尔省略地图名或改变语序，使用足够长的连续中文字词。
    let common = 0;
    for (let len = Math.min(name.length, needle.length); len >= 4 && !common; len--) {
      for (let i = 0; i + len <= name.length; i++) if (needle.includes(name.slice(i, i + len))) { common = len; break; }
    }
    return { entry, score: common >= 5 && common >= Math.min(name.length, needle.length) * .55 ? common : 0 };
  }).sort((a, b) => b.score - a.score);
  return scored[0]?.score > 0 && scored[0].score > (scored[1]?.score || 0) ? scored[0].entry : null;
}

/** 攻略正文和图片按原先顺序整体归组；切图后当前地图自动在最上方展开。 */
export function groupGuideImages(rich, model, currentMap, mapName, completed, guideMaps, resolver = null, focus = null) {
  const doc = rich.ownerDocument;
  const maps = model.maps;
  const resolve = value => resolver?.resolve(value) || maps.find(map => map.id === value)?.id || null;
  const fromText = text => resolver?.fromText(text) || maps.filter(map => mapName(map.id) && String(text).includes(mapName(map.id))).map(map => map.id);
  const wikiMatches = fromText(guideMaps);
  const fallback = wikiMatches.length === 1 ? wikiMatches[0] : !wikiMatches.length && maps.length === 1 ? maps[0].id : null;
  let context = fallback, entry = null, linkedPoint = null;
  const groups = new Map();
  for (const block of [...rich.children]) {
    const linked = [...block.querySelectorAll('a[data-map]')];
    if (block.matches('a[data-map]')) linked.unshift(block);
    const ids = new Set(linked.map(link => resolve(link.getAttribute('data-map'))).filter(Boolean));
    if (!ids.size && !block.querySelector('img') && !block.matches('img')) for (const id of fromText(block.textContent)) ids.add(id);
    if (ids.size || linked.length) {
      const nextContext = ids.size === 1 ? [...ids][0] : null;
      if (nextContext !== context || linked.length) { entry = null; linkedPoint = null; }
      context = nextContext;
    }
    const mapEntries = maps.find(map => map.id === context)?.entries || [];
    const link = linked.length === 1 ? linked[0] : null;
    let pointMatch = null;
    if (link && context) {
      const marker = link.getAttribute('data-marker');
      const x = link.getAttribute('data-x'), z = link.getAttribute('data-z');
      const coordinates = x != null && z != null && String(x).trim() && String(z).trim();
      const points = mapEntries.flatMap(entry => entry.points.map(({ point }) => ({ entry, point })))
        .filter(({ point }) => point.map === context);
      const byMarker = marker ? points.filter(({ point }) => point.id === marker || point.markerId === marker) : [];
      const byCoords = coordinates ? points.filter(({ point }) => Math.hypot(point.x - Number(x), point.z - Number(z)) <= 1) : [];
      if (byMarker.length === 1) pointMatch = byMarker[0];
      else if (byCoords.length === 1) pointMatch = byCoords[0];
    }
    const matched = pointMatch?.entry || matchGuideObjective(model, context, block.textContent, linked[0]?.getAttribute('data-marker'));
    if (matched) {
      if (entry !== matched) linkedPoint = null;
      entry = matched;
      if (!context && matched.maps.length === 1) context = matched.maps[0];
    }
    // 该图只有一个目标时，地图标题和后续配图有明确归属，即便 Wiki 没有重复目标原文。
    if (focus && !entry && mapEntries.length === 1) entry = mapEntries[0];
    if (pointMatch) linkedPoint = pointMatch.point;
    if (entry) block.dataset.objectiveIndex = String(entry.index);
    if (focus && entry?.index === focus.index && context === focus.mapId && (!linkedPoint || linkedPoint === focus.point)) {
      focus.container.append(block);
      continue;
    }
    const groupedEntries = maps.find(map => map.id === context)?.entries || [];
    const done = entry ? completed(entry) : groupedEntries.length > 0 && groupedEntries.every(completed);
    const key = `${context || ''}:${done ? 'done' : 'other'}`;
    let group = groups.get(key);
    if (!group) {
      group = doc.createElement('details');
      group.className = 'quest-guide-map-group';
      group.dataset.mapId = context || '';
      group.dataset.completed = String(done);
      group.open = Boolean(!focus && context && context === currentMap && !done);
      const summary = doc.createElement('summary');
      summary.textContent = `${context ? mapName(context) : '通用 / 未指定地图'}${done ? ' · 已完成' : ''} · 攻略图文`;
      group.append(summary);
      groups.set(key, group);
    }
    group.append(block);
  }
  const priority = group => group.dataset.mapId === currentMap ? (group.open ? 0 : 1) : group.dataset.mapId ? 2 : 3;
  for (const group of [...groups.values()].sort((a, b) => priority(a) - priority(b))) rich.append(group);
}

/** 仅返回已收录的点位；模糊目标有多个点时不替用户任选。 */
export function guideNavigationTarget(model, mapId, text, marker, coordinates = null) {
  let entry = matchGuideObjective(model, mapId, text, marker);
  const all = model.entries.flatMap(item => item.points.map(({ point }) => ({ entry: item, point })))
    .filter(({ point }) => point.map === mapId);
  const byMarker = marker && all.find(({ point }) => point.id === marker || point.markerId === marker);
  if (byMarker) return { entry: byMarker.entry, point: byMarker.point, points: [byMarker.point] };
  if (coordinates && Number.isFinite(coordinates.x) && Number.isFinite(coordinates.z)) {
    const hits = all.filter(({ point }) => Math.hypot(point.x - coordinates.x, point.z - coordinates.z) <= 1);
    const hit = hits.length === 1 ? hits[0] : null;
    const point = hit?.point || { ...coordinates, map: mapId };
    return { entry: hit?.entry || entry, point, points: [point] };
  }
  // 地图已确认且只有一个实际收录点时，也能从无目标标题的攻略跳转。
  const candidates = (entry ? all.filter(item => item.entry === entry) : all).map(({ point }) => point);
  const point = candidates.length === 1 ? candidates[0] : null;
  if (!entry && point) entry = all.find(item => item.point === point)?.entry || null;
  return { entry, point, points: entry ? candidates : [] };
}

/** 缩略图兼容键盘，阻断外层链接和任务/地图的点击处理。 */
export function wireLightboxImage(image, openImage, caption = image.alt || '参考配图') {
  image.classList.add('lightbox-trigger');
  image.tabIndex = 0;
  image.setAttribute('role', 'button');
  image.setAttribute('aria-label', `放大查看 ${caption}`);
  const activate = event => {
    event.preventDefault();
    event.stopPropagation();
    const src = safeWikiImage(image.currentSrc || image.src);
    if (src) openImage(src, caption, image);
  };
  image.addEventListener('click', activate);
  image.addEventListener('keydown', event => {
    if (isEditableKeyEvent(event)) return;
    if (event.key === 'Enter' || event.key === ' ') activate(event);
  });
}

/** 原生 modal 位于顶层并隔离地图输入；保留旧的 viewer ID 与平移/重置手势。 */
export function bindReferenceViewer() {
  const dialog = document.querySelector('#shot-viewer');
  const viewer = createReferenceLightbox(dialog, dialog.querySelector('#shot-viewer-img'),
    dialog.querySelector('#shot-viewer-caption'), dialog.querySelector('#shot-viewer-close'), window);
  document.addEventListener('mousedown', event => {
    if (event.button !== 1 || dialog.open) return;
    const img = event.target.closest('img.guide-avatar, img[src*="mascots/"], img[src*="cos_"], img[src$="guide.png"], img.trader-portrait');
    if (!img || !img.src) return;
    event.preventDefault();
    event.stopPropagation();
    const custom = getComputedStyle(img).content.match(/^url\(["']?([^"')]+)["']?\)$/)?.[1];
    viewer.open(custom || img.currentSrc || img.src, img.alt || '林瞳阳', img);
  }, true);
  return viewer;
}

export function createReferenceLightbox(dialog, image, caption, closeButton, win) {
  let scale = 1, tx = 0, ty = 0, drag = null, trigger = null;
  const apply = () => { image.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`; };
  const reset = () => { scale = 1; tx = ty = 0; apply(); };
  const zoom = factor => { scale = Math.max(0.4, Math.min(8, scale * factor)); apply(); };
  const endDrag = () => {
    if (drag && image.hasPointerCapture(drag.id)) image.releasePointerCapture(drag.id);
    drag = null;
    image.classList.remove('dragging');
  };
  const close = () => {
    if (!dialog.open) return;
    endDrag();
    dialog.close();
    dialog.classList.add('hidden');
    image.removeAttribute('src');
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = null;
  };
  const open = (src, text, source) => {
    const url = safeWikiImage(src);
    if (!url) return;
    endDrag();
    reset();
    trigger = source || dialog.ownerDocument.activeElement;
    image.referrerPolicy = 'no-referrer';
    image.src = url;
    image.alt = text || '参考配图';
    caption.textContent = text || '';
    dialog.classList.remove('hidden');
    if (!dialog.open) dialog.showModal();
    closeButton.focus({ preventScroll: true });
  };
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('click', event => {
    event.stopPropagation();
    if (event.target === dialog) close();
  });
  closeButton.addEventListener('click', close);
  dialog.addEventListener('wheel', event => {
    event.preventDefault(); event.stopPropagation();
    if (event.deltaY) zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mousemove', 'mouseup', 'dblclick']) {
    dialog.addEventListener(type, event => event.stopPropagation());
  }
  dialog.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); });
  image.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX - tx, y: event.clientY - ty };
    image.setPointerCapture(event.pointerId);
    image.classList.add('dragging');
  });
  image.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    tx = event.clientX - drag.x; ty = event.clientY - drag.y; apply();
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) image.addEventListener(name, endDrag);
  image.addEventListener('dblclick', event => { event.stopPropagation(); reset(); });
  // 地图有 window capture 热键；在 modal 打开期间直接处理按键，确保 Escape 只关最上层。
  const consumedKeys = new Set();
  win.addEventListener('keydown', event => {
    if (isEditableKeyEvent(event)) return;
    if (!dialog.open && !consumedKeys.has(event.key)) return;
    event.stopImmediatePropagation();
    consumedKeys.add(event.key);
    if (!dialog.open) { event.preventDefault(); return; }
    if (event.key === 'Tab') { event.preventDefault(); closeButton.focus(); return; }
    event.preventDefault();
    switch (event.key) {
      case 'Escape': case 'Enter': case ' ': close(); break;
      case '+': case '=': zoom(1.15); break;
      case '-': zoom(1 / 1.15); break;
      case '0': reset(); break;
      case 'ArrowLeft': tx -= 40; apply(); break;
      case 'ArrowRight': tx += 40; apply(); break;
      case 'ArrowUp': ty -= 40; apply(); break;
      case 'ArrowDown': ty += 40; apply(); break;
    }
  }, true);
  win.addEventListener('keyup', event => {
    if (isEditableKeyEvent(event)) { consumedKeys.delete(event.key); return; }
    const consumed = consumedKeys.delete(event.key);
    if (dialog.open || consumed) event.stopImmediatePropagation();
  }, true);
  win.addEventListener('blur', () => consumedKeys.clear());
  return { open, close };
}

/** 同一任务在当前地图的真实携带数及全任务数，统一使用汇总算法（含跨图目标及带入提醒）。 */
export function taskCarryForMap(task, mapId, opts = {}) {
  const total = mapBringList([task], mapId, { ...opts, allMaps: true });
  const local = mapBringList([task], mapId, opts);
  const localCounts = new Map(local.items.map(i => [`${i.id}|${i.alt}`, i.count]));
  const items = total.items.map(i => ({ ...i, total: i.count, count: localCounts.get(`${i.id}|${i.alt}`) || 0 }));
  return { keys: total.keys, items, empty: total.empty, mapId };
}

export const TEAM_EXTRACT_COLOR = '#00ff00';
export const SELF_MEMBER_COLOR = '#22d3ee';

export function memberColorValue(value) {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) return null;
  const color = value.toLowerCase();
  return color === TEAM_EXTRACT_COLOR ? null : color;
}

export function effectiveMemberColor(peer, overrides) {
  return memberColorValue(Object.hasOwn(overrides || {}, peer.id) ? overrides[peer.id] : null)
    || memberColorValue(peer.memberColor) || peerColor(peer.id);
}

/** mergeExtractFactions keeps one display ID even if the two factions use different IDs. */
export function extractMarkerIds(extract, originals) {
  if (!extract.mergedFactions) return [extract.id];
  const own = originals.find(item => item.id === extract.id && item.name === extract.name && item.position);
  if (!own) return [extract.id];
  const partner = originals.find(item => item !== own && item.id && item.name === extract.name && item.position
    && Math.abs((item.position.x + own.position.x) / 2 - extract.position.x) < 0.001
    && Math.abs((item.position.z + own.position.z) / 2 - extract.position.z) < 0.001);
  return partner ? [extract.id, partner.id] : [extract.id];
}

export function raidExtractStatuses(raid, mapId) {
  if (!mapId || raid?.mapId !== mapId || !Array.isArray(raid.entries)) return null;
  return new Map(raid.entries.filter(entry => entry?.id).map(entry => [entry.id, entry.status]));
}

export function raidExtractStatus(statuses, ids) {
  if (!statuses) return null;
  return ['available', 'conditional', 'unavailable'].find(status => ids.some(id => statuses.get(id) === status)) || 'absent';
}

export function extractHighlight(statuses, ids, peers, mapId, selfColor) {
  const status = raidExtractStatus(statuses, ids);
  const owners = [];
  if (status === 'available') owners.push({ name: '我', color: selfColor });
  for (const peer of peers) {
    if ((peer.map || peer.pos?.map) !== mapId || !Array.isArray(peer.extracts)) continue;
    if (ids.some(id => peer.extracts.includes(id))) owners.push({ name: peer.nick || '队友', color: effectiveMemberColor(peer) });
  }
  const team = status === 'available' && peers.length > 0 && owners.length === peers.length + 1;
  return { status, owners, team };
}

/** 同组备选钥匙只列一次，消耗品依然按各自的任务数量计算。 */
export function memberCarryForMap(tasks, mapId, members, opts) {
  const sharedKeys = new Map();
  const lists = members.map(member => {
    const bring = mapBringList(tasks, mapId, { ...opts, ...member.options });
    for (const key of bring.keys) {
      const sig = [...key.ids].sort().join('|');
      const shared = sharedKeys.get(sig);
      if (!shared) {
        sharedKeys.set(sig, { ...key, taskIds: [...key.taskIds], tasks: [...key.tasks] });
      } else {
        shared.taskIds = [...new Set([...shared.taskIds, ...key.taskIds])];
        shared.tasks = [...new Set([...shared.tasks, ...key.tasks])];
      }
    }
    return { ...member, bring };
  });
  return { members: lists, keys: [...sharedKeys.values()].sort((a, b) => a.names[0].localeCompare(b.names[0], 'zh')) };
}
