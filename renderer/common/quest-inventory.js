import { QUEST_MODES } from './quest-progress.js';

const labels = { regular: 'PVP', pve: 'PVE', pvps: 'PVPS' };
const progressLabels = { all: '全部进度', collecting: '待收集', ready: '可提交', submitted: '已交' };
const rubles = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const isStock = (v) => v && isCount(v.total) && isCount(v.fir) && v.fir <= v.total;
const isPrice = value => Number.isFinite(value) && value >= 0;
const isIcon = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]*\.(?:webp|png|jpe?g)$/i.test(value);
const rowKey = item => typeof item.key === 'string' && item.key ? item.key : item.itemId;
const searchText = value => value.normalize('NFKC').toLowerCase();

// 主地图和独立大地图各有一份。库存改动由主进程确认。
export function createQuestInventory(doc, api, { canSubmit, setSubmitted } = {}) {
  let mode = null;
  let generation = 0;
  let disposed = false;
  const panels = new WeakMap();
  const writes = new Map(); // 每个 mode/itemId 的最后一笔操作，保留连击顺序。
  const submissions = new Map();

  function el(tag, cls, text) {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function mountedPanels() {
    return Array.from(doc.querySelectorAll('.quest-inventory'), host => panels.get(host)).filter(Boolean);
  }

  function create(questId, { onRows } = {}) {
    const host = el('section', 'quest-inventory');
    const title = el('h5', 'qi-title');
    const status = el('div', 'qi-status');
    status.setAttribute('role', 'status');
    const retry = el('button', 'qi-retry', '重新读取');
    retry.type = 'button';
    const filters = el('div', 'qi-filters');
    const search = el('input', 'qi-search');
    search.type = 'search';
    search.placeholder = '搜索物品';
    search.setAttribute('aria-label', '搜索需求物品');
    const filter = el('select', 'qi-filter');
    filter.setAttribute('aria-label', '按需求进度筛选');
    for (const [value, label] of Object.entries(progressLabels)) {
      const option = el('option', '', label);
      option.value = value;
      filter.append(option);
    }
    filter.value = 'all';
    filters.append(search, filter);
    const list = el('div', 'qi-list');
    const noMatches = el('p', 'qi-no-matches', '没有符合筛选条件的物品');
    const purchases = el('details', 'qi-purchases');
    const purchaseTitle = el('summary', 'qi-purchase-title');
    const purchaseList = el('ul', 'qi-purchase-list');
    purchases.append(purchaseTitle, purchaseList);

    const p = { host, questId, onRows, title, status, retry, filters, search, filter, list, noMatches,
      purchases, purchaseTitle, purchaseList, rows: new Map(), request: 0, queued: false };
    retry.addEventListener('click', e => { e.stopPropagation(); readSoon(p); });
    search.addEventListener('input', () => applyFilters(p));
    filter.addEventListener('change', () => applyFilters(p));
    host.append(title, status, retry, filters, list, noMatches, purchases);
    panels.set(host, p);
    reset(p);
    return host;
  }

  function reset(p) {
    p.rows.clear();
    p.list.replaceChildren();
    p.purchaseList.replaceChildren();
    p.purchases.hidden = p.filters.hidden = p.noMatches.hidden = true;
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

  function refresh() {
    if (!disposed) mountedPanels().forEach(readSoon);
  }

  function addRow(p, item) {
    const row = el('div', 'qi-item');
    const heading = el('div', 'qi-heading');
    const icon = el('img', 'qi-icon');
    icon.alt = '';
    icon.loading = 'lazy';
    icon.addEventListener('error', () => { icon.hidden = true; });
    const name = el('button', 'qi-name quest-item-link');
    name.type = 'button';
    name.title = '在物品资料库打开';
    name.addEventListener('click', e => { e.stopPropagation(); api.openLibrary?.({ tab: 'items', id: item.itemId }); });
    const progress = el('span', 'qi-progress');
    heading.append(icon, name);
    const countLine = el('div', 'qi-count-line');
    const counts = el('span', 'qi-counts');
    countLine.append(counts, progress);
    const stock = el('span', 'qi-stock');
    const controls = el('div', 'qi-controls');

    function stepper(basis, label) {
      const group = el('div', 'qi-stepper');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `${item.name} · ${label}`);
      function button(delta, symbol) {
        const btn = el('button', 'qi-adjust', symbol);
        btn.type = 'button';
        btn.setAttribute('aria-label', `${item.name} · ${label} ${symbol}1`);
        btn.addEventListener('click', e => {
          e.stopPropagation();
          if (btn.isConnected && !btn.disabled) adjust(p, item.itemId, delta, basis);
        });
        return btn;
      }
      const minus = button(-1, '−');
      const plus = button(1, '+');
      const value = el('span', 'qi-stepper-value');
      group.append(el('span', 'qi-stepper-label', label), minus, value, plus);
      controls.append(group);
      return { minus, plus, value };
    }
    const fir = stepper('fir', '带√');
    const nonFir = stepper('nonFir', '不带√');
    const submitLabel = el('label', 'qi-submit');
    const checkbox = el('input', 'qi-submitted');
    checkbox.type = 'checkbox';
    submitLabel.append(checkbox, el('span', '', '已交'));
    const partial = el('div', 'qi-stepper qi-partial');
    partial.hidden = true;
    partial.setAttribute('role', 'group');
    partial.setAttribute('aria-label', String(item.name) + ' · 按件上交');
    const decrement = el('button', 'qi-adjust qi-partial-minus', '−');
    const increment = el('button', 'qi-adjust qi-partial-plus', '+');
    decrement.type = increment.type = 'button';
    decrement.setAttribute('aria-label', String(item.name) + ' · 撤回一件');
    increment.setAttribute('aria-label', String(item.name) + ' · 上交一件');
    const partialValue = el('input', 'qi-partial-value');
    partialValue.type = 'number';
    partialValue.min = '0';
    partialValue.step = '1';
    partialValue.setAttribute('aria-label', `${item.name} · 已交数量`);
    const partialTotal = el('span', 'qi-partial-total');
    partial.append(el('span', 'qi-stepper-label', '已交'), decrement, partialValue, partialTotal, increment);
    controls.append(submitLabel, partial);
    row.append(heading, countLine, stock, controls);
    const r = { row, name, icon, counts, stock, progress, submitLabel, checkbox, partial, partialValue, partialTotal, decrement, increment, item, iconFile: undefined,
      minus: nonFir.minus, plus: nonFir.plus, nonFirValue: nonFir.value,
      firMinus: fir.minus, firPlus: fir.plus, firValue: fir.value };
    checkbox.addEventListener('change', e => { e.stopPropagation(); void submit(p, r, checkbox.checked); });
    partialValue.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); partialValue.blur(); }
    });
    partialValue.addEventListener('change', event => {
      event.stopPropagation();
      if (partialValue.disabled) return;
      const n = partialValue.valueAsNumber;
      if (!isCount(n) || n > r.item.questCount) {
        partialValue.value = String(r.item.submittedCount);
        p.status.textContent = `请输入 0 到 ${r.item.questCount} 之间的整数`;
        return;
      }
      void submit(p, r, n);
    });
    for (const [button, delta] of [[decrement, -1], [increment, 1]]) {
      button.addEventListener('click', event => {
        event.stopPropagation();
        if (!button.disabled) void submit(p, r, r.item.submittedCount + delta);
      });
    }
    return r;
  }

  function applyFilters(p) {
    const query = searchText(p.search.value || '').trim();
    let visible = 0;
    for (const r of p.rows.values()) {
      const item = r.item;
      const searchMatch = !query || searchText(item.name).includes(query) || searchText(item.itemId).includes(query);
      r.row.hidden = !searchMatch || (p.filter.value !== 'all' && r.state !== p.filter.value);
      if (!r.row.hidden) visible++;
    }
    p.filters.hidden = p.rows.size === 0;
    p.noMatches.hidden = p.rows.size === 0 || visible > 0;
  }

  function renderPurchases(p, purchases) {
    const groups = Array.isArray(purchases?.groups) ? purchases.groups.filter(group =>
      isCount(group?.count) && group.count > 0 && Array.isArray(group.options) && group.options.length) : [];
    p.purchases.hidden = groups.length === 0;
    const nodes = [];
    let total = 0;
    let quoted = 0;
    for (const { count, options } of groups) {
      const row = el('li', 'qi-purchase-group');
      let best = Infinity;
      const alternatives = options.map(option => {
        const label = option?.name || option?.itemId || '物品';
        if (!isPrice(option?.unitPrice)) return `${label}（单价未知）`;
        best = Math.min(best, option.unitPrice);
        return `${label}（₽${rubles.format(option.unitPrice)}/件）`;
      });
      const subtotal = best * count;
      const priceText = isPrice(subtotal) ? `₽${rubles.format(subtotal)}` : '暂无报价';
      row.append(el('span', 'qi-purchase-total', `×${count} · ${priceText}`),
        el('span', 'qi-purchase-options', alternatives.join(' / ')));
      nodes.push(row);
      if (isPrice(subtotal)) {
        total += subtotal;
        quoted++;
      }
    }
    const unknown = groups.length - quoted;
    const estimate = quoted ? `₽${rubles.format(total)}` : '暂无报价';
    p.purchaseTitle.textContent = `需求物资市值 · ${estimate}${quoted && unknown ? `（另有 ${unknown} 组未报价）` : ''}`;
    p.purchaseList.replaceChildren(...nodes);
  }

  function render(p, items, purchases) {
    const rows = new Map();
    for (const item of items) {
      const key = rowKey(item);
      const previous = p.rows.get(key);
      const r = previous?.item.itemId === item.itemId ? previous : addRow(p, item);
      r.item = item;
      r.name.textContent = item.name;
      const iconFile = isIcon(item.icon) ? item.icon : null;
      if (r.iconFile !== iconFile) {
        r.iconFile = iconFile;
        r.icon.hidden = !iconFile;
        if (iconFile) r.icon.src = `app://data/item-icons/${iconFile}`;
        else r.icon.removeAttribute('src');
      }
      r.counts.textContent = `本任务需 ${item.questCount}${item.firOnly ? '（带√）' : ''}`;
      r.stock.textContent = `合计持有 ${item.total}`;
      const ready = item.ready ?? (item.remaining === 0);
      r.state = item.submitted === true ? 'submitted' : ready ? 'ready' : 'collecting';
      r.progress.textContent = progressLabels[r.state];
      r.row.classList.toggle('qi-complete', r.state !== 'collecting');
      r.nonFirValue.textContent = String(item.total - item.fir);
      r.firValue.textContent = String(item.fir);
      r.plus.disabled = r.firPlus.disabled = false;
      r.minus.disabled = item.total === item.fir && !writes.has(`${mode}:${item.itemId}`);
      r.firMinus.disabled = item.fir === 0 && !writes.has(`${mode}:${item.itemId}`);
      rows.set(key, r);
    }
    // 同一批物品调数量时保留原按钮、键盘焦点和滚动位置。
    const nodes = Array.from(rows.values(), r => r.row);
    if (p.list.children.length !== nodes.length || nodes.some((node, i) => node !== p.list.children[i])) {
      p.list.replaceChildren(...nodes);
    }
    p.rows = rows;
    p.loaded = true;
    p.readFailed = false;
    applyFilters(p);
    renderPurchases(p, purchases);
    updateSubmissionControls(p);
    p.host.hidden = rows.size === 0 && p.purchases.hidden;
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
      let data;
      try {
        data = await api.questInventoryQuest({ mode: readMode, questId: p.questId });
        if (!current()) return;
        if (data?.mode !== readMode || data.questId !== p.questId || !Array.isArray(data.items) ||
            !data.items.every(i => i && typeof i.itemId === 'string' && typeof i.name === 'string' &&
              isStock(i) && [i.questCount, i.totalRequired, i.firRequired, i.remaining, i.firRemaining].every(isCount))) throw new Error('invalid inventory');
        if (new Set(data.items.map(rowKey)).size !== data.items.length) throw new Error('duplicate requirement key');
        render(p, data.items, data.purchases);
      } catch {
        if (!current()) return;
        p.host.hidden = false;
        p.readFailed = true;
        // 恢复权威库存后再允许修改，保留已渲染的行和覆盖范围。
        for (const row of p.rows.values()) row.minus.disabled = row.plus.disabled = row.firMinus.disabled = row.firPlus.disabled = true;
        updateSubmissionControls(p);
        p.status.textContent = [p.writeError, '库存读取失败，请重新读取。'].filter(Boolean).join(' ');
        p.retry.hidden = false;
        return;
      }
      try {
        p.onRows?.(data.items);
      } catch (error) {
        console.warn('同步任务物品需求行失败', error);
      }
    });
  }

  function panelsForItem(itemId) {
    return mountedPanels().filter(p => !p.loaded || [...p.rows.values()].some(row => row.item.itemId === itemId));
  }

  function submissionKey(p, item) {
    return JSON.stringify([generation, p.questId, item.objectiveId]);
  }

  function updateSubmissionControls(p) {
    const editable = typeof setSubmitted === 'function' && canSubmit?.(p.questId) === true;
    for (const r of p.rows.values()) {
      const tracked = typeof r.item.objectiveId === 'string' && r.item.objectiveId.length > 0;
      const pending = submissions.get(submissionKey(p, r.item));
      const multi = tracked && r.item.questCount > 1 && isCount(r.item.submittedCount);
      const disabled = !tracked || !editable || p.readFailed || Boolean(pending);
      r.submitLabel.hidden = !tracked || multi;
      r.checkbox.checked = pending?.value ?? (r.item.submitted === true);
      r.checkbox.disabled = multi || disabled;
      r.checkbox.setAttribute('aria-label', `${r.item.name} · 已交`);
      r.partial.hidden = !multi;
      if (!multi) continue;
      const count = pending?.value ?? r.item.submittedCount;
      r.partialValue.disabled = disabled;
      r.partialValue.max = String(r.item.questCount);
      if (disabled || r.partialValue !== doc.activeElement) r.partialValue.value = String(count);
      r.partialTotal.textContent = '/' + r.item.questCount;
      r.decrement.disabled = disabled || count <= 0;
      r.increment.disabled = disabled || count >= r.item.questCount;
    }
  }

  async function submit(p, r, value) {
    const { objectiveId, submitted, submittedCount, questCount } = r.item;
    if (disposed || !mode || !r.row.isConnected) return;
    if (typeof value === 'boolean' ? (r.checkbox.disabled || value === Boolean(submitted))
      : (!isCount(value) || value > questCount || value === submittedCount)) return;
    const key = submissionKey(p, r.item);
    const at = generation;
    submissions.set(key, { value });
    p.writeError = '';
    p.status.textContent = '';
    mountedPanels().forEach(updateSubmissionControls);
    try {
      // 同一目标可有多行库存，先等这些物品已排队的数量修改落定。
      const itemIds = new Set([...p.rows.values()].filter(row => row.item.objectiveId === objectiveId).map(row => row.item.itemId));
      await Promise.all([...itemIds].map(itemId => writes.get(`${mode}:${itemId}`)));
      if (disposed || generation !== at) return;
      if (await setSubmitted(p.questId, objectiveId, value) === false) throw new Error('submission rejected');
    } catch {
      if (!disposed && generation === at && p.host.isConnected) {
        p.writeError = '已交状态修改未确认，请重新核对。';
        p.status.textContent = p.writeError;
      }
    } finally {
      submissions.delete(key);
      if (!disposed && generation === at) refresh();
    }
  }

  // changed 和 adjust 应答都可能到达。以最新查询为准，旧应答不会倒灌持有量。
  function changed(message) {
    if (message?.mode === mode && message.reset) {
      generation++;
      writes.clear();
      refresh();
      return;
    }
    if (!message || message.mode !== mode || typeof message.itemId !== 'string' || !isStock(message)) return;
    panelsForItem(message.itemId).forEach(readSoon);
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
          panelsForItem(itemId).forEach(readSoon);
        }
      } finally {
        if (writes.get(key) === operation) {
          writes.delete(key);
          if (!disposed && mode === writeMode) panelsForItem(itemId).forEach(readSoon);
        }
      }
    });
    writes.set(key, operation);
    // 允许各自从零连续点 +1、−1，主进程会按序处理。
    if (delta === 1) {
      for (const panel of panelsForItem(itemId)) for (const row of panel.rows.values()) {
        if (panel.readFailed || row.item.itemId !== itemId) continue;
        if (basis === 'fir') row.firMinus.disabled = false;
        else row.minus.disabled = false;
      }
    }
  }

  const unsubscribe = api.onQuestInventoryChanged(changed);
  function dispose() {
    disposed = true;
    generation++;
    unsubscribe();
  }
  return { create, setMode, refresh, dispose };
}
