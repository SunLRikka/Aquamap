export function bindNameSchemes({ getConfig, saveConfig, getEntries }) {
  const byId = id => document.getElementById(id);
  const section = byId('name-schemes');
  const active = byId('name-scheme-active');
  const title = byId('name-scheme-title');
  const text = byId('name-scheme-text');
  const file = byId('name-scheme-file');
  const kind = byId('name-entry-kind');
  const filter = byId('name-entry-filter');
  const pick = byId('name-entry-pick');
  const status = byId('name-scheme-status');
  const names = globalThis.AquaDisplayNames;
  const settings = () => names.readNameSchemes(getConfig());
  let searchRevision = 0;

  function render() {
    const { schemes, active: selected } = settings();
    const scheme = schemes.find(entry => entry.name === selected);
    active.replaceChildren(new Option('默认（中文 Wiki 优先）', 'default'),
      new Option('全部原名', 'original'), ...schemes.map(entry => new Option(entry.name, entry.name)));
    active.value = selected;
    title.value = scheme?.name || '';
    text.value = scheme?.text || '';
    byId('name-scheme-delete').disabled = !scheme;
  }

  async function refreshEntries() {
    const revision = ++searchRevision;
    try {
      const query = filter.value.trim().toLowerCase();
      const records = await getEntries(kind.value);
      if (revision !== searchRevision) return;
      const choices = records.filter(({ key, label }) => (key + ' ' + label).toLowerCase().includes(query)).slice(0, 100);
      pick.replaceChildren(...choices.map(({ key, label }) => new Option(label, key)));
      byId('name-entry-add').disabled = !choices.length;
    } catch {
      if (revision === searchRevision) status.textContent = '暂时无法读取条目。';
    }
  }

  async function run(operation) {
    status.textContent = '';
    try { await operation(); }
    catch (error) { status.textContent = error.message || '无法完成操作'; }
  }

  section.addEventListener('toggle', () => {
    if (!section.open) return;
    render();
    void refreshEntries();
  });
  kind.addEventListener('change', () => { filter.value = ''; void refreshEntries(); });
  filter.addEventListener('input', refreshEntries);
  active.addEventListener('change', () => run(async () => {
    await saveConfig({ ...settings(), active: active.value });
    render();
  }));
  byId('name-entry-add').addEventListener('click', () => run(() => {
    const entries = names.parseNameEntries(text.value);
    const key = pick.value;
    if (!key || entries.has(key)) return;
    const value = pick.selectedOptions[0].textContent;
    const next = [text.value.trim(), `${key} = ${value}`].filter(Boolean).join('\n');
    names.parseNameEntries(next);
    text.value = next;
  }));
  byId('name-scheme-save').addEventListener('click', () => run(async () => {
    const name = names.safeName(title.value, 24);
    if (!name || ['default', 'original'].includes(name)) throw new Error('输入有效的方案名称，最多 24 个字符');
    names.parseNameEntries(text.value);
    const { schemes } = settings();
    const next = [...schemes.filter(entry => entry.name !== name), { name, text: text.value }];
    if (next.length > names.schemeLimit) throw new Error('最多保存 12 套方案');
    const clean = names.readNameSchemes({ active: name, schemes: next });
    if (clean.active !== name) throw new Error('方案文本过长');
    await saveConfig(clean);
    render();
    status.textContent = '方案已保存并启用。';
  }));
  byId('name-scheme-delete').addEventListener('click', () => run(async () => {
    const { active: selected, schemes } = settings();
    if (!schemes.some(entry => entry.name === selected)) return;
    await saveConfig({ active: 'default', schemes: schemes.filter(entry => entry.name !== selected) });
    render();
  }));
  byId('name-scheme-import').addEventListener('click', () => file.click());
  file.addEventListener('change', () => run(async () => {
    const source = file.files[0];
    file.value = '';
    if (!source) return;
    if (source.size > names.textLimit * 4 + 3) throw new Error('TXT 文件过大');
    const body = new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer());
    names.parseNameEntries(body);
    text.value = body;
    title.value = names.safeName(source.name.replace(/\.txt$/i, ''), 24);
    status.textContent = '已载入编辑区，核对后点击保存并使用。';
  }));
  byId('name-scheme-export').addEventListener('click', () => run(() => {
    const entries = names.parseNameEntries(text.value);
    const body = [...entries].map(([key, value]) => `${key} = ${value}`).join('\n');
    if (body.length > names.textLimit) throw new Error('方案文本过长');
    const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = (names.safeName(title.value, 24).replace(/[\\/:*?"|]/g, '_') || 'SunMap-译名方案') + '.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
}
