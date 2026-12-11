'use strict';

(() => {
  // Stable IDs are shared by the quest/economy dumps. Localized names are not identities.
  const traders = [
    ['54cb50c76803fa8b248b4571', 'prapor', '俄商', 'Prapor'],
    ['54cb57776803fa99248b456e', 'therapist', '大妈', 'Therapist'],
    ['579dc571d53a0658a154fbec', 'fence', '黑商', 'Fence'],
    ['58330581ace78e27b8b10cee', 'skier', '配件商', 'Skier'],
    ['5935c25fb3acc3127c3d8cd9', 'peacekeeper', '美商', 'Peacekeeper'],
    ['5a7c2eca46aef81a7ca2145d', 'mechanic', '机械师', 'Mechanic'],
    ['5ac3b934156ae10c4430e83c', 'ragman', '服装商', 'Ragman'],
    ['5c0647fdd443bc2504c2d371', 'jaeger', '猎人', 'Jaeger'],
    ['656f0f98d80a697f855d34b1', 'btr-driver', 'BTR 司机', 'BTR Driver'],
    ['638f541a29ffd1183d187f57', 'lightkeeper', '灯塔商人', 'Lightkeeper'],
    ['6617beeaa9cfa777ca915b7c', 'ref', '裁判', 'Ref'],
  ];
  const byKey = new Map();
  for (const [id, slug, community, original] of traders) {
    const names = { community, original };
    byKey.set(id, names);
    byKey.set(slug, names);
  }

  const streetsId = '5714dc692459777137212e12';
  // https://www.eftarkov.com/map/5714dc692459777137212e12 (地图标注). The existing
  // Concordia label sits at 小康科迪亚. 大康科迪亚 is a separate surveyed building.
  const streetsAliases = new Map([
    ['Lexos 车行', '4S店'], ['Pinewood 酒店', '松木酒店'], ['Concordia 公寓', '小康科迪亚'],
    ['Kilmov 购物中心', 'Klimov商场'], ['Beluga 饭店', '白鲸餐厅'], ['建筑工地', '工地'],
    ['剧院', '电影院'], ['金融办', '金融办公室'], ['Prestigio 咖啡', '咖啡店（Prestigio）'],
    ['药店 #1', '药店'], ['药店 #2', '药店'], ['药店 #3', '药店'],
    ['Sparja 杂货店', '超市'], ['Cardinal 银行', '银行'], ['Tar银行', '银行'],
  ]);
  // New labels only where the Wiki and tarkov.dev refer to distinct places. Point coordinates
  // are checked against existing map locks (Negotiation Room and Concordia) or transformed
  // from the Wiki's ground-floor SVG using matched landmarks (the Yellow Building and stores).
  const streetsExtra = [
    { text: '调解室', position: [165.19, 165.05], bottom: 1.81, top: 1.81 },
    { text: '小黄楼', position: [64.1, 345.5] },
    { text: '大康科迪亚', position: [229.5, 406.3] },
    { text: '超市', qualifier: '松木酒店南', position: [-41.1, 154.2] },
    { text: '超市', qualifier: '内务部南', position: [-200.6, 182.6] },
    { text: '超市', qualifier: '大康科迪亚西', position: [274.4, 385.3] },
  ];

  function traderName(traderIdOrSlug, fallback, communityNames = true) {
    const key = typeof traderIdOrSlug === 'string' ? traderIdOrSlug.trim().toLowerCase() : '';
    const names = byKey.get(key);
    return (communityNames === false ? names?.original : names?.community) || fallback || '';
  }

  function landmarkLabels(mapId, upstream, communityNames = true) {
    if (mapId !== streetsId || communityNames === false) return upstream;
    const candidates = upstream.map(label => ({ label, alias: streetsAliases.get(label.text) }));
    for (const label of streetsExtra) candidates.push({ label, alias: label.text, extra: true });
    const counts = new Map();
    for (const { alias, label } of candidates) {
      const name = alias || label.text;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    const seen = new Map();
    return candidates.map(({ label, alias, extra }) => {
      if (!alias) return label;
      if (counts.get(alias) === 1) return { ...label, displayName: alias, wikiOnly: !!extra };
      const ordinal = (seen.get(alias) || 0) + 1;
      seen.set(alias, ordinal);
      const suffix = label.qualifier || label.text.match(/#\s*(\d+)$/u)?.[0] || (label.text !== alias ? `（${label.text}）` : ` #${ordinal}`);
      const displayName = suffix.startsWith('（') ? alias + suffix : `${alias} ${suffix}`;
      return { ...label, displayName, wikiOnly: !!extra };
    });
  }

  const names = Object.freeze({ traderName, landmarkLabels });
  if (typeof module === 'object' && module.exports) module.exports = names;
  globalThis.AquaDisplayNames = names;
})();
