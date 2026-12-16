'use strict';

(() => {
  const marks = document.getElementById('marks');
  let revision = 0;
  let provisionalShown = false;
  function render(payload) {
    provisionalShown = payload?.phase === 'provisional';
    const fragment = document.createDocumentFragment();
    const { width, height } = payload?.imageSize || {};
    const offset = payload?.gridLayout?.offset || { x: 0, y: 0 };
    const dpr = window.devicePixelRatio || 1;
    const px = physical => `${physical / dpr}px`;
    if (payload?.status === 'inventory' && payload.display?.backpackGridEnabled !== false && width > 0 && height > 0) {
      for (const { bounds, advice, itemId, conversionHint, insured } of payload.rows || []) {
        if (insured && payload.display?.backpackIgnoreInsured) continue;
        const markType = payload.display?.profitableConversionHints !== false && advice !== 'keep' && conversionHint?.extraPerSlot > 0 ? 'conversion' : advice;
        if (!itemId || !bounds || !['keep', 'low', 'value', 'conversion'].includes(markType)) continue;
        const { x, y, w, h } = bounds;
        if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
            || x + w > width || y + h > height) continue;
        const mark = document.createElement('span');
        mark.className = 'mark';
        mark.dataset.advice = markType;
        mark.style.left = px(offset.x + x);
        mark.style.top = px(offset.y + y);
        mark.style.width = px(w);
        mark.style.height = px(h);
        mark.style.boxShadow = `inset 0 0 0 ${px(2)} var(--frame)`;
        fragment.append(mark);
      }
    }
    function sticker(art, left, top, size, below) {
      if (!/^[a-z-]+$/.test(art)) return;
      const badge = document.createElement('div');
      badge.className = 'raid-mascot treasure' + (below ? ' below' : '');
      badge.style.left = px(offset.x + left);
      badge.style.top = px(offset.y + top);
      badge.style.width = px(size);
      const image = document.createElement('img');
      image.src = `./mascots/${art}.png`;
      image.alt = '';
      badge.append(image);
      fragment.append(badge);
    }
    if (payload?.status === 'health' && payload.display?.mascotHealth && height > 0) {
      const stack = document.createElement('div');
      stack.className = 'health-toasts';
      const client = payload.gridLayout?.client;
      if (client) {
        stack.style.right = `${Math.max(0, window.innerWidth - (client.x + client.width) / dpr) + 20}px`;
        stack.style.bottom = `${Math.max(0, window.innerHeight - (client.y + client.height) / dpr) + 24}px`;
        stack.style.maxWidth = px(client.width - 40 * dpr);
        stack.style.maxHeight = px(client.height - 48 * dpr);
      }
      for (const { art, label } of payload.alerts || []) {
        if (!/^[a-z-]+$/.test(art)) continue;
        const card = document.createElement('div');
        card.className = 'health-toast';
        const image = document.createElement('img');
        image.src = `./mascots/${art}.png`;
        image.alt = '';
        const caption = document.createElement('span');
        caption.textContent = label;
        card.append(image, caption);
        stack.append(card);
      }
      fragment.append(stack);
    } else if (payload?.display?.mascotTreasure) {
      for (const m of payload.treasure || []) sticker(m.art, m.left, m.top, m.size, m.below);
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
