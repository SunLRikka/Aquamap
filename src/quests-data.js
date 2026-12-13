'use strict';

/**
 * 任务数据加载（主进程侧）。
 *
 * data/quests-dump.json 由 tools/fetch-quests.js 生成（构建期快照，运行时完全离线）：
 *   { fetchedAt, source, attribution, traders[], maps{}, tasks[] }
 * 结构说明见 tools/fetch-quests.js 顶部注释。
 *
 * 渲染层的搜索/分组/筛选逻辑在 renderer/common/quest-filter.js（纯函数，可单测），
 * 这里只负责读取与基本校验，避免把纯逻辑塞进主进程。
 */
const fs = require('fs');
const path = require('path');

let DATA = null;

function load(dumpPath, dataDir = path.dirname(dumpPath)) {
  const raw = JSON.parse(fs.readFileSync(dumpPath, 'utf-8'));
  applyQuestsOverlay(raw, dataDir);
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  const traders = Array.isArray(raw.traders) ? raw.traders : [];
  DATA = {
    fetchedAt: raw.fetchedAt || null,
    source: raw.source || null,
    attribution: raw.attribution || null,
    traders,
    maps: raw.maps || {},
    items: raw.items || {},
    tasks,
    stats: stats(tasks),
  };
  return DATA;
}

function stats(tasks) {
  let zones = 0;
  let spots = 0;
  let withZones = 0;
  let withSpots = 0;
  for (const t of tasks) {
    let z = 0;
    let s = 0;
    for (const o of t.objectives || []) {
      z += (o.zones || []).length;
      s += (o.spots || []).length;
    }
    zones += z;
    spots += s;
    if (z) withZones++;
    if (s) withSpots++;
  }
  return { tasks: tasks.length, zones, spots, withZones, withSpots };
}

function get(id) {
  if (!DATA) throw new Error('quests data not loaded');
  return id == null ? DATA : DATA.tasks.find(t => t.id === String(id).toLowerCase());
}

function isLoaded() {
  return Boolean(DATA);
}

/** 任务数据是否"够用"：没有任何任务时侧边栏应给出提示而不是空白 */
function summary() {
  const d = get();
  return { ...d.stats, fetchedAt: d.fetchedAt, traders: d.traders.length, maps: Object.keys(d.maps).length };
}

/**
 * 任务补录（data/quests-overlay.json，由 tools/fetch-quests-overlay.js 生成）。
 *
 * tarkov.dev 快照缺新版本任务（BTR 司机线/万圣节/逐光而行/破镜重圆…），eftarkov
 * 网站页面收录得快，补录层专门装这些。按 **稳定任务 id** 去重（无合法 id 的旧记录回退名称比较）：上游哪天自己也收录了
 * （每日重抓 quests-dump.json），同 id 的任务以 dump 为准，补录条目自动让位。
 *
 * **为什么还要按 id 去重**（2026-11-12 查出来的）：只按名字去重会漏。补录里有几条是
 * "同一个任务换了个写法"，名字对不上就进来了，于是同一个 id 在任务列表里出现两行：
 *   - `67e993b1ac26bf29380a320b`：dump「天降大礼 [PVP ZONE]」(lv35) + 补录「天降大礼（PVP）」(lv1)
 *   - `5d25e29d86f7740a22516326`：dump「生存者之路 -  雕鸮」(两个空格) + 补录「生存者之路 - 雕鸮」
 *   - `5d25e44f86f77443e625e385`：dump「猎人之路 - 蒸发密令 - 1」+ 补录「猎人之路 - 蒸发密令」
 * 后果不只是"列表里多一行"：`quest.checked` 是 `Set<id>`，勾一下两条一起变；
 * `tasks.find(t => t.id === id)` 永远只返回第一条（按等级排序时看着像"没排序"）。
 * 名字比较也顺手做了去空白归一（上面第二条就是空格差异）。
 *
 * 必须在任务数据的所有消费口调用（见交接文档"overlay 必须合并两次"）：
 *   - main.js#registerAppProtocol 里 app://data/quests-dump.json 的响应
 *   - main.js#ensureQuestTasks（主进程 OCR 匹配用的任务表）
 * 文件缺失/损坏一律静默跳过 —— 补录挂了不能拖死主数据。
 *
 * @param {{tasks:object[]}} dump 已解析的 quests-dump.json（原地追加）
 * @param {string} dataDir 数据目录（含 quests-overlay.json）
 * @returns {{applied:number, skipped:number, total:number}}
 */
function applyQuestsOverlay(dump, dataDir) {
  let applied = 0;
  let patched = 0;
  let skipped = 0;
  try {
    const file = path.join(dataDir, 'quests-overlay.json');
    if (!fs.existsSync(file)) {
      applyQuestWikiMetadata(dump, dataDir);
      return { applied, patched, skipped, total: 0 };
    }
    const overlay = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const tasks = Array.isArray(overlay.tasks) ? overlay.tasks : [];
    dump.tasks = dump.tasks || [];
    const ids = new Set();
    const names = new Set();
    for (const t of dump.tasks) {
      if (!t) continue;
      if (t.id) ids.add(t.id);
      names.add(nameKey(t.name));
    }
    for (const t of tasks) {
      if (!t || !t.name) { skipped++; continue; }
      if ((t.id && ids.has(t.id)) || (!/^[a-f0-9]{24}$/i.test(t.id || '') && names.has(nameKey(t.name)))) { skipped++; continue; }
      if (t.id) ids.add(t.id);
      names.add(nameKey(t.name));
      dump.tasks.push(t);
      applied++;
    }

    // 模式属于稳定 ID，不属于哪份快照。刷新后同 ID 的原生记录仍须带上该信息。
    for (const task of dump.tasks) {
      const modes = overlay.modesById?.[task?.id];
      if (Array.isArray(modes) && modes.length) task.modes = modes;
    }

    // 补丁层：按 id 改**已有**任务（上游漏字段 / 数值不对时用，改完不怕重新抓取覆盖）。
    // 例：恶意环伺的两个 mark 目标上游压根没给 items，wiki 上写着要「信号干扰器 ×2」。
    const patches = overlay.patches && typeof overlay.patches === 'object' ? overlay.patches : null;
    if (patches) {
      const byId = new Map();
      for (const t of dump.tasks) if (t && t.id) byId.set(t.id, t);
      for (const [tid, patch] of Object.entries(patches)) {
        const t = byId.get(tid);
        if (!t || !patch || typeof patch !== 'object') continue;
        const objPatch = patch.objectives && typeof patch.objectives === 'object' ? patch.objectives : null;
        if (objPatch && Array.isArray(t.objectives)) {
          for (const o of t.objectives) {
            const p = o && objPatch[o.id];
            if (!p || typeof p !== 'object') continue;
            Object.assign(o, p);
            patched++;
          }
        }
        // objectives 之外的顶层字段也允许覆盖（name / maps / requires …）
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'objectives' || k.startsWith('_')) continue;   // _note 之类是给人看的，别塞进任务对象
          t[k] = v;
          patched++;
        }
      }
    }
  } catch {
    // 补录数据坏了就当没有，别影响主任务库
  }
  applyQuestWikiMetadata(dump, dataDir);
  return { applied, patched, skipped, total: (dump.tasks || []).length };
}

function applyQuestWikiMetadata(dump, dataDir) {
  try {
    const file = path.join(dataDir, 'quest-wiki-requirements.json');
    if (!fs.existsSync(file)) return;
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf-8'));
    for (const task of dump.tasks || []) {
      const requirement = task && snapshot.requirements?.[task.id];
      // 3.2.2 实际接取记录：第四项 LL2 完成后已经能接取「借刀杀人」。只纠正已知的 5 项快照。
      if (task.id === '5c1234c286f77406fa13baeb') {
        for (const option of requirement?.any?.options || []) {
          if (option.tier === 2 && option.count === 5) option.count = 4;
        }
      }
      if (requirement) task.wikiRequirements = requirement;
    }
    dump.wikiRewardNames = snapshot.rewardNames;
  } catch {
    // Wiki supplements are optional in older packages.
  }
}

/** 任务名的比较口径：去掉所有空白（上游改过一次「生存者之路 -  雕鸮」多了个空格） */
function nameKey(name) {
  return String(name == null ? '' : name).replace(/\s+/g, '');
}

// 日志回扫可以横跨多个角色。按 ID 在全集中查名，识图和物品统计则使用各自的模式视图。
// 旧存档里还可能有旧版任务或活动 ID，不在索引中的记录不能据此从存档删除。
function createQuestCatalog(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const views = new Map();
  function forMode(mode) {
    if (!['regular', 'pve', 'pvps'].includes(mode)) return tasks;
    if (!views.has(mode)) {
      const visible = tasks.filter(t => !t.modes?.length || t.modes.includes(mode));
      views.set(mode, visible.map(task => {
        const requires = task.requiresByMode?.[mode] || task.requires || [];
        const scoped = requires.filter(id => !byId.get(id)?.modes?.length || byId.get(id).modes.includes(mode));
        return requires === task.requires && scoped.length === requires.length ? task : { ...task, requires: scoped };
      }));
    }
    return views.get(mode);
  }
  function find(id) { return byId.get(String(id || '').toLowerCase()); }
  function eventMode(event) {
    // 不改原始事件，后续日志补齐 Session mode 时仍能纠正这次的推断。
    if (event.mode && event.mode !== 'unknown') return event.mode;
    const modes = find(event.questId)?.modes;
    return modes?.length === 1 ? modes[0] : 'unknown';
  }
  return { find, forMode, eventMode };
}

module.exports = { load, get, isLoaded, summary, applyQuestsOverlay, createQuestCatalog };
