'use strict';

const HOTKEY_SETTING_NAMES = Object.freeze([
  'ocrHotkey', 'autoShotHotkey', 'miniHotkey', 'bigMapHotkey',
  'miniSizeUpHotkey', 'miniSizeDownHotkey', 'fitnessMacroHotkey',
]);

function mergeHotkeyEnabled(previous, patch) {
  const enabled = {};
  for (const key of HOTKEY_SETTING_NAMES) {
    const value = typeof patch?.[key] === 'boolean' ? patch[key] : previous?.[key];
    if (typeof value === 'boolean') enabled[key] = value;
  }
  return enabled;
}

function isHotkeyEnabled(settings, key) {
  const enabled = settings?.hotkeyEnabled?.[key];
  if (typeof enabled === 'boolean') return enabled;
  if (key === 'miniSizeUpHotkey' || key === 'miniSizeDownHotkey') return settings?.miniSizeHotkeys === true;
  return true;
}

function hotkeyEnabledPatch(configPatch, settings) {
  const enabled = configPatch?.hotkeyEnabled;
  if (typeof configPatch?.miniSizeHotkeys === 'boolean') {
    return { miniSizeUpHotkey: configPatch.miniSizeHotkeys, miniSizeDownHotkey: configPatch.miniSizeHotkeys, ...enabled };
  }
  if (typeof enabled?.miniSizeUpHotkey === 'boolean' || typeof enabled?.miniSizeDownHotkey === 'boolean') {
    // Snapshot the untouched slot before the UI's legacy master reflects this individual change.
    return {
      miniSizeUpHotkey: isHotkeyEnabled(settings, 'miniSizeUpHotkey'),
      miniSizeDownHotkey: isHotkeyEnabled(settings, 'miniSizeDownHotkey'),
      ...enabled,
    };
  }
  return enabled;
}

module.exports = { mergeHotkeyEnabled, isHotkeyEnabled, hotkeyEnabledPatch };
