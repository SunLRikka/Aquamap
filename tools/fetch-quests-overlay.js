#!/usr/bin/env node
'use strict';

/**
 * 任务补录抓取（eftarkov 网站页 → data/quests-overlay.json）
 *
 * 背景：tarkov.dev 的任务快照（data/quests-dump.json，503 条）缺 2026-09 起新版本的
 * 任务（BTR 司机线「真实评价/我即 BTR」、Skier「圈地行动」、万圣节系列、逐光而行、
 * 破镜重圆 等，共 50+ 条）。kaedeori 的 API 与 tarkov.dev 同源同旧，但 **网站页面**
 * （https://www.eftarkov.com/task）收录得快，而且：
 *   - 任务列表页（/task?page=N）服务器端直出全量任务（id/名称/商人/地图）；
 *   - 任务详情页（/task/<id>）每个目标卡片自带目标坐标（data-marker-x/y，
 *     站点地图像素空间 data-map-width/height）和楼层；
 *   - 物品需求直接带 BSG 物品 id（/item/<id>）。
 * 互动地图页（/map/<mapId>）的 map-config JSON 里有全部任务标记，拿它做坐标标定：
 *   站点像素 → 归一化 → 我们投影空间的像素 → 一阶校正（用两边共有任务的最小二乘拟合）
 *   → unproject 回世界坐标。剧情落点（fetch-storylines）同款思路。
 *
 * 输出 data/quests-overlay.json：只含 quests-dump.json 里没有的任务，
 * 由 src/quests-data.js#applyQuestsOverlay() 在主进程两个消费口合并
 * （app:// 协议 + ensureQuestTasks）。上游哪天补齐了，同 ID 自动让位。不同模式的同名任务必须各自保留。
 *
 * 用法:
 *   node tools/fetch-quests-overlay.js             # 全量
 *   node tools/fetch-quests-overlay.js --dry-run   # 只算不写
 *   node tools/fetch-quests-overlay.js --supplement=<新抓的 quests-dump.json>  # 为旧版刷新缓存保留结构化补录
 *   node tools/fetch-quests-overlay.js --limit=3   # 冒烟
 */

const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const BASE = 'https://www.eftarkov.com';
const OUT = path.join(REPO, 'data', 'quests-overlay.json');
const CALIB_OUT = path.join(REPO, 'build', 'quests-overlay-calibration.json');
const QUEST_DUMP = path.join(REPO, 'data', 'quests-dump.json');
const MAPS_DUMP = path.join(REPO, 'data', 'maps-dump.json');
const wikiMarkers = require('./fetch-wiki-markers');

const UA = 'SunMap (+https://github.com/SunLRikka/SunMap; open-source offline companion)';

const arg = (name, dflt) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}`));
  return a && a.includes('=') ? a.split('=')[1] : dflt;
};
const DRY = process.argv.includes('--dry-run');
const LIMIT = Number(arg('limit', 0)) || 0;
const ONLY = arg('only', null); // 任务名包含就只抓它（冒烟）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function retry(label, fn, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { lastErr = e; await sleep(700 * (i + 1)); }
  }
  throw new Error(`${label} 失败：${lastErr && lastErr.message}`);
}

function decode(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}
const strip = (s) => decode(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

async function getText(url) {
  return retry(url, async () => {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  });
}

// ---------------------------------------------------------------------------
// 1) 任务列表页：全量任务 {id, name, trader, mapText}
// ---------------------------------------------------------------------------

const WIKI_MODES = { pvp: 'regular', pve: 'pve', season: 'pvps' };

function parseTaskPage(html, mode) {
  // 每行尾部的完成按钮也有 data-task-id，不能从按钮往后取下一行的标题。
  const rows = [];
  for (const chunk of html.split(/\bdata-task-list-row\b/).slice(1)) {
    const id = chunk.match(/data-task-id="([a-f0-9]{24})"/)?.[1];
    const name = chunk.match(/task-list-title[^>]*>([^<]+)</)?.[1];
    const actual = chunk.match(/data-mode="([^"]+)"/)?.[1];
    if (!id || !name || actual !== mode) throw new Error(`Wiki ${mode} 列表行缺失或模式错误：${id} / ${actual}`);
    const trader = chunk.match(/task-list-trader-avatar" title="([^"]+)"/)?.[1];
    const mapText = chunk.match(/task-list-map"[^>]*>(?:<[^>]+>)*([^<]+)</)?.[1];
    const level = Number(chunk.match(/等级\s*(\d+)\+/)?.[1]) || null;
    rows.push({ id, name: strip(name), trader: strip(trader || ''), mapText: strip(mapText || ''), level, mode });
  }
  const next = html.match(/data-next-url="([^"]*)"/)?.[1];
  if (!rows.length || next === undefined) throw new Error(`Wiki ${mode} 列表或分页结构异常`);
  return { rows, next: decode(next) };
}

async function fetchTaskList(read = getText) {
  const all = new Map();
  for (const [mode, key] of Object.entries(WIKI_MODES)) {
    const seen = new Set();
    for (let page = 1; ; page++) {
      const { rows, next } = parseTaskPage(await read(`${BASE}/task?mode=${mode}&page=${page}`), mode);
      for (const row of rows) {
        if (seen.has(row.id)) throw new Error(`Wiki ${mode} 分页重复：${row.id}`);
        seen.add(row.id);
        if (!all.has(row.id)) all.set(row.id, { ...row, modes: [] });
        all.get(row.id).modes.push(key);
      }
      if (!next) break;
      if (page >= 60 || next !== `/task?mode=${mode}&page=${page + 1}`) throw new Error(`Wiki 分页异常：${next}`);
      await sleep(120);
    }
    console.log(`[列表] ${mode} 共 ${seen.size} 条`);
  }
  return [...all.values()];
}

// ---------------------------------------------------------------------------
// 2) 任务详情页：目标（文本 + 站点坐标 + 楼层）+ 物品需求
// ---------------------------------------------------------------------------

function parseDetail(html) {
  // --- 目标（顶部纯文本列表，顺序为准）---
  const objTexts = [];
  const olRe = /<div class="flex-1">\s*<div>([\s\S]{4,800}?)<\/div>/g;
  let m;
  while ((m = olRe.exec(html))) {
    const t = strip(decode(m[1]));
    if (t && !objTexts.includes(t)) objTexts.push(t);
  }

  // --- 目标卡片（带坐标的）---
  // 按 class="task-og-card" 切块，块里可能有嵌套 div，切到下一个卡片即可
  const cardIdx = [...html.matchAll(/class="task-og-card"/g)].map((x) => x.index);
  const cards = [];
  for (let k = 0; k < cardIdx.length; k++) {
    const block = html.slice(cardIdx[k], cardIdx[k + 1] || cardIdx[k] + 20000);
    const name = (block.match(/task-og-name[^>]*>([^<]+)</) || [])[1];
    const mapBtn = block.match(/href="(\/map\/([a-f0-9]{24})\?marker=([a-f0-9]{24}))"/);
    const floorKey = (block.match(/data-floor-key="([^"]*)"/) || [])[1] || '';
    const mw = Number((block.match(/data-map-width="([\d.]+)"/) || [])[1]) || 0;
    const mh = Number((block.match(/data-map-height="([\d.]+)"/) || [])[1]) || 0;
    const markers = [...block.matchAll(/data-marker-x="(-?[\d.]+)"\s+data-marker-y="(-?[\d.]+)"/g)]
      .map((x) => ({ x: Number(x[1]), y: Number(x[2]) }));
    cards.push({
      name: name ? strip(decode(name)) : '',
      mapId: mapBtn ? mapBtn[2] : null,
      markerId: mapBtn ? mapBtn[3] : null,
      floorKey, mw, mh, markers,
    });
  }

  // --- 物品需求（带 BSG 物品 id）---
  const items = [];
  const reqIdx = html.indexOf('task-item-requirements-list');
  if (reqIdx >= 0) {
    const end = html.indexOf('任务完成对话', reqIdx);
    const seg = html.slice(reqIdx, end < 0 ? html.length : end);
    for (const it of seg.split(/class="task-required-item"/).slice(1)) {
      const id = (it.match(/href="\/item\/([a-f0-9]{24})"/) || [])[1];
      if (!id) continue;
      const nameRaw = (it.match(/task-required-item-name[^>]*>([^<]+)</) || [])[1] || '';
      // 站点把数量写在名字里："WIFI摄像头 X 3" / "MS2000指示器 × 2"
      const nm = decode(nameRaw).replace(/\s+/g, ' ').trim();
      const cm = nm.match(/^(.*?)\s*[X×x]\s*(\d+)\s*$/);
      const name = strip(cm ? cm[1] : nm);
      const count = cm ? Number(cm[2]) || 1 : 1;
      if (!name) continue;
      items.push({ id, name, count });
    }
  }

  const prestigeText = html.match(/PV[PE]转生任务[，,]\s*([一二三四五六七八九十])转/i);
  const prestigeStage = prestigeText ? '一二三四五六七八九十'.indexOf(prestigeText[1]) + 1 : null;
  const nameEn = strip((html.match(/class="task-title-en mb-3">([^<]+)/) || [])[1] || '');
  const prereqBlock = (html.match(/>前置任务<\/div>([\s\S]*?)<\/div>\s*<\/div>/) || [])[1] || '';
  const requires = [...prereqBlock.matchAll(/href="\/task\/([a-f0-9]{24})"/g)].map(m => m[1]);
  return { objTexts, cards, items, prestigeStage, nameEn, requires };
}

/**
 * 把一个目标标记换算成 dump 的 zone；出界（防站点改版空间错位）返回 null。
 * 主解析路径和 og-card 兜底路径都必须走这里，别绕过出界检查。
 */
function buildZone(entry, cal, floorKey, mkx, mky, dimW, dimH, skipped, label) {
  const floor = wikiMarkers.floorMappings[entry.detail.id]?.[String(floorKey)];
  if (!cal || !floor || Number(dimW) !== cal.width || Number(dimH) !== cal.height) {
    skipped.push(`${label}：坐标或楼层尚未通过标定`);
    return null;
  }
  const h = { y: floor.y, top: floor.y + 2, bottom: floor.y - 2 };
  const w = cal.transform(mkx, mky);
  const [c1, c2] = entry.detail.bounds;
  const lo = Math.min(c1[0], c2[0]) - 50, hi = Math.max(c1[0], c2[0]) + 50;
  const zlo = Math.min(c1[1], c2[1]) - 50, zhi = Math.max(c1[1], c2[1]) + 50;
  if (!Number.isFinite(w.x) || !Number.isFinite(w.z) || w.x < lo || w.x > hi || w.z < zlo || w.z > zhi) {
    skipped.push(`${label}：换算出界 (${w.x.toFixed(0)}, ${w.z.toFixed(0)})`);
    return null;
  }
  return {
    map: entry.id, x: +w.x.toFixed(2), y: h.y, z: +w.z.toFixed(2),
    top: h.y + (h.top - h.y), bottom: h.y - (h.y - h.bottom),
    outline: [
      [+(w.x - 12).toFixed(2), +(w.z - 12).toFixed(2)],
      [+(w.x - 12).toFixed(2), +(w.z + 12).toFixed(2)],
      [+(w.x + 12).toFixed(2), +(w.z + 12).toFixed(2)],
      [+(w.x + 12).toFixed(2), +(w.z - 12).toFixed(2)],
    ],
  };
}

// 赛季任务树的 from/to 方向混用。只处理从首环连通的树，分支从根向外定向，
// 不沿用常规服没有对应节点的竞技场支线，也不把无向环随意定为前置。
function linkSeasonQuests(tasks, rows, html) {
  const season = rows.filter(r => r.mode === 'season' && r.name.endsWith('（PVP 赛季）'));
  const root = season.find(r => r.name === '赚点快钱 - 1（PVP 赛季）');
  const adjacent = new Map(season.map(r => [r.id, new Set()]));
  const edges = JSON.parse(html.match(/window\.TASK_TREE_EDGES=(\[[\s\S]*?\]);/)?.[1] || '[]');
  for (const { relation_type: type, from_task_id: a, to_task_id: b } of edges) {
    if (type !== 'prerequisite' || !adjacent.has(a) || !adjacent.has(b)) continue;
    adjacent.get(a).add(b);
    adjacent.get(b).add(a);
  }
  if (!root) throw new Error('找不到 Wiki 赛季首环');
  const visits = new Map([[root.id, { requires: [], stage: 0 }]]);
  for (const [id, step] of visits) {
    for (const next of adjacent.get(id)) {
      if (step.requires.includes(next)) continue;
      if (visits.has(next)) throw new Error('Wiki 赛季任务树出现环或汇合，需复核前置');
      visits.set(next, { requires: [id], stage: step.stage + 1 });
    }
  }
  for (const task of tasks) {
    if (!adjacent.has(task.id) || task.requires.length) continue;
    if (!visits.has(task.id)) throw new Error(`赛季前置缺失：${task.name}`);
    Object.assign(task, visits.get(task.id));
  }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

if (require.main === module) (async () => {
  const dump = JSON.parse(fs.readFileSync(QUEST_DUMP, 'utf8'));
  const mapsDump = JSON.parse(fs.readFileSync(MAPS_DUMP, 'utf8'));
  const mapById = new Map(mapsDump.maps.map((m) => [m.id, m]));
  const existingOverlay = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
  const supplement = arg('supplement', null);
  const structured = new Map((supplement ? JSON.parse(fs.readFileSync(supplement, 'utf8')).tasks : []).map(t => [t.id, t]));
  const traderByNick = new Map();
  for (const tr of dump.traders || []) {
    if (tr.nickname) traderByNick.set(tr.nickname, tr.id);
    if (tr.name) traderByNick.set(tr.name, tr.id);
  }

  console.log('[1/4] 抓任务列表…');
  const all = await fetchTaskList();
  console.log(`[列表] 共 ${all.length} 条任务`);
  // 旧补录包含已下架的活动任务，不能把“这次没列出”解释成“从所有模式删除”。
  const modesById = { ...existingOverlay.modesById };
  for (const row of all) {
    if (row.modes.length === 3) delete modesById[row.id];
    else modesById[row.id] = row.modes;
  }
  const knownIds = new Set([...(dump.tasks || []), ...(existingOverlay.tasks || [])].map(t => t.id));
  let missing = all.filter((r) => !knownIds.has(r.id));
  if (ONLY) missing = missing.filter((r) => r.name.includes(ONLY));
  if (LIMIT) missing = missing.slice(0, LIMIT);
  console.log(`[差异] 站点有、dump 没有：${missing.length} 条${ONLY ? `（过滤 ${ONLY}）` : ''}`);
  if (!missing.length && JSON.stringify(modesById) === JSON.stringify(existingOverlay.modesById)) {
    console.log('没有需要补录的任务。');
    process.exitCode = 0;
    return;
  }

  console.log('[2/4] 抓任务详情页…');
  const details = [];
  const needMaps = new Set();
  for (const row of missing) {
    process.stdout.write(`\r[详情] ${details.length + 1}/${missing.length} ${row.name.slice(0, 20).padEnd(20)}`);
    const html = await getText(`${BASE}/task/${row.id}?mode=${row.mode}`);
    const parsed = parseDetail(html);
    details.push({ row, ...parsed });
    if (!structured.has(row.id)) for (const c of parsed.cards) if (c.mapId) needMaps.add(c.mapId);
    await sleep(150);
  }
  process.stdout.write('\n');

  console.log(`[3/4] 抓互动地图页做坐标标定（${needMaps.size} 张图）…`);
  const calib = new Map();
  const calibReport = [];
  for (const mapId of needMaps) {
    const entry = mapById.get(mapId);
    const mapName = entry ? entry.name || entry.detail?.name : mapId;
    if (!entry || !entry.detail) {
      console.log(`  [跳过] ${mapName}：maps-dump 里没有这张图，补录目标将没有落点`);
      continue;
    }
    process.stdout.write(`  [标定] ${mapName} …`);
    const html = await getText(`${BASE}/map/${mapId}`);
    try {
      const cfg = wikiMarkers.parseMapConfig(html);
      if (!wikiMarkers.floorMappings[mapId]) throw new Error('楼层映射未验证');
      const dimensions = new Set(cfg.floors.map(f => f.width + 'x' + f.height));
      if (dimensions.size !== 1) throw new Error('楼层尺寸不一致');
      const cal = wikiMarkers.calibrate(entry.detail, cfg);
      const width = Number(cfg.floors[0].width), height = Number(cfg.floors[0].height);
      calib.set(mapId, { ...cal, width, height });
      calibReport.push({ mapId, mapName, validation: cal.validation });
      console.log(` ${cal.validation.length} 对锁点，最大留一偏差 ${Math.max(...cal.validation.map(a => a.error)).toFixed(2)}m`);
    } catch (error) {
      console.log(' 跳过落点：' + error.message);
      calibReport.push({ mapId, mapName, error: error.message });
    }
    await sleep(200);
  }

  console.log('[4/4] 生成补录任务…');
  const tasks = [];
  let zonesTotal = 0;
  const skippedZones = [];
  for (const d of details) {
    const upstream = structured.get(d.row.id);
    const wiki = `${BASE}/task/${d.row.id}`;
    const name = d.prestigeStage && d.row.mode === 'pve' ? `${d.row.name}（PVE）` : d.row.name;
    if (upstream?.objectives?.length) {
      // Wiki 标题校正上游同名误译，原生目标 ID、数量、坐标和有方向的前置关系以游戏快照为准。
      tasks.push({ ...upstream, name, nameEn: d.nameEn || upstream.nameEn, wiki });
      zonesTotal += upstream.objectives.reduce((n, o) => n + (o.zones?.length || 0), 0);
      continue;
    }
    const namedMaps = text => mapsDump.maps.filter(m => /^[a-f0-9]{24}$/.test(m.id) && text.includes(m.detail.name)).map(m => m.id);
    const mapIds = [...new Set([...d.cards.map(c => c.mapId).filter(Boolean), ...namedMaps(d.row.mapText || ''), ...d.objTexts.flatMap(namedMaps)])];
    const traderId = traderByNick.get(d.row.trader) || null;
    const objectives = [];
    let idx = 0;
    for (const text of d.objTexts) {
      const card = d.cards.find((c) => c.name === text) || null;
      const zones = [];
      if (card && card.mapId && card.markers.length) {
        const entry = mapById.get(card.mapId);
        const pbCal = calib.get(card.mapId);
        if (entry && entry.detail) {
          for (const mk of card.markers) {
            const zone = buildZone(entry, pbCal, card.floorKey, mk.x, mk.y, card.mw, card.mh, skippedZones, `${d.row.name} / ${text.slice(0, 16)}`);
            if (zone) { zones.push(zone); zonesTotal++; }
          }
        }
      }
      // 物品：目标文本能对上物品需求的按 id 挂上（数量照抄）。
      // 匹配用归一化文本（站点写 "WIFI摄像头"，目标写 "Wi-Fi 摄像头"，空格/连字符不保守）
      const norm = (s) => String(s).toLowerCase().replace(/干员|[：:]/g, '').replace(/[\s\-—－_·.、，]/g, '');
      const item = d.items.find((it) => {
        const inName = norm(it.name), inText = norm(text);
        return inText.includes(inName) || inName.includes(inText.slice(0, 8)) && inText.length <= inName.length + 4;
      });
      // Wiki 的“任意”只链接一件示例玩偶。用同转数、同类别的目标池补齐备选，保留 PvE 自己的数量。
      const pool = item && d.prestigeStage && item.name.startsWith('任意')
        ? dump.tasks.find(t => existingOverlay.patches?.[t.id]?.prestigeStage === d.prestigeStage)
          ?.objectives.find(o => o.type === 'giveItem' && o.itemIds?.includes(item.id))?.itemIds
        : null;
      const isItemObj = Boolean(item && item.id);
      const handover = /上交/.test(text);
      const type = handover ? 'giveItem' : /击杀|消灭/.test(text) ? 'shoot' : /撤离/.test(text) ? 'extract' : isItemObj ? 'plantItem' : 'visit';
      const count = Number((text.match(/(\d+)\s*(?:名|个|只|次)\s*$/) || [])[1]) || 1;
      objectives.push({
        id: `${d.row.id}-${idx}`,
        // 带物品的目标用 plantItem（放进图里的工具/货物），「本图要带」才会统计它；
        // 纯点位/击杀/对话目标一律 visit
        type,
        text,
        count,
        optional: false,
        maps: handover ? [] : card && card.mapId ? [card.mapId] : namedMaps(text).length ? namedMaps(text) : mapIds,
        item: null,
        requiredKeys: [],
        itemIds: pool || (item ? [item.id] : []),
        itemTotal: item ? item.count : 0,
        zones,
        spots: [],
      });
      idx++;
    }
    // og-card 里有、纯文本列表没有的目标（解析容错），也补上
    for (const c of d.cards) {
      if (c.name && !d.objTexts.includes(c.name)) {
        const zones = [];
        const entry = c.mapId ? mapById.get(c.mapId) : null;
        const pbCal = c.mapId ? calib.get(c.mapId) : null;
        if (entry && entry.detail && c.markers.length) {
          for (const mk of c.markers) {
            const zone = buildZone(entry, pbCal, c.floorKey, mk.x, mk.y, c.mw, c.mh, skippedZones, `${d.row.name} / ${c.name.slice(0, 16)}`);
            if (zone) { zones.push(zone); zonesTotal++; }
          }
        }
        objectives.push({
          id: `${d.row.id}-${idx}`, type: 'visit', text: c.name, count: 1, optional: false,
          maps: c.mapId ? [c.mapId] : [], item: null, requiredKeys: [],
          itemIds: [], itemTotal: 0, zones, spots: [],
        });
        idx++;
      }
    }
    if (!objectives.length) throw new Error(`${d.row.id} ${d.row.name}: 无目标，拒绝写入不完整补录`);
    tasks.push({
      id: d.row.id,
      name,
      nameEn: d.nameEn || null,
      trader: traderId,
      level: d.row.level,
      ...(d.prestigeStage ? { prestigeStage: d.prestigeStage } : {}),
      stage: 0,
      kappa: false,
      lightkeeper: false,
      wiki,
      requires: d.requires,
      maps: mapIds,
      objectives,
      _eftarkov: { trader: d.row.trader, mapText: d.row.mapText, items: d.items },
    });
  }

  if (tasks.some(t => modesById[t.id]?.includes('pvps') && t.name.endsWith('（PVP 赛季）'))) {
    const tree = await getText(`${BASE}/task-tree?mode=season`);
    linkSeasonQuests(tasks, all, tree);
  }
  const withZones = tasks.filter((t) => t.objectives.some((o) => o.zones.length)).length;
  console.log(`\n[生成] ${tasks.length} 条任务，${zonesTotal} 个落点（${withZones} 条任务带落点）`);
  if (skippedZones.length) console.log(`[丢弃] ${skippedZones.length} 个出界落点：\n  ` + skippedZones.join('\n  '));

  if (DRY) {
    console.log('[dry-run] 不写文件。任务名清单：');
    console.log(tasks.map(t => `${t.id} ${t.name} 目标 ${t.objectives.length}`).join('\n'));
    return;
  }

  const patches = { ...existingOverlay.patches };
  // “惊喜”在上游被误译为“平衡之力 - 2”。刷新后同 ID 的结构化任务会优先，补丁只改显示名。
  for (const task of tasks) {
    const source = structured.get(task.id);
    if (source && source.name !== task.name) patches[task.id] = { ...patches[task.id], name: task.name };
  }
  const out = {
    fetchedAt: new Date().toISOString(),
    source: `${BASE}/task`,
    attribution: '任务说明与坐标来自「逃离塔科夫中文Wiki」（https://www.eftarkov.com），本软件为开源非商业项目，内容版权归原作者所有。',
    modesById,
    patches,
    tasks,
  };
  // 增量更新，保留人工补丁和此前抓取的条目。
  const previous = existingOverlay;
  const merged = new Map((previous.tasks || []).map(t => [t.id, t]));
  for (const task of tasks) merged.set(task.id, task);
  fs.writeFileSync(OUT + '.tmp', JSON.stringify({ ...previous, ...out, tasks: [...merged.values()] }, null, 1) + '\n');
  fs.renameSync(OUT + '.tmp', OUT);
  console.log(`[完成] 写入 ${OUT}（${tasks.length} 条）`);
  if (!calibReport.length) return;
  try {
    fs.mkdirSync(path.dirname(CALIB_OUT), { recursive: true });
    fs.writeFileSync(CALIB_OUT, JSON.stringify(calibReport, null, 1));
  } catch { /* 标定报告写不上就算了 */ }
})().catch((e) => {
  console.error('[失败]', e.message);
  process.exitCode = 1;
});

module.exports = { parseTaskPage, fetchTaskList, parseDetail, linkSeasonQuests };
