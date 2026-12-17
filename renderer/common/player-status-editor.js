import { changeKind, changeSymbol, groupScanRows } from './scan-changes.js';
import './player-state.js';
import './trader-level.js';

const { formatTraderLevel } = globalThis.AquaTraderLevel;

const { TRADER_IDS, normalizePlayerStatus, mergePlayerStatusReview } = globalThis.AquaPlayerState;
const traderIds = Object.values(TRADER_IDS);
const labels = { regular: 'PVP', pve: 'PVE', pvps: 'PVPS' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export { mergePlayerStatusReview };

function mountCompactEditor(container, { mode, context, api, traderName, onSaved, onScan }) {
  let draft = normalizePlayerStatus(context.playerStatus);
  let saveQueue = Promise.resolve();
  const section = container.ownerDocument.createElement('div');
  section.className = 'compact-player';
  section.innerHTML = `<div class="player-toolbar"><label>PMC 等级 ${numberInput('pmc', 'PMC 等级', draft.pmcLevel)}</label>
    <strong>${labels[mode] || ''}</strong>
    <button type="button" data-scan>识别 PMC 等级</button><button type="button" data-scan>识别商人等级与声望</button></div>
    <div class="compact-traders">${Object.entries(TRADER_IDS).map(([key, id]) => `
      <div class="compact-trader" data-trader="${id}">
        <img src="app://data/trader-portraits/${key}.webp" alt="">
        <strong>${escapeHtml(traderName(id))}</strong>
        <div class="trader-loyalty" role="group" aria-label="${escapeHtml(traderName(id))} 信任度">
          ${[1, 2, 3, 4].map(level => `<button type="button" data-level="${level}" aria-label="LL ${formatTraderLevel(level)}"
            aria-pressed="${draft.traders[id]?.level === level}">${formatTraderLevel(level)}</button>`).join('')}
        </div>
        ${numberInput(id, traderName(id) + ' 声望', draft.traders[id]?.standing, true)}
      </div>`).join('')}</div>
    <div role="status" class="player-status-message"></div>`;
  const message = section.querySelector('[role=status]');
  function save() {
    const status = normalizePlayerStatus(draft);
    saveQueue = saveQueue.then(async () => {
      try {
        const saved = await api.setPlayerStatus(mode, status);
        if (!saved?.playerStatus) throw Error('角色状态保存失败');
        message.textContent = '已保存';
        onSaved?.(saved);
      } catch (error) {
        message.textContent = error.message;
      }
    });
  }
  const pmc = section.querySelector('[name=pmc]');
  pmc.onchange = () => {
    if (!pmc.reportValidity()) return;
    draft.pmcLevel = valueOf(pmc);
    save();
  };
  for (const row of section.querySelectorAll('[data-trader]')) {
    const id = row.dataset.trader;
    const buttons = [...row.querySelectorAll('[data-level]')];
    const standing = row.querySelector('input');
    for (const button of buttons) button.onclick = () => {
      draft.traders[id] = { ...draft.traders[id], level: Number(button.dataset.level) };
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      save();
    };
    standing.onchange = () => {
      if (!standing.reportValidity()) return;
      draft.traders[id] = { ...draft.traders[id], standing: valueOf(standing) };
      save();
    };
  }
  for (const button of section.querySelectorAll('[data-scan]')) button.onclick = onScan;
  container.replaceChildren(section);
  return section;
}

function levelSelect(name, label, value, extra = '') {
  return '<select name="' + name + '" aria-label="' + escapeHtml(label) + '" ' + extra + '>' +
    '<option value="">未知</option>' + [1, 2, 3, 4].map(level =>
      '<option value="' + level + '"' + (value === level ? ' selected' : '') + '>LL ' + formatTraderLevel(level) + '</option>').join('') + '</select>';
}

function numberInput(name, label, value, standing = false) {
  const constraints = standing ? 'min="-100" max="100" step="any"' : 'min="1" max="100" step="1"';
  return '<input type="number" name="' + name + '" aria-label="' + escapeHtml(label) + '" ' + constraints +
    ' value="' + escapeHtml(value) + '" placeholder="未知">';
}

const valueOf = input => input.value === '' ? null : Number(input.value);

// The host supplies mode and context so the same editor can be mounted from
// another renderer without reading library state or switching the game mode.
export function mountPlayerStatusEditor(container, { mode, context, api, traderName = id => id, onSaved, onScan, compact = false }) {
  if (compact) return mountCompactEditor(container, { mode, context, api, traderName, onSaved, onScan });
  const status = normalizePlayerStatus(context.playerStatus);
  const section = container.ownerDocument.createElement('section');
  section.className = 'player-status';
  section.innerHTML = '<h2>角色状态 · ' + escapeHtml(labels[mode] || mode) + '</h2>' +
    '<p class="muted">各模式分别保存。未知的等级不会计入已解锁；此页不改变游戏内进度。</p>' +
    '<form class="player-status-form"><fieldset><legend>手动编辑</legend>' +
    '<label class="player-pmc">PMC 等级 ' + numberInput('pmc', 'PMC 等级', status.pmcLevel) + '</label>' +
    '<table class="player-traders"><thead><tr><th scope="col">商人</th><th scope="col">信任度等级</th><th scope="col">声望</th></tr></thead><tbody>' +
    traderIds.map(id => '<tr><th scope="row">' + escapeHtml(traderName(id)) + '</th><td>' +
      levelSelect(id + '-level', traderName(id) + ' 信任度等级', status.traders[id]?.level) + '</td><td>' +
      numberInput(id + '-standing', traderName(id) + ' 声望', status.traders[id]?.standing, true) + '</td></tr>').join('') +
    '</tbody></table><div class="player-status-actions"><button type="submit">保存角色状态</button>' +
    '<button type="button" data-scan>打开商人总览识别</button></div></fieldset></form>' +
    '<p class="player-status-message" role="status" aria-live="polite"></p>';
  // 设置对话框外层已有表单，内层提交必须留在角色编辑器中。
  if (onScan) {
    const quick = section.ownerDocument.createElement('button');
    quick.type = 'button';
    quick.textContent = '识别 PMC 等级';
    quick.onclick = onScan;
    section.querySelector('.player-pmc').after(quick);
    section.querySelector('[data-scan]').textContent = '识别商人等级与声望';
  }
  container.replaceChildren(section);
  const form = section.querySelector('.player-status-form');
  const fieldset = form.querySelector('fieldset');
  const scan = section.querySelector('[data-scan]');
  const message = section.querySelector('.player-status-message');
  let busy = false;
  function readDraft() {
    return {
      pmcLevel: valueOf(form.elements.namedItem('pmc')),
      traders: Object.fromEntries(traderIds.map(id => [id, {
        level: valueOf(form.elements.namedItem(id + '-level')),
        standing: valueOf(form.elements.namedItem(id + '-standing')),
      }])),
    };
  }
  function writeDraft(draft) {
    form.elements.namedItem('pmc').value = draft.pmcLevel ?? '';
    for (const id of traderIds) {
      form.elements.namedItem(id + '-level').value = draft.traders[id]?.level ?? '';
      form.elements.namedItem(id + '-standing').value = draft.traders[id]?.standing ?? '';
    }
  }
  function setBusy(value) {
    busy = value;
    fieldset.disabled = value;
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const draft = readDraft();
    setBusy(true);
    message.textContent = '正在保存…';
    try {
      const saved = await api.setPlayerStatus(mode, normalizePlayerStatus(draft));
      if (!saved?.playerStatus) throw new Error('没有返回角色状态');
      writeDraft(saved.playerStatus);
      message.textContent = '已保存 ' + (labels[mode] || mode) + ' 角色状态。';
      onSaved?.(saved);
    } catch (error) {
      message.textContent = '保存失败。' + (error?.message || '');
    } finally {
      setBusy(false);
    }
  });
  scan.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    message.textContent = '';
    try {
      if (onScan) return await onScan();
      if (!await api.openCollectionShot('traders', mode)) throw new Error('主界面暂时无法打开');
    } catch (error) {
      message.textContent = '打开商人总览失败。' + (error?.message || '');
    } finally {
      setBusy(false);
    }
  });
  return section;
}

export function mountTraderStatusScan(panel, { mode, api, traderName, onBusy, currentStatus }) {
  const scan = panel.querySelector('#trader-shot-run');
  const message = panel.querySelector('[role="status"]');
  const review = panel.querySelector('.player-status-review');
  panel.querySelector('#trader-shot-mode').textContent = labels[mode] || mode;
  message.textContent = '';
  review.replaceChildren();
  let busy = false;
  function setBusy(value) {
    busy = value;
    scan.disabled = value;
    const fields = review.querySelector('fieldset');
    if (fields) fields.disabled = value;
    onBusy(value);
  }
  return recognize;
  async function recognize(token) {
    if (busy || (token && review.querySelector('form'))) {
      message.textContent = '请先保存或关闭本次结果，再截下一张。';
      return;
    }
    setBusy(true);
    message.textContent = '正在识别截图…';
    try {
      const result = token ? await api.recognizeTraderStatus(token) : await api.recognizeTraderStatus();
      if (result?.canceled) { message.textContent = ''; return; }
      if (!Array.isArray(result?.screenshots)) throw new Error('没有返回识别结果');
      showReview(result.screenshots);
      message.textContent = '';
    } catch (error) {
      message.textContent = '截图识别失败。' + (error?.message || '');
    } finally {
      setBusy(false);
    }
  };

  function showReview(screenshots) {
    const options = '<option value="">选择商人</option>' + traderIds.map(id =>
      '<option value="' + id + '">' + escapeHtml(traderName(id)) + '</option>').join('');
    let count = 0;
    const groups = screenshots.map(shot => {
      const pmc = shot.pmcLevel != null ? '<div class="player-review-row" data-proposal="pmc">' +
        '<label><input type="checkbox" name="apply"> PMC 等级</label>' + numberInput('pmc', '识别的 PMC 等级', shot.pmcLevel) + '</div>' : '';
      const traders = (shot.traders || []).map(row => '<div class="player-review-row" data-proposal="trader">' +
        '<label><input type="checkbox" name="apply"> 采用商人结果</label>' +
        '<select name="trader" aria-label="识别的商人">' + options + '</select>' +
        levelSelect('level', '识别的信任度等级', row.level) + numberInput('standing', '识别的声望', row.standing, true) + '</div>').join('');
      count += (pmc ? 1 : 0) + (shot.traders?.length || 0);
      return '<section class="player-review-source"><h3>' + escapeHtml(shot.name || '截图') + '</h3>' + (pmc + traders ||
        '<p class="muted">没有识别到可用的等级或声望。</p>') + (shot.text ?
        '<details><summary>识别原文</summary><pre>' + escapeHtml(shot.text) + '</pre></details>' : '') + '</section>';
    }).join('');
    review.innerHTML = '<form novalidate><fieldset><legend>核对识别结果</legend>' +
      '<p class="muted">勾选并修正要采用的结果。空白字段会保留原值。</p>' +
      (count ? '<div class="player-status-actions"><button type="button" data-select="all">全选</button>' +
        '<button type="button" data-select="none">全不选</button></div>' : '') + groups +
      '<div class="player-status-actions">' + (count ? '<button type="submit">保存勾选结果</button>' : '') +
      '<button type="button" data-dismiss>关闭结果</button></div></fieldset></form>';
    for (const button of review.querySelectorAll('[data-select]')) {
      button.addEventListener('click', () => {
        for (const input of review.querySelectorAll('[name="apply"]')) input.checked = button.dataset.select === 'all';
      });
    }
    const matched = screenshots.flatMap(shot => shot.traders || []);
    const selects = review.querySelectorAll('select[name="trader"]');
    for (const [i, select] of selects.entries()) {
      if (traderIds.includes(matched[i].traderId)) select.value = matched[i].traderId;
    }
    const old = normalizePlayerStatus(currentStatus?.());
    for (const section of review.querySelectorAll('.player-review-source')) {
      const rows = [...section.querySelectorAll('[data-proposal]')];
      function classify(row) {
        for (const badge of row.querySelectorAll('span[data-change]')) badge.remove();
        const pmc = row.dataset.proposal === 'pmc';
        const trader = old.traders[row.querySelector('[name=trader]')?.value];
        const fields = pmc ? [['pmc', old.pmcLevel]] : [['level', trader?.level], ['standing', trader?.standing]];
        const kinds = [];
        for (const [key, previous] of fields) {
          const input = row.querySelector(`[name="${key}"]`);
          if (input.value === '') continue;
          const kind = changeKind(previous, Number(input.value));
          kinds.push(kind);
          const badge = document.createElement('span');
          badge.dataset.change = kind;
          badge.textContent = `${previous ?? '未知'} ${changeSymbol(kind)}`;
          input.before(badge);
        }
        const changes = new Set(kinds.filter(k => k !== 'same'));
        row.dataset.change = changes.size > 1 ? 'mixed' : [...changes][0] || (kinds.length ? 'same' : 'skip');
      }
      for (const row of rows) {
        classify(row);
        row.addEventListener('change', event => {
          if (event.target.name === 'apply') return;
          classify(row);
          const previous = [...section.querySelectorAll('details[data-scan-group]')];
          groupScanRows(section, rows);
          for (const group of previous) group.remove();
        });
      }
      groupScanRows(section, rows);
    }
    review.querySelector('[data-dismiss]').addEventListener('click', () => { review.replaceChildren(); scan.focus(); });
    review.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      const picked = [...review.querySelectorAll('[data-proposal]')].filter(row => row.querySelector('[name="apply"]').checked);
      if (!picked.length) { message.textContent = '请勾选要采用的识别结果。'; return; }
      for (const row of picked) {
        if ([...row.querySelectorAll('input[type=number]')].some(input => !input.reportValidity())) return;
      }
      setBusy(true);
      try {
        const rows = picked.map(row => row.dataset.proposal === 'pmc' ? { pmcLevel: valueOf(row.querySelector('[name="pmc"]')) } : {
          traderId: row.querySelector('[name="trader"]').value,
          level: valueOf(row.querySelector('[name="level"]')),
          standing: valueOf(row.querySelector('[name="standing"]')),
        });
        await api.applyTraderStatusScan(mode, rows);
        review.replaceChildren();
        message.textContent = '已保存 ' + (labels[mode] || mode) + ' 角色状态。';
      } catch (error) {
        message.textContent = error.message;
      } finally {
        setBusy(false);
      }
    });
  }
}
