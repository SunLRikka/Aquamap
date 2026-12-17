/** Input controls, including inherited contenteditable and shadow DOM targets. */
export function isEditableKeyEvent(event, doc = globalThis.document) {
  const editable = node => !!node && (['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName) || node.isContentEditable === true || !!node.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])'));
  return event.composedPath?.().some(editable) || editable(event.target) || editable(doc?.activeElement) || false;
}

/** Only genuine, unconsumed key events from the focused application window reach main. */
export function wireLocalHotkeys(win, send) {
  win.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.isComposing || isEditableKeyEvent(event, win.document)) return;
    const { code, ctrlKey, altKey, shiftKey, metaKey } = event;
    setTimeout(() => {
      if (!event.defaultPrevented && win.document.hasFocus() && !isEditableKeyEvent(event, win.document)) {
        send({ code, ctrlKey, altKey, shiftKey, metaKey });
      }
    }, 0);
  });
}

/** One recording session. Blur, cancel, or completion reliably detach all listeners. */
export function beginKeyCapture(input, button, { convert, isModifier, onCaptured, singleKey = false }) {
  const win = input.ownerDocument.defaultView;
  const dialog = input.closest?.("dialog");
  let active = true;
  const original = button.textContent;
  const cleanup = () => {
    if (!active) return;
    active = false;
    input.removeEventListener('keydown', onKey, true);
    if (singleKey) input.removeEventListener('keyup', onKeyUp, true);
    input.removeEventListener('blur', cleanup);
    win.removeEventListener('blur', cleanup);
    dialog?.removeEventListener('close', cleanup);
    dialog?.removeEventListener('cancel', cleanup);
    button.textContent = original;
  };
  function onKey(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || event.isComposing) return;
    if (event.key === 'Escape') { cleanup(); input.blur(); return; }
    if (isModifier(event)) { button.textContent = '再按一个普通键…（Esc 取消）'; return; }
    const value = convert(event);
    if (!value) return;
    input.value = value;
    cleanup();
    input.blur();
    onCaptured(value);
  }
  function onKeyUp(event) {
    // Windows may deliver PrintScreen only on release.
    if (event.code === 'PrintScreen') onKey(event);
  }
  input.focus();
  input.select();
  button.textContent = singleKey ? '按下截图键…（Esc 取消）' : '按下组合键…（Esc 取消）';
  input.addEventListener('keydown', onKey, true);
  if (singleKey) input.addEventListener('keyup', onKeyUp, true);
  input.addEventListener('blur', cleanup);
  win.addEventListener('blur', cleanup);
  dialog?.addEventListener('close', cleanup);
  dialog?.addEventListener('cancel', cleanup);
  return cleanup;
}
