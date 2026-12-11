import { CALLOUT_STORAGE, LOCAL_CALLOUT_MAX, ROOM_CALLOUT_MAX, normalizeLocalCallout, readLocalCallouts, roomCalloutScope, shareSavedHostCallouts, visibleCallouts } from './map-callouts.js';

export function bindMapCallouts({ view, getRoom, showHostCallouts, send }) {
  const get = id => document.getElementById(id);
  const button = get('btn-map-callout');
  const dialog = get('callout-dialog');
  const input = get('callout-name');
  const hint = get('callout-hint');
  const save = get('callout-save');
  const remove = get('callout-delete');
  const share = get('callout-share');
  const unshare = get('callout-unshare');
  const menu = get('callout-menu');
  const contextAdd = get('callout-menu-add');
  const contextPin = get('callout-menu-pin');
  let context = null;
  let local = readLocalCallouts(localStorage);
  let editing = null;
  let loadedMap = null;
  let sharedScope = null;

  function stopPicking() {
    view.onCalloutPoint = null;
    view.el.classList.remove('callout-picking');
    button.setAttribute('aria-pressed', 'false');
    button.textContent = '＋报点';
  }

  function edit(entry) {
    stopPicking();
    const room = getRoom();
    const scope = roomCalloutScope(room);
    editing = { entry, scope, shared: !!scope && room.callouts.some(item => item.id === entry.id) };
    input.value = entry.name || '';
    input.readOnly = entry.origin === 'host';
    save.hidden = input.readOnly;
    remove.hidden = entry.origin !== 'local';
    share.hidden = !scope || input.readOnly;
    unshare.hidden = !editing.shared;
    save.textContent = scope ? '保存并同步' : '保存到本地';
    remove.textContent = entry.target ? '恢复默认' : '删除本地报点';
    hint.textContent = input.readOnly ? '房主共享报点。' : scope
      ? '当前房间的队友将收到这次更改。' : '保存在本机。';
    if (!dialog.open) dialog.showModal();
    if (!input.readOnly) input.focus();
  }

  function sync(room = getRoom()) {
    const map = view.detail?.id;
    if (map !== loadedMap) {
      menu.hidePopover();
      stopPicking();
      if (dialog.open) dialog.close();
      loadedMap = map;
    }
    const scope = roomCalloutScope(room);
    if (scope !== sharedScope) {
      sharedScope = scope;
      if (scope) void shareSavedHostCallouts({ scope, ids: local.map(entry => entry.id), getRoom,
        findLocal: id => local.find(entry => entry.id === id), send });
    }
    button.disabled = !map;
    view.setCallouts(visibleCallouts(local, room, map, showHostCallouts()));
    if (!dialog.open || !editing?.scope || editing.scope === roomCalloutScope(room)) return;
    share.hidden = true;
    unshare.hidden = true;
    save.textContent = '保存到本地';
    hint.textContent = '房间连接已变更。这次只保存到本地。';
  }

  function persist(nextEntry, deleteId = null) {
    try {
      const recent = readLocalCallouts(localStorage);
      const amended = recent.filter(entry => entry.id !== (nextEntry?.id || deleteId));
      if (nextEntry) amended.push(nextEntry);
      if (amended.length > LOCAL_CALLOUT_MAX) {
        hint.textContent = `本地报点已达 ${LOCAL_CALLOUT_MAX} 个。`;
        return false;
      }
      localStorage.setItem(CALLOUT_STORAGE, JSON.stringify(amended));
      local = amended;
      sync();
      return true;
    } catch {
      hint.textContent = '无法写入本地报点。';
      return false;
    }
  }

  function editedEntry() {
    const value = editing && normalizeLocalCallout({ ...editing.entry, name: input.value });
    if (!value) hint.textContent = '请输入 1 至 32 个字符。';
    return value;
  }

  async function submitRoom(removeShared) {
    const current = editing;
    const room = getRoom();
    if (!current?.scope || current.scope !== roomCalloutScope(room)) {
      hint.textContent = '房间连接已变更，请重新打开报点。';
      return;
    }
    const entry = removeShared ? current.entry : editedEntry();
    if (!entry) return;
    if (!removeShared && room.callouts.length >= ROOM_CALLOUT_MAX && !room.callouts.some(item => item.id === entry.id)) {
      hint.textContent = `当前房间已共享 ${ROOM_CALLOUT_MAX} 个报点。`;
      return;
    }
    if (!removeShared && !persist(entry)) return;
    const request = removeShared ? { op: 'del', id: entry.id } : { op: 'set', callout: entry };
    share.disabled = unshare.disabled = true;
    try {
      const sent = await send(current.scope, request);
      if (editing !== current || !dialog.open) return;
      if (!sent) hint.textContent = '房间报点发送失败。';
      else dialog.close();
    } catch {
      if (editing === current) hint.textContent = '房间报点发送失败。';
    } finally {
      share.disabled = unshare.disabled = false;
    }
  }

  button.addEventListener('click', () => {
    if (view.onCalloutPoint) return stopPicking();
    if (!view.detail) return;
    context = null;
    menu.hidePopover();
    view.setDrawMode(null);
    view.cancelRouteStartPick('callout');
    view.onCalloutPoint = point => {
      if (!point) {
        button.textContent = '请点当前楼层内';
        return;
      }
      edit({ ...point, id: crypto.randomUUID(), origin: 'new' });
    };
    button.setAttribute('aria-pressed', 'true');
    button.textContent = '点击地图取点';
    button.blur();
    view.el.classList.add('callout-picking');
  });
  view.onCalloutContext = value => {
    const { point, marker, x, y, hasPin } = value;
    if (!point && !hasPin) return;
    stopPicking();
    context = value;
    contextAdd.hidden = !point;
    contextAdd.textContent = marker?.landmarkKey ? '自定义别名' : marker?.callout ? '编辑报点' : '添加自定义地名';
    contextPin.hidden = !hasPin;
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.showPopover();
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(0, Math.min(x, innerWidth - bounds.width))}px`;
    menu.style.top = `${Math.max(0, Math.min(y, innerHeight - bounds.height))}px`;
    (point ? contextAdd : contextPin).focus();
  };
  contextAdd.addEventListener('click', () => {
    const { point, marker } = context || {};
    menu.hidePopover();
    if (!point) return;
    if (marker?.callout && (!marker.landmarkKey || marker.callout.origin === 'local' || roomCalloutScope(getRoom()))) return edit(marker.callout);
    if (marker?.landmarkKey) {
      const target = marker.landmarkKey;
      return edit({ ...point, target, id: `${point.map.slice(0, 22)}-${target}`, x: marker.x, y: marker.y, z: marker.z,
        name: marker.defaultName, origin: 'new' });
    }
    edit({ ...point, id: crypto.randomUUID(), origin: 'new' });
  });
  contextPin.addEventListener('click', () => { menu.hidePopover(); view.popRightPin(); });
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && view.onCalloutPoint) stopPicking();
  });
  window.addEventListener('storage', e => {
    if (e.key !== CALLOUT_STORAGE && e.key !== null) return;
    local = readLocalCallouts(localStorage);
    sync();
  });
  get('callout-form').addEventListener('submit', e => {
    e.preventDefault();
    if (!editing || input.readOnly || share.disabled) return;
    if (editing.scope && editing.scope === roomCalloutScope(getRoom())) {
      void submitRoom(false);
      return;
    }
    const entry = editedEntry();
    if (entry && persist(entry)) dialog.close();
  });
  remove.addEventListener('click', () => {
    if (editing?.entry.origin !== 'local' || share.disabled || !persist(null, editing.entry.id)) return;
    if (editing.shared && editing.scope && editing.scope === roomCalloutScope(getRoom())) void submitRoom(true);
    else dialog.close();
  });
  share.addEventListener('click', () => { if (editing?.entry.origin !== 'host') void submitRoom(false); });
  unshare.addEventListener('click', () => { void submitRoom(true); });
  get('callout-close').addEventListener('click', () => dialog.close());
  return { edit, sync };
}
