import { QUEST_MODES } from './quest-progress.js';

const labels = { regular: 'PVP', pve: 'PVE', pvps: 'PVPS' };
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const isStock = (v) => v && isCount(v.total) && isCount(v.fir) && v.fir <= v.total;

// 主地图和独立大地图各有一份。只从专用 IPC 取库存，另一窗口的修改也由主进程确认。
export function createQuestInventory(doc, api) {
  let mode = null;
  let generation = 0;
  let disposed = false;
  const panels = new WeakMap();
  const writes = new Map(); // 每个 mode/itemId 的最后一笔操作；保留连击顺序

  function el(tag, cls, text) {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function mountedPanels() {
    return Array.from(doc.querySelectorAll('.quest-inventory'), (host) => panels.get(host)).filter(Boolean);
  }

  function create(questId) {
    const host = el('section', 'quest-inventory');
    const title = el('h5', 'qi-title');
    const list = el('div', 'qi-list');
    const status = el('div', 'qi-status');
    status.setAttribute('role', 'status');
    const retry = el('button', 'qi-retry', '重新读取');
    retry.type = 'button';
    const p = { host, questId, title, list, status, retry, rows: new Map(), request: 0, queued: false };
    retry.addEventListener('click', (e) => { e.stopPropagation(); readSoon(p); });
    host.append(title, status, retry, list);
    panels.set(host, p);
    reset(p);
    return host;
  }

  function reset(p) {
    p.rows.clear();
    p.list.replaceChildren();
    p.loaded = false;
    p.readFailed = false;
    p.writeError = '';
    p.retry.hidden = true;
    p.host.hidden = false;
    p.title.textContent = mode ? `物品需求 · ${labels[mode]}` : '物品需求';
    p.status.textContent = mode ? '正在读取库存…' : '等待游戏模式…';
    readSoon(p);
  }

  function setMode(value) {
    const next = QUEST_MODES.includes(value) ? value : null;
    if (next === mode) return;
    mode = next;
    generation++;
    mountedPanels().forEach(reset);
  }

  function addRow(p, item) {
    const row = el('div', 'qi-item');
    const name = el('button', 'qi-name quest-item-link');
    name.type = 'button';
    name.title = '在物品资料库打开';
    name.addEventListener('click', e => { e.stopPropagation(); api.openLibrary?.({ tab: 'items', id: item.itemId }); });
    const counts = el('span', 'qi-counts');
    const stock = el('span', 'qi-stock');
    const controls = el('div', 'qi-controls');
    function button(delta, basis, label) {
      const btn = el('button', 'qi-adjust', label);
      btn.type = 'button';
      btn.setAttribute('aria-label', `${item.name} ${label}`);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.isConnected && !btn.disabled) adjust(p, item.itemId, delta, basis);
      });
      return btn;
    }
    const minus = button(-1, 'total', '总−1');
    const plus = button(1, 'total', '总+1');
    const firMinus = button(-1, 'fir', '√−1');
    const firPlus = button(1, 'fir', '√+1');
    controls.setAttribute('style', 'display:grid;grid-template-columns:repeat(2,auto)');
    controls.append(minus, plus, firMinus, firPlus);
    row.append(name, counts, stock, controls);
    return { row, name, counts, stock, minus, plus, firMinus, firPlus };
  }

  function render(p, items) {
    const rows = new Map();
    for (const item of items) {
      const r = p.rows.get(item.itemId) || addRow(p, item);
      r.name.textContent = item.name;
      r.counts.textContent = `本任务需 ${item.questCount} · 总需 ${item.totalRequired} · 带√需 ${item.firRequired}`;
      r.stock.textContent = `持有 ${item.total} · 带√ ${item.fir} · 还缺 ${item.remaining}（√ ${item.firRemaining}）${item.remaining === 0 ? ' · 已集齐' : ''}`;
      r.row.classList.toggle('qi-complete', item.remaining === 0);
      r.plus.disabled = r.firPlus.disabled = false;
      r.minus.disabled = item.total === 0 && !writes.has(`${mode}:${item.itemId}`);
      r.firMinus.disabled = item.fir === 0 && !writes.has(`${mode}:${item.itemId}`);
      rows.set(item.itemId, r);
    }
    // 同一批物品调数量时保留原按钮、键盘焦点和滚动位置（收藏家有几十行）。
    const nodes = Array.from(rows.values(), (r) => r.row);
    if (p.list.children.length !== nodes.length || nodes.some((node, i) => node !== p.list.children[i])) {
      p.list.replaceChildren(...nodes);
    }
    p.rows = rows;
    p.loaded = true;
    p.readFailed = false;
    p.host.hidden = rows.size === 0;
    p.status.textContent = p.writeError;
    p.retry.hidden = true;
  }

  function readSoon(p) {
    p.request++;
    if (p.queued) return;
    p.queued = true;
    queueMicrotask(async () => {
      p.queued = false;
      if (disposed || !mode || !p.host.isConnected) return;
      const request = p.request;
      const readMode = mode;
      const at = generation;
      const current = () => !disposed && p.host.isConnected && p.request === request && generation === at;
      try {
        const data = await api.questInventoryQuest({ mode: readMode, questId: p.questId });
        if (!current()) return;
        if (data?.mode !== readMode || data.questId !== p.questId || !Array.isArray(data.items) ||
            !data.items.every((i) => i && typeof i.itemId === 'string' && typeof i.name === 'string' &&
              isStock(i) && [i.questCount, i.totalRequired, i.firRequired, i.remaining, i.firRemaining].every(isCount))) throw new Error('invalid inventory');
        render(p, data.items);
      } catch {
        if (!current()) return;
        p.host.hidden = false;
        p.readFailed = true;
        // 上次读到的数值可能已经失效，恢复权威库存后再允许修改。
        for (const row of p.rows.values()) row.minus.disabled = row.plus.disabled = row.firMinus.disabled = row.firPlus.disabled = true;
        p.status.textContent = [p.writeError, '库存读取失败，请重新读取。'].filter(Boolean).join(' ');
        p.retry.hidden = false;
      }
    });
  }

  // changed 与 adjust 应答都可能到达。协议没有修订号，以最新查询为准，旧应答不会倒灌持有量。
  function changed(message) {
    if (!message || message.mode !== mode || typeof message.itemId !== 'string' || !isStock(message)) return;
    for (const p of mountedPanels()) if (!p.loaded || p.rows.has(message.itemId)) readSoon(p);
  }

  function adjust(p, itemId, delta, basis) {
    if (disposed || !mode || p.readFailed) return;
    const writeMode = mode;
    const at = generation;
    const key = `${writeMode}:${itemId}`;
    const prior = writes.get(key) || Promise.resolve();
    p.writeError = '';
    p.status.textContent = '';
    const operation = prior.then(async () => {
      try {
        if (disposed || generation !== at) return;
        const result = await api.questInventoryAdjust({ mode: writeMode, itemId, delta, basis });
        if (result?.mode !== writeMode || result.itemId !== itemId || !isStock(result)) throw new Error('invalid adjustment');
        changed(result);
      } catch {
        if (!disposed && mode === writeMode) {
          if (generation === at && p.host.isConnected) {
            p.writeError = '库存修改未确认，请核对数量后重试。';
            p.status.textContent = p.writeError;
          }
          // 操作没有自动重试。重新读取权威数量也涵盖应答途中断开的情形。
          for (const panel of mountedPanels()) if (!panel.loaded || panel.rows.has(itemId)) readSoon(panel);
        }
      } finally {
        if (writes.get(key) === operation) {
          writes.delete(key);
          if (!disposed && mode === writeMode) {
            for (const panel of mountedPanels()) if (!panel.loaded || panel.rows.has(itemId)) readSoon(panel);
          }
        }
      }
    });
    writes.set(key, operation);
    // 允许持有量为零时连续点 +1、−1；主进程会按序处理。
    if (delta === 1) {
      const row = p.rows.get(itemId);
      row.minus.disabled = false;
      if (basis === 'fir') row.firMinus.disabled = false;
    }
  }

  const unsubscribe = api.onQuestInventoryChanged(changed);
  function dispose() {
    disposed = true;
    generation++;
    unsubscribe();
  }
  return { create, setMode, dispose };
}
