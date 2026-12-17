'use strict';

/**
 * 设置面板的「即时生效」映射表 + 取值规则（纯函数，便于单测）。
 *
 * 背景：设置页里没有「保存 / 取消」了 —— 拖一下滑块、勾一个开关**立刻**生效，
 * 于是"某个控件没接上线"就变成"这个设置点了没反应"，而且没有任何提示。
 * 所以这里做一张**唯一的**控件 -> 配置字段映射表，由 tools 里的静态检查保证
 * 设置页的每个 `#set-*` 控件都在这张表里（漏一个就测试失败）。
 *
 * 事件的选择（由控件类型决定，见 liveEventFor）：
 *   - 滑块 / 复选框 / 下拉框：input（拖动过程中就要实时变化）
 *   - 文本框 / 数字框：change（失焦或回车才落盘 —— 目录每敲一个字就重启监听会把
 *     "进图自动切图"搞坏，这是踩过的坑）
 */

/** 取值方式：bool 勾选 | num 数值 | int 整数 | str 去空白文本 | raw 原样文本（口令） */
export const LIVE_KINDS = ['bool', 'num', 'int', 'str', 'raw'];

export const LIVE_FIELDS = [
  { sel: '#set-update-proxy', path: 'updateProxyMode', kind: 'str' },
  { sel: '#set-update-address', path: 'updateProxyAddress', kind: 'str' },
  { sel: '#set-update-acceleration', path: 'updateAcceleration', kind: 'bool' },
  // ---- 目录（文本：失焦/回车生效）----
  { sel: '#set-logs', path: 'logsPath', kind: 'str' },
  { sel: '#set-shots', path: 'screenshotsPath', kind: 'str' },
  // ---- 定位与显示 ----
  { sel: '#set-auto-zoom', path: 'autoZoom', kind: 'bool' },
  { sel: '#set-sniper-normal', path: 'sniperScavNormal', kind: 'bool' },
  { sel: '#set-offfloor', path: 'offFloorStyle', kind: 'str' },
  { sel: '#set-auto-floor', path: 'autoFloor', kind: 'bool' },
  { sel: '#set-task-colors', path: 'quests.taskColors', kind: 'bool' },
  { sel: '#set-map-opacity', path: 'mapOpacity', kind: 'num', min: 0.2, max: 1, fallback: 1 },
  { sel: '#set-player-marker-size', path: 'playerMarkerScale', kind: 'num', min: 0.4, max: 3, fallback: 1 },
  { sel: '#set-mini-player-style', path: 'miniPlayerStyle', kind: 'str' },
  { sel: '#set-mini-player-top', path: 'miniPlayerOnTop', kind: 'bool' },
  { sel: '#set-marker-scale', path: 'markerScale', kind: 'num', min: 0.4, max: 3, fallback: 1 },
  { sel: '#set-marker-min', path: 'markerMinSize', kind: 'int', min: 2, max: 40, fallback: 9 },
  { sel: '#set-marker-max', path: 'markerMaxSize', kind: 'int', min: 8, max: 120, fallback: 22 },
  { sel: '#set-label-scale', path: 'labelScale', kind: 'num', min: 0.1, max: 4, fallback: 1 },
  { sel: '#set-marker-label-scale', path: 'markerLabelScale', kind: 'num', min: 0.4, max: 3, fallback: 1 },
  // ---- 任务标记 ----
  { sel: '#set-quest-opacity', path: 'quests.opacity', kind: 'num', min: 0.05, max: 0.6, fallback: 0.25 },
  // ---- 提示与行为 ----
  { sel: '#set-game-mode', path: 'gameMode', kind: 'str' },
  { sel: '#set-sound', path: 'sound', kind: 'bool' },
  { sel: '#set-raid-stall-alerts', path: 'raidStallAlerts', kind: 'bool' },
  { sel: '#set-minimize-to-tray', path: 'minimizeToTray', kind: 'bool' },
  { sel: '#set-alert-lead', path: 'alertLeadSec', kind: 'int', min: 1, max: 10, fallback: 3 },
  { sel: '#set-nearby-reminders', path: 'nearbyReminders', kind: 'bool' },
  { sel: '#set-preflight', path: 'carryReminder', kind: 'bool' },
  { sel: '#set-auto-show-map', path: 'autoShowMap', kind: 'bool' },
  { sel: '#set-auto-delete', path: 'autoDeleteScreenshots', kind: 'bool' },
  { sel: '#set-goon-alert', path: 'goonAlert', kind: 'bool' },
  // ---- 圆形小地图雷达（大小/透明度/半径都是实时变化的主力）----
  // 总开关（用户 2026-11-21）：关掉后下面这些设置全部变灰，行为拦截在主进程
  { sel: '#set-community-names', path: 'communityNames', kind: 'bool' },
  { sel: '#set-host-callouts', path: 'showHostCallouts', kind: 'bool' },
  { sel: '#set-profitable-conversion-hints', path: 'profitableConversionHints', kind: 'bool' },
  { sel: '#set-mini-radar', path: 'miniRadar', kind: 'bool' },
  // 功能开关（用户 2026-11-26）：识物（含资料库刷新）、低性能模式
  { sel: '#set-ocr-enabled', path: 'ocrEnabled', kind: 'bool' },
  { sel: '#set-backpack-strategy', path: 'backpackStrategy', kind: 'str' },
  { sel: '#set-prefer-manual', path: 'backpackPreferManual', kind: 'bool' },
  { sel: '#set-backpack-value', path: 'backpackValueEnabled', kind: 'bool' },
  { sel: '#set-backpack-threshold', path: 'backpackValueThreshold', kind: 'int', min: 0, max: 1000000, fallback: 10000 },
  { sel: '#set-backpack-close-tab', path: 'backpackCloseOnTab', kind: 'bool' },
  { sel: '#set-backpack-grid', path: 'backpackGridEnabled', kind: 'bool' },
  { sel: '#set-backpack-hud', path: 'backpackHudEnabled', kind: 'bool' },
  { sel: '#set-backpack-exclude-earpiece', path: 'excludedEquipment.earpiece', kind: 'bool' },
  { sel: '#set-backpack-exclude-headwear', path: 'excludedEquipment.headwear', kind: 'bool' },
  { sel: '#set-backpack-exclude-face-cover', path: 'excludedEquipment.faceCover', kind: 'bool' },
  { sel: '#set-backpack-exclude-armband', path: 'excludedEquipment.armband', kind: 'bool' },
  { sel: '#set-backpack-exclude-armor', path: 'excludedEquipment.armor', kind: 'bool' },
  { sel: '#set-backpack-exclude-rig', path: 'excludedEquipment.rig', kind: 'bool' },
  { sel: '#set-backpack-exclude-eyewear', path: 'excludedEquipment.eyewear', kind: 'bool' },
  { sel: '#set-backpack-ignore-insured', path: 'backpackIgnoreInsured', kind: 'bool' },
  { sel: '#set-backpack-exclude-backpack', path: 'excludedEquipment.backpack', kind: 'bool' },
  { sel: '#set-backpack-exclude-special1', path: 'excludedEquipment.special1', kind: 'bool' },
  { sel: '#set-backpack-exclude-special2', path: 'excludedEquipment.special2', kind: 'bool' },
  { sel: '#set-backpack-exclude-special3', path: 'excludedEquipment.special3', kind: 'bool' },
  { sel: '#set-backpack-exclude-dogtag', path: 'excludedEquipment.dogtag', kind: 'bool', fallback: true },
  { sel: '#set-backpack-exclude-primary', path: 'excludedEquipment.primary', kind: 'bool' },
  { sel: '#set-backpack-exclude-secondary', path: 'excludedEquipment.secondary', kind: 'bool' },
  { sel: '#set-backpack-exclude-holster', path: 'excludedEquipment.holster', kind: 'bool' },
  { sel: '#set-backpack-exclude-scabbard', path: 'excludedEquipment.scabbard', kind: 'bool' },
  { sel: '#set-backpack-protect-fir', path: 'protectFirNeeds', kind: 'bool', fallback: true },
  { sel: '#set-backpack-protect-non-fir', path: 'protectNonFirNeeds', kind: 'bool', fallback: true },
  { sel: '#set-backpack-scale', path: 'backpackHudScale', kind: 'num', min: 0.75, max: 1.5, fallback: 1 },
  { sel: '#set-backpack-unit', path: 'backpackHudShowUnitPrice', kind: 'bool' },
  { sel: '#set-backpack-total', path: 'backpackHudShowTotalPrice', kind: 'bool' },
  { sel: '#set-backpack-source', path: 'backpackHudShowSource', kind: 'bool' },
  { sel: '#set-backpack-needs', path: 'backpackHudShowNeeds', kind: 'bool' },
  { sel: '#set-mini', path: 'miniVisible', kind: 'bool' },
  // 小地图固定显示器（用户 2026-11-26）：空 = 跟随窗口位置
  { sel: '#set-mini-display', path: 'miniDisplayId', kind: 'str' },
  { sel: '#set-mini-opacity', path: 'miniOpacity', kind: 'num', min: 0.2, max: 1, fallback: 0.9 },
  { sel: '#set-mini-auto-center', path: 'miniAutoCenter', kind: 'bool' },
  { sel: '#set-mini-auto-zoom', path: 'miniMapAutoZoom', kind: 'bool' },
  { sel: '#set-mini-default-zoom', path: 'miniMapDefaultZoom', kind: 'num', min: 0.5, max: 4, fallback: 1 },
  { sel: '#set-mini-indoor-zoom', path: 'miniMapIndoorZoom', kind: 'num', min: 0.5, max: 4, fallback: 1.65 },
  { sel: '#set-mini-size-keys', path: 'miniSizeHotkeys', kind: 'bool' },
  // 大地图「仅在操作人物时打开」（用户 2026-11-25，默认关）
  // 2026-12-01 移除「仅在操作人物时打开大地图」：判定不可靠，用户要求去掉。
  // 大地图常驻（用户 2026-12-01，默认关）：勾上后窗口不销毁，只 show/hide。
  // 实测按下到"地图可用" 371ms → 12ms，代价约 +200MB 渲染进程内存。
  { sel: '#set-bigmap-resident', path: 'bigmapResident', kind: 'bool' },
  { sel: '#set-mini-size', path: 'miniSize', kind: 'int', min: 180, max: 560, fallback: 300 },
  { sel: '#set-mini-shape', path: 'miniShape', kind: 'str' },
  // ---- 小地图雷达开关快捷键（默认 F6）----
  { sel: '#set-mini-hotkey', path: 'miniHotkey', kind: 'str' },
  // ---- OCR 查价快捷键（默认 F3；主进程会归一化并回报注册结果）----
  { sel: '#set-ocr-hotkey', path: 'ocrHotkey', kind: 'str' },
  // ---- 房间（联机）----
  { sel: '#set-room-enabled', path: 'room.enabled', kind: 'bool' },
  { sel: '#set-room-url', path: 'room.url', kind: 'str' },
  { sel: '#set-room-port', path: 'room.port', kind: 'int', min: 1, max: 65535, fallback: 8787 },
  { sel: '#set-room-id', path: 'room.roomId', kind: 'str' },
  { sel: '#set-room-pass', path: 'room.pass', kind: 'raw' },
  { sel: '#set-room-nick', path: 'room.nick', kind: 'str' },
  { sel: '#set-room-pos', path: 'room.sharePos', kind: 'bool' },
  { sel: '#set-room-anno', path: 'room.shareAnno', kind: 'bool' },
  { sel: '#set-room-quests', path: 'room.shareQuests', kind: 'bool' },
  // ---- 在本机开房（服务端内嵌跑在应用里，见 src/local-server.js）----
  { sel: '#set-server-auto', path: 'serverAutoStart', kind: 'bool' },
  { sel: '#set-server-port', path: 'serverPort', kind: 'int', min: 1, max: 65535, fallback: 8787 },
];

/** 设置页里"只做事、不写配置"的控件（选了目录、打开文件夹、按下按键捕获…） */
export const LIVE_ACTIONS = [
  '#set-library-font-size', // 超过推荐值时由设置页确认后保存。
  '#name-entry-add', '#name-scheme-save', '#name-scheme-import', '#name-scheme-export', '#name-scheme-delete',
  '#set-logs-pick', '#set-logs-open', '#set-shots-pick', '#set-shots-open',
  '#set-game-shot-key', '#set-game-shot-key-capture', '#set-confirm-shot-key', '#set-check-game-input', '#set-open-game-setup',
  '#set-experimental-shot', '#set-experimental-shot-min', '#set-experimental-shot-max',
  '#set-player-avatar', '#set-player-avatar-reset',
  '#set-ocr-capture', '#quest-reset', '#story-reset', '#collection-reset',
  '#set-mini-hotkey-capture',
  '#settings-about', '#price-clear', '#price-search', '#price-filter', '#price-mode', '#price-add', '#price-value', '#price-save', '#show-trader',
  '#settings-player-status', '#settings-hideout-scan', '#settings-hideout-reset', '#settings-close',
  '#room-test', '#room-connect', '#room-disconnect',
  // 成员颜色与动态队友列表共用 map.js 的校验和即时预览。
  '#set-member-color', '#set-member-color-reset',
  '#server-start', '#server-stop',
  '#set-mini-size-up', '#set-mini-size-up-capture', '#set-mini-size-down', '#set-mini-size-down-capture',
  // 都在 map.js 里自己接线，这里只是登记一下免得被"每个控件都要有归宿"的测试拦下
  '#set-mini', '#set-bigmap-hotkey', '#set-bigmap-hotkey-capture',
  // 「目录」卡片里的日志识别控件（用户 2026-12-01）：开关 / 重新读取 / 我转生了。
  // 开关本身写的是 quest.ui.logSync（任务栏那份的同一份状态），不是 settings 里的字段，
  // 所以只能登记成 action，不能进 LIVE_FIELDS。
  '#set-log-sync', '#set-log-refresh', '#set-log-prestige',
];

/** 一个控件该在哪个事件上即时生效 */
export function liveEventFor(el) {
  const type = String((el && el.type) || '').toLowerCase();
  if (type === 'range' || type === 'checkbox') return 'input';
  if (el && String(el.tagName || '').toUpperCase() === 'SELECT') return 'input';
  return 'change';
}

/** 按 kind 把控件里的值读成配置值（数值一律夹到 min~max，空值回 fallback） */
export function readLiveValue(field, el) {
  const kind = field.kind || 'str';
  const raw = el ? el.value : '';
  if (kind === 'bool') return !!(el && el.checked);
  if (kind === 'str') return String(raw == null ? '' : raw).trim();
  if (kind === 'raw') return String(raw == null ? '' : raw);
  // 数字框被清空时 Number('') === 0，那是"合法数字"，会悄悄把设置改成 0/下限；
  // 所以空字符串要当成"没填" -> 回退到 fallback
  const text = String(raw == null ? '' : raw).trim();
  let n = text === '' ? NaN : Number(text);
  if (!Number.isFinite(n)) n = field.fallback != null ? field.fallback : 0;
  if (kind === 'int') n = Math.round(n);
  if (field.min != null) n = Math.max(field.min, n);
  if (field.max != null) n = Math.min(field.max, n);
  return n;
}

/** 把 'a.b.c' 写进对象（返回新对象；中间层也复制一份，不做原地修改） */
export function setPath(target, path, value) {
  const parts = String(path).split('.');
  const out = { ...(target || {}) };
  let cur = out;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    const next = cur[k];
    cur[k] = next && typeof next === 'object' ? { ...next } : {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return out;
}

/** 一个控件 -> 一份配置补丁（给主进程 config:set 用） */
export function patchFor(field, el) {
  return setPath({}, field.path, readLiveValue(field, el));
}

/** 按控件选择器找映射（找不到返回 null） */
export function fieldOf(sel) {
  return LIVE_FIELDS.find((f) => f.sel === sel) || null;
}
export function paintBackpackSettings(doc, config) {
  for (const field of LIVE_FIELDS.filter(field => field.sel.startsWith('#set-backpack-'))) {
    const input = doc.querySelector(field.sel);
    if (!input) continue;
    const [key, slot] = field.path.split('.');
    if (slot) input.checked = (config[key]?.[slot] ?? field.fallback) === true;
    else if (field.kind !== 'bool') input.value = String(config[key] ?? field.fallback);
    else if (typeof config[key] === 'boolean') input.checked = config[key];
    else if (typeof field.fallback === 'boolean') input.checked = field.fallback;
  }
}

const HOTKEY_CONTROLS = [
  ['#set-ocr-hotkey', 'ocrHotkey', 'OCR 查价'],
  ['#set-mini-hotkey', 'miniHotkey', '小地图开关'],
  ['#set-bigmap-hotkey', 'bigMapHotkey', '大地图'],
  ['#set-mini-size-up', 'miniSizeUpHotkey', '雷达变大'],
  ['#set-mini-size-down', 'miniSizeDownHotkey', '雷达变小'],
];

/** 只切换可见分区，保留已绑定的表单控件、输入值和各模块的折叠状态。 */
export function showSettingsPage(dialog, page) {
  const panels = [...dialog.querySelectorAll('[data-settings-panel]')];
  if (!panels.some(panel => panel.dataset.settingsPanel === page)) return;
  for (const panel of panels) panel.hidden = panel.dataset.settingsPanel !== page;
  for (const button of dialog.querySelectorAll('[data-settings-page]')) {
    button.setAttribute('aria-pressed', String(button.dataset.settingsPage === page));
  }
  dialog.querySelector('#settings-reset-status').textContent = '';
  dialog.scrollTop = 0;
}

export function bindHotkeyEnableControls(doc, api) {
  const backpack = doc.querySelector('#set-backpack-value');
  if (!backpack || !api?.getConfig) return;
  const controls = [];
  const miniSize = doc.querySelector('#set-mini-size-keys');
  for (const [selector, key, name] of HOTKEY_CONTROLS) {
    const row = doc.querySelector(selector)?.closest('label');
    if (!row) continue;
    const label = doc.createElement('label');
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.checked = true;
    input.setAttribute('aria-label', `启用${name}快捷键`);
    label.className = 'row hotkey-enabled';
    if (key === 'miniSizeUpHotkey' || key === 'miniSizeDownHotkey') input.checked = false;
    label.append(input, ` 启用${name}快捷键`);
    row.after(label);
    controls.push({ key, input });
    input.addEventListener('input', async () => {
      try {
        await api.setConfig({ hotkeyEnabled: { [key]: input.checked } });
      } catch {
        try { paint(await api.getConfig()); } catch {}
      }
    });
  }
  function paint(config) {
    for (const { key, input } of controls) {
      const enabled = config?.hotkeyEnabled?.[key];
      const defaultEnabled = key === 'miniSizeUpHotkey' || key === 'miniSizeDownHotkey' ? config?.miniSizeHotkeys === true : true;
      input.checked = typeof enabled === 'boolean' ? enabled : defaultEnabled;
    }
    if (miniSize) {
      const zoomKeys = controls.filter(({ key }) => key === 'miniSizeUpHotkey' || key === 'miniSizeDownHotkey');
      miniSize.checked = zoomKeys.length === 2 && zoomKeys.every(({ input }) => input.checked);
      miniSize.indeterminate = !miniSize.checked && zoomKeys.some(({ input }) => input.checked);
    }
  }
  let sawConfig = false;
  api.onState?.(state => {
    if (!state?.config) return;
    sawConfig = true;
    paint(state.config);
  });
  Promise.resolve(api.getConfig()).then(config => { if (!sawConfig) paint(config); }).catch(() => {});
}

// map.js already imports this module and its deferred execution sees the settings DOM.
if (typeof document !== 'undefined' && typeof window !== 'undefined') bindHotkeyEnableControls(document, window.api);
