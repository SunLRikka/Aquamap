import { beginKeyCapture } from './keyboard-input.js';

const $ = id => document.getElementById(id);
const DEFAULT_KEY = 'PrintScreen';
const statusText = {
  ok: '✓ 可读取',
  unset: '尚未选择',
  missing: '目录不存在，请手动选择或先在游戏内截图',
  unreadable: '目录无法读取，请检查权限或重新选择',
};

function keyLabel(code) {
  return (code || '').replace(/^(?:Key|Digit)/, '').replace(/^Numpad/, '小键盘 ');
}

function showKey(input, code) {
  input.dataset.code = code || '';
  input.value = keyLabel(code);
}

function bindKeyInput(input, button, save) {
  button.onclick = () => beginKeyCapture(input, button, {
    singleKey: true,
    isModifier: () => false,
    convert: event => !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
      && /^(?:PrintScreen|F(?:[1-9]|1[0-2])|Key[A-Z]|Digit[0-9]|Numpad[0-9])$/.test(event.code) ? event.code : null,
    onCaptured(code) {
      showKey(input, code);
      if (save) void save();
    },
  });
}

export function initGameInputUI({ api, openSettings, openDir, autoSetup = true }) {
  const setup = $('game-input-setup');
  const banner = $('game-input-banner');
  const key = $('set-game-shot-key');
  const enabled = $('set-experimental-shot');
  const min = $('set-experimental-shot-min');
  const max = $('set-experimental-shot-max');
  const error = $('setup-error');
  let health, healthSignature, dismissed, noticeSignature;
  let setupOffered = false;

  const setupKey = $('setup-shot-key');
  bindKeyInput(key, $('set-game-shot-key-capture'), saveKey);
  bindKeyInput(setupKey, $('setup-shot-key-capture'));
  function applySetup(snapshot) {
    for (const name of ['logs', 'shots']) {
      const value = snapshot?.[name];
      $(`setup-${name}`).value = value?.path || '';
      const status = $(`setup-${name}-status`);
      status.textContent = statusText[value?.status || 'unset'];
      status.classList.toggle('warn', value?.status !== 'ok');
    }
    showKey(setupKey, snapshot?.key);
  }

  function showSetup(snapshot) {
    if (setup.open) return;
    applySetup(snapshot);
    error.textContent = '';
    setup.showModal();
  }

  function update(next) {
    if (!next) return;
    const signature = JSON.stringify(next);
    if (signature === healthSignature) return;
    health = next;
    healthSignature = signature;
    $('set-game-input-status').textContent = [
      `日志目录 ${statusText[next.logs.status]}`,
      `截图目录 ${statusText[next.shots.status]}`,
      next.key ? `截图键 ${keyLabel(next.key)}` : '截图键待确认（默认 PrintScreen）',
    ].join(' · ');

    const invalid = [];
    if (next.logs.status !== 'ok') invalid.push(`日志目录${next.logs.status === 'unreadable' ? '无法读取' : '未找到'}`);
    if (next.shots.status !== 'ok') invalid.push(`截图目录${next.shots.status === 'unreadable' ? '无法读取' : '未找到'}`);
    const activity = next.activity?.issue === 'no-shots'
      ? '日志显示已进场约两分钟，尚未发现新截图。可试按游戏截图键并检查截图目录。'
      : next.activity?.issue === 'no-raid' ? '已收到多张定位截图，日志尚未识别到战局。可检查游戏日志目录。' : '';
    const message = invalid.length ? invalid.join('、') + '，请检查设置。' : activity;
    noticeSignature = invalid.length ? JSON.stringify([next.logs, next.shots])
      : JSON.stringify(next.activity);
    if (!message) dismissed = null;
    banner.classList.toggle('hidden', !autoSetup || !next.setupDone || !message || noticeSignature === dismissed);
    $('game-input-notice').textContent = message;
    $('game-input-open-shots').hidden = next.shots.status !== 'ok';

    if (autoSetup && !next.setupDone && !setupOffered) {
      setupOffered = true;
      if (!$('settings-dialog').open) showSetup(next);
    }
  }

  async function check() { update(await api.checkGameInput()); }

  for (const name of ['logs', 'shots']) {
    $(`setup-${name}-pick`).onclick = async () => {
      try {
        const field = $(`setup-${name}`);
        const picked = await api.pickFolder({ title: name === 'logs' ? '选择游戏日志目录' : '选择截图目录', defaultPath: field.value });
        if (picked?.error) throw new Error(picked.error);
        if (!picked?.path) return;
        await api.setConfig({ [name === 'logs' ? 'logsPath' : 'screenshotsPath']: picked.path });
        await check();
        const savedKey = setupKey.dataset.code;
        applySetup(health);
        showKey(setupKey, savedKey);
        error.textContent = '';
      } catch (problem) { error.textContent = problem.message; }
    };
  }

  async function closeSetup(confirm) {
    try {
      const patch = { gameInputSetupDone: true };
      if (confirm) patch.gameScreenshotKey = setupKey.dataset.code || DEFAULT_KEY;
      const result = await api.setConfig(patch);
      if (confirm && !result.gameScreenshotKey) {
        error.textContent = '请捕获有效截图键，例如 PrintScreen、F8、P 或 1。';
        return;
      }
      setup.close();
      await check();
    } catch (problem) { error.textContent = problem.message; }
  }
  $('setup-confirm').onclick = () => closeSetup(true);
  $('setup-later').onclick = () => closeSetup(false);
  setup.addEventListener('submit', event => {
    event.preventDefault();
    void closeSetup(true);
  });
  setup.addEventListener('cancel', event => {
    event.preventDefault();
    void closeSetup(false);
  });
  $('game-input-settings').onclick = () => {
    openSettings();
    $(health?.logs.status !== 'ok' ? 'set-logs' : health?.shots.status !== 'ok' ? 'set-shots' : 'set-game-shot-key').focus();
  };
  $('game-input-open-shots').onclick = () => openDir(health.shots.path);
  $('game-input-dismiss').onclick = () => {
    dismissed = noticeSignature;
    banner.classList.add('hidden');
  };
  $('set-check-game-input').onclick = () => check().catch(problem => { $('set-game-input-status').textContent = problem.message; });
  $('set-open-game-setup').onclick = async () => {
    const status = $('set-game-input-status');
    try {
      const found = await api.scanGameInput();
      const patch = {};
      if (!health?.logs.path && found.logsPath) patch.logsPath = found.logsPath;
      if (!health?.shots.path && found.screenshotsPath) patch.screenshotsPath = found.screenshotsPath;
      if (Object.keys(patch).length) await api.setConfig(patch);
      await check();
      $('settings-dialog').close();
      showSetup(health);
    } catch (problem) { status.textContent = problem.message; }
  };
  async function saveKey() {
    const status = $('set-game-input-status');
    try {
      const result = await api.setConfig({ gameScreenshotKey: key.dataset.code || DEFAULT_KEY });
      await check();
      if (!result.gameScreenshotKey) status.textContent = '请捕获有效截图键，例如 PrintScreen、F8、P 或 1。';
      else showKey(key, result.gameScreenshotKey);
    } catch (problem) { status.textContent = problem.message; }
  }
  $('set-confirm-shot-key').onclick = saveKey;
  $('set-experimental-shot').onchange = async () => {
    const status = $('set-experimental-shot-status');
    enabled.disabled = true;
    status.textContent = '';
    try {
      enabled.checked = await api.setExperimentalScreenshot(enabled.checked);
      if (!enabled.checked && !health?.key) status.textContent = '请先确认游戏内截图键。';
    } catch (problem) {
      enabled.checked = false;
      status.textContent = problem.message;
    } finally { enabled.disabled = false; }
  };
  async function saveInterval() {
    try {
      const result = await api.setConfig({ experimentalScreenshotMin: min.valueAsNumber, experimentalScreenshotMax: max.valueAsNumber });
      min.value = result.experimentalScreenshotMin;
      max.value = result.experimentalScreenshotMax;
    } catch (problem) { $('set-experimental-shot-status').textContent = problem.message; }
  }
  min.onchange = max.onchange = saveInterval;
  return {
    update,
    openSettings(config) {
      // The setup dialog and the experimental switch can save directly via IPC.
      api.getConfig().catch(() => config).then(current => {
        showKey(key, current.gameScreenshotKey);
        enabled.checked = current.experimentalScreenshot === true;
        min.value = current.experimentalScreenshotMin ?? 6;
        max.value = current.experimentalScreenshotMax ?? 10;
      });
      $('set-logs').value = health?.logs.path ?? config.logsPath ?? '';
      $('set-shots').value = health?.shots.path ?? config.screenshotsPath ?? '';
      void check().catch(() => {});
    },
  };
}
