export function parseMirrorFile(text, json) {
  if (json) {
    const rows = JSON.parse(text);
    if (!Array.isArray(rows) || rows.length > 20 || rows.some(row =>
      !row || typeof row.url !== 'string' || row.url.length > 256 || typeof row.enabled !== 'boolean')) {
      throw new Error('镜像列表格式无效');
    }
    return rows;
  }
  const rows = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (rows.length > 20) throw new Error('镜像列表最多 20 项');
  return rows.map(line => {
    const disabled = line.startsWith('#');
    const url = disabled ? line.slice(1).trim() : line;
    if (!url || url.length > 256) throw new Error('镜像地址格式无效');
    return { url, enabled: !disabled };
  });
}

export function bindUpdateMirrors(doc, api) {
  const get = name => doc.getElementById('update-mirror-' + name);
  const root = get('rows');
  const status = message => { get('status').textContent = message; };
  let defaults = [];

  function read() {
    return [...root.children].map(row => ({
      url: row.querySelector('input[type=text]').value.trim(),
      enabled: row.querySelector('input[type=checkbox]').checked,
    }));
  }

  function draw(rows) {
    root.replaceChildren();
    for (const [index, row] of rows.entries()) {
      const div = doc.createElement('div');
      div.className = 'mirror-row';
      const enabled = doc.createElement('input');
      enabled.type = 'checkbox';
      enabled.checked = row.enabled;
      enabled.setAttribute('aria-label', '启用镜像 ' + (index + 1));
      const url = doc.createElement('input');
      url.type = 'text';
      url.maxLength = 256;
      url.value = row.url;
      url.placeholder = 'https://mirror.example/';
      url.setAttribute('aria-label', '镜像 URL ' + (index + 1));
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.textContent = '删除';
      remove.onclick = () => { div.remove(); status('列表有未保存的改动'); };
      div.oninput = () => status('列表有未保存的改动');
      div.append(enabled, url, remove);
      root.append(div);
    }
  }

  async function refresh() {
    try {
      const config = await api.getUpdateMirrors();
      defaults = config.defaults;
      draw(config.rows);
      status('');
    } catch {
      status('读取镜像列表失败');
    }
  }

  get('add').onclick = () => {
    const rows = read();
    if (rows.length >= 20) return status('镜像列表最多 20 项');
    draw([...rows, { url: '', enabled: true }]);
    root.lastElementChild.querySelector('input[type=text]').focus();
    status('列表有未保存的改动');
  };
  get('reset').onclick = () => { draw(defaults); status('已载入默认列表，保存后生效'); };
  get('save').onclick = async () => {
    try {
      await api.setConfig({ updateMirrors: read() });
      await refresh();
      status('镜像列表已保存');
    } catch {
      status('保存失败。请输入有效的 HTTPS 镜像前缀，再重试。');
    }
  };
  const file = get('file');
  get('import').onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    try {
      if (selected.size > 16384) throw new Error('镜像文件过大');
      draw(parseMirrorFile((await selected.text()).replace(/^\uFEFF/, ''), /\.json$/i.test(selected.name)));
      status('已导入列表，保存后生效');
    } catch {
      status('导入失败，请检查 TXT 或 JSON 格式');
    }
  };
  for (const ext of ['txt', 'json']) get(ext).onclick = () => {
    const rows = read().filter(row => row.url);
    const content = ext === 'json' ? JSON.stringify(rows, null, 2) :
      rows.map(row => (row.enabled ? '' : '# ') + row.url).join('\n');
    const url = URL.createObjectURL(new Blob([content + '\n'], { type: 'text/plain;charset=utf-8' }));
    const link = doc.createElement('a');
    link.href = url;
    link.download = 'SunMap-mirrors.' + ext;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return { refresh };
}
