import './ritual-plan.js';
const { MAX_ITEMS, normalizeLimit, normalizeThreshold, normalizeRitualPresets, planRitual, priceRitualPreset } = globalThis.AquaRitualPlan;

export function createRitualUI(api, host, render) {
  const money = value => Number.isFinite(value) ? `${Math.round(value).toLocaleString('zh-CN')} ₽` : '—';
  const excluded = new Set();
  let threshold = 400000, limit = MAX_ITEMS, activePresetId = null, draftName = '', notice = '', saving = false;
  let presets = [], presetsKey = '[]', levels = {}, shownMode, lastPlan;
  function observe(config) {
    if (!config) return false;
    const nextPresets = normalizeRitualPresets(config.ritualPresets);
    const nextKey = JSON.stringify(nextPresets);
    const nextLevels = Object.fromEntries(['regular', 'pve', 'pvps'].map(mode => [mode, config.playerStatusByMode?.[mode]?.pmcLevel ?? null]));
    const changed = nextKey !== presetsKey || nextLevels[shownMode] !== levels[shownMode];
    levels = nextLevels;
    presets = nextPresets;
    presetsKey = nextKey;
    if (!presets.some(preset => preset.id === activePresetId)) activePresetId = null;
    return changed;
  }
  function make(tag, text = '', className = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function button(text, click, className = '') {
    const element = make('button', text, className);
    element.type = 'button';
    element.addEventListener('click', click);
    return element;
  }
  function input(type, value, min, max) {
    const element = make('input');
    Object.assign(element, { type, value, min, max, step: 1 });
    return element;
  }
  async function save(next, message) {
    if (saving) return;
    saving = true;
    notice = '';
    render();
    try {
      await api.setConfig({ ritualPresets: next });
      presets = next;
      presetsKey = JSON.stringify(next);
      if (!presets.some(preset => preset.id === activePresetId)) activePresetId = null;
      notice = message;
    } catch (error) { notice = `保存失败：${error.message || error}`; }
    finally { saving = false; render(); }
  }
  function updateThreshold(value) {
    threshold = normalizeThreshold(value);
    activePresetId = null;
    render();
  }
  function draw({ items, mode, modeLabel, matches, iconUrl, openItem }) {
    shownMode = mode;
    const pmcLevel = levels[mode] ?? null;
    const itemById = new Map(items.map(item => [item.id, item]));
    const active = presets.find(preset => preset.id === activePresetId);
    const key = JSON.stringify([mode, pmcLevel, threshold, limit, [...excluded]]);
    if (lastPlan?.items !== items || lastPlan.key !== key) {
      lastPlan = { items, key, result: planRitual({ items, mode, pmcLevel, threshold, limit, excluded }) };
    }
    const plan = active ? priceRitualPreset(active, itemById, mode, pmcLevel) : lastPlan.result;
    const UI = make('section', '', 'ritual-ui');
    const settings = make('div', '', 'ritual-head');
    const thresholdInput = input('number', threshold, 10000, 2000000);
    const range = input('range', threshold, 10000, 2000000);
    range.setAttribute('aria-label', '调整献祭阈值');
    range.step = '1000';
    range.addEventListener('input', () => { thresholdInput.value = range.value; });
    range.addEventListener('change', () => updateThreshold(range.value));
    thresholdInput.addEventListener('change', () => updateThreshold(thresholdInput.value));
    const thresholdLabel = make('label', '献祭阈值 ');
    thresholdLabel.append(thresholdInput, ' ₽');
    const limitInput = input('number', limit, 1, MAX_ITEMS);
    limitInput.addEventListener('change', () => { limit = normalizeLimit(limitInput.value); activePresetId = null; render(); });
    const limitLabel = make('label', '总件数上限 ');
    limitLabel.append(limitInput);
    function reset() { excluded.clear(); activePresetId = null; render(); }
    const resetButton = button(`重置临时排除 (${excluded.size})`, reset);
    resetButton.disabled = !excluded.size;
    settings.append(thresholdLabel, range, limitLabel, button('350,001', () => updateThreshold(350001)),
      button('400,000', () => updateThreshold(400000)), resetButton);
    if (active) settings.append(button('返回自动方案', () => { activePresetId = null; render(); }));
    UI.append(settings);
    const affordability = pmcLevel === null ? 'PMC 等级未设置，已排除有等级要求的物品' : `PMC Lv ${pmcLevel}`;
    const hasIncompatible = plan?.items.some(row => row.incompatible);
    const base = plan ? `基准价 ${money(plan.baseSum)}${plan.over < 0 ? `（还差 ${money(-plan.over)}）` : ''}` : '';
    const cost = plan?.costSum == null ? '跳蚤成本不可用' : `跳蚤成本 ${money(plan.costSum)}`;
    UI.append(make('p', `${modeLabel} · ${affordability} · ${plan ? `${base} · ${cost} · ${plan.qty} 件 / ${MAX_ITEMS} 件` : '当前条件下没有达标方案'}`, 'ritual-summary'));
    UI.append(make('p', '按基准价合计，跳蚤成本按 24h 均价计算，缺失时使用当前最低价，两者均缺失时标为不可用。更换物品后需重新核算，时间和奖励以游戏为准。'));
    if (hasIncompatible) UI.append(make('p', '此方案含不可献祭的物品，可返回自动方案重新计算。', 'ritual-notice'));
    const status = make('p', notice, 'ritual-notice');
    status.setAttribute('role', 'status');
    UI.append(status);
    if (plan) {
      const table = make('table', '', 'ritual-table');
      const header = table.createTHead().insertRow();
      for (const text of ['物品（点击复制跳蚤搜索词）', '数量', '基准单价', '基准小计', '跳蚤单价（24h 均价优先）', '跳蚤小计', '']) header.append(make('th', text));
      const body = table.createTBody();
      for (const row of plan.items) {
        if (!matches(row.name)) continue;
        const line = body.insertRow();
        const term = fleaSearchTerm(itemById.get(row.id) || row);
        const copy = button(row.name, async () => {
          try { await navigator.clipboard.writeText(term); status.textContent = `已复制搜索词：${term}`; }
          catch { status.textContent = '复制失败，请再试一次。'; }
        }, 'ritual-copy');
        copy.disabled = row.incompatible === true;
        copy.title = row.incompatible ? row.reason : `复制搜索词：${term}`;
        const src = iconUrl(row);
        if (src) {
          const img = make('img');
          img.alt = ''; img.src = src;
          img.addEventListener('error', () => img.remove());
          copy.prepend(img);
        }
        line.insertCell().append(copy, button('详情', () => openItem(row.id)));
        for (const text of [row.count, money(row.base), money(row.base * row.count), row.reason || money(row.cost), row.reason ? '—' : money(row.cost * row.count)]) line.insertCell().textContent = text;
        if (!active) line.insertCell().append(button('临时排除', () => { excluded.add(row.id); render(); }));
        else line.insertCell();
      }
      if (!body.rows.length) {
        const cell = body.insertRow().insertCell();
        cell.colSpan = 6;
        cell.textContent = '没有符合搜索的物品。';
      }
      UI.append(table);
    }
    const saved = make('section', '', 'ritual-saved');
    const form = make('form');
    const name = make('input');
    Object.assign(name, { value: draftName, placeholder: '方案名称', maxLength: 60, required: true, disabled: saving });
    name.setAttribute('aria-label', '方案名称');
    name.addEventListener('input', () => { draftName = name.value; });
    const saveButton = make('button', '保存当前方案');
    saveButton.type = 'submit';
    saveButton.disabled = !plan || Boolean(active) || saving || presets.length >= 50;
    form.append(name, saveButton);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (saveButton.disabled || !draftName.trim()) return;
      const preset = { id: crypto.randomUUID(), name: draftName.trim(), threshold, limit,
        items: plan.items.map(row => ({ itemId: row.id, count: row.count })) };
      draftName = '';
      void save([...presets, preset], `已保存「${preset.name}」`);
    });
    saved.append(make('h3', '我的保存方案'), form);
    for (const preset of presets) {
      const priced = priceRitualPreset(preset, itemById, mode, pmcLevel);
      const row = make('div', '', 'ritual-preset-row');
      const load = button(preset.name, () => { activePresetId = preset.id; threshold = preset.threshold; limit = preset.limit; render(); });
      load.setAttribute('aria-pressed', String(preset.id === activePresetId));
      const remove = button('删除', () => { void save(presets.filter(other => other.id !== preset.id), `已删除「${preset.name}」`); });
      remove.disabled = saving;
      remove.setAttribute('aria-label', `删除方案 ${preset.name}`);
      const presetCost = priced.items.some(item => item.incompatible) ? '含不可献祭物品'
        : priced.costSum == null ? '当前不可购买' : money(priced.costSum);
      row.append(load, make('span', `阈值 ${money(preset.threshold)} · ${priced.qty} 件 · ${presetCost}`), remove);
      saved.append(row);
    }
    UI.append(saved);
    host.replaceChildren(UI);
  }
  return { draw, observe };
}

// Preset labels contain a catalogue suffix that the in-game flea search never sees.
export function fleaSearchTerm(item) {
  const clean = text => String(text ?? '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim().replace(/\s+(?:默认|Default)$/i, '').trim();
  const full = clean(item.name || item.nameEn);
  const short = clean(item.short);
  // Prefer a literal substring. Many catalogue abbreviations use a different word order.
  if (full.length > 18 && short.length >= 4 && full.includes(short)) return short;
  return full || short || item.id;
}
