'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createSystemHotkeyGate, hookKeyMap, eventShortcut } = require('../src/game-hotkey-gate');

function harness() {
  let foreground = false, focused = false, hits = 0;
  const registered = new Map();
  let bindings = [{name:'bigMapHotkey',accel:'F7',action:()=>hits++}];
  const gate = createSystemHotkeyGate({ readForeground: async () => foreground,
    appFocused: () => focused, list: () => bindings,
    register: (key, fn) => { registered.set(key, fn); return true; },
    unregister: key => registered.delete(key) });
  return { gate, registered, hits: () => hits, foreground: value => foreground=value,
    focused: value => focused=value, bindings: value => bindings=value };
}

test('系统功能键仅游戏前台注册，离开、未知及自身焦点释放所有变体', async () => {
  const h = harness();
  await h.gate.sync(); assert.equal(h.registered.size, 0);
  h.foreground(true); await h.gate.sync();
  assert.deepEqual([...h.registered.keys()], ['F7','Shift+F7']);
  await h.registered.get('F7')(); assert.equal(h.hits(),1);
  const stale = h.registered.get('Shift+F7');
  h.foreground(false); await stale();
  assert.equal(h.hits(),1); assert.equal(h.registered.size,0);
  h.foreground(true); await h.gate.sync();
  h.foreground(null); await h.gate.sync(); assert.equal(h.registered.size,0);
  h.foreground(true); await h.gate.sync(); h.focused(true);
  await h.gate.sync(); assert.equal(h.registered.size,0);
  h.gate.stop(); h.focused(false); await h.gate.sync(); assert.equal(h.registered.size,0);
});

test('在等待助手返回时切到自身窗口或注销，过时答复不注册键', async () => {
  let complete, focused=false;
  const registered = [];
  const gate = createSystemHotkeyGate({readForeground:()=>new Promise(resolve=>{ complete=resolve; }),
    appFocused:()=>focused,list:()=>[{name:'bigMapHotkey',accel:'F7',action(){}}],
    register:key=>{registered.push(key);return true;},unregister() {}});
  const pending=gate.sync(); focused=true; gate.releaseAll(); complete(true); await pending;
  assert.deepEqual(registered, []);
});

test('主进程非拦截监听识别标点和组合键，仅允许游戏前台', async () => {
  const source = fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
  const segment = source.slice(source.indexOf('const letterHotkeys = new Map()'),source.indexOf('// Aquamap 键盘入口'));
  let foreground=false, focused=false, locked=false, hits=0;
  const ctx=vm.createContext({ uiohook:{UiohookKey:{Minus:12,Equal:13}},hookKeyMap,eventShortcut,
    shortcutIdentity: require('../src/game-hotkey-gate').shortcutIdentity, BrowserWindow:{getFocusedWindow:()=>focused?{}:null},
    gameForegroundNow:async()=>foreground,mouseLockedNow:async()=>locked });
  vm.runInContext(segment,ctx);
  ctx.registerLetterHotkey('miniSizeDownHotkey','-',()=>hits++);
  ctx.registerLetterHotkey('miniSizeUpHotkey','Control+=',()=>hits++);
  await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,0);
  foreground=null; await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,0);
  foreground=true; focused=true; await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,0);
  focused=false; await ctx.handleLetterHotkey({keycode:12,shiftKey:true}); assert.equal(hits,0);
  await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,1);
  await ctx.handleLetterHotkey({keycode:13}); assert.equal(hits,1);
  await ctx.handleLetterHotkey({keycode:13,ctrlKey:true}); assert.equal(hits,2);
  ctx.clearLetterHotkey('miniSizeDownHotkey'); await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,2);
  ctx.registerLetterHotkey('ocrHotkey','-',()=>hits++); locked=true;
  await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,2);
  locked=false; await ctx.handleLetterHotkey({keycode:12}); assert.equal(hits,3);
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
});
