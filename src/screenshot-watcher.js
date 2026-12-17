'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseScreenshotFilename } = require('./parsers');

const MAX_SEEN = 2000;
const TRIM_BATCH = 250;
const PNG = /\.png$/i;

class ScreenshotWatcher {
  constructor(dir, onPosition, onStatus = () => {}, onAny) {
    this.dir = dir;
    this.onPosition = onPosition;
    this.onStatus = onStatus || (() => {});
    this.onAny = onAny;
    this.resetScan();
  }

  resetScan() {
    this.scan = { seen: new Map(), floorMtimeMs: 0, names: new Set(), full: false, running: null };
  }

  start() {
    if (!this.dir) {
      this.onStatus({ state: 'missing', dir: this.dir });
      return Promise.resolve();
    }
    const scan = this.scan;
    const dir = path.resolve(this.dir);
    const ready = this.rescan(true);
    const poll = error => {
      if (this.scan !== scan || this.pollTimer) return;
      this.watcher?.close();
      this.watcher = null;
      this.pollTimer = setInterval(() => {
        if (this.scan === scan) void this.rescan(false);
      }, 1000);
      this.onStatus({ state: 'polling', dir, error: error.message });
    };
    try {
      this.watcher = fs.watch(dir, (_event, name) => {
        if (this.scan !== scan) return;
        if (!name) scan.full = true;
        else if (PNG.test(name) && path.basename(name) === name) scan.names.add(name);
        else return;
        // Coalesce rename/change events without delaying the scan indefinitely.
        this.rescanTimer ??= setTimeout(() => {
          this.rescanTimer = null;
          if (this.scan === scan) void this.drain(scan, dir);
        }, 80);
      });
      this.watcher.on('error', poll);
      this.onStatus({ state: 'watching', dir });
    } catch (error) {
      poll(error);
    }
    return ready;
  }

  stop() {
    this.resetScan();
    this.watcher?.close();
    this.watcher = null;
    clearTimeout(this.rescanTimer);
    clearInterval(this.pollTimer);
    this.rescanTimer = this.pollTimer = null;
  }

  setDir(dir) {
    this.stop();
    this.dir = dir;
    return this.start();
  }

  rescan(initial) {
    if (!this.dir) return Promise.resolve();
    const scan = this.scan;
    const dir = path.resolve(this.dir);
    if (initial) scan.baseline = true;
    scan.full = true;
    return this.drain(scan, dir);
  }

  drain(scan, dir) {
    if (!scan.running) {
      scan.running = (async () => {
        while (this.scan === scan && (scan.full || scan.names.size)) {
          const initial = scan.baseline;
          const changed = scan.names;
          const full = scan.full;
          scan.names = new Set();
          scan.full = scan.baseline = false;
          const names = full ? await fs.promises.readdir(dir).catch(() => [...changed]) : changed;
          for (const name of names) {
            if (this.scan !== scan) return;
            if (initial && scan.names.has(name)) continue;
            await this.inspect(scan, dir, name, initial);
          }
          if (scan.seen.size > MAX_SEEN) {
            const oldest = [...scan.seen].sort((a, b) => a[1] - b[1]).slice(0, scan.seen.size - MAX_SEEN + TRIM_BATCH);
            for (const [name, mtime] of oldest) {
              scan.floorMtimeMs = Math.max(scan.floorMtimeMs, mtime);
              scan.seen.delete(name);
            }
          }
        }
      })().finally(() => { scan.running = null; });
    }
    return scan.running;
  }

  async inspect(scan, dir, name, initial) {
    if (!PNG.test(name) || scan.seen.has(name)) return;
    const filePath = path.join(dir, name);
    const stat = await fs.promises.stat(filePath).catch(() => null);
    if (this.scan !== scan || (initial && scan.names.has(name)) || !stat?.isFile() || !stat.size) return;
    scan.seen.set(name, stat.mtimeMs);
    if (initial || stat.mtimeMs <= scan.floorMtimeMs) return;
    const position = parseScreenshotFilename(name);
    const info = { file: name, at: Date.now(), dir, path: filePath, fileCreatedAt: stat.birthtimeMs || stat.mtimeMs };
    let usePosition = true;
    try { usePosition = this.onAny?.(info, position) !== false; } catch {}
    if (position && usePosition) this.onPosition({ ...position, ...info });
  }

  async latest() {
    if (!this.dir) return null;
    const dir = path.resolve(this.dir);
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    const pngs = entries.filter(entry => entry.isFile() && PNG.test(entry.name)).map(entry => entry.name).sort();
    for (let i = pngs.length - 1; i >= 0; i--) {
      const parsed = parseScreenshotFilename(pngs[i]);
      if (parsed) return { ...parsed, dir, path: path.join(dir, pngs[i]) };
    }
    return null;
  }
}

module.exports = { ScreenshotWatcher };
