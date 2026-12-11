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
    host.title = `${route}\n${estimate}（相比直接卖出，已扣其它耗材）`;
    host.append(detail, value);
    host.hidden = false;
  }

  globalThis.AquaConversionHint = { render };
})();
