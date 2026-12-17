export function setCarryOnly(panel, button, enabled) {
  panel.classList.toggle('quest-carry-only', enabled);
  button.setAttribute('aria-expanded', String(!enabled));
  button.textContent = enabled ? '展开任务列表' : '仅看本图要带';
}

export function carryDetailGroups(bring, carriedBy) {
  const owners = key => bring.members.filter(member => carriedBy.get(member.id)?.has(key)).map(member => member.name);
  const keys = bring.keys.map(key => {
    const id = [...key.ids].sort().join('|');
    const neededBy = bring.members.filter(member => member.bring.keys.some(item => [...item.ids].sort().join('|') === id))
      .map(member => member.name);
    return { name: key.names.join(' 或 '), tasks: key.tasks, owners: owners('k:' + id), neededBy };
  });
  return [
    { name: '钥匙', rows: keys },
    ...bring.members.map(member => ({
      name: `${member.name} · 消耗品`,
      color: member.color,
      rows: member.bring.items.map(item => ({
        name: `${item.name} ×${item.count}${item.alt > 1 ? `（${item.alt} 种可选）` : ''}`,
        tasks: item.tasks,
        owners: owners('i:' + item.id),
      })),
    })),
  ].filter(group => group.rows.length);
}

export function renderCarryDetails(container, groups) {
  const doc = container.ownerDocument;
  const fragment = doc.createDocumentFragment();
  for (const { name, color, rows } of groups) {
    const group = doc.createElement('section');
    const heading = doc.createElement('h3');
    heading.textContent = name;
    if (color) heading.style.color = color;
    const list = doc.createElement('ul');
    for (const row of rows) {
      const item = doc.createElement('li');
      const label = doc.createElement('strong');
      label.textContent = row.name;
      item.append(label);
      for (const detail of [
        row.neededBy?.length ? `需要：${row.neededBy.join('、')}` : '',
        row.tasks?.length ? `任务：${row.tasks.join('、')}` : '',
        row.owners.length ? `已带：${row.owners.join('、')}` : '暂无已带记录',
      ]) {
        if (!detail) continue;
        const text = doc.createElement('span');
        text.textContent = detail;
        item.append(text);
      }
      list.append(item);
    }
    group.append(heading, list);
    fragment.append(group);
  }
  if (!groups.length) {
    const empty = doc.createElement('p');
    empty.textContent = '当前地图没有已知要带物品。';
    fragment.append(empty);
  }
  container.replaceChildren(fragment);
}
