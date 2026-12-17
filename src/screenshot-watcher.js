'use strict';

/**
 * 截图目录监听器（沿用原客户端思路：fs.watch + 文件名解析）
 * 新截图（文件名携带位置/朝向）→ onPosition({x,y,z,quaternion,file,at,dir,path})
 */
const fs = require('fs');
const path = require('path');
const { parseScreenshotFilename } = require('./parsers');

/**
 * `seen` 最多记多少条基线。
 *
 * 游戏截图文件名带时间戳、不会原地改写，所以"见过的名字"以后基本不用再 stat ——
 * 但 `seen` 本身会随着截图越攒越多（一次开黑几十张，几百次启动就是上千条）。
 * 超过这个数就把最旧的裁掉，并记下裁剪时的最大 mtime 当"历史线"：
 * 之后 rescan 遇到不在 seen 里、mtime 又早于历史线的文件，只补 sig、不当作新截图。
 */
const MAX_SEEN = 2000;

class ScreenshotWatcher {
  /**
   * @param {string} dir 截图目录（默认 文档\Escape from Tarkov\Screenshots）
   * @param {(pos) => void} onPosition
   * @param {(info) => void} [onStatus]
   * @param {(file: {file: string, at: number, dir: string, path: string}) => void} [onAny] 任意新 PNG（不管文件名能不能解析出坐标）
   */
  constructor(dir, onPosition, onStatus, onAny) {
    this.dir = dir;
    this.onPosition = onPosition;
    this.onStatus = onStatus || (() => {});
    // 「截图添加任务」要的是**所有**新截图：任务界面截出来的图不一定带坐标，
    // 文件名解析失败也得收（否则用户在任务页按 Print Screen 会一张都收不到）。
    this.onAny = onAny || null;
    this.seen = new Map(); // name -> "size:mtimeMs"
    // 被 MAX_SEEN 裁掉的条目的最大 mtime：早于它的文件算历史文件，不再触发事件
    this.floorMtimeMs = 0;
    this.watcher = null;
    this.rescanTimer = null;
    this.generation = 0;
  }

  start() {
    if (!this.dir) {
      this.onStatus({ state: 'missing', dir: this.dir });
      return;
    }
    const generation = ++this.generation;
    const dir = path.resolve(this.dir);
    this.rescan(true);
    const poll = error => {
      if (this.generation !== generation) return;
      this.watcher?.close();
      this.watcher = null;
      if (this.rescanTimer) clearTimeout(this.rescanTimer);
      // The game may create the folder with its first screenshot, or a drive
      // with an active watch may be removed and mounted again.
      this.rescanTimer = setInterval(() => {
        if (this.generation === generation) this.rescan(false);
      }, 1000);
      this.onStatus({ state: 'polling', dir, error: error.message });
    };
    try {
      this.watcher = fs.watch(dir, () => {
        if (this.generation !== generation) return;
        // 部分环境 rename/change 事件不稳定，节流 + 延迟再确认
        if (this.rescanTimer) clearTimeout(this.rescanTimer);
        this.rescanTimer = setTimeout(() => {
          this.rescanTimer = null;
          if (this.generation === generation) this.rescan(false);
        }, 80);
      });
      this.watcher.on('error', poll);
      this.onStatus({ state: 'watching', dir: this.dir });
    } catch (error) {
      poll(error);
    }
  }

  stop() {
    this.generation++;
    if (this.watcher) { this.watcher.close(); this.watcher = null; }
    if (this.rescanTimer) { clearInterval(this.rescanTimer); this.rescanTimer = null; }
  }

  setDir(dir) {
    this.stop();
    this.dir = dir;
    this.seen.clear();
    this.floorMtimeMs = 0;
    this.start();
  }

  /** 基线超上限时裁到最新 MAX_SEEN 条，并抬高历史线 */
  #trimSeen() {
    if (this.seen.size <= MAX_SEEN) return;
    const rows = [];
    for (const [name, sig] of this.seen) {
      const mt = Number(String(sig).split(':')[1]) || 0;
      rows.push([name, mt]);
    }
    rows.sort((a, b) => a[1] - b[1]);            // 旧的在前
    const drop = rows.length - MAX_SEEN;
    for (let i = 0; i < drop; i += 1) {
      if (rows[i][1] > this.floorMtimeMs) this.floorMtimeMs = rows[i][1];
      this.seen.delete(rows[i][0]);
    }
  }

  rescan(initial) {
    if (!this.dir) return;
    const dir = path.resolve(this.dir);
    const generation = this.generation;
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.png')) continue;
      // 见过的文件名不再 stat：游戏截图名带时间戳、不会被原地改写。
      // 原来每次 fs.watch 事件都要对整目录每张 PNG statSync，截图攒到几百张时
      // 每次事件（80ms 节流后）就是几百次同步 IO，全钉在主进程上。
      if (!initial && this.seen.has(name)) continue;
      const full = path.join(dir, name);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile() || st.size === 0) continue;
      const prev = this.seen.get(name);
      const sig = `${st.size}:${st.mtimeMs}`;
      if (prev && prev === sig) continue;
      // 历史文件（早于被裁掉的基线）：只补 sig，不通知 —— 否则每次启动都会把
      // 几百张老截图重新当成新截图塞进「截图添任务」。
      const stale = !prev && !initial && st.mtimeMs <= this.floorMtimeMs;
      this.seen.set(name, sig);
      if (stale) continue;
      // 先通知"有新截图"（调用方可能要复制文件），再走定位解析 ——
      // 开了"自动删除截图"时 applyPosition 会把原图删掉，顺序反了就没得复制了。
      if (initial) continue;
      const info = { file: name, at: Date.now(), dir, path: full };
      try { this.onAny?.({ ...info, fileCreatedAt: st.birthtimeMs || st.mtimeMs }); } catch {}
      // 回调可同步切换目录。已发现的这张图仍属于原扫描，剩余旧条目不再处理。
      const parsed = parseScreenshotFilename(name);
      if (parsed) this.onPosition({ ...parsed, ...info });
      if (this.generation !== generation) return;
    }
    this.#trimSeen();
  }

  /** 手动导入一张截图（最近一次） */
  latest() {
    if (!this.dir) return null;
    const dir = path.resolve(this.dir);
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name); }
    catch { return null; }
    const pngs = names.filter((n) => n.toLowerCase().endsWith('.png')).sort();
    for (let i = pngs.length - 1; i >= 0; i--) {
      const parsed = parseScreenshotFilename(pngs[i]);
      if (parsed) return { ...parsed, dir, path: path.join(dir, pngs[i]) };
    }
    return null;
  }
}

module.exports = { ScreenshotWatcher };
