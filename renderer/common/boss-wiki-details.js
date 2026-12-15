import { appendWikiButtons } from './wiki-links.js';

const site = 'https://www.eftarkov.com';
const entityPath = /^\/(?:boss|item|task|map)\/[a-f0-9]{24}(?:\?marker=[a-f0-9]{24})?$/;
const mediaPath = /^\/uploads\/(?:[a-zA-Z0-9_/.-]|%20)+\.(?:aac|mp3|ogg|webp|png|jpg|jpeg)$/;
const normalized = name => String(name || '').toLowerCase().replace(/[\s_]+/g, '-');
export const bossWikiMediaUrl = path => mediaPath.test(path) ? site + path : '';
const wikiNames = {
  'cultist-priest': '邪教徒祭司',
  rogue: '游荡者',
  raider: '掠夺者',
  af: '俄军',
  'ded-moroz': '圣诞老人',
  'black-div': '黑色军团[游荡]',
};

let snapshot;
export function loadBossDetails() {
  snapshot ||= fetch('app://data/wiki-boss-details.json').then(response => {
    if (!response.ok) throw new Error('无法加载 Boss 资料');
    return response.json();
  }).catch(() => {
    snapshot = null;
    return null;
  });
  return snapshot;
}

export function findBossDetails(snapshotData, key, wikiId, mapKey) {
  const entries = snapshotData?.entries || {};
  if (wikiId && Object.hasOwn(entries, wikiId)) return { wikiId, ...entries[wikiId] };
  const name = key === 'black-div' && mapKey === 'terminal' ? '黑色军团[码头]' : wikiNames[key] || key;
  const match = Object.entries(entries).find(([, page]) => normalized(page.name) === normalized(name));
  return match ? { wikiId: match[0], ...match[1] } : null;
}

export function appendBossDetails(container, pages, { displayName, openExternal }) {
  const doc = container.ownerDocument;
  function element(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function chip(item) {
    const url = entityPath.test(item.path) ? site + item.path : '';
    const node = element(url ? 'button' : 'span', 'qg-reward-chip');
    if (url) {
      node.type = 'button';
      node.addEventListener('click', () => openExternal(url));
    }
    const imageUrl = bossWikiMediaUrl(item.image);
    if (imageUrl) {
      const img = element('img', 'qg-reward-icon');
      img.src = imageUrl;
      img.loading = 'lazy';
      img.alt = '';
      node.append(img);
    }
    node.append(item.name);
    return node;
  }

  function items(entries) {
    const list = element('div', 'qg-reward-values');
    list.append(...entries.map(chip));
    return list;
  }

  function facts(entries) {
    const list = element('dl', 'boss-wiki-facts');
    for (const [label, value] of entries) {
      list.append(element('dt', null, label), element('dd', null, value));
    }
    return list;
  }

  function block(parent, title) {
    const section = element('section', 'qg-block');
    section.append(element('h5', 'qg-title', title));
    parent.append(section);
    return section;
  }

  for (const { key, page } of pages) {
    if (!page) continue;
    const profile = pages.length > 1 ? element('details', 'boss-wiki-profile') : element('div');
    if (pages.length > 1) profile.append(element('summary', 'qg-title', displayName(key, page.name)));
    if (page.health.length) block(profile, '生命值').append(facts(page.health));
    for (const { title, spawns, relations, tasks, gear, audio, gallery, aliases } of page.sections) {
      const section = block(profile, title);
      for (const spawn of spawns || []) {
        const card = element('div', 'boss-wiki-spawn');
        card.append(chip(spawn), element('strong', 'boss-wiki-rate', spawn.rate), facts(spawn.facts));
        section.append(card);
      }
      if (relations) section.append(items(relations));
      if (tasks) section.append(items(tasks));
      for (const group of gear || []) {
        section.append(element('h6', 'boss-wiki-subtitle', group.title));
        if (!group.items.some(item => item.ammo?.length)) {
          section.append(items(group.items));
          continue;
        }
        for (const gun of group.items) {
          const card = element('div', 'boss-wiki-spawn');
          card.append(chip(gun));
          if (gun.ammo?.length) card.append(element('div', 'muted', '可使用弹药'), items(gun.ammo));
          section.append(card);
        }
      }
      for (const path of audio || []) {
        const url = bossWikiMediaUrl(path);
        if (!url) continue;
        const player = element('audio');
        player.controls = true;
        player.preload = 'none';
        player.src = url;
        section.append(player);
      }
      if (gallery) {
        const grid = element('div', 'boss-wiki-gallery');
        for (const path of gallery) {
          const url = bossWikiMediaUrl(path);
          if (!url) continue;
          const button = element('button', null);
          button.type = 'button';
          const img = element('img');
          img.src = url;
          img.alt = '打开官方宣传图';
          img.loading = 'lazy';
          button.append(img);
          button.addEventListener('click', () => openExternal(img.src));
          grid.append(button);
        }
        section.append(grid);
      }
      if (aliases) section.append(items(aliases.map(name => ({ name }))));
    }
    if (pages.length > 1) {
      appendWikiButtons(profile, { type: 'boss', slug: key, id: page.wikiId }, openExternal);
    }
    container.append(profile);
  }
}
