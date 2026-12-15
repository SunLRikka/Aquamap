const zhSite = 'https://www.eftarkov.com';
const enSite = 'https://escapefromtarkov.fandom.com/wiki/';
const categories = {
  boss: ['boss', 'Bosses'], task: ['task', 'Quests'], item: ['item', 'Loot'],
  key: ['item', 'Keys_%26_Intel'], map: ['map', 'Locations'],
};
const bossPages = {
  reshala: 'Reshala', knight: 'Knight', 'cultist-priest': 'Cultists', cultists: 'Cultists',
  'big-pipe': 'Big_Pipe', birdeye: 'Birdeye', 'the-goons': 'The_Goons',
  glukhar: 'Glukhar', partisan: 'Partisan', rogue: 'Rogues', raider: 'Scav_Raiders',
  killa: 'Killa', tagilla: 'Tagilla', shturman: 'Shturman', sanitar: 'Sanitar',
  kaban: 'Kaban', kollontay: 'Kollontay', zryachiy: 'Zryachiy',
};

function detailUrl(raw, hosts, pattern) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password &&
        hosts.includes(url.host) && pattern.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

export function wikiLinks({ type = 'map', id, slug, zh, en, sourcesOnly = false } = {}) {
  const [zhPath, enPage] = categories[type] || categories.map;
  const suppliedZh = detailUrl(zh, ['www.eftarkov.com', 'eftarkov.com'], /^\/(?:boss|task|item|map|storyline)\/[^/]+/);
  const suppliedEn = detailUrl(en, ['escapefromtarkov.fandom.com'], /^\/wiki\/[^/]+/);
  const keyedZh = zhPath !== 'map' && /^[a-f0-9]{24}$/i.test(id) ? zhSite + '/' + zhPath + '/' + id : null;
  const bossPage = type === 'boss' && Object.hasOwn(bossPages, slug) ? enSite + bossPages[slug] : null;
  const zhDetail = suppliedZh || keyedZh;
  const enDetail = suppliedEn || bossPage;
  return [
    { label: '中文 Wiki', url: zhDetail || zhSite + '/' + zhPath, fallback: !zhDetail },
    { label: '英文 Wiki', url: enDetail || enSite + enPage, fallback: !enDetail },
  ].filter(link => !sourcesOnly || !link.fallback);
}

export function wikiButtonsHtml(input, className = 'wiki-link') {
  return wikiLinks(input).map(({ label, url, fallback }) =>
    '<button type="button" class="' + className + '" data-act="open-url" data-url="' +
    url.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;') + '"' +
    (fallback ? ' title="暂无可靠的详情链接，打开分类页"' : '') + '>' +
    label + (fallback ? '（分类）' : '') + '</button>').join('');
}

export function appendWikiButtons(container, input, openExternal, doc = container.ownerDocument) {
  const holder = doc.createElement('span');
  holder.className = 'wiki-links';
  for (const { label, url, fallback } of wikiLinks(input)) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'wiki-link';
    button.textContent = label + (fallback ? '（分类）' : '');
    if (fallback) button.title = '暂无可靠的详情链接，打开分类页';
    button.addEventListener('click', () => openExternal(url));
    holder.append(button);
  }
  container.append(holder);
}
