'use strict';

/**
 * 转生检测（用户 2026-11-22）：
 * 转生后最先接的就是那六个新手任务，所以同一个任务在同一个模式里被接取两次以上 = 转生过。
 * 检测到以后，把该模式"最近一批新手任务"之前的所有通知都作废。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf-8');
const { detectPrestige, STARTER_QUESTS } = require('../src/prestige');
const { loadPrestigeByMode, updatePrestige, resetPrestigeProgress, keepCurrentProgress } = require('../src/prestige-state');

const DAY = 24 * 3600 * 1000;
const T0 = 1795000000;   // 秒（和游戏通知里的 dt 同一个口径）

const ev = (id, sec, status = 'started') => ({ questId: id, dt: sec, status });

test('旧切点迁移为一转，保留时间并允许直接改为二转', () => {
  const cutoffTime = T0 * 1000;
  const modes = loadPrestigeByMode(undefined, { pve: cutoffTime });
  assert.strictEqual(modes.regular.prestigeLevel, 0);
  assert.strictEqual(modes.pve.prestigeLevel, 1);
  assert.strictEqual(modes.pve.logPolicy, 'after-cutoff');
  assert.strictEqual(modes.pve.storyNeedsRebuild, true);
  const { next, resetQuests, resetStory } = updatePrestige(modes.pve,
    { action: 'edit', id: 'legacy', level: 2, cutoffTime }, cutoffTime + 5000);
  assert.strictEqual(next.prestigeLevel, 2);
  assert.strictEqual(next.cutoffTime, cutoffTime);
  assert.strictEqual(resetQuests, false);
  assert.strictEqual(resetStory, false);
  assert.deepStrictEqual(loadPrestigeByMode({ ...modes, pve: next }, { pve: cutoffTime }).pve, next);
});

test('支持多转生记录、编辑非生效记录、回滚、删除和恢复未转生', () => {
  const now = T0 * 1000;
  const empty = loadPrestigeByMode().pve;
  const first = updatePrestige(empty, { action: 'create', id: 'first', level: 1, cutoffTime: now }, now);
  const second = updatePrestige(first.next, { action: 'create', id: 'second', level: 2, cutoffTime: now + DAY }, now + DAY);
  assert.ok(first.resetStory && second.resetStory);
  const edit = updatePrestige(second.next, { action: 'edit', id: 'first', level: 1, cutoffTime: now - 1000 }, now + DAY);
  assert.strictEqual(edit.resetQuests, false);
  const rollback = updatePrestige(edit.next, { action: 'activate', id: 'first' }, now + DAY);
  assert.ok(rollback.resetQuests && rollback.resetStory);
  assert.strictEqual(rollback.next.cutoffTime, now - 1000);
  const remove = updatePrestige(rollback.next, { action: 'remove', id: 'first' }, now + DAY);
  assert.strictEqual(remove.next.activeId, 'second');
  const disable = updatePrestige(remove.next, { action: 'activate', id: null }, now + DAY);
  assert.strictEqual(disable.next.prestigeLevel, 0);
  assert.strictEqual(disable.next.cutoffTime, null);
  assert.strictEqual(disable.next.history.length, 1);
  assert.throws(() => updatePrestige(disable.next, { action: 'edit', id: 'second', level: 1.5, cutoffTime: now }, now), /整数/);
});

test('切点变更清空选中模式的任务和剧情，拒绝上一世的延时写入', () => {
  const pvp = { checked: ['PVP'] };
  const annotations = { map: ['标注'] };
  const settings = { quests: { byMode: { regular: pvp, pve: { checked: ['旧任务'] } } },
    story: { byMode: { pve: { checked: ['旧剧情'], choices: { route: '旧分支' } }, regular: pvp } },
    annotations };
  resetPrestigeProgress(settings, 'pve', { resetQuests: true, resetStory: true }, 'pve');
  assert.deepStrictEqual(settings.story.byMode.pve, { checked: [], choices: {} });
  assert.deepStrictEqual(settings.quests.byMode.pve, { hiddenObjectives: [] });
  assert.strictEqual(settings.quests.byMode.regular, pvp);
  assert.strictEqual(settings.story.byMode.regular, pvp);
  assert.strictEqual(settings.annotations, annotations);
  const incoming = { byMode: { pve: { checked: ['旧剧情'] }, regular: pvp } };
  assert.deepStrictEqual(keepCurrentProgress(incoming, settings.story, {}, { pve: 1 }).byMode, settings.story.byMode);
  assert.deepStrictEqual(keepCurrentProgress(incoming, settings.story, { pve: 1 }, { pve: 1 }), incoming);
});

test('剧情从新切点回放，由日志完成任务恢复步骤，不重复刷新', () => {
  const pve = { checked: new Set(['old']), choices: { route: 'old' } };
  const regular = { checked: new Set(['pvp-step']), choices: { route: 'pvp' } };
  const story = { byMode: { pve, regular }, progressMode: 'pve', checked: pve.checked, index: new Map([
    ['past', [{ key: 'old' }]], ['new', [{ key: 'after-cutoff' }]],
  ]) };
  let paints = 0;
  const context = { story, quest: { ui: {} }, refreshStoryProgressView: () => paints++, saveStoryCfg: () => {} };
  const reset = vm.runInNewContext(`(${sourceFunction('renderer/map.js', 'resetStoryProgress')})`, context);
  const apply = vm.runInNewContext(`(${sourceFunction('renderer/map.js', 'applyStoryLogProgress')})`, context);
  reset('pve');
  const snapshot = { modes: { pve: { done: ['new'] }, regular: { done: ['past'] } } };
  assert.strictEqual(apply(snapshot), true);
  assert.strictEqual(apply(snapshot), false);
  assert.deepStrictEqual([...pve.checked], ['after-cutoff']);
  assert.deepStrictEqual(pve.choices, {});
  assert.deepStrictEqual([...regular.checked], ['pvp-step']);
  assert.deepStrictEqual(regular.choices, { route: 'pvp' });
  assert.strictEqual(paints, 2);
});

test('按当前切点重算旧档剧情时，保留既有普通任务与另一模式的旧剧情', () => {
  const cutoff = T0 * 1000;
  const change = updatePrestige(loadPrestigeByMode(undefined, { pve: cutoff }).pve, { action: 'rebuild-story' }, cutoff);
  const quests = { byMode: { pve: { checked: ['active'] } } };
  const settings = { quests, story: { checked: ['pvp-step'], choices: { route: 'pvp' } } };
  resetPrestigeProgress(settings, 'pve', change, 'regular');
  assert.strictEqual(change.next.storyNeedsRebuild, false);
  assert.strictEqual(settings.quests, quests);
  assert.deepStrictEqual(settings.story.byMode.pve, { checked: [], choices: {} });
  assert.deepStrictEqual(settings.story.byMode.regular, { checked: ['pvp-step'], choices: { route: 'pvp' } });
});

test('高级清理只删除单一模式的旧日志，保留混合会话和未知模式', t => {
  const { deleteSessionsBefore } = require('../src/log-cleanup');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sunmap-prestige-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cutoff = Date.now() - 3600_000;
  for (const [name, content] of Object.entries({
    log_pve: 'Session mode: Pve',
    log_mixed: 'Session mode: Pve\nSession mode: Regular',
    log_regular: 'Session mode: Regular',
    log_unknown: 'No mode',
  })) {
    const directory = path.join(root, name);
    fs.mkdirSync(directory);
    const file = path.join(directory, 'application_001.log');
    fs.writeFileSync(file, content);
    fs.utimesSync(file, new Date(cutoff - 1000), new Date(cutoff - 1000));
  }
  assert.deepStrictEqual(deleteSessionsBefore(root, cutoff, { mode: 'pve' }).names, ['log_pve']);
  assert.deepStrictEqual(fs.readdirSync(root).sort(), ['log_mixed', 'log_regular', 'log_unknown']);
});

function sourceFunction(filename, name) {
  const source = read(filename);
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0);
  return source.slice(source.slice(start - 6, start) === 'async ' ? start - 6 : start, source.indexOf('\n}', start) + 2);
}

test('转生重置和新日志快照一起送达，后续刷新只带日志快照', () => {
  const messages = [];
  const state = {};
  const webContents = { send: (_event, message) => messages.push(message) };
  const broadcast = vm.runInNewContext(`(${sourceFunction('main.js', 'broadcast')})`, {
    state, settings: {}, room: null, configDirty: false, configSentTo: new Set([webContents]),
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents }] },
    envFields: () => ({}), lastStateWrite: Date.now(), screenshotTrigger: { sync() {} },
  });
  const questLogProgress = { modes: { pve: { checked: ['new-task'] } } };
  const questReset = { mode: 'pve', removed: 13 };
  broadcast({ questLogProgress, questReset });
  broadcast({ roomAt: 1 });
  broadcast({ roomAt: 2 });
  assert.strictEqual(messages[0].questReset, questReset);
  assert.ok(messages.every(message => message.questLogProgress === questLogProgress));
  assert.ok(messages.slice(1).every(message => !Object.hasOwn(message, 'questReset')));
  assert.ok(!Object.hasOwn(state, 'questReset'));
});

test('转生只清目标模式的任务、冲突和部分提交数量', () => {
  const pve = { checked: new Set(['old-task']), conflictFailed: new Set(['conflict']), objectiveSubmittedCounts: new Map([['objective', 2]]) };
  const regular = { checked: new Set(['pvp-task']) };
  const carried = new Set(['pvp-item']);
  const reset = vm.runInNewContext(`(${sourceFunction('renderer/map.js', 'resetQuestProgress')})`, {
    quest: { byMode: { pve, regular }, progressMode: 'regular', carried },
  });
  assert.strictEqual(reset({ mode: 'pve', removed: 13 }), false);
  assert.ok(Object.values(pve).every(collection => collection.size === 0));
  assert.deepStrictEqual([...regular.checked], ['pvp-task']);
  assert.deepStrictEqual([...carried], ['pvp-item']);
});

test('六个新手任务的 id 和任务库对得上', () => {
  const dump = JSON.parse(read('data/quests-dump.json'));
  const ov = JSON.parse(read('data/quests-overlay.json'));
  const all = new Map([...dump.tasks, ...(ov.tasks || [])].map((t) => [t.id, t.name]));
  const want = ['新手上路', '水瓶座行动', '供给计划', '燃油危机', 'Make ULTRA Great Again', '探路者'];
  assert.strictEqual(STARTER_QUESTS.length, 6);
  for (const n of want) {
    const id = STARTER_QUESTS.find((x) => all.get(x) === n);
    assert.ok(id, `任务库里找不到「${n}」对应的 id`);
  }
});

test('只接过一次 -> 不算转生（新号也是这个特征）', () => {
  const d = detectPrestige(STARTER_QUESTS.map((id, i) => ev(id, T0 + i * 60)));
  assert.strictEqual(d.batches, 1);
  assert.strictEqual(d.prestige, false);
  assert.strictEqual(d.at, null);
});

test('两次（隔了几天）-> 转生，切点取最近一批的第一条', () => {
  const evs = [
    ...STARTER_QUESTS.map((id, i) => ev(id, T0 + i * 60)),                    // 上一世
    ...STARTER_QUESTS.slice(0, 3).map((id, i) => ev(id, T0 + DAY / 1000 + i * 60)), // 转生后
  ];
  const d = detectPrestige(evs);
  assert.strictEqual(d.batches, 2);
  assert.strictEqual(d.prestige, true);
  // 秒 -> 毫秒
  assert.strictEqual(d.at, (T0 + DAY / 1000) * 1000);
});

test('同一批里挤 6 个任务（间隔几分钟）只算一批', () => {
  const evs = STARTER_QUESTS.map((id, i) => ev(id, T0 + i * 300));   // 每个隔 5 分钟
  assert.strictEqual(detectPrestige(evs).batches, 1);
});

test('秒和毫秒混着传都能认', () => {
  const a = detectPrestige([ev(STARTER_QUESTS[0], T0), ev(STARTER_QUESTS[0], (T0 + 86400) * 1000)]);
  assert.strictEqual(a.prestige, true);
  assert.strictEqual(a.at, (T0 + 86400) * 1000);
});

test('没有时间戳 / 不是接取 -> 不参与；**非新手任务也算**（用户 2026-11-22 放宽）', () => {
  assert.strictEqual(detectPrestige([ev(STARTER_QUESTS[0], 0), ev(STARTER_QUESTS[0], 0)]).prestige, false);
  assert.strictEqual(detectPrestige([ev(STARTER_QUESTS[0], T0, 'completed'), ev(STARTER_QUESTS[0], T0 + DAY / 1000, 'completed')]).prestige, false);
  // 任何任务接两次都进**候选**（repeated），但 2026-11-24 起要新手任务两批以上才认转生
  const other = 'deadbeefdeadbeefdeadbeef';
  const d = detectPrestige([ev(other, T0), ev(other, T0 + DAY / 1000)]);
  assert.strictEqual(d.repeated.length, 1, '普通任务接两次没进候选');
  assert.strictEqual(d.prestige, false, '没有新手任务批次时不该判转生（防误报）');
  assert.strictEqual(d.source, 'none', '没有新手任务时不该硬给切点');
  assert.strictEqual(d.at, null, '没有新手任务时 at 必须是 null（交给用户手动选）');
});

test('切点仍优先取六个新手任务最近一批的第一条', () => {
  const other = 'deadbeefdeadbeefdeadbeef';
  const evs = [
    ...STARTER_QUESTS.map((id, i) => ev(id, T0 + i * 60)),                                  // 上一世
    ev(other, T0 + 3600),                                                                    // 上一世又接了个别的
    ...STARTER_QUESTS.slice(0, 3).map((id, i) => ev(id, T0 + DAY / 1000 + i * 60)),           // 转生后
    ev(other, T0 + DAY / 1000 + 7200),                                                       // 这一世又接了一次
  ];
  const d = detectPrestige(evs);
  assert.strictEqual(d.prestige, true);
  assert.strictEqual(d.source, 'starter');
  assert.strictEqual(d.at, (T0 + DAY / 1000) * 1000, '切点该是新手任务最近一批的第一条');
  assert.ok(d.repeated.length >= 1, '要报出重复接取的任务');
  assert.ok(d.repeated.every((r) => r.count >= 2), 'repeated 里不该有只接一次的');
});

test('主进程：dt 统一成毫秒、切点按模式生效、默认不删文件', () => {
  const main = read('main.js');
  assert.match(main, /dt: Number\.isFinite\(dt\) && dt > 0 && dt < 1e12 \? dt \* 1000 : ev\.dt/, '没把秒换算成毫秒');
  const modeEvents = [];
  const cutoff = T0 * 1000;
  const events = [{ dt: cutoff - 1, mode: 'pve' }, { dt: cutoff, mode: 'pve' }, { dt: cutoff - 1, mode: 'regular' }];
  const rebuild = vm.runInNewContext(`(${sourceFunction('main.js', 'rebuildQuestLogProgress')})`, {
    settings: { prestigeByMode: { pve: { cutoffTime: cutoff } } }, questLogEvents: events,
    ensureQuestCatalog: () => ({ eventMode: event => event.mode }),
    detectPrestige: list => { modeEvents.push([...list]); return null; }, questNameOf: () => '',
    STARTER_QUESTS: [], appLog: () => {}, questLogProgress: null, broadcast: () => {},
    mergeQuestProgress: () => ({ checked: [], done: [], failed: [] }),
  });
  rebuild();
  assert.deepStrictEqual(modeEvents, [[events[1]], [events[2]]]);
  assert.match(main, /ipcMain\.handle\('prestige:manage'/);
  assert.match(main, /action === 'purge-logs'/);
});

test('剧情进度可以一键清空本模式（老存档迁移把三个模式灌成一样的）', () => {
  const html = read('renderer/map.html');
  assert.match(html, /class="settings-danger"[\s\S]*?id="story-reset"/, '设置危险区没有剧情清空入口');
  const js = read('renderer/map.js');
  assert.match(js, /story\.checked\.clear\(\);/, '没有真的清空');
  assert.match(js, /清空 \$\{label\} 模式下的剧情进度/, '确认文案没说清是哪个模式');
  // 只能清当前模式：story.checked 是 byMode[mode] 的引用，clear() 才不会动别的模式
  assert.match(js, /story\.checked = b\.checked;/, 'story.checked 没挂在当前模式上（clear 会清错）');
});

test('删除：只删整段都在切点之前的会话，跨切点 / 正在用的 / 非会话目录都不动', () => {
  const os = require('node:os');
  const { deleteSessionsBefore } = require('../src/log-cleanup');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logs-'));
  const mk = (name, mtimeMs) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'application_000.log');
    fs.writeFileSync(f, 'x');
    const s = mtimeMs / 1000;
    fs.utimesSync(f, s, s);
    return dir;
  };
  const cutoff = 1_700_000_000_000;
  const oldDir = mk('log_2026.01.01_10-00-00_1.0.0.1', cutoff - 86400000);      // 整段在切点前 -> 删
  const straddle = mk('log_2026.01.02_10-00-00_1.0.0.1', cutoff + 60000);       // 跨切点 -> 留
  const current = mk('log_2026.01.03_10-00-00_1.0.0.1', cutoff - 7200000);      // 在切点前但正在监听 -> 留
  fs.mkdirSync(path.join(root, 'not-a-session'), { recursive: true });

  const r = deleteSessionsBefore(root, cutoff, { skip: current });
  assert.strictEqual(r.deleted, 1, `删了 ${r.deleted} 个：${r.names.join(',')}`);
  assert.ok(!fs.existsSync(oldDir), '该删的没删');
  assert.ok(fs.existsSync(straddle), '跨切点的会话被删了（会连带删掉这一世的通知）');
  assert.ok(fs.existsSync(current), '正在监听的会话被删了');
  assert.ok(fs.existsSync(path.join(root, 'not-a-session')), '非会话目录被删了');
});

test('删除：切点非法 / 目录不存在时不做事也不抛', () => {
  const { deleteSessionsBefore } = require('../src/log-cleanup');
  assert.strictEqual(deleteSessionsBefore('', 1).deleted, 0);
  assert.strictEqual(deleteSessionsBefore('C:/definitely-not-here-xyz', Date.now()).deleted, 0);
  assert.strictEqual(deleteSessionsBefore('C:/definitely-not-here-xyz', 0).deleted, 0);
});

test('新手任务只有一批 -> 不给自动切点（失败重接 ≠ 转生）', () => {
  const other = 'deadbeefdeadbeefdeadbeef';
  const evs = [
    ...STARTER_QUESTS.map((id, i) => ev(id, T0 + i * 60)),   // 唯一一批
    ev(other, T0 + 7200),                                     // 同一世里失败后重接
    ev(other, T0 + DAY / 1000),
  ];
  const d = detectPrestige(evs);
  assert.strictEqual(d.prestige, false, '新手任务只有一批 -> 不认转生（2026-11-24 硬前提）');
  assert.strictEqual(d.repeated.length, 1, '候选还是要留着（给用户看）');
  assert.strictEqual(d.source, 'single');
  assert.strictEqual(d.at, null, '只有一批新手任务时不许自动定切点（会把整段日志切掉）');
});

test('失败后重新接取不算转生（用户 2026-11-23：这种任务不少）', () => {
  const other = 'deadbeefdeadbeefdeadbeef';
  const evs = [
    ev(other, T0),
    ev(other, T0 + 3600, 'failed'),          // 失败
    ev(other, T0 + DAY / 1000),              // 重新接 -> 正常流程，不是转生
  ];
  const d = detectPrestige(evs);
  assert.strictEqual(d.prestige, false, '失败重接被当成转生了');
  assert.deepStrictEqual(d.repeated, [], '不该把失败重接算进 repeated');
});

test('完成后重新接取也不算（重复任务/日常那类）', () => {
  const other = 'cafebabecafebabecafebabe';
  const evs = [
    ev(other, T0),
    ev(other, T0 + 3600, 'completed'),
    ev(other, T0 + DAY / 1000),
  ];
  assert.strictEqual(detectPrestige(evs).prestige, false);
});

test('混合：有失败重接的、也有凭空重接的 -> 只报后者', () => {
  const failedOne = '111111111111111111111111';
  const ghost = '222222222222222222222222';
  const evs = [
    ev(failedOne, T0),
    ev(failedOne, T0 + 600, 'failed'),
    ev(failedOne, T0 + 1200),
    ev(ghost, T0 + 60),                       // 上一世
    ev(ghost, T0 + DAY / 1000),               // 中间什么都没有 -> 转生证据
    // 新手任务两批（B 的硬前提）：上一世一批 + 这一世一批
    ...STARTER_QUESTS.map((id, i) => ev(id, T0 + 1800 + i * 60)),
    ...STARTER_QUESTS.map((id, i) => ev(id, T0 + DAY / 1000 + i * 60)),
  ];
  const d = detectPrestige(evs);
  assert.strictEqual(d.prestige, true);
  // 新手任务本身也会进 repeated（两批），所以按 id 查，不数总数
  assert.ok(!d.repeated.some((x) => x.questId === failedOne), '失败重接那条不该出现');
  const g = d.repeated.find((x) => x.questId === ghost);
  assert.ok(g, '凭空重接那条没出现');
  assert.strictEqual(g.lastAt, (T0 + DAY / 1000) * 1000, '时间该取"凭空重接"那一次');
});

test('新手任务也是"失败重接"时不提示（避免整段日志被切）', () => {
  const evs = [
    ev(STARTER_QUESTS[0], T0),
    ev(STARTER_QUESTS[0], T0 + 600, 'failed'),
    ev(STARTER_QUESTS[0], T0 + 1200),
  ];
  const d = detectPrestige(evs);
  assert.strictEqual(d.prestige, false);
  assert.strictEqual(d.at, null);
});
