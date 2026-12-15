'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { createRaidPreflight } = require('../src/raid-preflight');
const { restoreLayout, rememberLayout } = require('../src/main-window-layout');
const { parseLogLine } = require('../src/parsers');
const { createAutoShow } = require('../src/auto-show');
const { bestBackpackPrice } = require('../src/backpack-value');
const data = file => path.resolve(__dirname, '..', 'data', file);
const quests = require('../src/quests-data');
const maps = require('../src/maps-data');
const customs = '56f40101d2720b2a4d8b45d6';

test('普通窗口记住左侧副屏、最大化和还原尺寸，断屏时标题栏可达', () => {
  const primary = { id: 1, workArea: { x: 0, y: 30, width: 1280, height: 720 } };
  const second = { id: 2, workArea: { x: -1920, y: -200, width: 1920, height: 1080 } };
  const bounds = { x: -1640, y: -90, width: 1400, height: 820 };
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isMinimized: () => false,
    isFullScreen: () => false, isMaximized: () => true, getNormalBounds: () => bounds, getBounds: () => second.workArea });
  let saved;
  rememberLayout(win, { getDisplayMatching: () => second }, layout => { saved = layout; });
  win.emit('close');
  assert.equal(saved.maximized, true);
  assert.deepEqual(restoreLayout(saved, [primary, second], primary), bounds);
  assert.deepEqual(restoreLayout(saved, [primary], primary), primary.workArea);
  assert.equal(restoreLayout({ ...saved, width: NaN }, [primary], primary), null);
});

test('匹配核对需要同局新鲜日志、有效地图，重复地图行不续期', () => {
  let time = 1_000_000;
  const check = createRaidPreflight(() => time);
  const feed = (type, mapId, ts = time) => check.feed({ type, ts }, mapId);
  assert.equal(feed('matching-completed', null, time - 61_000), null);
  assert.equal(feed('scene-preset', customs), null);
  assert.equal(feed('matching-completed'), null);
  assert.equal(feed('scene-preset', null), null);
  const first = feed('network-game-create', customs);
  assert.equal(first.mapId, customs);
  time += 35_000;
  assert.equal(feed('scene-preset', customs), first);
  assert.equal(feed('game-spawned'), first);
  time = first.until;
  assert.equal(feed('scene-preset', customs), null);
});

test('开始战局、重连、转移、回档或新匹配立即结束核对，不复用旧请求', () => {
  for (const type of ['game-starting', 'game-started', 'reconnect', 'transit', 'profile-selected', 'matching-start']) {
    const check = createRaidPreflight(() => 100);
    const feed = type => check.feed({ type, ts: 100 }, customs);
    feed('matching-completed');
    assert.ok(feed('scene-preset'));
    assert.equal(feed(type), null);
    assert.equal(feed('scene-preset'), null);
  }
});

test('雷达可由重连或缺匹配记录的 GameStarted 唤起，重复行不会反复抢窗口', () => {
  const parse = line => parseLogLine('2026-12-13 10:00:00.000|1.3.0.0|Info|application|' + line);
  const reconnect = parse('TRACE-NetworkGameReconnect');
  assert.equal(reconnect.type, 'reconnect');
  assert.notEqual(parse('[Transit] TRACE-NetworkGameReconnect')?.type, 'reconnect');
  const radar = createAutoShow({ enabled: true, now: () => reconnect.ts });
  assert.equal(radar.feed(reconnect), 'show');
  assert.equal(radar.feed(parse('[FAST RECONNECT]')), null);
  assert.equal(radar.feed({ type: 'game-started' }), null);
  assert.equal(radar.feed({ type: 'profile-selected' }), 'minimize');
  assert.equal(radar.feed({ type: 'game-started' }), 'show');
});

test('背包五种策略、保底收购及分模式手动价', () => {
  const p = { last: 200, avg: 150, low24: 90, offers: 3, sell: [{ t: 'a', p: 100 }] };
  const item = { id: 'x', p: { pve: p, regular: p } };
  const manual = { pve: { x: 75 } };
  for (const [strategy, expected] of Object.entries({ latest: 200, average: 150, lower: 150, low24: 100, trader: 100 })) {
    assert.equal(bestBackpackPrice(item, 'pve', { strategy, manual }).unitPrice, expected);
    assert.equal(bestBackpackPrice(item, 'regular', { strategy, manual, preferManual: true }).unitPrice, expected);
    const value = bestBackpackPrice(item, 'pve', { strategy, manual, preferManual: true });
    assert.equal(value.unitPrice, 75);
    assert.equal(value.priceSource, 'manual');
  }
  assert.equal(bestBackpackPrice({ ...item, fleaAllowed: false }, 'pve', { strategy: 'average' }).unitPrice, 100);
});

test('实际任务快照按四个 LL2 校正借刀杀人，保留其他条件', () => {
  quests.load(data('quests-dump.json'));
  const task = quests.get('5c1234c286f77406fa13baeb');
  const { tier, any } = task.wikiRequirements;
  assert.equal(tier, 2);
  assert.equal(any.traderId, task.trader);
  assert.equal(any.options.find(row => row.tier === 2).count, 4);
});

test('附近怀表使用怀表段落的本地图，不能用攻略开头的钥匙图', async () => {
  const { guideSpawnImage } = await import('../renderer/common/nearby-spawn.js');
  const { safeWikiImage } = await import('../renderer/common/phase6-map-ui.js');
  const id = '5936da9e86f7742d65037edf';
  if (!quests.isLoaded()) quests.load(data('quests-dump.json'));
  const html = require('../data/task-guides.json').guides[id].guideHtml;
  const objective = quests.get(id).objectives.find(o => o.text.includes('取得青铜怀表'));
  const src = guideSpawnImage(html, customs, objective.text, 1, objective.spots.length);
  assert.equal(src, 'app://data/task-shots/202609092055533576.webp');
  assert.equal(safeWikiImage(src), src);
  assert.ok(fs.statSync(data(src.slice('app://data/'.length))).size > 0);
  assert.equal(guideSpawnImage(html, customs, objective.text, 1, 3), null);
  assert.equal(guideSpawnImage(html, 'wrong', objective.text, 1, 1), null);
});

test('海关两把钥匙均有独立 Wiki 刷点，缺机械钥匙仅关联怀表目标', async () => {
  maps.load(data('maps-dump.json'));
  const detail = maps.getById(customs);
  const { mapBringList } = await import('../renderer/common/quest-filter.js');
  const { keyMatches } = await import('../renderer/common/wiki-guides.js');
  const { bossArea, resolveBossSpawns } = await import('../renderer/common/map-view.js');
  const locations = detail.lootLoose.filter(p => p.wikiKind === 'key');
  for (const id of ['5780d0532459777a5108b9a2', '5937ee6486f77408994ba448']) {
    assert.ok(locations.some(p => keyMatches({ keyItems: p.items }, new Set([id])) && Number.isFinite(p.position.x)));
  }
  if (!quests.isLoaded()) quests.load(data('quests-dump.json'));
  const task = quests.get('5936da9e86f7742d65037edf');
  const bring = mapBringList([task], customs, { itemName: id => id, checked: new Set([task.id]), includeObjectives: true });
  assert.deepEqual(bring.keys[0].objectiveIds, [task.objectives[0].id]);
  const bosses = resolveBossSpawns(detail);
  assert.ok(bosses.length > 0);
  for (const entry of bosses) {
    const area = bossArea({ ...entry.pos, boss: entry.boss.normalizedName }, detail);
    assert.ok(area.length >= 3 && area.every(p => Math.hypot(p.x - entry.pos.x, p.z - entry.pos.z) <= 66));
  }
});

test('仪式圈拒绝海报及明确不兼容物品，旧方案不计基准，梅梅海报两张图均存在', () => {
  const { planRitual, priceRitualPreset } = require('../renderer/common/ritual-plan');
  const poster = require('../data/economy-dump.json').items.find(i => i.id === '6ad9d46e5301ed3de9046687');
  for (const name of [poster.grid, poster.icon]) assert.ok(fs.statSync(data('item-icons/' + name)).size > 0);
  for (const item of [poster, { ...poster, types: [], canSacrifice: false }]) {
    assert.equal(planRitual({ items: [item], mode: 'pve', threshold: 400000, limit: 5, pmcLevel: 70 }), null);
    const old = priceRitualPreset({ items: [{ itemId: item.id, count: 3 }], threshold: 400000 }, new Map([[item.id, item]]), 'pve', 70);
    assert.equal(old.baseSum, 0);
    assert.equal(old.costSum, null);
  }
});

test('识别变化分类区分未知、零、升降和相等，中键只允许指定的本地图片目录', async () => {
  const { changeKind, changeSymbol } = await import('../renderer/common/scan-changes.js');
  const { safeWikiImage } = await import('../renderer/common/phase6-map-ui.js');
  assert.deepEqual([[null, 1], [0, 0], [0, 1], [1, 0]].map(args => changeKind(...args)), ['new', 'same', 'up', 'down']);
  assert.deepEqual(['new', 'same', 'up', 'down'].map(changeSymbol), ['＋', '＝', '↑', '↓']);
  assert.ok(safeWikiImage('app://renderer/mascots/map.png'));
  assert.equal(safeWikiImage('app://renderer/private/picture.png'), null);
  assert.equal(safeWikiImage('app://renderer/mascots/../private.png'), null);
});

test('地图里的中文和别名点位按资料库 ID 匹配图例、刷新信息和换装，保留任务专用点', async () => {
  const { resolveBossSpawns } = await import('../renderer/common/map-view.js');
  const names = ['游荡者', '邪教徒', 'Wedge', 'Shadow of Tagilla', '黑色军团', '俄军哨塔守卫', '挑衅'];
  const keys = ['rogue', 'cultist-priest', 'the-wedge', 'shadow-of-tagilla', 'black-div', 'af'];
  const rows = resolveBossSpawns({ bossPoints: names.map((name, x) => ({ name, x, z: 0 })),
    bosses: keys.map(normalizedName => ({ boss: { normalizedName }, spawnChance: 0.35 })) });
  assert.deepEqual(rows.map(row => row.boss.normalizedName), [...keys, '挑衅']);
  assert.deepEqual(rows.map(row => row.chance), [...keys.map(() => 0.35), null]);
});

test('Windows 主窗口保留系统按钮和独立拖动带，录制窗口沿用系统边框', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'main.js'), 'utf8');
  const options = source.split('mainWin = new BrowserWindow({')[1].split('});')[0];
  assert.match(source, /const windowStrip = process\.platform === 'win32' && !recSize/);
  assert.match(options, /titleBarStyle: 'hidden'[\s\S]*titleBarOverlay[\s\S]*--sunmap-window-strip/);
  assert.doesNotMatch(options, /frame:\s*false|resizable:\s*false/);
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/map.css'), 'utf8');
  assert.match(css, /\.has-window-strip \.window-strip\s*\{[^}]*-webkit-app-region: drag/);
  assert.match(css, /env\(titlebar-area-width/);
  assert.match(css, /\.has-window-strip \.window-strip-band\s*\{[^}]*border-bottom: 1px/);
  assert.match(css, /dialog\[open\]:not\(#questline-dialog\)\s*\{[^}]*inset: var\(--dialog-top\) 0 8px/);
  assert.match(css, /top: max\(var\(--dialog-top\), var\(--ql-top/);
});

test('Boss 卡可以从中文 Wiki 快照找到装备、血量以及地图专属 Boss 条目', async () => {
  const { bossWikiMediaUrl, findBossDetails } = await import('../renderer/common/boss-wiki-details.js');
  const snapshot = JSON.parse(fs.readFileSync(data('wiki-boss-details.json'), 'utf8'));
  const kaban = findBossDetails(snapshot, 'kaban');
  assert.ok(kaban.health.some(([label, value]) => label === '总血量' && Number(value.replaceAll(',', '')) > 0));
  assert.ok(kaban.sections.some(section => section.gear?.some(group => group.items.some(gun => gun.ammo?.length))));
  assert.equal(findBossDetails(snapshot, 'black-div', null, 'terminal').name, '黑色军团[码头]');
  assert.equal(bossWikiMediaUrl('https://example.org/file.aac'), '');
  assert.match(bossWikiMediaUrl('/uploads/voice/Big%20Pipe.aac'), /^https:\/\/www\.eftarkov\.com\//);
});

test('海关五处真实多边形保留原顶点和独立图钉，旧点仍能估算', async () => {
  maps.load(data('maps-dump.json'));
  const detail = maps.getById(customs);
  const { bossArea, resolveBossSpawns } = await import('../renderer/common/map-view.js');
  const rows = resolveBossSpawns(detail).filter(row => ['reshala', 'knight', 'cultist-priest'].includes(row.boss.normalizedName));
  assert.deepEqual(rows.map(row => [row.boss.normalizedName, row.guide.areaPoints.length]).sort(), [
    ['cultist-priest', 14], ['knight', 7], ['reshala', 14], ['reshala', 7], ['reshala', 8],
  ]);
  assert.equal(new Set(rows.map(row => row.guide.id)).size, 5);
  for (const row of rows) {
    assert.equal(row.pos.x, row.guide.position.x);
    assert.equal(row.pos.z, row.guide.position.z);
    assert.strictEqual(bossArea({ ...row.pos, boss: row.boss.normalizedName, wikiDetails: row.guide }, null), row.guide.areaPoints);
  }
});

test('商人头像使用独立弹性布局，固定 48 像素并随头像开关隐藏', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/map.css'), 'utf8');
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/map.js'), 'utf8');
  assert.match(css, /\.quest-identity\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.trader-portrait\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px/);
  assert.doesNotMatch(css, /\.trader-portrait\s*\{[^}]*float:/);
  assert.match(css, /\.trader-portrait\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(source, /querySelector\('\.quest-identity'\)\.prepend\(traderPortrait\(trader\)\)/);
  assert.match(source, /identity\.append\(traderPortrait\(portraitTrader\)/);
});
