const modeNames = { pve: 'PvE', regular: 'PvP', pvps: 'PvP 赛季' };
const levelNames = ['未转生', '一转', '二转', '三转'];
const levelLabel = level => levelNames[level] ?? `${level} 转`;
const timeLabel = time => new Date(time).toLocaleString('zh-CN', { hour12: false });

function localInput(time) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
}

export function createPrestigePanel($, api, currentMode) {
  const dialog = $('#prestige-dialog');
  const editor = $('#prestige-editor');
  const feedback = $('#prestige-feedback');
  const history = $('#prestige-history');
  const dismissed = new Set();
  let records = {};
  let suggested = null;
  let detected = false;
  let mode;
  let exactEditTime = null;
  let editingId = null;
  let busy = false;

  function startEdit(record) {
    const state = records[mode];
    editingId = record?.id ?? null;
    exactEditTime = record?.cutoffTime ?? null;
    $('#prestige-editor-title').textContent = record ? '编辑转生记录' : '记录新转生';
    $('#prestige-level').value = record?.level ?? ((state?.prestigeLevel || 0) + 1);
    $('#prestige-time').value = localInput(record?.cutoffTime ?? suggested ?? Date.now());
    $('#prestige-note').value = record?.note ?? '';
    feedback.textContent = '';
    editor.hidden = false;
    $('#prestige-level').focus();
  }

  function rowButton(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => { if (!busy) handler(); });
    return button;
  }

  function render() {
    const state = records[mode];
    const cutoff = state?.cutoffTime;
    $('#prestige-status').textContent = `${modeNames[mode]} · ${levelLabel(state?.prestigeLevel || 0)}`;
    $('#prestige-cutoff').textContent = cutoff ? `生效切点 ${timeLabel(cutoff)}` : '当前无日志切点';
    $('#prestige-purge').disabled = !cutoff;
    $('#prestige-deactivate').hidden = !cutoff;
    $('#prestige-reset-resources').hidden = !state?.prestigeLevel;
    $('#prestige-rebuild-story').hidden = !state?.storyNeedsRebuild;
    const notice = $('#prestige-detected');
    notice.hidden = !detected || Boolean(cutoff && (!suggested || suggested <= cutoff));
    notice.textContent = suggested ? `日志检测到可能的新转生时间 ${timeLabel(suggested)}` : '日志检测到可能的转生，请选择切点时间。';
    const rows = [...(state?.history || [])].sort((a, b) => b.cutoffTime - a.cutoffTime);
    history.replaceChildren(...rows.map(record => {
      const row = document.createElement('li');
      const details = document.createElement('div');
      const title = document.createElement('strong');
      const active = record.id === state.activeId;
      title.textContent = `${levelLabel(record.level)}${active ? ' · 生效中' : ''}`;
      const date = document.createElement('div');
      date.textContent = timeLabel(record.cutoffTime);
      details.append(title, date);
      if (record.note) {
        const note = document.createElement('div');
        note.textContent = record.note;
        details.append(note);
      }
      const actions = document.createElement('div');
      actions.className = 'prestige-actions';
      actions.append(rowButton('编辑', () => startEdit(record)));
      if (record.id === 'legacy' && record.level === 1) {
        for (const level of [2, 3]) {
          actions.append(rowButton(`改为${levelLabel(level)}`, () => submit({ ...record, action: 'edit', level })));
        }
      }
      if (!active) actions.append(rowButton('设为生效', () => submit({ action: 'activate', id: record.id })));
      actions.append(rowButton('删除', () => submit({ action: 'remove', id: record.id })));
      row.append(details, actions);
      return row;
    }));
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.textContent = '暂无转生记录';
      history.append(empty);
    }
  }

  function selectedResources() {
    return { inventory: $('#prestige-reset-inventory').checked, hideout: $('#prestige-reset-hideout').checked,
      keepStash: $('#prestige-keep-stash').checked, player: $('#prestige-reset-player').checked,
      collection: $('#prestige-reset-collection').checked };
  }

  async function submit(request) {
    if (busy) return;
    const state = records[mode];
    const record = state?.history.find(entry => entry.id === request.id);
    if (request.action === 'remove' && !confirm('删除这条转生记录？')) return;
    const changesCutoff = request.action === 'create' && request.cutoffTime !== state?.cutoffTime ||
      request.action === 'edit' && record?.id === state?.activeId && request.cutoffTime !== state?.cutoffTime ||
      request.action === 'activate' && (record?.cutoffTime ?? null) !== state?.cutoffTime ||
      request.action === 'remove' && record?.id === state?.activeId;
    if (changesCutoff && !confirm(`更改 ${modeNames[mode]} 生效切点？该模式的任务和剧情会按日志重算，手动进度会清空。`)) return;
    if (request.action === 'rebuild-story' && !confirm(`按当前切点重算 ${modeNames[mode]} 剧情？剧情勾选和分支选择会重置。`)) return;
    if (request.action === 'create' || request.action === 'reset-resources') {
      const resources = selectedResources();
      if (request.action === 'create' && request.level > (state?.prestigeLevel || 0)) {
        resources.inventory = resources.collection = true;
      }
      const names = [resources.inventory && '仓库库存与货币余额',
        resources.hideout && (resources.keepStash ? '藏身处设施（保留仓库等级）' : '藏身处设施'),
        resources.player && '角色与商人', resources.collection && '资料库收集勾选'].filter(Boolean);
      if (request.action === 'reset-resources' && !names.length) {
        feedback.textContent = '请勾选至少一项重置范围。';
        return;
      }
      if (names.length && !confirm(`确认重置 ${modeNames[mode]} 的${names.join('、')}？`)) return;
      request.resources = resources;
    }
    busy = true;
    feedback.textContent = '正在保存…';
    try {
      const result = await api.managePrestige({ mode, ...request });
      if (!result?.ok) throw new Error(result?.error || '转生设置保存失败。');
      records = { ...records, [mode]: result.state };
      if (request.action === 'create' || request.action === 'edit') editor.hidden = true;
      render();
      feedback.textContent = request.action === 'purge-logs' ? `已删除 ${result.deleted} 个符合条件的日志会话。` : '已保存。';
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      busy = false;
    }
  }

  function open(detection = null) {
    if (dialog.open) return;
    mode = currentMode();
    detected = Boolean(detection);
    suggested = detection?.at || null;
    editor.hidden = true;
    feedback.textContent = '';
    $('#prestige-advanced').open = false;
    render();
    dialog.showModal();
  }

  function suggest(snapshot) {
    const activeMode = currentMode();
    const result = snapshot?.modes?.[activeMode]?.prestige;
    const cutoff = records[activeMode]?.cutoffTime || 0;
    if (!result?.prestige || (cutoff && (!result.at || result.at <= cutoff)) || dialog.open) return;
    const key = `${activeMode}@${result.at || 0}`;
    if (dismissed.has(key)) return;
    dismissed.add(key);
    open(result);
  }

  $('#set-log-prestige').addEventListener('click', () => open());
  $('#prestige-close').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('#prestige-reset-hideout').addEventListener('change', event => {
    $('#prestige-keep-stash').disabled = !event.target.checked;
  });
  $('#prestige-reset-resources').addEventListener('click', () =>
    submit({ action: 'reset-resources', confirmLevel: records[mode]?.prestigeLevel }));
  $('#prestige-new').addEventListener('click', () => { if (!busy) startEdit(null); });
  $('#prestige-edit-cancel').addEventListener('click', () => { if (!busy) editor.hidden = true; });
  $('#prestige-deactivate').addEventListener('click', () => submit({ action: 'activate', id: null }));
  $('#prestige-rebuild-story').addEventListener('click', () => submit({ action: 'rebuild-story' }));
  $('#prestige-purge').addEventListener('click', () => {
    const cutoff = records[mode]?.cutoffTime;
    if (!busy && cutoff && confirm(`永久删除 ${modeNames[mode]} 在 ${timeLabel(cutoff)} 前的独占日志会话？删除后无法用于历史回退。`)) {
      submit({ action: 'purge-logs', confirmCutoff: cutoff });
    }
  });
  editor.addEventListener('submit', event => {
    event.preventDefault();
    const timeInput = $('#prestige-time');
    const parsed = new Date(timeInput.value).getTime();
    // 同一时间在夏令时回拨时可对应两个时间戳，改档位时保留原切点。
    const cutoffTime = exactEditTime && new Date(localInput(exactEditTime)).getTime() === parsed ? exactEditTime : parsed;
    submit({ action: editingId ? 'edit' : 'create', id: editingId, cutoffTime,
      level: $('#prestige-level').valueAsNumber, note: $('#prestige-note').value });
  });

  return {
    open,
    setRecords(next) {
      if (!next) return;
      const changed = dialog.open && JSON.stringify(next[mode]) !== JSON.stringify(records[mode]);
      records = next;
      if (changed) render();
    },
    suggest,
  };
}
