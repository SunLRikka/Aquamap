(function (root) {
  'use strict';
  function wire({ api, getMode, panel, jobs, groupScanRows, onSubmitted = () => {}, onConfirmed = (_result) => {}, onStatus = (_message) => {} }) {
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
    const countLabel = make('label', 'stash-shot-mode', '默认勾选');
    const countMode = make('select', 'stash-shot-count-mode');
    for (const [value, text] of [['smart', '智能（按需求）'], ['fir', '带√'], ['all', '全部']]) {
      const option = make('option', '', text); option.value = value; countMode.append(option);
    }
    countMode.value = 'smart';
    countLabel.append(countMode); controls.append(countLabel);
    const fileHeader = make('div', 'stash-shot-file-header');
    const fileCount = make('span', '', '等待截图');
    const fileList = make('div', 'stash-shot-files');
    const capture = make('div', 'stash-shot-capture');
    const scan = button('开始识别', () => preview([...selectedFiles]));
    fileHeader.append(fileCount); capture.append(fileHeader, fileList);
    rows.before(controls);
    rows.before(capture);
    confirm.before(scan);
    const compare = make('div', 'stash-shot-comparison');
    const summary = make('span');
    const all = button('全选', () => setAll(true));
    const none = button('全不选', () => setAll(false));
    compare.append(summary, all, none); rows.before(compare); compare.hidden = true;
    const selectedFiles = new Set();
    let captureGeneration = 0;
    let files = [], cards = [], result = null, active = false, capturing = false, busy = false, unsubscribe = null;
    const report = message => { status.textContent = message || ''; onStatus(message || ''); };
    function updateButtons() {
      pick.disabled = busy || !capturing;
      roi.disabled = countMode.disabled = busy;
      scan.disabled = busy || !capturing || !selectedFiles.size;
      all.disabled = none.disabled = busy;
      const selected = cards.filter(card => card.checked.checked);
      const validCount = input => input.value !== '' && Number.isSafeInteger(Number(input.value)) && Number(input.value) >= 0;
      const valid = selected.every(card => validCount(card.input) && validCount(card.firInput)
        && Number(card.firInput.value) <= Number(card.input.value));
      confirm.disabled = busy || !active || !selected.length || !valid || !result || result.mode !== getMode();
      summary.textContent = `识别 ${cards.length} 种 · 已选 ${selected.length} 种`;
      for (const card of cards) {
        card.checked.disabled = busy;
        card.input.disabled = card.firInput.disabled = busy;
        card.node.classList.toggle('selected', card.checked.checked);
        for (const [input, prior, output] of [[card.input, card.previous, card.delta], [card.firInput, card.previousFir, card.firDelta]]) {
          const delta = Number(input.value) - prior;
          output.textContent = !validCount(input) || !Number.isSafeInteger(delta) ? '—' : delta > 0 ? `+${delta}` : `${delta}`;
          output.classList.toggle('increase', delta > 0);
          output.classList.toggle('decrease', delta < 0);
        }
      }
      for (const input of fileList.querySelectorAll('button,input')) input.disabled = busy;
    }
    function setAll(value) { for (const card of cards) card.checked.checked = value; updateButtons(); }
    function clearPreview() {
      cash.replaceChildren();
      result = null; cards = []; rows.replaceChildren(); compare.hidden = true; unresolved.hidden = true;
      unresolved.querySelector('pre').textContent = ''; updateButtons();
    }
    function renderFiles() {
      fileList.replaceChildren();
      fileCount.textContent = files.length ? `已收 ${files.length} 张 · 已选 ${selectedFiles.size} 张` : '等待截图';
      if (!files.length) root.SunMapShotPanel.empty(fileList);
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
    const cash = make('div', 'stash-cash-preview');
    status.after(cash);
    function renderCash(data) {
      cash.replaceChildren();
      const mode = data.mode;
      const source = data.balances || data.previousBalances;
      cash.append(make('strong', '', data.balances ? '识别到右上角货币' : '未识别到右上角货币'));
      const inputs = [['rub', '₽'], ['usd', '$'], ['eur', '€']].map(([key, symbol]) => {
        const label = make('label', '', symbol + ' ');
        const input = make('input');
        input.type = 'number'; input.min = '0'; input.step = '1';
        input.name = key; input.value = source?.[key] ?? '';
        label.append(input); cash.append(label);
        return input;
      });
      const message = make('small');
      const store = async clear => {
        if (!clear && inputs.some(input => input.value === '' || !input.reportValidity())) {
          message.textContent = '请填齐三种货币的非负整数余额。';
          return;
        }
        try {
          await api.setStashBalances(mode, clear ? null : Object.fromEntries(inputs.map(input => [input.name, input.valueAsNumber])));
          if (clear) inputs.forEach(input => { input.value = ''; });
          message.textContent = clear ? '余额已清空' : '余额已保存';
        } catch (error) { message.textContent = error.message; }
      };
      cash.append(button('保存余额', () => store(false)), button('清空余额', () => store(true)), message);
    }
    function showPreview(data) {
      clearPreview(); result = data;
      renderCash(data);
      for (const row of data.rows || []) {
        const node = make('div', 'stash-shot-card');
        const checked = make('input'); checked.type = 'checkbox';
        const previous = Number(row.previousTotal ?? row.expected?.total ?? row.previousHeld ?? 0);
        const previousFir = Number(row.previousFir ?? row.expected?.fir ?? previous);
        const firCount = Math.min(row.count, Math.max(0, Number(row.foundInRaidCount) || 0));
        const useFir = countMode.value === 'fir' || (countMode.value === 'smart' && row.requiresFirOnly === true);
        checked.checked = !row.quantityUncertain && row.count >= previous && firCount >= previousFir && (!useFir || firCount > 0);
        checked.setAttribute('aria-label', '同步 ' + row.name);
        const image = make('div', 'stash-shot-icon', '□');
        if (typeof row.iconUrl === 'string' && /^app:\/\/data\/item-icons\/[a-zA-Z0-9_-]+\.webp$/.test(row.iconUrl)) {
          const img = make('img'); img.alt = ''; img.loading = 'lazy';
          img.addEventListener('error', () => img.remove()); img.src = row.iconUrl; image.append(img);
        }
        const description = make('div', 'stash-shot-description'); description.append(make('strong', '', row.name));
        if (row.labels?.length) description.append(make('small', '', [...new Set(row.labels)].join(' / ')));
        description.append(make('small', 'stash-shot-count-basis', useFir ? (firCount ? '优先带√' : '无√，未选') : '按总数'));
        const numbers = make('div', 'stash-shot-numbers');
        const recognized = make('span', 'stash-shot-recognized', `总数 ${row.count} · √ ${firCount}`), held = make('span', '', `现有 ${previous} · √ ${previousFir}`);
        const input = make('input'); input.type = 'number'; input.min = '0'; input.step = '1'; input.value = String(row.count);
        input.setAttribute('aria-label', '同步总数 ' + row.name);
        const firInput = make('input'); firInput.type = 'number'; firInput.min = '0'; firInput.step = '1'; firInput.value = String(firCount);
        firInput.setAttribute('aria-label', '同步带√数量 ' + row.name);
        const edit = make('label', 'stash-shot-edit', '总数'); edit.append(input);
        const firEdit = make('label', 'stash-shot-edit', '带√'); firEdit.append(firInput);
        const delta = make('span', 'stash-shot-delta');
        const firDelta = make('span', 'stash-shot-delta');
        const edits = make('div', 'stash-shot-edits'); edits.append(edit, delta, firEdit, firDelta);
        if (row.stackCount != null) description.append(make('small', '', '识别堆叠总数 ' + row.stackCount));
        if (row.quantityUncertain) description.append(make('small', 'stash-shot-quantity-note', '有堆叠按 1 计入，请核对并修改同步总数'));
        const estimate = make('small');
        const showEstimate = () => { estimate.textContent = '物资小计 ₽ ' + ((Number(row.unitPrice) || 0) * (Number(input.value) || 0)).toLocaleString(); };
        input.addEventListener('input', showEstimate);
        showEstimate();
        description.append(estimate);
        numbers.append(recognized, held, edits); node.append(checked, image, description, numbers); rows.append(node);
        checked.addEventListener('change', updateButtons);
        input.addEventListener('input', updateButtons);
        firInput.addEventListener('input', updateButtons);
        if (groupScanRows) {
          const changes = [row.count - previous, firCount - previousFir];
          node.dataset.change = row.quantityUncertain ? 'skip' : Math.min(...changes) < 0
            ? (Math.max(...changes) > 0 ? 'mixed' : 'down') : Math.max(...changes) > 0 ? 'up' : 'same';
        }
        cards.push({ node, checked, input, firInput, delta, firDelta, previous, previousFir, itemId: row.itemId });
      }
      groupScanRows?.(rows, cards.map(card => card.node));
      compare.hidden = !cards.length;
      const review = data.unresolved || [];
      unresolved.hidden = !review.length;
      unresolved.querySelector('summary').textContent = `待核对（${review.length}）`;
      unresolved.querySelector('pre').textContent = review.map(r => `${r.text} · ${r.reason}`).join('\n');
      updateButtons();
    }
    function preview(screenshotIds) {
      if (busy || !capturing || (screenshotIds && !screenshotIds.length)) return;
      const mode = getMode(), roiMode = roi.value;
      const submitted = jobs.start('stash', mode, async ({ requestId }) => {
        return await api.questInventoryStashPreview({ mode, roiMode, requestId, ...(screenshotIds ? { screenshotIds } : {}) });
      });
      if (!submitted) return;
      capturing = false;
      clearPreview();
      void onSubmitted();
    }
    function openReview(job) {
      if (!active || job.phase !== 'ready' || result) return false;
      if (job.mode !== getMode()) { report('游戏模式已切换，请重新识别。'); return false; }
      showPreview(job.result);
      report(cards.length ? '请核对数量。库存减少或堆叠数量待核对时，默认未选。' : '无可同步物品，请检查截图。');
      return true;
    }
    root.SunMapShotPanel.wireImport(pick, {
      available: () => active && capturing && !busy,
      capture: api.importQuestShots,
      isCurrent: () => {
        const current = captureGeneration;
        return () => active && capturing && current === captureGeneration;
      },
      report,
    });
    countMode.addEventListener('change', () => {
      if (result) {
        for (const card of cards) {
          const source = result.rows.find(row => row.itemId === card.itemId);
          const useFir = countMode.value === 'fir' || (countMode.value === 'smart' && source.requiresFirOnly === true);
          const total = Number(card.input.value), fir = Number(card.firInput.value);
          card.checked.checked = card.input.value !== '' && card.firInput.value !== ''
            && Number.isSafeInteger(total) && Number.isSafeInteger(fir) && fir <= total
            && !source.quantityUncertain && total >= card.previous && fir >= card.previousFir && (!useFir || fir > 0);
          card.node.querySelector('.stash-shot-count-basis').textContent = useFir ? (fir ? '优先带√' : '无√，未选') : '按总数';
        }
        updateButtons();
        report('已更新默认勾选。');
      }
    });
    roi.addEventListener('change', () => { clearPreview(); report('范围已更改，请重新识别。'); });
    confirm.addEventListener('click', async () => {
      if (confirm.disabled || busy) return;
      busy = true; updateButtons();
      const { mode } = result;
      const selected = cards.filter(card => card.checked.checked)
        .map(card => ({ itemId: card.itemId, total: Number(card.input.value), fir: Number(card.firInput.value) }));
      let changes;
      try {
        changes = await api.questInventoryStashConfirm({ mode, rows: selected });
      } catch (error) {
        clearPreview(); report(`${error?.message || error || '同步失败'}，请重新识别。`);
        return;
      } finally { busy = false; updateButtons(); }
      clearPreview();
      const count = changes?.length ?? selected.length;
      report(`已同步 ${count} 种。`);
      // Closing via the map calls deactivate(), which requires busy to be clear.
      try { await onConfirmed({ mode, changes, count }); }
      catch (error) { report(`已同步 ${count} 种，关闭失败：${error?.message || error || '请手动关闭'}`); }
    });
    async function activate() {
      captureGeneration++;
      if (active) return;
      active = true; busy = true; clearPreview(); report('');
      try {
        if (['running', 'ready'].includes(jobs.get('stash')?.phase)) {
          report('识别进度与结果在地图底部。');
          return;
        }
        unsubscribe = api.onStashShotFile(onFile);
        const state = await api.stashShotState();
        const captureState = state?.active ? state : await api.stashShotStart();
        capturing = !!captureState?.active;
        syncFiles(captureState);
      } catch (error) {
        active = false; if (typeof unsubscribe === 'function') unsubscribe(); unsubscribe = null; throw error;
      } finally { busy = false; updateButtons(); }
    }
    async function deactivate() {
      if (busy) { report('仓库识别正在运行，请稍候。'); return false; }
      if (!active) return true;
      busy = true; updateButtons();
      try {
        const state = capturing ? await api.stashShotStop() : null;
        if (state?.active) { report('仓库截图仍在处理中，请稍候。'); return false; }
        active = capturing = false;
        if (typeof unsubscribe === 'function') unsubscribe(); unsubscribe = null;
        syncFiles({ files: [] }); clearPreview(); report(''); return true;
      } finally { busy = false; updateButtons(); }
    }
    updateButtons();
    return { activate, deactivate, openReview };
  }
  root.AquaStashShotUI = { wire };
  if (typeof module !== 'undefined' && module.exports) module.exports = { wire };
})(typeof window !== 'undefined' ? window : globalThis);
