// Keep guide matching local to the selected map and task. Ambiguous same-building
// matches are left in the separate guide layer instead of moving a task to another floor.
export function nearestTaskGuide(guides, taskId, point) {
  if (!taskId || !point) return null;
  const candidates = [];
  for (const g of guides || []) {
    if (g.kind !== 'task' || !g.taskIds?.includes(taskId)) continue;
    const p = g.position;
    const dy = Number.isFinite(point.y) ? Math.abs(point.y - p.y) : 0;
    if (dy > 2.6 || (Number.isFinite(point.bottom) && p.y < point.bottom - 1) ||
        (Number.isFinite(point.top) && p.y > point.top + 1)) continue;
    const distance = Math.hypot(point.x - p.x, point.z - p.z, dy);
    if (distance <= 8) candidates.push({ g, distance });
  }
  candidates.sort((a, b) => a.distance - b.distance);
  if (candidates.length > 1 && candidates[1].distance - candidates[0].distance < .75) return null;
  return candidates[0]?.g ?? null;
}

export function keyChoices(markers) {
  const choices = new Map();
  for (const marker of markers) {
    for (const item of marker.keyItems || []) {
      if (!item?.id) continue;
      if (!choices.has(item.id)) choices.set(item.id, { id: item.id, name: item.name || marker.label, count: 0 });
      choices.get(item.id).count++;
    }
  }
  return [...choices.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
}

export function keyMatches(marker, selected) {
  return !selected?.size || marker.keyItems?.some(item => selected.has(item.id));
}

export function buildKeyMenu(markers, selection, onChange) {
  const choices = keyChoices(markers);
  const menu = document.createElement('details');
  menu.className = 'key-menu';
  const title = document.createElement('summary');
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = '查找钥匙 / 房号';
  input.setAttribute('aria-label', input.placeholder);
  const all = document.createElement('button');
  all.type = 'button';
  all.textContent = '显示全部';
  const list = document.createElement('div');
  const selected = new Set(choices.filter(item => !selection || selection.has(item.id)).map(item => item.id));
  const sync = () => {
    title.textContent = selected.size !== choices.length ? `已选 ${selected.size} / ${choices.length} 种` : `全部 ${choices.length} 种钥匙`;
    for (const row of list.children) {
      row.hidden = !row.textContent.toLowerCase().includes(input.value.trim().toLowerCase());
      row.firstChild.checked = selected.has(row.firstChild.value);
    }
  };
  for (const item of choices) {
    const row = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox'; box.value = item.id;
    row.append(box, `${item.name} · ${item.count}`);
    box.addEventListener('change', () => {
      if (box.checked) selected.add(item.id); else selected.delete(item.id);
      sync(); onChange(selected.size === choices.length ? null : new Set(selected));
    });
    list.append(row);
  }
  input.addEventListener('input', sync);
  all.addEventListener('click', () => {
    for (const item of choices) selected.add(item.id);
    input.value = ''; sync(); onChange(selected.size === choices.length ? null : new Set(selected));
  });
  menu.append(title, input, all, list);
  sync();
  return menu;
}
