'use strict';

(() => {
  const byId = id => document.getElementById(id);
  const panel = byId('panel');
  const rows = byId('rows');
  const scroll = byId('scroll');
  const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
  const roubles = value => Number.isFinite(value) ? `₽${format.format(value)}` : '—';
  const sources = { rig: '胸挂', pockets: '口袋', backpack: '背包', right: '右侧物资' };
  const advice = { keep: '建议保留', low: '低单格价', review: '待确认', value: '—' };
  const priceSources = { flea: '跳蚤', trader: '商人', currency: '货币' };
  function cell(row, text, className = '') {
    const element = document.createElement('td');
    element.className = className;
    element.textContent = text;
    row.append(element);
    return element;
  }
  function render(payload) {
    if (payload?.status !== 'inventory') { panel.hidden = true; return; }
    const entries = Array.isArray(payload.rows) ? payload.rows : [];
    const { knownValue = 0, unresolvedRows = 0, lowRows = 0, keepRows = 0 } = payload.totals || {};
    byId('summary').textContent = [
      `已估 ${roubles(knownValue)}`,
      `低价线 ${roubles(payload.threshold)}/格`,
      lowRows && `${lowRows} 项低单格价`,
      keepRows && `${keepRows} 项建议保留`,
      unresolvedRows && `${unresolvedRows} 项待确认`,
    ].filter(Boolean).join(' · ');
    const fragment = document.createDocumentFragment();
    for (const entry of entries) {
      const row = document.createElement('tr');
      row.dataset.advice = Object.hasOwn(advice, entry.advice) ? entry.advice : 'review';
      const item = cell(row, '', 'item');
      if (/^app:\/\/data\/item-icons\/[a-zA-Z0-9_-]+\.webp$/.test(entry.iconUrl ?? '')) {
        const icon = document.createElement('img');
        icon.src = entry.iconUrl;
        icon.alt = '';
        item.append(icon);
      }
      const label = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = `${entry.name ?? '未确认物品'}${entry.count > 1 ? ` ×${entry.count}` : ''}`;
      const source = document.createElement('small');
      const origin = sources[entry.source] || '来源待确认';
      source.textContent = `${origin}${entry.source === 'right' && sources[entry.container] ? ` · ${sources[entry.container]}` : ''}${entry.fir === 'confirmed' ? ' · √' : ''}`;
      label.append(title, source);
      item.append(label);
      cell(row, `${entry.width}×${entry.height}`, 'numeric');
      const price = cell(row, roubles(entry.totalPrice), 'numeric');
      if (priceSources[entry.priceSource]) {
        const detail = document.createElement('small');
        detail.textContent = priceSources[entry.priceSource];
        price.append(detail);
      }
      cell(row, roubles(entry.perSlot), 'numeric');
      const reasons = Array.isArray(entry.reasons) ? entry.reasons : [];
      const task = reasons.includes('任务缺口');
      const hideout = reasons.includes('藏身处缺口');
      const needLabel = task && hideout ? '任务/藏身处需求' : task ? '任务需求' : hideout ? '藏身处需求' : '';
      const recommendation = row.dataset.advice === 'keep' && needLabel ? `${needLabel} · 建议保留` : advice[row.dataset.advice];
      const decision = cell(row, '', 'advice');
      const badge = document.createElement('span');
      badge.className = 'recommendation';
      badge.textContent = recommendation;
      decision.append(badge);
      const details = reasons.filter(reason => reason !== '任务缺口' && reason !== '藏身处缺口');
      if (details.length) {
        const detail = document.createElement('small');
        detail.textContent = details.join(' · ');
        decision.append(detail);
      }
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    scroll.hidden = !entries.length;
    scroll.scrollTop = 0;
    byId('empty').hidden = Boolean(entries.length);
    panel.hidden = false;
  }
  function dismiss() {
    panel.hidden = true;
    window.api?.dismissBackpackValue?.();
  }
  byId('dismiss').addEventListener('click', dismiss);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) dismiss();
  });
  const unsubscribe = window.api?.onBackpackValue?.(render);
  if (typeof unsubscribe === 'function') window.addEventListener('unload', unsubscribe, { once: true });
})();
