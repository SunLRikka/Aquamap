const changeLabels = { new: '＋ 首次录入', up: '↑ 提升', down: '↓ 下降', mixed: '↕ 多项变化',
  done: '✓ 已完成', failed: '↓ 失败', skip: '？待核对', same: '＝ 无变化' };
export function changeSymbol(kind) { return changeLabels[kind][0]; }
export function changeKind(old, value) {
  return old == null ? 'new' : value === old ? 'same' : value > old ? 'up' : 'down';
}
export function groupScanRows(container, rows) {
  for (const [kind, label] of Object.entries(changeLabels)) {
    const group = rows.filter(row => row.dataset.change === kind);
    if (!group.length) continue;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    details.dataset.scanGroup = kind;
    summary.dataset.change = kind;
    summary.textContent = `${label} · ${group.length}`;
    details.open = kind !== 'same';
    details.append(summary, ...group);
    container.append(details);
  }
}
