'use strict';

/**
 * 删除"整段都在切点之前"的游戏日志会话目录（转生清理用，用户 2026-11-22）。
 *
 * 判据是会话里 `application_*.log` 的**最新 mtime**：整段都早于切点才删。
 * 跨切点的会话（转生就发生在那一局里）一律保留 —— 删它会把这一世的通知一起带走，
 * 而软件本来就按切点过滤，留着完全不影响识别结果。
 *
 * 这是**不可恢复**的操作，所以调用方必须是用户明确点了「删除转生前的日志」才走到这里。
 */

const fs = require('fs');
const path = require('path');
const { modeFromSessionToken } = require('./game-mode');

function hasOnlyMode(files, mode) {
  let confirmed = false;
  for (const file of files) {
    // 会话中能切换模式。破坏性操作必须检查完整文件，不能用历史扫描的头尾样本。
    if (fs.lstatSync(file).size > 32 * 1024 * 1024) return false;
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(/Session mode:\s*([\w-]+)/g)) {
      if (modeFromSessionToken(match[1]) !== mode) return false;
      confirmed = true;
    }
  }
  return confirmed;
}

/**
 * @param {string} root 日志根目录（.../build/Logs）
 * @param {number} cutoff 切点（毫秒时间戳）
 * @param {{mode?:string, skip?:string, log?:(m:string)=>void}} [opts]
 * @returns {{deleted:number, names:string[]}}
 */
function deleteSessionsBefore(root, cutoff, opts = {}) {
  const out = { deleted: 0, names: [] };
  if (!root || !Number.isFinite(cutoff) || cutoff <= 0) return out;
  const resolvedRoot = path.resolve(root);
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  let names = [];
  try { names = fs.readdirSync(root); } catch { return out; }
  for (const name of names) {
    if (!/^log_/i.test(name)) continue;
    const full = path.resolve(resolvedRoot, name);
    if (path.dirname(full) !== resolvedRoot) continue;
    if (opts.skip && path.resolve(full) === path.resolve(opts.skip)) continue;   // 正在看的别删
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (!st.isDirectory()) continue;
    let newest = 0;
    try {
      const applications = [];
      for (const f of fs.readdirSync(full)) {
        const file = path.join(full, f);
        if (opts.mode) {
          const entry = fs.lstatSync(file);
          if (!entry.isFile()) { newest = cutoff; break; }
          newest = Math.max(newest, entry.mtimeMs);
        }
        if (!/application_\d+\.log$/i.test(f)) continue;
        applications.push(file);
        newest = Math.max(newest, fs.statSync(file).mtimeMs);
      }
      if (opts.mode && newest < cutoff && !hasOnlyMode(applications, opts.mode)) continue;
    } catch { continue; }
    if (!newest || newest >= cutoff) continue;   // 跨切点 / 空目录：不删
    try {
      fs.rmSync(full, { recursive: true, force: true });
      out.deleted++;
      out.names.push(name);
      log(`[questlog] 删除转生前的会话目录：${name}`);
    } catch (e) {
      log(`[questlog] 删除失败 ${name}：${(e && e.message) || e}`);
    }
  }
  return out;
}

module.exports = { deleteSessionsBefore };
