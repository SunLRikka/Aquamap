'use strict';

const { normalizeAccelerator } = require('./hotkey');
const aliases = {
  Space: 'Space', Tab: 'Tab', Enter: 'Return', NumpadEnter: 'Return', Escape: 'Escape',
  Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  PrintScreen: 'PrintScreen', CapsLock: 'Capslock', NumLock: 'Numlock', ScrollLock: 'Scrolllock',
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", BracketLeft: '[',
  BracketRight: ']', Backquote: '`', Minus: '-', Equal: '=',
};

function keyFromCode(code) {
  const match = /^(?:Key([A-Z])|Digit([0-9])|Numpad([0-9]))$/.exec(code);
  if (match) return match[1] || match[2] || `num${match[3]}`;
  if (/^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/.test(code)) return code;
  return aliases[code] || '';
}

function shortcutIdentity(accel) {
  const normalized = normalizeAccelerator(accel);
  if (!normalized) return '';
  const parts = normalized.split('+');
  const key = parts.pop();
  const mods = parts.map(mod => ({ CommandOrControl: 'Control', Command: 'Super' })[mod] || mod);
  return [...new Set(mods)].sort().concat(key).join('+');
}

function eventShortcut(key, event) {
  if (!key) return '';
  const mods = [];
  if (event.ctrlKey) mods.push('Control');
  if (event.altKey) mods.push('Alt');
  if (event.shiftKey) mods.push('Shift');
  if (event.metaKey) mods.push('Super');
  return shortcutIdentity([...mods, key].join('+'));
}

function hookKeyMap(keys) {
  const map = new Map();
  for (const [code, value] of Object.entries(keys || {})) {
    const key = keyFromCode(code);
    if (key && typeof value === 'number') map.set(value, key);
  }
  return map;
}

function useSystemHotkey(name, accel, observable) {
  // Raw Input can prevent the observer receiving the big-map function key.
  // Text, navigation and editing keys (including combinations) never use an exclusive registration.
  return /^F(?:[1-9]|1\d|2[0-4])$/.test(String(accel).split('+').pop()) &&
    (name === 'bigMapHotkey' || !observable);
}

function systemVariants(accel) {
  const variants = [accel];
  if (!accel.split('+').includes('Shift')) variants.push('Shift+' + accel);
  return variants;
}

/** Registers only function-key bindings while EFT is verified foreground. */
function createSystemHotkeyGate({ readForeground, appFocused, list, register, unregister, report = () => {} }) {
  const live = new Map();
  const retryAt = new Map();
  let epoch = 0, busy = false, stopped = false;
  function release(name) {
    retryAt.delete(name);
    const binding = live.get(name);
    if (!binding) return;
    live.delete(name);
    for (const accel of binding.accels) unregister(accel);
  }
  function releaseAll() {
    epoch++;
    retryAt.clear();
    for (const name of [...live.keys()]) release(name);
  }
  async function sync() {
    if (stopped || busy) return;
    if (appFocused()) { releaseAll(); return; }
    const version = epoch;
    busy = true;
    try {
      const foreground = await readForeground().catch(() => null);
      if (stopped || version !== epoch || appFocused() || foreground !== true) { releaseAll(); return; }
      const entries = new Map(list().map(binding => [binding.name, binding]));
      for (const [name, binding] of live) if (entries.get(name)?.accel !== binding.accel) release(name);
      for (const [name, binding] of entries) {
        if (live.has(name) || (retryAt.get(name) || 0) > Date.now()) continue;
        const item = { accel: binding.accel, accels: [] };
        const invoke = async () => {
          if (stopped || appFocused() || live.get(name) !== item) return;
          const fg = await readForeground().catch(() => null);
          if (fg !== true || appFocused()) { releaseAll(); return; }
          const current = list().find(b => b.name === name);
          if (live.get(name) === item && current?.accel === item.accel) current.action();
        };
        for (const accel of systemVariants(binding.accel)) {
          try { if (register(accel, invoke)) item.accels.push(accel); } catch {}
        }
        if (item.accels.length) live.set(name, item);
        else { retryAt.set(name, Date.now() + 5000); report(name, binding.accel); }
      }
    } finally { busy = false; }
  }
  return { sync, release, releaseAll, stop() { stopped = true; releaseAll(); } };
}

module.exports = { keyFromCode, shortcutIdentity, eventShortcut, hookKeyMap, useSystemHotkey, systemVariants, createSystemHotkeyGate };
