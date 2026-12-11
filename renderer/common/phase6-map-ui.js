import { isEditableKeyEvent } from './keyboard-input.js';
// UI 数据适配：不依赖主进程或地图全局状态。
import { locationsByMap } from './quest-filter.js';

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
    if (url.protocol === 'app:' && url.hostname === 'data' && !url.port && !url.username && !url.password &&
        /\.(?:png|jpe?g|webp|gif|avif)$/i.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

export function appendWikiDetails(card, details, openExternal, openImage) {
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
  const imageUrl = safeWikiImage(details.imageUrl);
  if (imageUrl) {
    const image = doc.createElement('img');
    image.className = 'wiki-details-image';
    image.alt = '刷点参考图片';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = imageUrl;
    if (openImage) wireLightboxImage(image, openImage);
    section.append(image);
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
  const entries = (Array.isArray(task.objectives) ? task.objectives : []).filter(Boolean).map((objective, index) => {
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
    return entry;
  });
  return {
    entries,
    current: currentMap ? entries.filter(entry => entry.maps.includes(currentMap)) : [],
    maps: [...maps.values()],
  };
}

/** 当前图的未完成目标直接显示，其他目标按地图独立展开。跨图目标在每个关联图都有入口。 */
export function objectiveMapGroups(model, currentMap, completed) {
  const current = model.current.filter(entry => !completed(entry));
  const collapsed = [];
  const done = model.current.filter(completed);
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

/** 只使用已有的截图深链、文字地图名及单图任务归属，避免将无归属配图误归当前图。 */
export function groupGuideImages(rich, model, currentMap, mapName, completed, guideMaps) {
  const doc = rich.ownerDocument;
  const maps = model.maps;
  const wikiNames = String(guideMaps || '').split(/[、,，/]/).map(name => name.trim());
  const wikiMatches = maps.filter(map => wikiNames.includes(mapName(map.id)));
  const fallback = wikiMatches.length === 1 ? wikiMatches[0].id : maps.length === 1 ? maps[0].id : null;
  let context = fallback;
  let entry = null;
  const groups = new Map();
  // 保留原段落和图文关系。同一个地图内各配图按原顺序排列，纯攻略文字仍可直接阅读。
  for (const block of [...rich.children]) {
    const linked = [...block.querySelectorAll('a[data-map]')];
    if (block.matches('a[data-map]')) linked.unshift(block);
    const ids = new Set(linked.map(link => link.getAttribute('data-map')));
    // 文字标题也可能明确地图。仅唯一命中时才更新上下文。
    if (!ids.size && !block.querySelector('img') && !block.matches('img')) {
      const names = new Set(maps.filter(map => block.textContent.includes(mapName(map.id))).map(map => map.id));
      if (names.size === 1) ids.add([...names][0]);
    }
    if (ids.size) {
      context = ids.size === 1 ? [...ids][0] : null;
      entry = null;
    }
    // 少数攻略的标题直接使用目标原文，能精确区分同图多个目标。
    const candidates = model.entries.filter(item => item.maps.includes(context) && item.objective.text &&
      block.textContent.trim() === item.objective.text.trim());
    if (candidates.length === 1) entry = candidates[0];
    if (!block.matches('img') && !block.querySelector('img')) continue;
    const mapEntries = maps.find(map => map.id === context)?.entries || [];
    const done = entry ? completed(entry) : mapEntries.length > 0 && mapEntries.every(completed);
    if (context === currentMap && context && !done) continue;
    const key = `${context || ''}:${done ? 'done' : 'other'}`;
    let group = groups.get(key);
    if (!group) {
      group = doc.createElement('details');
      group.className = 'quest-guide-map-group';
      group.dataset.mapId = context || '';
      const summary = doc.createElement('summary');
      summary.textContent = `${context ? mapName(context) : '通用 / 未指定地图'}${done ? ' · 已完成' : ''} · 攻略图`;
      group.append(summary);
      rich.insertBefore(group, block);
      groups.set(key, group);
    }
    group.append(block);
  }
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
