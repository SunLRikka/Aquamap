'use strict';

const { spawn } = require('node:child_process');
const { screenshotKey, screenshotInterval } = require('./game-input-health');

function virtualKey(value) {
  const key = screenshotKey(value);
  if (!key) return null;
  if (key === 'PrintScreen') return 0x2c;
  if (key.startsWith('F')) return 0x6f + Number(key.slice(1));
  if (key.startsWith('Numpad')) return 0x60 + Number(key.slice(-1));
  return key.charCodeAt(key.length - 1);
}

// Keep the native checks in the same process as the keypress so changing focus
// while the helper starts cannot send a screenshot key to another application.
const WORKER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class SunMapScreenshot {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);

  public static void TryPress(byte key, long expiresAt) {
    if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() > expiresAt) return;
    var hwnd = GetForegroundWindow();
    uint pid;
    if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out pid) == 0) return;
    using (var process = Process.GetProcessById((int)pid)) {
      if (!String.Equals(process.ProcessName, "EscapeFromTarkov", StringComparison.OrdinalIgnoreCase)) return;
    }
    var scan = key == 0x2c ? (byte)0x37 : (byte)MapVirtualKey(key, 0);
    var flags = key == 0x2c ? 1u : 0u;
    if (GetForegroundWindow() != hwnd || DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() > expiresAt) return;
    if ((GetAsyncKeyState(1) & 0x8000) != 0 || (GetAsyncKeyState(2) & 0x8000) != 0) return;
    if ((GetAsyncKeyState(key) & 0x8000) != 0) return;
    Console.WriteLine("sent " + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    keybd_event(key, scan, flags, UIntPtr.Zero);
    keybd_event(key, scan, flags | 2u, UIntPtr.Zero);
  }
}
'@
[Console]::WriteLine('ready')
while ($null -ne ($line = [Console]::ReadLine())) {
  $fields = $line.Split(' ')
  try { [SunMapScreenshot]::TryPress([byte]$fields[0], [long]$fields[1]) } catch {}
  [Console]::WriteLine('ready')
}
`;

function startKeyWorker(onSent) {
  const command = Buffer.from(WORKER, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let ready = false;
  let closed = false;
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      if (line === 'ready') ready = true;
      const sent = /^sent (\d+)$/.exec(line);
      if (sent) onSent(Number(sent[1]));
      buffer = buffer.slice(newline + 1);
    }
  });
  child.on('close', () => { closed = true; });
  child.on('error', () => { closed = true; });
  child.stdin.on('error', () => { closed = true; });
  return {
    get closed() { return closed; },
    press(vk, expiresAt) {
      if (!ready || closed) return;
      ready = false;
      child.stdin.write(`${vk} ${expiresAt}\n`);
    },
    stop() { closed = true; child.kill(); },
  };
}

const SCREENSHOT_WRITE_MS = 8_000;

function createScreenshotTrigger({ getContext, makeWorker = startKeyWorker, random = Math.random,
  now = Date.now, schedule = setTimeout, cancel = clearTimeout }) {
  let worker;
  let timer;
  let signature;
  let sent;
  function stop() {
    if (timer != null) cancel(timer);
    timer = null;
    worker?.stop();
    worker = null;
    signature = null;
  }
  function sync() {
    const context = getContext();
    const vk = virtualKey(context?.key);
    const next = vk && JSON.stringify(context);
    if (!next || next !== signature) stop();
    if (!next || timer != null) return;
    signature = next;
    const [min, max] = screenshotInterval(context.min, context.max);
    if (!worker || worker.closed) {
      worker = makeWorker(at => { sent = { at, directory: context.directory }; });
    }
    timer = schedule(() => {
      timer = null;
      const time = now();
      if (JSON.stringify(getContext()) === next && (!sent || time - sent.at >= SCREENSHOT_WRITE_MS)) {
        worker?.press(vk, time + 350);
      }
      sync();
    }, Math.round((min + random() * (max - min)) * 1000));
    timer?.unref?.();
  }
  function takeAutomaticShot({ dir, fileCreatedAt }) {
    // The game writes identical names for manual and synthetic key presses.
    // Only a confirmed injection can claim the first file created after it.
    if (!sent || dir !== sent.directory || fileCreatedAt < sent.at
        || fileCreatedAt >= sent.at + SCREENSHOT_WRITE_MS) return false;
    sent = null;
    return true;
  }
  return { sync, stop, takeAutomaticShot };
}

module.exports = { createScreenshotTrigger, screenshotInterval, virtualKey };
