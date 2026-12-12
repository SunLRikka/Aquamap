'use strict';

// 读档和 config:set 共用这道迁移，旧版窗口发来的补丁也不能把废弃项写回去。
// hotkeyEnabled 的子项由 mergeHotkeyEnabled 按现行快捷键白名单处理。
function stripRetiredSettings(source) {
  const settings = { ...source };
  for (const key of ['autoShot', 'autoShotHotkey', 'fitnessMacroEnabled', 'fitnessMacroHotkey', 'fitnessMacroDelays']) {
    delete settings[key];
  }
  return settings;
}

module.exports = { stripRetiredSettings };
