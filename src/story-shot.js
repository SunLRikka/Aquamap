'use strict';

// 每张图独立解析。只把章节候选和目标传给核对页，不保留整屏文字、文件名和仓库内容。
function storyShotEvidence(raw, width, height) {
  let reply;
  try { reply = JSON.parse(raw); } catch { /* 兼容只返回文字的旧引擎 */ }
  const text = reply?.text ?? (reply ? '' : String(raw || ''));
  const source = reply?.lines?.length ? reply.lines : text.split(/\r?\n/).map(text => ({ text }));
  const rows = source.map(line => {
    const box = line.box || [];
    const xs = box.map(p => p[0]), ys = box.map(p => p[1]);
    return {
      text: String(line.text || '').normalize('NFKC').trim(),
      x: Math.min(...xs), y: Math.min(...ys), h: Math.max(...ys) - Math.min(...ys),
    };
  });
  const positioned = rows.length && rows.every(l => Number.isFinite(l.x) && Number.isFinite(l.y));
  if (positioned) rows.sort((a, b) => a.y - b.y || a.x - b.x);
  const result = { titles: [], main: [], optional: [], mode: null };
  let section = 'titles', heading;
  for (const line of rows) {
    const value = line.text.replace(/^[\s□☐☑■✔✓·•◻◇]+/, '').trim();
    const compact = value.replace(/\s/g, '');
    // 页脚是额外的冲突检查，缺失时仍以采集会话为准，绝不自动切换角色。
    const footer = compact.match(/\d+(?:\.\d+){2,}[^a-z]*[Il]?(pvps|pve|pvp)$/i);
    if (footer && (!positioned || !height || line.y > height * 0.8)) {
      result.mode = { pve: 'pve', pvp: 'regular', pvps: 'pvps' }[footer[1].toLowerCase()];
    }
    if (!value || (positioned && width && line.x > width * 0.65)) continue;
    if (/^(主要|主线|可选|次要)目标[:：]?$/.test(compact)) {
      section = /可选|次要/.test(compact) ? 'optional' : 'main';
      heading = line;
      continue;
    }
    if (/^(相关物品|任务奖励|章节奖励|主菜单|藏身处|返回)$/.test(compact)) { section = null; continue; }
    if (!section) continue;
    if (section === 'titles') {
      if (compact.startsWith('章节')) result.titles.length = 0;
      const title = value.replace(/^章\s*节\s*[:：]?\s*/, '').replace(/\s*已?激活$/, '');
      if (title.length >= 2 && title.length <= 22 && !/[。！？]/.test(title)) result.titles.push(title);
      continue;
    }
    // 目标下面的小字是剧情描述。右侧仓库行、计数、单独的勾选框也不能当目标。
    if (positioned && (line.x < heading.x - heading.h || line.h < heading.h * 0.76)) continue;
    if (/任务物品|专用仓库|带入战局|^如果|^我[的们要需]|[。！？]$/.test(value)) continue;
    const goal = value.replace(/^[1Il|](?=在|前往|找到|搜查|确认|与|将|向|和)/, '');
    if (/[\u3400-\u9fff]{2}/.test(goal) && !result[section].includes(goal)) result[section].push(goal);
  }
  return result;
}

module.exports = { storyShotEvidence };
