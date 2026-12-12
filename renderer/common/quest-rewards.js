const SECTIONS = /^(商人好感|经验值|游戏币|物品|解锁购买配方|解锁交换配方|解锁藏身处制作|解锁商人|技能等级)\s*/;
const ITEM = /<a data-item="([a-f0-9]{24})" href="#">([^<]*)<\/a>\s*(?:<span>\s*(×[^<]*)<\/span>)?/g;
const escapeText = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const replaceId = (id, label, names) => label.trim() === id ? escapeText(names?.[id] || '任务物品') : label;

/** rewardsHtml from fetch-task-guides.js already passed the rich text allowlist. */
export function questRewardsHtml(rewardsHtml, names) {
  if (!rewardsHtml) return '';
  const groups = [];
  for (const part of rewardsHtml.split('<i></i>')) {
    const text = part.trim();
    if (!text || text === '奖励') continue;
    const match = text.match(SECTIONS);
    const label = match?.[1] || '其他';
    const content = text.slice(match?.[0].length || 0);
    if (!content) continue;
    let capsules = '';
    let offset = 0;
    for (const item of content.matchAll(ITEM)) {
      const [full, id, label, count] = item;
      const offer = content.slice(offset, item.index).trim();
      const icon = '<img class="qg-reward-icon" alt="" loading="lazy" src="app://data/item-icons/' + id + '-icon.webp">';
      const link = '<a data-item="' + id + '" href="#">' + replaceId(id, label, names) + '</a>';
      capsules += '<span class="qg-reward-chip">' + icon + link + (count ? '<span>' + count + '</span>' : '')
        + (offer ? '<span class="qg-reward-offer">' + offer + '</span>' : '') + '</span>';
      offset = item.index + full.length;
    }
    const rest = content.slice(offset).trim();
    if (rest) capsules += '<span class="qg-reward-chip">' + rest + '</span>';
    groups.push('<div class="qg-reward-row"><span class="qg-reward-label">' + label + '</span>'
      + '<div class="qg-reward-values">' + capsules + '</div></div>');
  }
  return groups.join('');
}
