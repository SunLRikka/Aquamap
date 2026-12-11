(function (root) {
  'use strict';
  function wire({ api, getMode, panel, onStatus = () => {} }) {
    const doc = panel.ownerDocument;
    const $ = id => panel.querySelector('#' + id);
    const pick = $('stash-shot-pick'), confirm = $('stash-shot-confirm');
    const rows = $('stash-shot-rows'), status = $('stash-shot-status'), unresolved = $('stash-shot-unresolved');
    const make = (tag, className, text) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };
    const button = (label, handler) => {
      const btn = make('button', '', label);
      btn.type = 'button'; btn.addEventListener('click', handler); return btn;
    };
    const controls = make('div', 'stash-shot-controls');
    const roiLabel = make('label', 'stash-shot-mode', '识别范围');
    const roi = make('select');
    for (const [value, text] of [['auto', '自动（优先容器）'], ['container', '打开的容器'], ['stash', '右侧仓库']]) {
      const option = make('option', '', text); option.value = value; roi.append(option);
    }
    roiLabel.append(roi); controls.append(roiLabel);
    const countLabel = make('label', 'stash-shot-mode', '同步口径');
    const countMode = make('select', 'stash-shot-count-mode');
    for (const [value, text] of [['smart', '智能（按需求）'], ['fir', '带√'], ['all', '全部']]) {
      const option = make('option', '', text); option.value = value; countMode.append(option);
    }
    countMode.value = 'smart';
    countLabel.append(countMode); controls.append(countLabel);
    const fileHeader = make('div', 'stash-shot-file-header');
    const fileCount = make('span', '', '等待游戏截图');
    const fileList = make('div', 'stash-shot-files');
    const capture = make('div', 'stash-shot-capture');
    const scan = button('识别所选截图', () => preview([...selectedFiles]));
    fileHeader.append(fileCount, scan); capture.append(fileHeader, fileList);
    pick.parentElement.prepend(controls); pick.parentElement.after(capture);
    const intro = panel.querySelector('p');
    if (intro) intro.textContent = '在游戏中按 Print Screen 自动收图，也可手动选择图片。每次核对所选截图中的任务物品，保存的是绝对持有量。多张仓库截图按滚动重叠去重，无法对齐时取最大值。未完整拍摄的区域可能漏计。';
    const compare = make('div', 'stash-shot-comparison');
    const summary = make('span');
    const all = button('全选', () => setAll(true));
    const none = button('全不选', () => setAll(false));
    compare.append(summary, all, none); rows.before(compare); compare.hidden = true;
    const selectedFiles = new Set();
    let files = [], cards = [], result = null, active = false, busy = false, unsubscribe = null;
    const report = message => { status.textContent = message || ''; onStatus(message || ''); };
    function updateButtons() {
      pick.disabled = busy || !active;
      roi.disabled = countMode.disabled = busy;
      scan.disabled = busy || !active || !selectedFiles.size;
      all.disabled = none.disabled = busy;
      const selected = cards.filter(card => card.checked.checked);
      const valid = selected.every(card => card.input.value !== '' && Number.isSafeInteger(Number(card.input.value)) && Number(card.input.value) >= 0);
      confirm.disabled = busy || !active || !selected.length || !valid || !result || result.mode !== getMode();
      summary.textContent = `识别 ${cards.length} 种 · 已选 ${selected.length} 种`;
      for (const card of cards) {
        card.checked.disabled = busy;
        card.input.disabled = busy;
        card.node.classList.toggle('selected', card.checked.checked);
        const delta = Number(card.input.value) - card.previous;
        card.delta.textContent = card.input.value === '' || !Number.isSafeInteger(delta) ? '—' : delta > 0 ? `+${delta}` : `${delta}`;
        card.delta.classList.toggle('increase', delta > 0);
        card.delta.classList.toggle('decrease', delta < 0);
      }
      for (const input of fileList.querySelectorAll('button,input')) input.disabled = busy;
    }
    function setAll(value) { for (const card of cards) card.checked.checked = value; updateButtons(); }
    function clearPreview() {
      result = null; cards = []; rows.replaceChildren(); compare.hidden = true; unresolved.hidden = true;
      unresolved.querySelector('pre').textContent = ''; updateButtons();
    }
    function renderFiles() {
      fileList.replaceChildren();
      fileCount.textContent = files.length ? `已收 ${files.length} 张 · 已选 ${selectedFiles.size} 张` : '等待游戏截图';
      for (const file of files) {
        const tile = make('div', 'stash-shot-file');
        const checked = make('input'); checked.type = 'checkbox'; checked.checked = selectedFiles.has(file.name);
        checked.setAttribute('aria-label', '选择截图 ' + file.name);
        checked.addEventListener('change', () => {
          if (checked.checked) selectedFiles.add(file.name); else selectedFiles.delete(file.name);
          fileCount.textContent = `已收 ${files.length} 张 · 已选 ${selectedFiles.size} 张`; updateButtons();
        });
        const thumbnail = make('img'); thumbnail.alt = ''; thumbnail.loading = 'lazy';
        if (typeof file.thumb === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(file.thumb)) thumbnail.src = file.thumb;
        const remove = button('×', async () => {
          if (busy) return;
          try { const state = await api.stashShotRemove(file.name); syncFiles(state); }
          catch (error) { report(error.message || String(error)); }
        });
        remove.setAttribute('aria-label', '移除截图 ' + file.name);
        tile.title = file.name; tile.append(checked, thumbnail, remove); fileList.append(tile);
      }
      updateButtons();
    }
    function syncFiles(state) {
      const old = new Set(files.map(file => file.name));
      files = (state?.files || []).filter(file => typeof file.name === 'string');
      for (const file of files) if (!old.has(file.name)) selectedFiles.add(file.name);
      const names = new Set(files.map(file => file.name));
      for (const name of selectedFiles) if (!names.has(name)) selectedFiles.delete(name);
      renderFiles();
    }
    function onFile(file) {
      if (!active || !file || typeof file.name !== 'string' || files.some(existing => existing.name === file.name)) return;
      files.push(file); selectedFiles.add(file.name); renderFiles();
    }
    function showPreview(data) {
      clearPreview(); result = data;
      for (const row of data.rows || []) {
        const node = make('div', 'stash-shot-card');
        const checked = make('input'); checked.type = 'checkbox';
        const previous = Number(row.previousHeld ?? row.expected ?? 0);
        const firCount = Math.min(row.count, Math.max(0, Number(row.foundInRaidCount) || 0));
        const useFir = countMode.value === 'fir' || (countMode.value === 'smart' && row.requiresFirOnly === true);
        const proposed = useFir ? firCount : row.count;
        checked.checked = !row.quantityUncertain && proposed >= previous && (!useFir || proposed > 0);
        checked.setAttribute('aria-label', '同步 ' + row.name);
        const image = make('div', 'stash-shot-icon', '□');
        if (typeof row.iconUrl === 'string' && /^app:\/\/data\/item-icons\/[a-zA-Z0-9_-]+\.webp$/.test(row.iconUrl)) {
          const img = make('img'); img.alt = ''; img.loading = 'lazy';
          img.addEventListener('error', () => img.remove()); img.src = row.iconUrl; image.append(img);
        }
        const description = make('div', 'stash-shot-description'); description.append(make('strong', '', row.name));
        if (row.labels?.length) description.append(make('small', '', [...new Set(row.labels)].join(' / ')));
        description.append(make('small', 'stash-shot-count-basis', useFir ? (firCount ? '按带√同步' : '没有带√物品，默认未选') : '按总数同步'));
        const numbers = make('div', 'stash-shot-numbers');
        const recognized = make('span', 'stash-shot-recognized', `总数 ${row.count} · √ ${firCount}`), held = make('span', '', `现有 ${previous}`);
        const input = make('input'); input.type = 'number'; input.min = '0'; input.step = '1'; input.value = String(proposed);
        input.setAttribute('aria-label', '同步持有量 ' + row.name);
        const edit = make('label', 'stash-shot-edit', '同步值'); edit.append(input);
        const delta = make('span', 'stash-shot-delta');
        if (row.quantityUncertain) description.append(make('small', 'stash-shot-quantity-note', '堆叠数量请核对'));
        numbers.append(recognized, held, edit, delta); node.append(checked, image, description, numbers); rows.append(node);
        checked.addEventListener('change', updateButtons);
        input.addEventListener('input', updateButtons);
        cards.push({ node, checked, input, delta, previous, itemId: row.itemId });
      }
      compare.hidden = !cards.length;
      const review = data.unresolved || [];
      unresolved.hidden = !review.length;
      unresolved.querySelector('summary').textContent = `待核对（${review.length}）`;
      unresolved.querySelector('pre').textContent = review.map(r => `${r.text} · ${r.reason}`).join('\n');
      updateButtons();
    }
    async function preview(screenshotIds) {
      if (busy || !active || (screenshotIds && !screenshotIds.length)) return;
      busy = true; clearPreview(); report('正在裁剪并识别仓库占格，请稍候…');
      try {
        const mode = getMode();
        const data = await api.questInventoryStashPreview({ mode, roiMode: roi.value, ...(screenshotIds ? { screenshotIds } : {}) });
        if (!data) { report('已取消选择'); return; }
        if (mode !== getMode()) { report('游戏模式已切换，请重新识别'); return; }
        showPreview(data);
        report(cards.length ? '请核对数量。低于当前持有量或堆叠数量需核对的项目默认未选中。' : '没有可确认的任务物品，请检查截图范围和清晰度。');
      } catch (error) { report(error.message || String(error)); }
      finally { busy = false; updateButtons(); }
    }
    pick.addEventListener('click', () => preview());
    countMode.addEventListener('change', () => {
      if (result) {
        showPreview(result);
        report('同步口径已更改，数量和勾选已重新计算，请核对。');
      }
    });
    roi.addEventListener('change', () => { clearPreview(); report('识别范围已更改，请重新识别。'); });
    confirm.addEventListener('click', async () => {
      if (confirm.disabled || busy) return;
      busy = true; updateButtons();
      try {
        const selected = cards.filter(card => card.checked.checked).map(card => ({ itemId: card.itemId, held: Number(card.input.value) }));
        const changes = await api.questInventoryStashConfirm({ mode: result.mode, rows: selected });
        clearPreview(); report(`已同步 ${changes?.length ?? selected.length} 种物品。`);
      } catch (error) { clearPreview(); report(`${error.message || error}，请重新识别。`); }
      finally { busy = false; updateButtons(); }
    });
    async function activate() {
      if (active) return;
      active = true; busy = true; clearPreview(); report('');
      try {
        unsubscribe = api.onStashShotFile(onFile);
        const state = await api.stashShotState();
        syncFiles(state?.active ? state : await api.stashShotStart());
      } catch (error) {
        active = false; if (typeof unsubscribe === 'function') unsubscribe(); unsubscribe = null; throw error;
      } finally { busy = false; updateButtons(); }
    }
    async function deactivate() {
      if (busy) { report('仓库识别正在运行，请稍候。'); return false; }
      if (!active) return true;
      busy = true; updateButtons();
      try {
        const state = await api.stashShotStop();
        if (state?.active) { report('仓库截图仍在处理中，请稍候。'); return false; }
        active = false;
        if (typeof unsubscribe === 'function') unsubscribe(); unsubscribe = null;
        syncFiles({ files: [] }); clearPreview(); report(''); return true;
      } finally { busy = false; updateButtons(); }
    }
    updateButtons();
    return { activate, deactivate };
  }
  root.AquaStashShotUI = { wire };
  if (typeof module !== 'undefined' && module.exports) module.exports = { wire };
})(typeof window !== 'undefined' ? window : globalThis);
