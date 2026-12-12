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
    function sticker(art, left, top, size, label, below) {
      if (!/^[a-z-]+$/.test(art)) return;
      const badge = document.createElement('div');
      badge.className = label ? 'raid-mascot health' : 'raid-mascot treasure' + (below ? ' below' : '');
      badge.style.left = px(offset.x + left);
      badge.style.top = px(offset.y + top);
      badge.style.width = px(size);
      const image = document.createElement('img');
      image.src = `./mascots/${art}.png`;
      image.alt = '';
      badge.append(image);
      if (label) {
        const caption = document.createElement('span');
        caption.textContent = label;
        badge.append(caption);
      }
      fragment.append(badge);
      return badge;
    }
    if (payload?.status === 'health' && payload.display?.mascotHealth && height > 0) {
      const size = Math.round(height * .092);
      for (const [index, alert] of payload.alerts.slice(0, 6).entries()) {
        if (alert.id && Number.isFinite(alert.x) && Number.isFinite(alert.y)) {
          const scale = height / 1080;
          // 两臂和腹部挤在相邻的血条之间，连同下方的文字一起留出间距。
          const supply = ['water', 'energy', 'supplies'].includes(alert.id);
          const side = alert.id === 'head' || alert.id === 'chest';
          const arm = alert.id.endsWith('Arm');
          const size = (arm || alert.id === 'stomach' ? 104 : 112) * scale;
          const left = alert.x - (side ? 186 * scale : size / 2);
          const dy = side ? -94 : arm ? -164 : supply ? -188 : alert.id === 'stomach' ? 18 : 35;
          const badge = sticker(alert.art, left, alert.y + dy * scale, size, alert.label);
          if (!badge) continue;
          badge.classList.add('health-page');
          const target = document.createElement('span');
          target.className = 'health-target';
          const targetWidth = (supply ? 52 : 136) * scale + (alert.span || 0);
          target.style.left = px(offset.x + alert.x - targetWidth / 2);
          target.style.top = px(offset.y + alert.y - (supply ? 18 : 12) * scale);
          target.style.width = px(targetWidth);
          target.style.height = px((supply ? 36 : 24) * scale);
          fragment.append(target);
          break;
        }
        sticker(alert.art, height * .132 + (index % 3) * size * 1.2, height * .05 + Math.floor(index / 3) * size * 1.4, size, alert.label);
      }
    } else if (payload?.display?.mascotTreasure) {
      for (const m of payload.treasure || []) sticker(m.art, m.left, m.top, m.size, '', m.below);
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
