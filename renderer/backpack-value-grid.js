'use strict';

(() => {
  const marks = document.getElementById('marks');
  let revision = 0;
  let provisionalShown = false;
  function render(payload) {
    provisionalShown = payload?.phase === 'provisional';
    const fragment = document.createDocumentFragment();
    const { width, height } = payload?.imageSize || {};
    if (payload?.status === 'inventory' && width > 0 && height > 0) {
      for (const { bounds, advice, itemId, firPending, conversionHint } of payload.rows || []) {
        const markType = payload.display?.profitableConversionHints !== false && advice !== 'keep' && conversionHint?.extraPerSlot > 0 ? 'conversion' : advice;
        if (!itemId || !bounds || !['keep', 'low', 'conversion'].includes(markType)) continue;
        const { x, y, w, h } = bounds;
        if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
            || x + w > width || y + h > height) continue;
        const mark = document.createElement('span');
        mark.className = 'mark';
        mark.dataset.advice = markType;
        mark.textContent = markType === 'conversion' ? '↗' : markType === 'low' ? '↓' : firPending ? '◇' : '◆';
        mark.style.left = `${(x + w - 2) / width * 100}%`;
        mark.style.top = `${(y + 2) / height * 100}%`;
        fragment.append(mark);
      }
    }
    marks.replaceChildren(fragment);
  }
  const unsubscribe = window.api?.onBackpackValue?.(payload => {
    const next = ++revision;
    if (provisionalShown && payload?.phase === 'final' && window.requestAnimationFrame) {
      const finish = () => {
        if (next !== revision) return;
        revision++;
        render(payload);
      };
      // A backgrounded overlay can stop receiving animation frames.
      const fallback = window.setTimeout(finish, 150);
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        window.clearTimeout(fallback);
        finish();
      }));
    } else render(payload);
  });
  if (typeof unsubscribe === 'function') window.addEventListener('unload', unsubscribe, { once: true });
})();
