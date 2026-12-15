'use strict';

(() => {
  // Stable IDs are shared by the quest/economy dumps. Localized names are not identities.
  const traders = [
    ['54cb50c76803fa8b248b4571', 'prapor', '俄商', 'Prapor'],
    ['54cb57776803fa99248b456e', 'therapist', '大妈', 'Therapist'],
    ['579dc571d53a0658a154fbec', 'fence', '黑商', 'Fence'],
    ['58330581ace78e27b8b10cee', 'skier', 'Skier', 'Skier'],
    ['5935c25fb3acc3127c3d8cd9', 'peacekeeper', '美商', 'Peacekeeper'],
    ['5a7c2eca46aef81a7ca2145d', 'mechanic', '枪匠', 'Mechanic'],
    ['5ac3b934156ae10c4430e83c', 'ragman', '服装商', 'Ragman'],
    ['5c0647fdd443bc2504c2d371', 'jaeger', '耶格', 'Jaeger'],
    ['656f0f98d80a697f855d34b1', 'btr-driver', 'BTR 司机', 'BTR Driver'],
    ['638f541a29ffd1183d187f57', 'lightkeeper', '灯塔商人', 'Lightkeeper'],
    ['6617beeaa9cfa777ca915b7c', 'ref', '竞技场裁判', 'Ref'],
    // These entries use the stock display name until a distinct community name is established.
    ['68fe15910f29ba3fdbba9d54', 'taran', null, 'Taran'],
    ['68fe15990f29ba3fdbba9d55', 'radio-station', null, 'Radio Station'],
    ['688246518448b05efd61d461', 'mr-kerman', null, 'Mr. Kerman'],
    ['688246958448b05efd61d462', 'voevoda', null, 'Voevoda'],
    ['69e0d6cc77b63940375b9173', 'survivor', null, 'Survivor'],
  ];
  const byKey = new Map();
  for (const [id, slug, community, original] of traders) {
    const names = { community, original };
    byKey.set(id, names);
    byKey.set(slug, names);
  }

  const streetsId = '5714dc692459777137212e12';
  // Wiki map-config, category 地图标注, floor 1. Keep each name tied to its source ID.
  // The bulk map already identifies these landmarks. Keep its coordinates and raw names
  // so saved custom aliases continue to use the same mapLandmarkKey.
  const streetsAliases = new Map([
    ['Lexos 车行', ['4S店', '6ac266ee71e8ad83597b5b01']],
    ['Pinewood 酒店', ['松木酒店', '6ac263984a45322a7a3b7301']],
    ['Concordia 公寓', ['小康科迪亚', '6ac2677f9301feb6a7351601']],
    ['Kilmov 购物中心', ['Klimov商场', '6ac263b9a05a6d0d26e2ab01']],
    ['Beluga 饭店', ['白鲸餐厅', '6ac263a5ed0640690f44d901']],
    ['建筑工地', ['工地', '6ac263e62c93035a1deb2301']],
    ['剧院', ['电影院', '6ac264d9c62522ec64bfee01']],
    ['金融办', ['金融办公室', '6ac266728917ebb1baae9601']],
    ['Prestigio 咖啡', ['咖啡店', '6ac2644a204363a534cd8701', '咖啡店（Prestigio）']],
    ['药店 #1', ['药店', '6ac26388ee41d4f30d7e2a01', '药店 #1']],
    ['药店 #2', ['药店', '6ac263813587c3f8a4e4b801', '药店 #2']],
    ['药店 #3', ['药店', '6ac2637cd3c1b5ec27f84b01', '药店 #3']],
    ['Sparja 杂货店', ['超市', '6ac264be3dbfb3149d36f001', '超市（Sparja 杂货店）']],
    ['Cardinal 银行', ['银行', '6ac263d3c311d4dccb841a01', '银行（Cardinal 银行）']],
    ['Tar银行', ['银行', '6ac263da604f3da178675e01', '银行（Tar银行）']],
  ]);
  // Only distinct locations without an upstream label need their own markers. World
  // positions use the Negotiation Room door or a fit between the two map drawings.
  const streetsExtra = [
    { text: '调解室', wikiMarkerId: '6ac2672e4749ed5ce3a43901', position: [165.19, 165.05], bottom: 1.81, top: 1.81 },
    { text: '小黄楼', wikiMarkerId: '6ac267172b3877d14a55af01', position: [64.1, 345.5] },
    { text: '大康科迪亚', wikiMarkerId: '6ac26417a755ac8ab3da1701', position: [229.5, 406.3] },
    { text: '超市', wikiMarkerId: '6ac264af38b935d158783101', qualifier: '松木酒店南', position: [-41.1, 154.2] },
    { text: '超市', wikiMarkerId: '6ac264b7db548fb1e48b3201', qualifier: '内务部南', position: [-200.6, 182.6] },
    { text: '超市', wikiMarkerId: '6ac264c44e50a4accb4a2b01', qualifier: '大康科迪亚西', position: [274.4, 385.3] },
  ];

  function traderName(traderIdOrSlug, fallback, communityNames = true) {
    const key = typeof traderIdOrSlug === 'string' ? traderIdOrSlug.trim().toLowerCase() : '';
    const names = byKey.get(key);
    return (communityNames === false ? names?.original : names?.community) || fallback || names?.original || '';
  }

  function landmarkLabels(mapId, upstream, communityNames = true) {
    if (mapId !== streetsId || communityNames === false || originalNames) return upstream;
    return [
      ...upstream.map(label => {
        const alias = streetsAliases.get(label.text);
        if (!alias) return label;
        const [wikiTitle, wikiMarkerId, displayName = wikiTitle] = alias;
        return { ...label, displayName, wikiTitle, wikiMarkerId, wikiOnly: false };
      }),
      ...streetsExtra.map(label => ({
        ...label, wikiTitle: label.text, wikiOnly: true, wikiFloorLayer: '__base__',
        displayName: label.qualifier ? `${label.text} ${label.qualifier}` : label.text,
      })),
    ];
  }

  const bosses = {
    reshala: 'Reshala', knight: 'Knight', partisan: 'Partisan', shturman: 'Shturman',
    sanitar: 'Sanitar', glukhar: 'Glukhar', killa: 'Killa', tagilla: 'Tagilla',
    kaban: 'Kaban', kollontay: 'Kollontay', zryachiy: 'Zryachiy',
    'cultist-priest': '邪教徒祭司', 'shadow-of-tagilla': 'Shadow of Tagilla',
    'the-wedge': 'The Wedge', rogue: '游荡者', raider: '掠夺者', 'black-div': '黑色军团',
    af: '俄军', 'terminal-boss': '随机 Boss',
  };
  // These Chinese titles appear as page titles in data/wiki-boss-details.json.
  const chineseBosses = {
    'cultist-priest': '邪教徒祭司', rogue: '游荡者', raider: '掠夺者', 'black-div': '黑色军团', af: '俄军',
  };
  const englishBosses = {
    'cultist-priest': 'Cultist Priest', rogue: 'Rogue', raider: 'Scav Raider',
    'black-div': 'Black Division', af: 'Armed Forces',
  };
  const wikiBossKeys = {
    ...Object.fromEntries(Object.keys(bosses).map(key => [key, key])),
    wedge: 'the-wedge', '邪教徒': 'cultist-priest', '游荡者': 'rogue', '掠夺者': 'raider',
    '黑色军团': 'black-div', '俄军': 'af', '俄军哨塔守卫': 'af',
  };
  function wikiBossKey(value) {
    const key = String(value || '').trim().toLowerCase().replace(/[ _]+/g, '-');
    return Object.hasOwn(wikiBossKeys, key) ? wikiBossKeys[key] : null;
  }

  const entryLimit = 1000;
  const textLimit = 160000;
  const valueLimit = 48;
  const schemeLimit = 12;
  const banned = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>&]/u;
  const entryKey = /^(?:boss\/[a-z0-9][a-z0-9-]{0,79}|task\/[a-z0-9][a-z0-9_-]{0,79}|place\/[a-z0-9-]{1,64}(?:\/[^\u0000-\u0020=]{1,600})?)$/;
  let activeNames = new Map();
  let originalNames = false;

  function safeName(value, limit = valueLimit) {
    const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
    return name && name.length <= limit * 2 && [...name].length <= limit && !banned.test(name) ? name : '';
  }

  function parseNameEntries(text) {
    if (typeof text !== 'string' || text.length > textLimit) throw new Error('译名文本超过 160,000 字符');
    const entries = new Map();
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      const split = line.indexOf('=');
      const key = line.slice(0, split).trim();
      const name = safeName(line.slice(split + 1));
      if (split < 0 || !entryKey.test(key) || banned.test(key) || !name) {
        throw new Error(`第 ${index + 1} 行格式有误，译名最多 48 个字符`);
      }
      if (entries.has(key)) throw new Error(`第 ${index + 1} 行的对象重复`);
      entries.set(key, name);
      if (entries.size > entryLimit) throw new Error('每套方案最多 1,000 条译名');
    }
    return entries;
  }

  function readNameSchemes(raw) {
    const schemes = [];
    for (const item of (Array.isArray(raw?.schemes) ? raw.schemes.slice(0, schemeLimit) : [])) {
      const name = safeName(item?.name, 24);
      if (!name || name === 'default' || name === 'original' || schemes.some(scheme => scheme.name === name)) continue;
      try {
        const entries = parseNameEntries(item.text);
        const text = [...entries].map(([key, value]) => `${key} = ${value}`).join('\n');
        if (text.length <= textLimit) schemes.push({ name, text });
      } catch { /* Ignore an invalid saved scheme. */ }
    }
    const active = raw?.active === 'original' || schemes.some(scheme => scheme.name === raw?.active) ? raw.active : 'default';
    return { active, schemes };
  }

  function setNameScheme(raw) {
    const { active, schemes } = readNameSchemes(raw);
    originalNames = active === 'original';
    activeNames = parseNameEntries(schemes.find(scheme => scheme.name === active)?.text || '');
  }

  function activeNameSignature(raw) {
    return JSON.stringify([raw?.active, raw?.schemes?.find?.(scheme => scheme.name === raw.active)?.text]);
  }

  function bossKey(value) {
    const key = String(value || '').trim().toLowerCase().replace(/[ _]+/g, '-');
    return wikiBossKey(key) || key;
  }

  function bossName(key, fallback) {
    const id = bossKey(key);
    const original = (Object.hasOwn(englishBosses, id) && englishBosses[id]) ||
      (Object.hasOwn(bosses, id) && bosses[id]) || fallback || key || 'Boss';
    return activeNames.get('boss/' + id) || (!originalNames && Object.hasOwn(chineseBosses, id) && chineseBosses[id]) || original;
  }

  function placeKey(mapId, name) {
    return 'place/' + mapId + (name ? '/' + encodeURIComponent(String(name).toWellFormed()) : '');
  }

  function locationName(mapId, name, communityNames = true, localized = name) {
    const custom = activeNames.get(placeKey(mapId, name));
    if (custom) return custom;
    if (communityNames && !originalNames && mapId === streetsId && streetsAliases.has(name)) {
      const [wikiTitle, , alias = wikiTitle] = streetsAliases.get(name);
      return alias;
    }
    return communityNames && !originalNames ? localized : name;
  }

  const englishMaps = {
    'ground-zero': 'Ground Zero', 'streets-of-tarkov': 'Streets of Tarkov', customs: 'Customs',
    factory: 'Factory', interchange: 'Interchange', 'the-lab': 'The Lab', lighthouse: 'Lighthouse',
    reserve: 'Reserve', shoreline: 'Shoreline', woods: 'Woods', terminal: 'Terminal',
    icebreaker: 'Icebreaker', 'the-labyrinth': 'The Labyrinth',
  };
  function mapName(mapId, name, key) {
    const english = Object.hasOwn(englishMaps, key) ? englishMaps[key] : '';
    const original = english && name?.endsWith('疫区') ? 'Infected ' + english : english;
    return activeNames.get(placeKey(mapId)) || (originalNames && original) || name || original || '';
  }

  function taskOriginal(task) {
    if (task.nameEn) return task.nameEn;
    try {
      const wiki = new URL(task.wiki);
      if (wiki.hostname === 'escapefromtarkov.fandom.com' && /^\/wiki\/[^/]+$/.test(wiki.pathname)) {
        return decodeURIComponent(wiki.pathname.slice(6)).replaceAll('_', ' ');
      }
    } catch { /* The local title is the fallback. */ }
    return task.name;
  }

  function taskName(task) {
    return activeNames.get('task/' + task.id) || (originalNames ? taskOriginal(task) : task.name);
  }

  const names = Object.freeze({
    traderName, landmarkLabels, bossName, bossKey, wikiBossKey, locationName, placeKey, mapName, taskName, taskOriginal,
    safeName, parseNameEntries, readNameSchemes, setNameScheme, activeNameSignature, textLimit, schemeLimit,
  });
  if (typeof module === 'object' && module.exports) module.exports = names;
  globalThis.AquaDisplayNames = names;
})();
