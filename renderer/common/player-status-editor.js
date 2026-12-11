import './player-state.js';
import './trader-level.js';

const { formatTraderLevel } = globalThis.AquaTraderLevel;

const { TRADER_IDS, normalizePlayerStatus } = globalThis.AquaPlayerState;
const traderIds = Object.values(TRADER_IDS);
const labels = { regular: 'PVP', pve: 'PVE', pvps: 'PVPS' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Blank fields in an OCR proposal leave the existing draft field alone. A
// manual blank, on the other hand, explicitly clears the saved value.
export function mergePlayerStatusReview(status, rows) {
  const draft = normalizePlayerStatus(status);
  const applied = new Map();
  function apply(key, target, field, value) {
    if (value == null) return;
    if (applied.has(key) && applied.get(key) !== value) throw new Error('所选识别结果有冲突，请修改数值或取消勾选重复项。');
    applied.set(key, value);
    target[field] = value;
  }
  for (const row of rows) {
    if (row.pmcLevel != null) {
      apply('pmc', draft, 'pmcLevel', row.pmcLevel);
    } else if (row.level != null || row.standing != null) {
      if (!traderIds.includes(row.traderId)) throw new Error('请为勾选的结果指定商人。');
      const trader = draft.traders[row.traderId] ??= { level: null, standing: null };
      apply(row.traderId + ':level', trader, 'level', row.level);
      apply(row.traderId + ':standing', trader, 'standing', row.standing);
    }
  }
  return normalizePlayerStatus(draft);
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
export function mountPlayerStatusEditor(container, { mode, context, api, traderName = id => id, onSaved }) {
  const status = normalizePlayerStatus(context.playerStatus);
  const section = container.ownerDocument.createElement('section');
  section.className = 'player-status';
  section.innerHTML = '<h2>角色状态 · ' + escapeHtml(labels[mode] || mode) + '</h2>' +
    '<p class="muted">各模式分别保存。未知的等级不会计入已解锁；此页不改变游戏内进度。</p>' +
    '<form class="player-status-form"><fieldset><legend>手动编辑</legend>' +
    '<label class="player-pmc">PMC 等级 ' + numberInput('pmc', 'PMC 等级', status.pmcLevel) + '</label>' +
    '<table class="player-traders"><thead><tr><th scope="col">商人</th><th scope="col">忠诚度等级</th><th scope="col">声望</th></tr></thead><tbody>' +
    traderIds.map(id => '<tr><th scope="row">' + escapeHtml(traderName(id)) + '</th><td>' +
      levelSelect(id + '-level', traderName(id) + ' 忠诚度等级', status.traders[id]?.level) + '</td><td>' +
      numberInput(id + '-standing', traderName(id) + ' 声望', status.traders[id]?.standing, true) + '</td></tr>').join('') +
    '</tbody></table><div class="player-status-actions"><button type="submit">保存角色状态</button>' +
    '<button type="button" data-scan>选择商人截图识别</button></div></fieldset></form>' +
    '<p class="player-status-message" role="status" aria-live="polite"></p><div class="player-status-review"></div>';
  container.replaceChildren(section);
  const form = section.querySelector('.player-status-form');
  const fieldset = form.querySelector('fieldset');
  const scan = section.querySelector('[data-scan]');
  const message = section.querySelector('.player-status-message');
  const review = section.querySelector('.player-status-review');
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
    const reviewFields = review.querySelector('fieldset');
    if (reviewFields) reviewFields.disabled = value;
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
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
    message.textContent = '正在选择和识别截图…';
    try {
      const result = await api.recognizeTraderStatus();
      if (result?.canceled) { message.textContent = ''; return; }
      if (!Array.isArray(result?.screenshots)) throw new Error('没有返回识别结果');
      showReview(result.screenshots);
      message.textContent = '';
    } catch (error) {
      message.textContent = '截图识别失败。' + (error?.message || '');
    } finally {
      setBusy(false);
    }
  });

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
        levelSelect('level', '识别的忠诚度等级', row.level) + numberInput('standing', '识别的声望', row.standing, true) + '</div>').join('');
      count += (pmc ? 1 : 0) + (shot.traders?.length || 0);
      return '<section class="player-review-source"><h3>' + escapeHtml(shot.name || '截图') + '</h3>' + (pmc + traders ||
        '<p class="muted">没有识别到可用的等级或声望。</p>') + (shot.text ?
        '<details><summary>识别原文</summary><pre>' + escapeHtml(shot.text) + '</pre></details>' : '') + '</section>';
    }).join('');
    review.innerHTML = '<form novalidate><fieldset><legend>核对识别结果</legend>' +
      '<p class="muted">勾选并修正要采用的结果，填入上方编辑区后再保存。空白字段会保留原值。</p>' + groups +
      '<div class="player-status-actions">' + (count ? '<button type="submit">填入手动编辑区</button>' : '') +
      '<button type="button" data-dismiss>关闭结果</button></div></fieldset></form>';
    const matched = screenshots.flatMap(shot => shot.traders || []);
    const selects = review.querySelectorAll('select[name="trader"]');
    for (const [i, select] of selects.entries()) {
      if (traderIds.includes(matched[i].traderId)) select.value = matched[i].traderId;
    }
    review.querySelector('[data-dismiss]').addEventListener('click', () => { review.replaceChildren(); scan.focus(); });
    review.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      if (busy || !form.reportValidity()) return;
      const picked = [...review.querySelectorAll('[data-proposal]')].filter(row => row.querySelector('[name="apply"]').checked);
      if (!picked.length) { message.textContent = '请勾选要采用的识别结果。'; return; }
      for (const row of picked) {
        if ([...row.querySelectorAll('input[type=number]')].some(input => !input.reportValidity())) return;
      }
      try {
        const rows = picked.map(row => row.dataset.proposal === 'pmc' ? { pmcLevel: valueOf(row.querySelector('[name="pmc"]')) } : {
          traderId: row.querySelector('[name="trader"]').value,
          level: valueOf(row.querySelector('[name="level"]')),
          standing: valueOf(row.querySelector('[name="standing"]')),
        });
        writeDraft(mergePlayerStatusReview(readDraft(), rows));
        review.replaceChildren();
        message.textContent = '已填入编辑区。确认无误后保存角色状态。';
        form.querySelector('[type="submit"]').focus();
      } catch (error) {
        message.textContent = error.message;
      }
    });
  }
  return section;
}
