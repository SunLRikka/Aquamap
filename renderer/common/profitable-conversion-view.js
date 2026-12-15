'use strict';

(() => {
  const numbers = new Intl.NumberFormat('zh-CN');
  function render(host, hint, doc = document) {
    if (!host) return;
    host.replaceChildren();
    host.title = '';
    host.hidden = true;
    if (!hint || !hint.outputs?.length || !['barter', 'craft'].includes(hint.kind)
        || !(hint.extraPerSlot > 0) || !Number.isFinite(hint.perSlot)) return;

    const rewards = hint.outputs.map(({ name, count }) => `${name} ×${count}`).join('、');
    const action = hint.kind === 'barter' ? '交换' : '制作';
    const batchText = hint.batches > 1 ? ` · ${hint.batches} 批` : '';
    const level = hint.levelLabel ?? (hint.kind === 'barter' ? 'LL ' + hint.level : 'Lv' + hint.level);
    const route = `${hint.ownerName} ${level} ${action} · ${hint.inputCount} 件 → ${rewards}${batchText}`;
    const estimate = `₽${numbers.format(hint.perSlot)}/格 · +₽${numbers.format(hint.extraPerSlot)}`;
    const detail = doc.createElement('span');
    detail.className = 'conversion-route';
    detail.textContent = route;
    const value = doc.createElement('strong');
    value.textContent = estimate;
    const materials = hint.materials?.map(({ name, count, focus, owned, unitCost }) =>
      `${name} ×${count}${focus ? '（当前物品）' : `（${owned ? '自有折价' : '采购'} ₽${numbers.format(unitCost)}/件）`}`).join('、');
    const tools = hint.tools?.map(({ name, count }) => `${name} ×${count}`).join('、');
    const breakdown = materials ? [
      `每批投入 ${materials}`,
      ...(tools ? [`可重复使用工具 ${tools}`] : []),
      `产物净售 ₽${numbers.format(hint.proceeds)} · 其他耗材 ₽${numbers.format(hint.otherCost)} · 比直卖多 ₽${numbers.format(hint.batchGain)}/批`,
    ] : [];
    host.title = [route, estimate, ...breakdown].join('\n');
    host.append(detail, value);
    if (host.id === 'conversion-hint' && breakdown.length) {
      const recipe = doc.createElement('span');
      recipe.className = 'conversion-breakdown';
      recipe.textContent = breakdown.join('\n');
      host.append(recipe);
    }
    host.hidden = false;
  }

  globalThis.AquaConversionHint = { render };
})();
