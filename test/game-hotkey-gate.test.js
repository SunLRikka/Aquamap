'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createSystemHotkeyGate, hookKeyMap, eventShortcut } = require('../src/game-hotkey-gate');

function harness() {
  let focused = false, hits = 0;
  const registered = new Map();
  let bindings = [{ name: 'bigMapHotkey', accel: 'F7', action: () => hits++ }];
  const gate = createSystemHotkeyGate({
    appFocused: () => focused, list: () => bindings,
    register: (key, fn) => {
      if (registered.has(key)) return false;
      registered.set(key, fn);
      return true;
    },
    unregister: key => registered.delete(key),
  });
  return { gate, registered, hits: () => hits, focused: value => focused = value, bindings: value => bindings = value };
}

test('应用隐藏或其他程序前台时仍注册功能键和组合键，自身焦点交给 DOM', () => {
  const h = harness();
  h.gate.sync();
  assert.deepEqual([...h.registered.keys()], ['F7', 'Shift+F7']);
  h.registered.get('F7')(); assert.equal(h.hits(), 1);
  const stale = h.registered.get('Shift+F7');
  h.focused(true); stale(); assert.equal(h.hits(), 1);
  h.gate.sync(); assert.equal(h.registered.size, 0);
  h.focused(false); h.gate.sync();
  stale(); assert.equal(h.hits(), 1);
  h.registered.get('F7')(); assert.equal(h.hits(), 2);
  h.gate.stop(); h.gate.sync(); assert.equal(h.registered.size, 0);
});

test('显式 Shift+功能键优先，改绑及移除后正确释放，组合键无额外 Shift 变体', () => {
  const h = harness();
  let shifted = 0, bare = 0, combo = 0;
  const f7 = { name: 'bigMapHotkey', accel: 'F7', action: () => bare++ };
  const shiftF7 = { name: 'miniHotkey', accel: 'Shift+F7', action: () => shifted++ };
  const ctrlA = { name: 'ocrHotkey', accel: 'Control+A', action: () => combo++ };
  h.bindings([f7]); h.gate.sync();
  const stale = h.registered.get('Shift+F7');
  h.bindings([f7, shiftF7, ctrlA]); h.gate.sync();
  stale(); assert.equal(bare, 0);
  h.registered.get('F7')(); h.registered.get('Shift+F7')(); h.registered.get('Control+A')();
  assert.deepEqual([bare, shifted, combo], [1, 1, 1]);
  assert.equal(h.registered.has('Shift+Control+A'), false);
  h.bindings([f7]); h.gate.sync();
  h.registered.get('Shift+F7')(); assert.equal(bare, 2);
  assert.equal(h.registered.has('Control+A'), false);
});

test('系统主键注册失败不单独占住 Shift 变体，释放后可重新注册', () => {
  let blocked = true;
  const registered = new Set();
  const reports = [];
  const gate = createSystemHotkeyGate({
    appFocused: () => false,
    list: () => [{ name: 'bigMapHotkey', accel: 'F7', action() {} }],
    register: key => {
      if (blocked && key === 'F7') return false;
      registered.add(key); return true;
    },
    unregister: key => registered.delete(key),
    report: (_name, key) => reports.push(key),
  });
  gate.sync(); gate.sync();
  assert.deepEqual([...registered], []);
  assert.deepEqual(reports, ['F7']);
  blocked = false; gate.releaseAll(); gate.sync();
  assert.deepEqual([...registered], ['F7', 'Shift+F7']);
});

test('主进程非拦截裸键仅在游戏前台或雷达真正可见时触发，自身焦点使用 DOM', async () => {
  const source = fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
  const segment = source.slice(source.indexOf('const letterHotkeys = new Map()'),source.indexOf('// SunMap 键盘入口'));
  let foreground = false, focused = false, visible = false, minimized = false, alive = true, hits = 0;
  const ctx = vm.createContext({ uiohook: { UiohookKey: { Minus: 12, Equal: 13 } }, hookKeyMap, eventShortcut,
    shortcutIdentity: require('../src/game-hotkey-gate').shortcutIdentity,
    BrowserWindow: { getFocusedWindow: () => focused ? {} : null },
    gameForegroundNow: async () => foreground, miniAlive: () => alive,
    miniWin: { isVisible: () => visible, isMinimized: () => minimized } });
  vm.runInContext(segment,ctx);
  const bind = (name, key) => ctx.registerLetterHotkey(name, key, () => hits++);
  bind('miniSizeDownHotkey', '-');
  await ctx.handleLetterHotkey({ keycode: 12 }); assert.equal(hits, 0);
  foreground = null; await ctx.handleLetterHotkey({ keycode: 12 }); assert.equal(hits, 0);
  foreground = true; focused = true; await ctx.handleLetterHotkey({ keycode: 12 }); assert.equal(hits, 0);
  focused = false; await ctx.handleLetterHotkey({ keycode: 12, shiftKey: true }); assert.equal(hits, 0);
  await ctx.handleLetterHotkey({ keycode: 12 }); assert.equal(hits, 1);
  foreground = false; visible = true;
  bind('miniSizeUpHotkey', '=');
  await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 2);
  bind('ocrHotkey', '='); ctx.clearLetterHotkey('miniSizeUpHotkey');
  minimized = true; await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 2);
  minimized = false; alive = false; await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 2);
  alive = true; visible = false; await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 2);
  visible = true; focused = true; await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 2);
  focused = false; foreground = null; await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 3);
  ctx.clearLetterHotkey('ocrHotkey'); await ctx.handleLetterHotkey({ keycode: 13 }); assert.equal(hits, 3);
});

test('输入框、选择框、可编辑节点、焦点元素及 shadow path 一律豁免', async () => {
  const { isEditableKeyEvent, wireLocalHotkeys } = await import('../renderer/common/keyboard-input.js');
  const doc={ activeElement:null,hasFocus:()=>true };
  for (const tagName of ['INPUT','TEXTAREA','SELECT']) assert.equal(isEditableKeyEvent({target:{tagName}},doc),true);
  assert.equal(isEditableKeyEvent({target:{isContentEditable:true}},doc),true);
  assert.equal(isEditableKeyEvent({target:{},composedPath:()=>[{tagName:'INPUT'}]},doc),true);
  doc.activeElement={tagName:'INPUT'}; assert.equal(isEditableKeyEvent({target:{}},doc),true); doc.activeElement=null;
  const sent=[]; let cb;
  wireLocalHotkeys({document:doc,addEventListener:(_name,fn)=>cb=fn}, value=>sent.push(value));
  for (const target of [{tagName:'INPUT'},{tagName:'TEXTAREA'},{tagName:'SELECT'},{isContentEditable:true}]) cb({isTrusted:true,code:'Minus',target});
  cb({isTrusted:true,code:'Equal',target:{},repeat:true});
  cb({isTrusted:true,code:'KeyA',target:{},isComposing:true});
  cb({isTrusted:true,code:'Equal',target:{},defaultPrevented:true});
  cb({isTrusted:true,code:'Minus',target:{}});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(sent.map(v=>v.code),['Minus']);
  cb({isTrusted:true,code:'F7',target:{}});
  doc.activeElement={tagName:'INPUT'};
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(sent.map(v=>v.code),['Minus']);
  doc.activeElement=null;
  cb({isTrusted:true,code:'F7',target:{}});
  cb({isTrusted:true,code:'KeyA',ctrlKey:true,target:{}});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(sent.map(v=>v.code),['Minus','F7','KeyA']);
});

test('录入器在 Escape、窗口失焦、输入框失焦及弹窗关闭时移除监听，修饰键单独等待', async () => {
  const { beginKeyCapture } = await import('../renderer/common/keyboard-input.js');
  function target() { const listeners=new Map(); return { listeners,addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:(type,fn)=>{if(listeners.get(type)===fn)listeners.delete(type);},emit:(type,e={})=>listeners.get(type)?.(e) }; }
  const win=target(), dialog=target(), input=Object.assign(target(),{ownerDocument:{defaultView:win},closest:()=>dialog,focus(){},select(){},blur(){this.emit('blur');}});
  const button={textContent:'捕获'}, values=[];
  const start=()=>beginKeyCapture(input,button,{convert:e=>e.key,isModifier:e=>e.key==='Control',onCaptured:v=>values.push(v)});
  const event=key=>({key,preventDefault(){},stopImmediatePropagation(){}});
  start(); input.emit('keydown',event('Control')); assert.deepEqual(values,[]);
  input.emit('keydown',event('=')); assert.deepEqual(values,['=']); assert.equal(input.listeners.size,0);
  for (const [obj,type] of [[input,'blur'],[win,'blur'],[dialog,'close'],[dialog,'cancel']]) {
    start(); obj.emit(type); assert.equal(input.listeners.size,0); assert.equal(win.listeners.size,0); assert.equal(dialog.listeners.size,0);
  }
  start(); input.emit('keydown',event('Escape')); assert.equal(input.listeners.size,0); assert.deepEqual(values,['=']);
  assert.equal(button.textContent,'捕获');
  beginKeyCapture(input, button, {
    singleKey: true, convert: e => e.code, isModifier: () => false, onCaptured: v => values.push(v),
  });
  input.emit('keyup', { ...event('PrintScreen'), code: 'PrintScreen' });
  assert.deepEqual(values, ['=', 'PrintScreen']);
  assert.equal(input.listeners.size, 0);
});

test('禁用 F7 后释放所有变体，历史失败重试不再注册也不再记录失败', t => {
  const attempts = [], reports = [], released = [];
  let enabled = true;
  let blocked = true;
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const gate = createSystemHotkeyGate({
    appFocused: () => false,
    list: () => enabled ? [{ name: 'bigMapHotkey', accel: 'F7', action() {} }] : [],
    register: key => { attempts.push(key); return !blocked; },
    unregister: key => released.push(key),
    report: (_name, key) => reports.push(key),
  });
  gate.sync();
  assert.deepStrictEqual(attempts, ['F7']);
  assert.deepStrictEqual(reports, ['F7']);
  enabled = false;
  gate.sync();
  now += 6000;
  gate.sync();
  assert.deepStrictEqual(attempts, ['F7']);
  assert.deepStrictEqual(reports, ['F7']);
  enabled = true;
  blocked = false;
  gate.sync();
  assert.deepStrictEqual(attempts, ['F7', 'F7', 'Shift+F7']);
  enabled = false;
  gate.sync();
  assert.deepStrictEqual(released, ['F7', 'Shift+F7']);
});
